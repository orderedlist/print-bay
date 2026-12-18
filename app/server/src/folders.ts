// Folders that organize the library. They're only a view: models stay in models/<id>, and
// folders.json (committed with the library) says which folder each model is in. A model in no
// folder sits at the top of the library.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA } from "./config.js";
import { publish } from "./events.js";

export interface Folder { id: string; name: string; parent: string | null }
export interface Folders { folders: Folder[]; models: Record<string, string> }

const FILE = path.join(DATA, "folders.json");
const fail = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });

export function readFolders(): Folders {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8")) as Partial<Folders>;
    const folders = Array.isArray(raw.folders) ? raw.folders.filter((f) => f && typeof f.id === "string" && typeof f.name === "string") : [];
    const ids = new Set(folders.map((f) => f.id));
    return {
      // a parent that's gone (a hand edit, a merge) puts the folder at the top
      folders: folders.map((f) => ({ id: f.id, name: f.name, parent: f.parent && ids.has(f.parent) ? f.parent : null })),
      models: Object.fromEntries(Object.entries(raw.models ?? {}).filter(([, f]) => ids.has(f))),
    };
  } catch {
    return { folders: [], models: {} };
  }
}

function write(next: Folders) {
  const sorted = { folders: next.folders, models: Object.fromEntries(Object.entries(next.models).sort(([a], [b]) => a.localeCompare(b))) };
  fs.writeFileSync(FILE, JSON.stringify(sorted, null, 2) + "\n");
  publish("models", null);
}

const cleanName = (name: unknown) => {
  const n = String(name ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!n) throw fail("Give the folder a name");
  return n;
};

function folderOf(all: Folders, id: string | null): Folder | null {
  if (id === null) return null;
  const f = all.folders.find((x) => x.id === id);
  if (!f) throw fail("No such folder", 404);
  return f;
}

/** A folder's name must differ from its siblings', ignoring case. */
function checkUnique(all: Folders, name: string, parent: string | null, except?: string) {
  if (all.folders.some((f) => f.parent === parent && f.id !== except && f.name.toLowerCase() === name.toLowerCase()))
    throw fail(`There's already a folder called ${name} there`, 409);
}

export function createFolder(name: unknown, parent: string | null = null): Folder {
  const all = readFolders();
  folderOf(all, parent);
  const n = cleanName(name);
  checkUnique(all, n, parent);
  const folder = { id: randomUUID().slice(0, 8), name: n, parent };
  write({ ...all, folders: [...all.folders, folder] });
  return folder;
}

/** Rename and/or move a folder. It can't go inside itself. */
export function updateFolder(id: string, change: { name?: unknown; parent?: string | null }): Folder {
  const all = readFolders();
  const folder = folderOf(all, id)!;
  const name = change.name === undefined ? folder.name : cleanName(change.name);
  const parent = change.parent === undefined ? folder.parent : change.parent;
  for (let p = folderOf(all, parent); p; p = folderOf(all, p.parent))
    if (p.id === id) throw fail("A folder can't go inside itself");
  checkUnique(all, name, parent, id);
  const next = { ...folder, name, parent };
  write({ ...all, folders: all.folders.map((f) => (f.id === id ? next : f)) });
  return next;
}

/** Delete a folder: what's in it (models and folders) moves up to where it was. */
export function deleteFolder(id: string): void {
  const all = readFolders();
  const folder = folderOf(all, id)!;
  const up = folder.parent;
  write({
    folders: all.folders.filter((f) => f.id !== id).map((f) => (f.parent === id ? { ...f, parent: up } : f)),
    models: Object.fromEntries(Object.entries(all.models).flatMap(([m, f]) => (f !== id ? [[m, f]] : up ? [[m, up]] : []))),
  });
}

/** Put a model in a folder, or at the top with null. */
export function moveModel(modelId: string, folder: string | null): void {
  if (!fs.existsSync(path.join(DATA, "models", modelId))) throw fail(`No model named ${modelId}`, 404);
  const all = readFolders();
  folderOf(all, folder);
  const models = { ...all.models };
  if (folder) models[modelId] = folder;
  else delete models[modelId];
  write({ ...all, models });
}

/** A renamed model keeps its folder; a deleted one leaves it. */
export function modelRenamed(from: string, to: string | null): void {
  const all = readFolders();
  const folder = all.models[from];
  if (!folder) return;
  const models = { ...all.models };
  delete models[from];
  if (to) models[to] = folder;
  write({ ...all, models });
}
