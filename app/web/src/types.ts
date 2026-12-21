// Mirrors of the server's API shapes (app/server/src). Keep in sync by hand.

/** What a spool is made of, as far as slicing cares (the printer's setting for the slot). */
export type Material = "pla" | "wood" | "silk" | "stone" | "petg";
/** In the Material picker's order. */
export const MATERIAL_NAMES: Record<Material, string> = { pla: "PLA", petg: "PETG", silk: "Silk", wood: "Wood", stone: "Stone" };
export const MATERIAL_NOTES: Record<Exclude<Material, "pla">, string> = {
  petg: "PETG: 250 °C, a 70 °C bed, less fan, flow capped at 12 mm³/s.",
  silk: "Silk: flow capped at 10 mm³/s, so walls print slower and keep their sheen.",
  wood: "Wood fill: 210 °C, slower walls and longer retraction, so it strings less.",
  stone: "Stone fill: a 60 °C bed and 225 °C for the first layer so it grips, flow capped at 12 mm³/s. Use a 0.6 mm nozzle.",
};
/** A spool the printer reports: a CFS slot (T1A..T4D), or "EXT", the holder outside it (remain unknown). */
export interface Slot { slot: string; tool: number; color: string; remain: number | null; material: Material }
export const slotName = (slot: string) => (slot === "EXT" ? "outside spool" : slot);

export interface PrinterStatus {
  online: boolean;
  state: string;
  filename: string;
  progress: number;
  printSeconds: number;
  etaSeconds: number | null;
  layer: { current: number | null; total: number | null };
  nozzle: { temp: number; target: number };
  bed: { temp: number; target: number };
  slots: Slot[];
  message: string;
}

/** A printer set up in Settings, with its live status. */
export interface Printer { id: string; name: string; host: string; hostname: string | null; camera: string; nozzle: string; status: PrinterStatus }
export interface PrinterConfig { id: string; name: string; host: string; hostname?: string; mac?: string }

export interface Cost { filament: number; power: number; total: number }
export interface Stats { time: string; seconds: number; grams: number; cost: Cost; slicedAt: number }

export interface ModelJob {
  name: string;
  label: string | null; // a part of a multi-part model, as its picker shows it ("Plant 3")
  file: string;
  color: string | null;
  hex: string | null;
  parts: { name: string; color: string; hex: string }[]; // more than one: a multi-colour print
  copies: number;
  stats: Stats | null;
  stale: boolean;
  slicing: boolean;
  plates: { perPlate: number; stats: Stats | null; stale: boolean }[]; // slices with several on one plate
  materials: Record<Exclude<Material, "pla">, { stats: Stats | null; stale: boolean }>; // sliced for each material but PLA
  plate: { job: string; count: number }[] | null; // a plate of the model's parts: what's on it
  oneColor: Record<Material, { stats: Stats | null; stale: boolean }> | null; // a multi-colour job sliced for one spool
}

export interface Model { id: string; file: string | null; kind: string | null; meshKey: string; source: string; jobs: ModelJob[]; folder: string | null }

/** A library folder: only a view, models stay in models/<id>. */
export interface Folder { id: string; name: string; parent: string | null }

export interface ScadParam { name: string; default: string; value: string; comment: string }

export interface QueueEntry {
  id: string; printer: string; job: string; color: string; hex: string; hexes?: string[]; slot: string; material?: Material; perPlate?: number; filename: string; copy: number; of: number;
}
export interface QueueState { active: Record<string, QueueEntry>; entries: QueueEntry[] }

export interface SliceEvent { job: string; state: "running" | "done" | "failed"; line: string }

export const IDLE_STATES = new Set(["standby", "complete", "cancelled", "error"]);

export interface Finding {
  rule: string;
  severity: "fail" | "warn" | "info";
  message: string;
  detail: string;
  at: [number, number, number];
}
export interface CheckReport { findings: Finding[]; size: [number, number, number]; triangles: number; supports: boolean }

export type AgentEntry =
  | { role: "user"; text: string; uploads: string[] }
  | { role: "assistant"; text: string }
  | { role: "tool"; label: string; ok: boolean | null; id: string }
  | { role: "note"; text: string; error?: boolean };

export interface AgentSession {
  id: string;
  kind: "edit" | "new";
  modelId: string | null;
  job: string | null;
  claudeSessionId: string | null;
  transcript: AgentEntry[];
  running: boolean;
  folder?: string | null; // where a new model goes once it's named
  queue?: { id: string; text: string; uploads: string[] }[]; // follow-ups waiting for this turn to end
  turns: number;
  cost: number;
  createdAt: number;
}

export interface RepoChange { path: string; status: "added" | "modified" | "deleted" | "renamed" | "conflict" }
export interface Repo {
  id: "library";
  name: string;
  path: string;
  branch: string | null;
  remote: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  lastCommit: { hash: string; subject: string; at: number } | null;
  changes: RepoChange[];
  suggestion: string;
}

export type ToolName = "orca" | "openscad" | "claude" | "git" | "nurb";
export type SettingSource = "env" | "settings" | "found" | "default" | "missing";
export interface ToolStatus {
  name: ToolName; label: string; purpose: string; required: boolean;
  path: string; source: SettingSource; ok: boolean; problem: string | null; install: string;
}
export interface Rates { filament_per_kg: number; printer_watts: number; power_per_kwh: number }
export interface Caps { slice: boolean; openscad: boolean; claude: boolean; git: boolean; nurb: boolean }
export interface SettingsView {
  needsSetup: boolean;
  printers: { list: PrinterConfig[]; source: SettingSource };
  tools: ToolStatus[];
  rates: Rates;
  library: { path: string; source: "env" | "chosen" | "checkout" | "default"; fresh: boolean; next: string | null; default: string };
  desktop: { restart: boolean; pickFolder: boolean };
  caps: Caps;
}

/** The desktop app's updater; null in a browser or run from a checkout. */
export interface UpdateStatus {
  version: string;
  state: "idle" | "checking" | "current" | "downloading" | "ready" | "error";
  available: string | null;
  percent: number | null;
  error: string | null;
  checkedAt: number | null;
}
