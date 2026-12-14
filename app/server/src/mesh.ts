// Meshes for the viewer, as binary STL (ported from scripts/view.py).
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { unzipSync, strFromU8 } from "fflate";
import { APP_ROOT, CACHE, DATA, NURB_PYTHON, OPENSCAD } from "./config.js";
import { getModel, getJob, modelTime } from "./jobs.js";
import { block } from "./parts3mf.js";

const run = promisify(execFile);
type Vec = [number, number, number];

function writeStl(triangles: Vec[][], dest: string) {
  const buf = Buffer.alloc(84 + triangles.length * 50);
  buf.writeUInt32LE(triangles.length, 80);
  let o = 84;
  for (const tri of triangles) {
    o += 12; // normal: left zero, the viewer recomputes it
    for (const v of tri) for (const c of v) { buf.writeFloatLE(c, o); o += 4; }
    o += 2;
  }
  fs.writeFileSync(dest, buf);
}

// A 3MF transform is 12 numbers, a 4x3 matrix applied to row vectors: p' = [x y z 1] * M.
type Mat = number[];
const IDENTITY: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const parseMat = (s?: string): Mat => (s ? s.trim().split(/\s+/).map(Number) : IDENTITY);
const apply = (m: Mat, [x, y, z]: Vec): Vec =>
  [0, 1, 2].map((c) => x * m[c] + y * m[3 + c] + z * m[6 + c] + m[9 + c]) as Vec;
/** `inner` then `outer`. */
const compose = (inner: Mat, outer: Mat): Mat =>
  [0, 1, 2, 3].flatMap((row) => {
    const p = apply(outer, [inner[row * 3], inner[row * 3 + 1], inner[row * 3 + 2]]);
    // rows 0-2 are directions: they take outer's rotation but not its translation
    return row < 3 ? p.map((v, c) => v - outer[9 + c]) : p;
  });

interface Obj3mf { type: string; verts: Vec[]; tris: number[][]; components: { path?: string; id: string; m: Mat }[] }

/**
 * Build-item object ids of the objects named `object` (from Metadata/model_settings.config);
 * null for every object.
 */
function namedObjects(zip: Record<string, Uint8Array>, object?: string): Set<string> | null {
  const config = zip["Metadata/model_settings.config"];
  if (!object || !config) return null;
  return new Set([...strFromU8(config).matchAll(/<object id="(\d+)">\s*<metadata key="name" value="([^"]*)"/g)]
    .filter((m) => m[2] === object).map((m) => m[1]));
}

/** How many printable objects a 3MF's build holds (1 when a job picks one): the pieces it comes off the bed as. */
export function threemfPieces(src: string, object?: string): number {
  if (object) return 1;
  const zip = unzipSync(fs.readFileSync(src), { filter: (f) => f.name === "3D/3dmodel.model" });
  return [...strFromU8(zip["3D/3dmodel.model"] ?? new Uint8Array()).matchAll(/<item\b/g)].length || 1;
}

/**
 * The filament (extruder, from 1) Metadata/model_settings.config gives each object and each of
 * its parts: "<object id>" and "<object id>/<part id>". Modifiers and other non-model parts are null.
 */
function filamentsOf(zip: Record<string, Uint8Array>): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const config = zip["Metadata/model_settings.config"];
  if (!config) return out;
  for (const o of strFromU8(config).matchAll(/<object id="(\d+)">([\s\S]*?)<\/object>/g)) {
    const own = Number(o[2].split("<part")[0].match(/key="extruder" value="(\d+)"/)?.[1] ?? 1);
    out.set(o[1], own);
    for (const p of o[2].matchAll(/<part id="(\d+)" subtype="([a-z_]+)">([\s\S]*?)<\/part>/g))
      out.set(`${o[1]}/${p[1]}`, p[2] === "normal_part" ? Number(p[3].match(/key="extruder" value="(\d+)"/)?.[1] ?? own) : null);
  }
  return out;
}

/**
 * The 3MF's build, placed as the file lays it out; with `object`, only the object of that name.
 * Modifier, support and other non-model volumes are left out.
 */
export function threemfToStl(src: string, dest: string, object?: string, fill?: { radius: number; height: number }): Vec[][] {
  const { triangles } = threemfBuild(src, object);
  if (fill && triangles.length) triangles.push(...baseFill(triangles, fill));
  writeStl(triangles, dest);
  return triangles;
}

/** The build's triangles, as threemfToStl places them, and the filament each prints in (from 1). */
function threemfBuild(src: string, object?: string): { triangles: Vec[][]; filament: number[] } {
  const files = unzipSync(fs.readFileSync(src), { filter: (f) => f.name.endsWith(".model") || f.name === "Metadata/model_settings.config" });
  const filaments = filamentsOf(files);
  const only = namedObjects(files, object);
  const objects = new Map<string, Obj3mf>(); // "<file>#<id>"
  let root = "";
  for (const [name, data] of Object.entries(files)) {
    if (!name.endsWith(".model")) continue;
    const file = "/" + name.replace(/^\//, "");
    const xml = strFromU8(data);
    if (/<build\b/.test(xml)) root ||= file;
    for (const obj of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      const attr = (k: string) => obj[1].match(new RegExp(`\\b${k}="([^"]*)"`))?.[1];
      objects.set(`${file}#${attr("id")}`, {
        type: attr("type") ?? "model",
        verts: [...obj[2].matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)].map((m) => [+m[1], +m[2], +m[3]]),
        tris: [...obj[2].matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g)].map((t) => [+t[1], +t[2], +t[3]]),
        components: [...obj[2].matchAll(/<component\b([^>]*?)\/?>/g)].map((c) => ({
          path: c[1].match(/\bp:path="([^"]*)"/)?.[1],
          id: c[1].match(/\bobjectid="([^"]*)"/)![1],
          m: parseMat(c[1].match(/\btransform="([^"]*)"/)?.[1]),
        })),
      });
    }
  }
  const triangles: Vec[][] = [];
  const filament: number[] = [];
  // a build item's filament is its object's; a part (a component of it) can have its own
  const emit = (key: string, m: Mat, ext: number | null, item?: string, depth = 0) => {
    const o = objects.get(key);
    if (!o || o.type !== "model" || depth > 8 || ext === null) return;
    const verts = o.verts.map((v) => apply(m, v));
    for (const t of o.tris) { triangles.push([verts[t[0]], verts[t[1]], verts[t[2]]]); filament.push(ext); }
    const file = key.split("#")[0];
    for (const c of o.components) {
      const own = item ? filaments.get(`${item}/${c.id}`) : undefined;
      emit(`${c.path ?? file}#${c.id}`, compose(c.m, m), own === undefined ? ext : own, undefined, depth + 1);
    }
  };
  const rootXml = root ? strFromU8(files[root.slice(1)]) : "";
  const items = [...rootXml.matchAll(/<item\b([^>]*?)\/?>/g)];
  if (items.length) {
    for (const it of items) {
      const id = it[1].match(/\bobjectid="([^"]*)"/)![1];
      if (only && !only.has(id)) continue;
      emit(`${root}#${id}`, parseMat(it[1].match(/\btransform="([^"]*)"/)?.[1]), filaments.get(id) ?? 1, id);
    }
  } else {
    for (const [key, o] of objects) if (!o.components.length) emit(key, IDENTITY, 1);
  }
  return { triangles, filament };
}

/**
 * A 3MF someone handed Claude, as an STL OpenSCAD can import() (the build as the file lays it
 * out), with what Claude needs to know about it: its size, where it sits and its objects' names.
 */
export function importThreemf(src: string, dest: string) {
  const { triangles: tris, filament } = threemfBuild(src);
  if (!tris.length) throw Object.assign(new Error(`${path.basename(src)} has no printable objects`), { statusCode: 400 });
  writeStl(tris, dest);
  // several filaments: each one's shapes on their own too, <stem>-<n>.stl, in the same coordinates,
  // so a model built on it can keep the colours as [parts]
  const used = [...new Set(filament)].sort((a, b) => a - b);
  const colours = threemfColours(src);
  const byFilament = used.length < 2 ? [] : used.map((n) => {
    const file = dest.replace(/\.stl$/, `-${n}.stl`);
    writeStl(tris.filter((_, i) => filament[i] === n), file);
    return { filament: n, file, colour: colours[n - 1] ?? null, triangles: filament.filter((f) => f === n).length };
  });
  const min: Vec = [Infinity, Infinity, Infinity], max: Vec = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) for (const v of t) for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], v[c]); max[c] = Math.max(max[c], v[c]); }
  const files = unzipSync(fs.readFileSync(src), { filter: (f) => f.name.endsWith(".model") || f.name === "Metadata/model_settings.config" });
  const xml = Object.entries(files).map(([name, d]) => (name.endsWith(".config") ? "" : strFromU8(d))).join("\n");
  const config = files["Metadata/model_settings.config"] ? strFromU8(files["Metadata/model_settings.config"]) : "";
  // Bambu and Orca name objects in model_settings.config; others in the object's name attribute
  const named = [...config.matchAll(/<object id="\d+">\s*<metadata key="name" value="([^"]*)"/g)].map((m) => m[1]);
  const names = named.length ? named : [...xml.matchAll(/<object\b[^>]*\bname="([^"]*)"/g)].map((m) => m[1]);
  return { triangles: tris.length, min, max, size: max.map((v, c) => v - min[c]) as Vec, objects: [...new Set(names)], pieces: threemfPieces(src), byFilament };
}

/** The filament colours a Bambu or Orca project 3MF was set up with (filament 1 first). */
function threemfColours(src: string): string[] {
  const zip = unzipSync(fs.readFileSync(src), { filter: (f) => f.name === "Metadata/project_settings.config" });
  try {
    const c = JSON.parse(strFromU8(zip["Metadata/project_settings.config"]!)).filament_colour;
    return Array.isArray(c) ? c.map(String) : [];
  } catch { return []; }
}

/**
 * The disc run.py's `fill_base` adds when slicing: centred on the part, flush with its
 * underside, so the preview shows the flat base that prints (not the logo pressed into it).
 */
function baseFill(tris: Vec[][], { radius, height }: { radius: number; height: number }): Vec[][] {
  const lo: Vec = [Infinity, Infinity, Infinity], hi: Vec = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) for (const v of t) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], v[c]); hi[c] = Math.max(hi[c], v[c]); }
  const [cx, cy, z0] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]];
  const n = 96, z1 = z0 + height;
  const at = (i: number): [number, number] => [cx + radius * Math.cos((2 * Math.PI * i) / n), cy + radius * Math.sin((2 * Math.PI * i) / n)];
  const out: Vec[][] = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay] = at(i), [bx, by] = at(i + 1);
    // wound so normals face out: sides outward, bottom down, top up
    out.push([[ax, ay, z0], [bx, by, z0], [ax, ay, z1]], [[bx, by, z0], [bx, by, z1], [ax, ay, z1]],
      [[cx, cy, z0], [bx, by, z0], [ax, ay, z0]], [[cx, cy, z1], [ax, ay, z1], [bx, by, z1]]);
  }
  return out;
}

/**
 * Triangles of an STL, each as a binary STL's 50-byte record. OpenSCAD writes ASCII unless
 * asked for binary (a plate of OpenSCAD parts reads its renders here), so both are read.
 */
function readBinaryStl(file: string): Buffer[] {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 5).toString() === "solid" && buf.subarray(0, 1024).includes("facet")) {
    const corners = [...buf.toString("utf8").matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
    return Array.from({ length: Math.floor(corners.length / 3) }, (_, t) => {
      const rec = Buffer.alloc(50);
      for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) rec.writeFloatLE(corners[t * 3 + v][c], 12 + v * 12 + c * 4);
      return rec;
    });
  }
  const n = buf.readUInt32LE(80);
  return Array.from({ length: n }, (_, t) => buf.subarray(84 + t * 50, 84 + t * 50 + 50));
}

/** One STL of all the parts, each triangle's attribute bytes holding its part number (1, 2, ...). */
function joinParts(files: string[], dest: string) {
  const tris = files.flatMap((f, i) => readBinaryStl(f).map((t) => {
    const copy = Buffer.from(t);
    copy.writeUInt16LE(i + 1, 48);
    return copy;
  }));
  const head = Buffer.alloc(84);
  head.write("Print Bay multi-colour: part number in the attribute bytes");
  head.writeUInt32LE(tris.length, 80);
  fs.writeFileSync(dest, Buffer.concat([head, ...tris]));
}

const inflight = new Map<string, Promise<string>>();

/**
 * A plate's parts, each as many times as it asks, in rows across the bed (the slice
 * shows where Orca really puts them). Rebuilt when the plate or a part's mesh changes.
 */
export interface PlatePart {
  job: string;
  count: number;
  file: string; // the part's own mesh
  lo: [number, number, number]; // its bounds, in its own coordinates
  hi: [number, number, number];
  at: [number, number][]; // where each copy's low corner goes (x, y), mm
}

/**
 * A plate's parts in rows across the bed, for viewing (Orca arranges a plate of 3MF parts for
 * real when it slices). A plate of OpenSCAD or nurb parts is laid out by slicer.ts itself, in
 * parts3mf.block(): that layout is shown as is. The checks place each part's findings by the
 * same layout (modelchecks.ts).
 */
export async function plateLayout(modelId: string, plate: { job: string; count: number }[], print: boolean): Promise<PlatePart[]> {
  const parts = await Promise.all(plate.filter((p) => p.count > 0).map(async (p) => ({ ...p, file: await meshFor(modelId, { print, job: p.job }) })));
  const BED = 260, GAP = 10;
  let x = 0, y = 0, row = 0;
  const laid = parts.map((p) => {
    const lo: [number, number, number] = [Infinity, Infinity, Infinity], hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const t of readBinaryStl(p.file)) for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) {
      const n = t.readFloatLE(12 + v * 12 + c * 4);
      lo[c] = Math.min(lo[c], n); hi[c] = Math.max(hi[c], n);
    }
    const [w, d] = [hi[0] - lo[0], hi[1] - lo[1]];
    const at: [number, number][] = [];
    for (let i = 0; i < p.count; i++) {
      if (x > 0 && x + w > BED) { x = 0; y += row + GAP; row = 0; }
      at.push([x, y]);
      x += w + GAP; row = Math.max(row, d);
    }
    return { ...p, lo, hi, at };
  });
  const rendered = laid.length && laid.every((p) => /\.(scad|py)$/.test(getJob(p.job).model) && !getJob(p.job).parts.length);
  if (!rendered) return laid;
  // as slicer.ts places them: each copy centred on its spot of a block sized for the largest
  const size = (p: PlatePart, c: number) => p.hi[c] - p.lo[c];
  const spots = block(Math.max(...laid.map((p) => size(p, 0))), Math.max(...laid.map((p) => size(p, 1))), laid.reduce((n, p) => n + p.count, 0));
  let k = 0;
  return laid.map((p) => ({ ...p, at: p.at.map((): [number, number] => {
    const [cx, cy] = spots[k++];
    return [cx - size(p, 0) / 2, cy - size(p, 1) / 2];
  }) }));
}

async function plateMesh(modelId: string, name: string, plate: { job: string; count: number }[], print: boolean): Promise<string> {
  const parts = await plateLayout(modelId, plate, print);
  const dest = path.join(CACHE, `${modelId}.${name}${print ? ".print" : ""}.stl`);
  const stamp = dest + ".key";
  const key = JSON.stringify(parts.map((p) => [p.job, p.count, fs.statSync(p.file).mtimeMs, p.at]));
  if (fs.existsSync(dest) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === key) return dest;
  const tris: Buffer[] = [];
  for (const p of parts) {
    const own = readBinaryStl(p.file);
    for (const [x, y] of p.at) {
      const shift = [x - p.lo[0], y - p.lo[1], -p.lo[2]];
      for (const t of own) {
        const copy = Buffer.from(t);
        for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) {
          const o = 12 + v * 12 + c * 4;
          copy.writeFloatLE(copy.readFloatLE(o) + shift[c], o);
        }
        tris.push(copy);
      }
    }
  }
  const head = Buffer.alloc(84);
  head.writeUInt32LE(tris.length, 80);
  fs.writeFileSync(dest, Buffer.concat([head, ...tris]));
  fs.writeFileSync(stamp, key);
  return dest;
}

/**
 * Path to an STL of the model with its job's overrides (`job`, or the model's first). OpenSCAD
 * models render upright (as used) for viewing, or laid out as sliced with `print: true`.
 */
export function meshFor(modelId: string, opts: { print?: boolean; job?: string } = {}): Promise<string> {
  const model = getModel(modelId);
  const jobName = opts.job && model.jobs.some((j) => j.name === opts.job) ? opts.job : model.jobs[0]?.name;
  const job = jobName ? getJob(jobName) : null;
  if (job?.plate) return plateMesh(modelId, job.name, job.plate, Boolean(opts.print));
  const file = job?.model ?? model.file; // a model's jobs can each have their own file (a 3MF per print profile)
  if (!file) throw Object.assign(new Error(`${modelId} has no mesh`), { statusCode: 404 });
  const src = path.join(DATA, file);
  if (src.endsWith(".stl")) return Promise.resolve(src);

  const params = job?.scad ?? {};
  const print = Boolean(opts.print) && (src.endsWith(".scad") || src.endsWith(".py"));
  const object = src.endsWith(".3mf") ? job?.object : undefined;
  // each part of a multi-part model caches on its own (one 3MF object each, or one .scad with
  // different [scad] values each), so switching parts doesn't re-render and two renders don't share a name
  const base = job && (object || model.jobs.length > 1) ? `${modelId}.${job.name}` : modelId;
  const name = print ? `${base}.print` : base;
  const dest = path.join(CACHE, `${name}.stl`);
  const stamp = path.join(CACHE, `${name}.stl.key`);
  const parts = src.endsWith(".scad") ? job?.parts ?? [] : [];
  // layout: 2 = 3MFs placed as their build lays them out (earlier caches stacked every object at its origin)
  const fill = src.endsWith(".3mf") ? job?.fillBase : undefined;
  // the file is in the key: jobs pointing at different sources in one model folder share a modelTime and a cache name
  const key = JSON.stringify({ file, mtime: modelTime(file), params, parts, ...(src.endsWith(".3mf") ? { layout: 2, object, fill } : {}) });
  if (fs.existsSync(dest) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === key)
    return Promise.resolve(dest);

  if (!inflight.has(name)) {
    const work = (async () => {
      const tmp = dest + ".tmp.stl";
      if (src.endsWith(".py")) { // a nurb part: its function, with the job's [params]
        const sets = [...(print ? [] : ["upright=True"]), ...Object.entries(params).map(([k, v]) => `${k}=${v}`)];
        await run(NURB_PYTHON, [path.join(APP_ROOT, "scripts/nurb_part.py"), src, tmp, ...sets], { cwd: DATA, maxBuffer: 1 << 24, timeout: 300_000 });
      } else if (src.endsWith(".scad")) {
        const defs = [...(print ? [] : ["-D", "upright=true"]), ...Object.entries(params).flatMap(([k, v]) => ["-D", `${k}=${v}`])];
        if (parts.length) { // each colour on its own, then joined with part numbers
          const files = await Promise.all(parts.map(async (p) => {
            const f = `${dest}.${p.name}.tmp.stl`;
            await run(OPENSCAD, [...defs, "-D", `part="${p.name}"`, "--export-format", "binstl", "-o", f, src], { maxBuffer: 1 << 24 });
            return f;
          }));
          joinParts(files, tmp);
          for (const f of files) fs.rmSync(f, { force: true });
        } else {
          await run(OPENSCAD, [...defs, "-o", tmp, src], { maxBuffer: 1 << 24 });
        }
      } else {
        threemfToStl(src, tmp, object, fill);
      }
      fs.renameSync(tmp, dest);
      fs.writeFileSync(stamp, key);
      return dest;
    })().finally(() => inflight.delete(name));
    inflight.set(name, work);
  }
  return inflight.get(name)!;
}
