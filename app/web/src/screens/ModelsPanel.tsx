import { forwardRef, useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { api, kindLabel, title } from "../api";
import { childrenOf, countIn, isWithin, pathOf } from "../folders";
import { Thumb } from "../components/Thumb";
import { ICONS } from "../components/Toolbar";
import type { Folder, Model } from "../types";

interface Props {
  models: Model[];
  folders: Folder[];
  selected: string | null;
  open: (id: string) => void;
  create: (() => void) | null; // null: Claude Code isn't set up
  toast: (msg: string, error?: boolean) => void;
}

type Dragged = { kind: "model" | "folder"; id: string };
const ROOT = "\u0000root"; // the top of the library, as a drop target
const CLOSED_KEY = "printbay.closedFolders";
const INDENT = 16;

function storedClosed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]")); } catch { return new Set(); }
}

const FolderIcon = ({ open }: { open: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    {open ? <path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h13.4a1.5 1.5 0 0 0 1.4-1l2.2-6.5a1 1 0 0 0-1-1.3H7.6a1.5 1.5 0 0 0-1.4 1L3.5 19M3 7.5V6a1.5 1.5 0 0 1 1.5-1.5h4l2 2.5h7A1.5 1.5 0 0 1 19 8.5v2.2" />
      : <path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h4l2 2.5h9A1.5 1.5 0 0 1 21 8.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" />}
  </svg>
);
const Chev = ({ open }: { open: boolean }) => (
  <svg className="folder-chev" style={{ transform: open ? undefined : "rotate(-90deg)" }} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
);

/** The library: create with Claude, search, and every model in its folders. Drag models and folders into folders. */
export const ModelsPanel = forwardRef<HTMLInputElement, Props>(function ModelsPanel({ models, folders, selected, open, create, toast }, search) {
  const [query, setQuery] = useState("");
  const [libOpen, setLibOpen] = useState(true);
  const [closed, setClosed] = useState<Set<string>>(storedClosed);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<string | null>(null); // folder id or ROOT
  const [naming, setNaming] = useState<{ parent: string | null } | null>(null); // a new folder being named
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const hoverOpen = useRef<{ id: string; timer: number } | null>(null);
  const saving = useRef(false); // Enter saves, then the input's blur would save again

  const q = query.trim().toLowerCase();
  const known = new Set(folders.map((f) => f.id));
  const folderOf = (m: Model) => (m.folder && known.has(m.folder) ? m.folder : null);
  const shown = q ? models.filter((m) => `${title(m.id)} ${m.id} ${m.kind ?? ""} ${pathOf(folders, folderOf(m))}`.toLowerCase().includes(q)) : models;
  const placed = models.map(folderOf);

  const setOpen = (id: string, isOpen: boolean) => setClosed((c) => {
    const next = new Set(c);
    if (isOpen) next.delete(id); else next.add(id);
    try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])); } catch { /* private mode */ }
    return next;
  });

  // the model in view shows in the tree: its folders open
  const selectedFolder = models.find((m) => m.id === selected)?.folder ?? null;
  useEffect(() => {
    for (let f = folders.find((x) => x.id === selectedFolder), n = 0; f && n < 50; f = folders.find((x) => x.id === f!.parent), n++)
      if (closed.has(f.id)) setOpen(f.id, true);
  }, [selected, selectedFolder, folders.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  };

  const startNaming = (parent: string | null) => {
    setRenaming(null);
    setName("");
    setNaming({ parent });
    setLibOpen(true);
    if (parent) setOpen(parent, true);
  };
  const save = (work: () => Promise<unknown>) => {
    if (saving.current) return;
    saving.current = true;
    run(work).finally(() => { saving.current = false; });
  };
  const createFolder = () => {
    if (saving.current) return;
    if (!naming || !name.trim()) { setNaming(null); return; }
    const parent = naming.parent;
    save(async () => { await api("/api/folders", { method: "POST", json: { name, parent } }); setNaming(null); });
  };
  const renameFolder = (f: Folder) => {
    if (saving.current) return;
    if (!name.trim() || name.trim() === f.name) { setRenaming(null); return; }
    save(async () => { await api(`/api/folders/${f.id}`, { method: "PATCH", json: { name } }); setRenaming(null); });
  };
  const deleteFolder = (f: Folder) => run(async () => {
    await api(`/api/folders/${f.id}`, { method: "DELETE" });
    const n = countIn(folders, placed, f.id);
    toast(`Removed ${f.name}${n ? `: its ${n === 1 ? "model" : "models"} moved up` : ""}`);
  });

  // ---- drag and drop ----
  const canDrop = (target: string | null) => {
    if (!dragged) return false;
    if (dragged.kind === "model") return (models.find((m) => m.id === dragged.id)?.folder ?? null) !== target;
    const f = folders.find((x) => x.id === dragged.id);
    return !!f && f.parent !== target && !(target && isWithin(folders, target, f.id));
  };
  const dragStart = (e: DragEvent, d: Dragged) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", d.id);
    setDragged(d);
  };
  const dragEnd = () => {
    setDragged(null);
    setOver(null);
    if (hoverOpen.current) clearTimeout(hoverOpen.current.timer);
    hoverOpen.current = null;
  };
  const dropZone = (target: string | null) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragged) return;
      e.stopPropagation(); // the innermost folder is the target, even when it can't take this
      if (!canDrop(target)) { setOver(null); return; }
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOver(target ?? ROOT);
      // holding over a closed folder opens it, to drop deeper
      if (target && closed.has(target) && hoverOpen.current?.id !== target) {
        if (hoverOpen.current) clearTimeout(hoverOpen.current.timer);
        hoverOpen.current = { id: target, timer: window.setTimeout(() => setOpen(target, true), 650) };
      }
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setOver((o) => (o === (target ?? ROOT) ? null : o));
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const d = dragged;
      dragEnd();
      if (!d || !canDrop(target)) return;
      if (d.kind === "model") run(() => api(`/api/models/${encodeURIComponent(d.id)}/folder`, { method: "PUT", json: { folder: target } }));
      else run(() => api(`/api/folders/${d.id}`, { method: "PATCH", json: { parent: target } }));
      if (target) setOpen(target, true);
    },
  });

  // ---- rows ----
  const nameForm = (onDone: () => void, label: string, depth: number) => (
    <form className="row folder-row naming" style={{ paddingLeft: 8 + depth * INDENT }} onSubmit={(e) => { e.preventDefault(); onDone(); }}>
      <span className="folder-chev-space" /><FolderIcon open={false} />
      <label className="sr-only" htmlFor="folder-name">{label}</label>
      <input id="folder-name" autoFocus value={name} disabled={busy} placeholder="Folder name" onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()} onBlur={onDone}
        onKeyDown={(e) => { if (e.key === "Escape") { setNaming(null); setRenaming(null); } }} />
    </form>
  );

  const modelRow = (m: Model, depth: number, sub?: string) => {
    const job = m.jobs[0];
    const [dot, why] = !m.file ? ["var(--acc)", "being designed"]
      : !job ? ["var(--faint)", "no job file"]
      : job.slicing ? ["var(--acc)", "slicing"]
        : !job.stats ? ["var(--faint)", "not sliced"]
          : job.stale ? ["var(--warn)", "changed since slice"] : ["var(--ok)", "sliced"];
    return (
      <button key={m.id} className="row" aria-current={m.id === selected} onClick={() => open(m.id)}
        style={{ paddingLeft: 8 + depth * INDENT, opacity: dragged?.kind === "model" && dragged.id === m.id ? 0.45 : undefined }}
        draggable={!q} onDragStart={(e) => dragStart(e, { kind: "model", id: m.id })} onDragEnd={dragEnd}>
        <span className="thumb"><Thumb model={m} /></span>
        <span className="row-text">
          <span className="row-title">{title(m.id)}</span>
          <span className="row-sub">{sub ? `${sub} · ` : ""}{kindLabel(m.kind) ?? "NEW"} · {job?.stats ? job.stats.time.replace(/ \d+s$/, "") : why}</span>
        </span>
        <span className="dot" style={{ background: dot }} title={why} />
      </button>
    );
  };

  const tree = (parent: string | null, depth: number): ReactNode[] => [
    ...(naming && naming.parent === parent ? [<div key="naming">{nameForm(createFolder, "New folder name", depth)}</div>] : []),
    ...childrenOf(folders, parent).flatMap((f) => {
      const isOpen = !closed.has(f.id);
      const n = countIn(folders, placed, f.id);
      return [
        <div key={f.id} role="group" aria-label={f.name} {...dropZone(f.id)}>
          {renaming === f.id ? nameForm(() => renameFolder(f), `Rename ${f.name}`, depth) : (
            <div className={`row folder-row${over === f.id ? " drop" : ""}`} style={{ paddingLeft: 8 + depth * INDENT, opacity: dragged?.id === f.id ? 0.45 : undefined }}
              draggable onDragStart={(e) => dragStart(e, { kind: "folder", id: f.id })} onDragEnd={dragEnd}>
              <button className="folder-toggle" aria-expanded={isOpen} onClick={() => setOpen(f.id, !isOpen)}
                onDoubleClick={() => { setName(f.name); setRenaming(f.id); }}>
                <Chev open={isOpen} /><FolderIcon open={isOpen} />
                <span className="folder-name">{f.name}</span>
                <span className="folder-count">{n || ""}</span>
              </button>
              <span className="folder-acts">
                <button className="ibtn ibtn-xs" title="New folder inside" aria-label={`New folder in ${f.name}`} onClick={() => startNaming(f.id)}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                </button>
                <button className="ibtn ibtn-xs" title="Rename" aria-label={`Rename ${f.name}`} onClick={() => { setNaming(null); setName(f.name); setRenaming(f.id); }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
                </button>
                <button className="ibtn ibtn-xs" title="Remove folder (its models move up)" aria-label={`Remove ${f.name}`} onClick={() => deleteFolder(f)}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </button>
              </span>
            </div>
          )}
          {isOpen && (
            <div className="folder-body" style={{ "--guide": `${8 + depth * INDENT + 6}px` } as CSSProperties}>
              {tree(f.id, depth + 1)}
              {!n && !childrenOf(folders, f.id).length && !(naming?.parent === f.id) && (
                <div className="folder-empty" style={{ paddingLeft: 8 + (depth + 1) * INDENT + 19 }}>Empty: drag models here</div>
              )}
            </div>
          )}
        </div>,
      ];
    }),
    ...(() => {
      const loose = models.filter((m) => folderOf(m) === parent);
      // at the top, a line between the folders and the models in none
      const line = parent === null && loose.length && childrenOf(folders, null).length ? [<div key="line" className="folder-line" />] : [];
      return [...line, ...loose.map((m) => modelRow(m, depth))];
    })(),
  ];

  return (
    <>
      {create && (
        <div className="sec">
          <button className="cta go cta-md" onClick={create}>{ICONS.spark}Create with Claude</button>
        </div>
      )}
      <div className="sec" {...dropZone(null)} style={{ minHeight: "100%" }}>
        <label className="search" style={{ marginBottom: 14 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span className="sr-only">Search models</span>
          <input ref={search} type="search" value={query} placeholder="Search…" onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); if (e.key === "Enter" && shown[0]) open(shown[0].id); }} />
          {!query && <span className="kbd" aria-hidden="true">⌘F</span>}
        </label>
        <div className={`lib-head${over === ROOT ? " drop" : ""}`}>
          <button className="sech" aria-expanded={libOpen} onClick={() => setLibOpen(!libOpen)}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></svg>
            Library<span className="count">{shown.length}</span>
            <svg className="chev" style={{ marginLeft: 8 }} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          <button className="ibtn ibtn-xs" title="New folder" aria-label="New folder" disabled={busy} onClick={() => startNaming(null)}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h4l2 2.5h9A1.5 1.5 0 0 1 21 8.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" /><path d="M12 10.5v6M9 13.5h6" /></svg>
          </button>
        </div>
        {libOpen && (
          <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 10 }}>
            {q ? shown.map((m) => modelRow(m, 0, pathOf(folders, folderOf(m)) || undefined)) : tree(null, 0)}
            {shown.length === 0 && <div className="muted" style={{ padding: 8 }}>{q ? `Nothing matches “${query}”.` : "No models yet."}</div>}
            {dragged && !q && canDrop(null) && <div className={`drop-hint${over === ROOT ? " drop" : ""}`}>Drop here to take it out of its folder</div>}
          </div>
        )}
      </div>
    </>
  );
});
