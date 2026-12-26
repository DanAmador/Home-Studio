import type { CompositionSummary, FolderBrought, LibraryFolder, ProducerSummary, Recording, ValueKind, WorkflowValues } from "@homestudio/contract/api";

/** The library's words for the page (HomeStudio#112): devlogs, the folder a drop goes into, what can be dropped, how a recording is shown. */

/**
 * The id the studio is given for a composition of recordings alone, which names no producer. No address says it any more
 * (homestudio/one-studio-every-maker 593); old `#/devlogs/:compositions` links still read it and land where they did.
 */
export const DEVLOGS = "devlogs";

/**
 * The old address of a composition of recordings alone, or of the list of them. It still opens: the studio then puts the
 * composition's project and name in the address (route.ts `compositionHref`). The screens that build it move to `compositionHref` with 593's follow-up.
 */
export function devlogsHref(name?: string | null): string {
  return `#/${DEVLOGS}/:compositions${name ? `/${encodeURIComponent(name)}` : ""}`;
}

/** A devlog is a composition of recordings alone: it names no producer. */
export function devlogsOf<C extends Pick<CompositionSummary, "producers">>(list: C[]): C[] {
  return list.filter((c) => c.producers.length === 0);
}

export const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The folder a dropped file goes into: the one picked, else one named after the composition. */
export function folderFor(composition: string, picked: string | null): string {
  return slug(picked ?? "") || slug(composition);
}

const EXTENSIONS = /\.(mp4|mov|m4v|webm|mkv|wav|mp3|m4a|aac|ogg|flac|aiff?|png|jpe?g|webp|gif)$/i;

/** Whether a file's name is one the library takes: footage, sound, a picture. */
export const isRecordingFile = (name: string): boolean => EXTENSIONS.test(name);

/** Bytes in the largest unit that keeps them short. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} ${units[i]}`;
}

/** Whether a drag carries files from the computer, not something of the page. */
export const hasFiles = (e: { dataTransfer: DataTransfer | null }) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** What adding a folder from disk did, in a line: how many went in, how many were copies of another, how many were left out. */
export function broughtWords(done: Pick<FolderBrought, "folder" | "added" | "duplicates" | "refused">): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const parts = [`${n(done.added.length, "recording", "recordings")} added to ${done.folder}`];
  if (done.duplicates.length > 0) parts.push(`${n(done.duplicates.length, "file", "files")} skipped as ${done.duplicates.length === 1 ? "a copy" : "copies"}`);
  if (done.refused.length > 0) parts.push(`${done.refused.length} refused`);
  return `${parts.join(", ")}.`;
}

/** Where its thumbnail is served, kept by when it came; null for sound. */
export const thumbnailOf = (r: Recording): string | null => (r.thumbnail ? `${r.thumbnail}?v=${encodeURIComponent(r.addedAt)}` : null);

/** The folders with only the recordings whose folder or file name holds `q`; a folder left empty goes. */
export function searchFolders(folders: LibraryFolder[], q: string): LibraryFolder[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return folders;
  return folders.map((f) => ({ ...f, recordings: f.recordings.filter((r) => r.path.toLowerCase().includes(needle)) })).filter((f) => f.recordings.length > 0);
}

/** The library cut to a project's footage: its folders whole, its picked recordings, and the recordings in `played` (what its compositions play), the played and picked first. */
export function projectScope(folders: LibraryFolder[], project: { folders: { name: string }[]; picks: { kind: string; recording?: string }[] }, played: ReadonlySet<string>): LibraryFolder[] {
  const picked = new Set(project.picks.flatMap((k) => (k.kind === "recording" && k.recording ? [k.recording] : [])));
  const own = new Set(project.folders.map((f) => f.name));
  const rank = (r: { path: string }) => (played.has(r.path) ? 0 : picked.has(r.path) ? 1 : 2);
  return folders
    .map((f) => ({ ...f, recordings: f.recordings.filter((r) => own.has(f.name) || picked.has(r.path) || played.has(r.path)).sort((a, b) => rank(a) - rank(b)) }))
    .filter((f) => f.recordings.length > 0)
    .sort((a, b) => Math.min(...a.recordings.map(rank)) - Math.min(...b.recordings.map(rank)));
}

/** The producer the studio is given for a devlog, which has none: no recipes, no shots, no film. */
export const DEVLOGS_PRODUCER: ProducerSummary = {
  id: DEVLOGS,
  name: "Recordings",
  path: "",
  adapter: "none",
  worker: "worker",
  shotsDir: "",
  shotsDirExists: false,
  module: null,
  theme: null,
  record: false,
};

/**
 * What tells a folder's recordings apart: each file's name without the start they all share, cut where a word ends
 * (`en-20250316-191121-night-owls-kira-002.mp4` → `kira-002.mp4` beside its siblings), so a narrow row shows the
 * part that differs and not the same date three times. A folder of one keeps its whole name.
 */
export function distinctNames(files: readonly string[]): Map<string, string> {
  const shown = new Map(files.map((f) => [f, f]));
  if (files.length < 2) return shown;
  let shared = files[0]!;
  for (const f of files) while (!f.startsWith(shared)) shared = shared.slice(0, -1);
  const cut = Math.max(shared.lastIndexOf("-"), shared.lastIndexOf("_"), shared.lastIndexOf(" "), shared.lastIndexOf(".")) + 1;
  if (cut < 4) return shown;
  for (const f of files) if (f.length > cut) shown.set(f, f.slice(cut));
  return shown;
}

/** A recording's length as a clock: `16:54`, `1:02:03`. */
export function lengthWords(seconds: number): string {
  const t = Math.max(0, Math.round(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The steps of a recording's prep that would run again: what was read or asked changed since they ran. */
export const staleSteps = (r: Pick<Recording, "prep">): string[] => r.prep?.steps.filter((s) => s.state === "stale").map((s) => s.id) ?? [];

/** A recording's prep in a few words, and whether it wants the owner. */
export function prepWords(r: Pick<Recording, "missing" | "prep" | "transcript">): { text: string; tone: "ok" | "warn" | "run" | "dim" } {
  if (r.missing) return { text: "original is gone", tone: "warn" };
  const steps = r.prep?.steps ?? [];
  if (steps.length === 0) return { text: r.transcript.state === "done" ? "words only" : "Getting ready", tone: "dim" };
  if (steps.some((s) => s.state === "queued" || s.state === "running")) return { text: "Getting ready", tone: "run" };
  if (steps.some((s) => s.state === "failed")) return { text: "a step failed", tone: "warn" };
  if (staleSteps(r).length > 0) return { text: "Needs a refresh", tone: "warn" };
  return { text: "Ready", tone: "ok" };
}

/** The step that cut its bits (a `sections` one that ran), when it has one. */
export const bitsStep = (r: Pick<Recording, "prep">) => r.prep?.steps.find((s) => s.capability === "sections" && (s.state === "done" || s.state === "stale"));

/** The name a recording's bits are cut into: `bits-` and the name its row shows, made free of the names `taken`. */
export function bitsName(file: string, taken: ReadonlySet<string>): string {
  const base = `bits-${slug(file.replace(EXTENSIONS, ""))}`.slice(0, 60).replace(/-+$/, "");
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}

/** The built-in a recording with no recipe of its own here is cut by: whole units picked by how densely topics are talked through. */
export const CUT_WORKFLOW = "recording-to-cuts";

// ponytail: one line per prep recipe whose recordings need their own cutter (358): a stand-up set's units are jokes, which Recording → cuts' topics score finds none of. The comedy word lives only here.
const CUT_WORKFLOW_FOR_RECIPE: ReadonlyMap<string, string> = new Map([["standup-set", "comedian-set"]]);

/** The workflow "Cut into parts" runs on a recording, by the recipe its prep follows (unsaid, or any other: Recording → cuts). */
export const cutWorkflowFor = (recipe: string | null | undefined): string => (recipe ? CUT_WORKFLOW_FOR_RECIPE.get(recipe) : undefined) ?? CUT_WORKFLOW;

/** The workflow's recording inputs bound to a recording: what a Run dialog opens with and a direct start sends. */
export const recordingInputs = (inputs: Record<string, ValueKind> | undefined, path: string): WorkflowValues =>
  Object.fromEntries(Object.entries(inputs ?? {}).filter(([, kind]) => kind === "recording").map(([name]) => [name, { kind: "recording", id: path }]));

/** Whether the workflow asks for more than recordings at Run (a cast, a stacked composition), so "Cut into parts" opens its Run dialog instead of starting it. */
export const asksMoreThanRecording = (inputs: Record<string, ValueKind> | undefined): boolean => Object.values(inputs ?? {}).some((kind) => kind !== "recording");

/** Whether a workflow's open input is one recording (493): it has a recording input and no `clips` list (a gig's many clips) and no cut. Those are what a recording's Run list offers. */
export const takesOneRecording = (w: { inputs?: Record<string, ValueKind> }): boolean => {
  const inputs = Object.entries(w.inputs ?? {});
  return inputs.some(([, kind]) => kind === "recording") && !inputs.some(([name, kind]) => name === "clips" || kind === "cut");
};
