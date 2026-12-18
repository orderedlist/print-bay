// Library folders as a tree, for the Models panel and the folder pickers.
import type { Folder } from "./types";

/** A folder's children, by name. */
export function childrenOf(folders: Folder[], parent: string | null): Folder[] {
  return folders.filter((f) => f.parent === parent).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/** Every folder in tree order, with its depth: for a picker. */
export function flatten(folders: Folder[], parent: string | null = null, depth = 0): { folder: Folder; depth: number }[] {
  return childrenOf(folders, parent).flatMap((folder) => [{ folder, depth }, ...flatten(folders, folder.id, depth + 1)]);
}

/** "Kitchen / Hooks": a folder's names from the top. */
export function pathOf(folders: Folder[], id: string | null): string {
  const names: string[] = [];
  for (let f = folders.find((x) => x.id === id); f && names.length < 50; f = folders.find((x) => x.id === f!.parent)) names.unshift(f.name);
  return names.join(" / ");
}

/** Whether `id` is `ancestor` or inside it: a folder can't be dropped into either. */
export function isWithin(folders: Folder[], id: string | null, ancestor: string): boolean {
  for (let f = folders.find((x) => x.id === id), n = 0; f && n < 50; f = folders.find((x) => x.id === f!.parent), n++) if (f.id === ancestor) return true;
  return false;
}

/** How many models are in a folder, its subfolders included. */
export function countIn(folders: Folder[], placed: (string | null)[], id: string): number {
  return placed.filter((p) => p !== null && isWithin(folders, p, id)).length;
}
