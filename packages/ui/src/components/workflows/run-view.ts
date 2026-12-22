import type { ValueKind, Workflow, WorkflowItem, WorkflowItemState, WorkflowRun, WorkflowValue } from "@homestudio/contract/api";
import type { Counts } from "./graph";

/** How long something took, in plain words: `0.4 s`, `12 s`, `2 min 5 s`, `1 h 3 min`. */
export function durationWords(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${Math.round(s * 10) / 10} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const whole = Math.round(s);
  if (whole < 3600) return `${Math.floor(whole / 60)} min${whole % 60 ? ` ${whole % 60} s` : ""}`;
  const m = Math.floor((whole % 3600) / 60);
  return `${Math.floor(whole / 3600)} h${m ? ` ${m} min` : ""}`;
}

/** How long from `start` to `end` (to `now` while it goes), or null when it never started. */
export function tookWords(start: string | undefined, end: string | undefined, now = Date.now()): string | null {
  if (!start) return null;
  const to = end ? Date.parse(end) : now;
  const from = Date.parse(start);
  return Number.isNaN(from) || Number.isNaN(to) ? null : durationWords(to - from);
}

/** A step's state as the graph lights it: the one needing a look wins (failed, waiting, running, queued, not started, done); skipped only when all are. */
export type StepState = "failed" | "waiting" | "running" | "queued" | "planned" | "done" | "skipped";
const LIT: [WorkflowItemState, StepState][] = [
  ["failed", "failed"],
  ["parked", "waiting"],
  ["running", "running"],
  ["queued", "queued"],
  ["planned", "planned"],
  ["done", "done"],
  ["cached", "done"],
  ["skipped", "skipped"],
];
export function stepState(counts: Counts | undefined): StepState | null {
  return LIT.find(([s]) => counts?.[s])?.[1] ?? null;
}

/** A step's state in plain words. */
export const STEP_WORD: Record<StepState, string> = { failed: "failed", waiting: "waiting on you", running: "running", queued: "queued", planned: "not started", done: "done", skipped: "skipped" };

/** Each step's items by state, by the step's own id as the run keeps it: a held workflow's steps are flattened in (`finish/look`) and lit one by one. */
export function countsByNode(items: readonly Pick<WorkflowItem, "node" | "state">[]): Record<string, Counts> {
  const by: Record<string, Counts> = {};
  for (const { node, state } of items) (by[node] ??= {})[state] = (by[node]?.[state] ?? 0) + 1;
  return by;
}

/** A run's steps as a workflow the graph draws: its steps as run, its inputs' kinds read off what it was started on. */
export function runAsWorkflow(run: Pick<WorkflowRun, "workflow" | "nodes" | "input">, name: string): Workflow {
  const inputs = Object.fromEntries(Object.entries(run.input).flatMap(([k, v]) => {
    const kind = (Array.isArray(v) ? v[0] : v)?.kind;
    return kind ? [[k, kind]] : [];
  }));
  return { id: run.workflow, name, nodes: run.nodes, inputs };
}

/** The last part of a path: a recording's file. */
const base = (id: string) => id.slice(id.lastIndexOf("/") + 1);

/** A value as a person reads it: its title or name when it has one, else its id (a path's file). */
export function valueLabel(v: WorkflowValue): string {
  const named = v.data?.title ?? v.data?.name;
  return typeof named === "string" && named ? named : base(v.id);
}

const KIND_WORD: Record<ValueKind, [string, string]> = {
  recording: ["recording", "recordings"],
  tracks: ["set of tracks", "sets of tracks"],
  bit: ["unit", "units"],
  offsets: ["sync", "syncs"],
  composition: ["composition", "compositions"],
  words: ["set of words", "sets of words"],
  cut: ["cut", "cuts"],
  approved: ["approved composition", "approved compositions"],
  render: ["video", "videos"],
  stills: ["set of stills", "sets of stills"],
  shots: ["set of shots", "sets of shots"],
  text: ["text", "texts"],
  brand: ["brand", "brands"],
};
/** A kind of value in words, `n` of them: `1 unit`, `4 units`. */
export const kindWords = (kind: ValueKind, n: number): string => `${n} ${KIND_WORD[kind][n === 1 ? 0 : 1]}`;

/** An item's key in words: `run` is the run's own, a lineage (`recording:sets/a.mp4/bit:bits-3`) its ids, the outermost last. */
export function keyWords(key: string): string {
  if (key === "run") return "The whole run";
  return key
    .split(/\/(?=[a-z-]+:)/)
    .map((part) => base(part.slice(part.indexOf(":") + 1)))
    .reverse()
    .join(" of ");
}

/** An item's name: the title of what it is about (a unit's, a cut's), else its key in words. */
export function itemName(item: Pick<WorkflowItem, "key" | "inputs" | "outputs">): string {
  if (item.key !== "run")
    for (const values of [item.inputs, item.outputs])
      for (const v of Object.values(values ?? {}).flatMap((x) => (Array.isArray(x) ? [] : [x]))) {
        const named = v.data?.title ?? v.data?.name;
        if (typeof named === "string" && named) return named;
      }
  return keyWords(item.key);
}

/** What an item made, in a line: `a.mp4 · 14 units · no dropped` (a port's one value by its label, a list by its count, an empty one by its port). */
export function madeWords(item: Pick<WorkflowItem, "outputs">): string {
  return Object.entries(item.outputs ?? {})
    .map(([port, v]) => (Array.isArray(v) ? (v[0] ? kindWords(v[0].kind, v.length) : `no ${port}`) : valueLabel(v)))
    .join(" · ");
}

/** A recording's file as the engine serves it: any composition's files route reads `refs/library/…` from the library. */
export const recordingUrl = (composition: string, recording: string): string =>
  `/api/compositions/${encodeURIComponent(composition)}/files/refs/library/${recording.split("/").map(encodeURIComponent).join("/")}`;

/** A range of a file as a media fragment: the browser plays from `from` and pauses at `to`. */
export const rangeUrl = (url: string, from: number, to: number): string => `${url}#t=${Math.max(0, from).toFixed(2)},${to.toFixed(2)}`;

/** A number of seconds as `m:ss.s`. */
export function at(seconds: number): string {
  const t = Math.max(0, Math.round(seconds * 10) / 10);
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** The words whose middle falls in `from`–`to`, joined as they were said. */
export function wordsIn(words: readonly { text: string; start: number; end: number }[], from: number, to: number): string {
  return words
    .filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to)
    .map((w) => w.text.trim())
    .join(" ");
}

/** An item's state in plain words: one waiting on a review waits on you. */
export function itemWord(item: Pick<WorkflowItem, "state" | "parked">): string {
  if (item.state === "parked") return item.parked === "review" ? "waiting on you" : item.parked === "capped" ? "held at the Claude limit" : "waiting on a producer";
  return item.state === "cached" ? "done (kept from before)" : item.state === "planned" ? "not started" : item.state;
}
