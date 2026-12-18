import { useState } from "react";
import { api } from "../api";
import { flatten, pathOf } from "../folders";
import type { Folder } from "../types";

const NEW = "\u0000new";

interface Props {
  folders: Folder[];
  value: string | null;
  /** A folder picked, or just made (null: the top of the library). */
  onChange: (folder: string | null) => void | Promise<void>;
  toast: (msg: string, error?: boolean) => void;
  id?: string;
  disabled?: boolean;
}

/** Which folder a model is in: any folder, or a new one made inside the one picked. */
export function FolderPicker({ folders, value, onChange, toast, id, disabled }: Props) {
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (!naming?.trim()) return;
    setBusy(true);
    try {
      const f = await api<Folder>("/api/folders", { method: "POST", json: { name: naming, parent: value } });
      setNaming(null);
      await onChange(f.id);
    } catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  };

  if (naming !== null) {
    return (
      <form className="rename" onSubmit={(e) => { e.preventDefault(); create(); }}>
        <label className="sr-only" htmlFor={id}>New folder name</label>
        <input id={id} autoFocus value={naming} disabled={busy} placeholder={value ? `New folder in ${pathOf(folders, value)}` : "New folder"}
          onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setNaming(null); }} />
        <button type="submit" className="cta cta-sm go" disabled={busy || !naming.trim()}>{busy ? "Adding…" : "Add"}</button>
        <button type="button" className="cta cta-sm" disabled={busy} onClick={() => setNaming(null)}>Cancel</button>
      </form>
    );
  }
  return (
    <select id={id} className="field" value={value ?? ""} disabled={disabled}
      onChange={(e) => (e.target.value === NEW ? setNaming("") : onChange(e.target.value || null))}>
      <option value="">Library (no folder)</option>
      {flatten(folders).map(({ folder }) => <option key={folder.id} value={folder.id}>{pathOf(folders, folder.id)}</option>)}
      <option value={NEW}>{value ? `New folder in ${folders.find((f) => f.id === value)?.name ?? "it"}…` : "New folder…"}</option>
    </select>
  );
}
