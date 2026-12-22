import type { Line, Transcript } from "@homestudio/contract/api";
import type { EvalTrack } from "@homestudio/contract/tracks";

/**
 * A file's timed lines (ticket 565, 566): heard words, recorded actions and steps, sounds. Pure: nothing here reads a file.
 * Times are the file's own seconds. A filmed take's lines come from its data track's rows (`shots/<slot>/data.js`):
 * an action is a row with an `action`, a step is a run of rows sharing a `stepName`.
 */

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a data track holds: its rate and its rows, one per frame. */
export interface TakeData {
  fps: number;
  rows: unknown[];
}

/** A shot's `data.js` (`window.__homestudioData["<slot>"] = {…};`) or the `.hyper/shots/<shot>.js` of a brought-in project, as its data; null when it isn't one. */
export function parseDataJs(text: string): TakeData | null {
  try {
    const data = JSON.parse(text.slice(text.lastIndexOf("] = ") + 4).trim().replace(/;$/, "")) as { fps?: unknown; rows?: unknown; manifest?: { fps?: unknown } };
    const fps = typeof data.fps === "number" ? data.fps : typeof data.manifest?.fps === "number" ? data.manifest.fps : 30;
    return Array.isArray(data.rows) ? { fps, rows: data.rows } : null;
  } catch {
    return null;
  }
}

/** The plain sentence of an action row: its own label, else its verb and what it acted on ("click Annotation"). */
function sentence(row: Record<string, unknown>, verb: string, region: string | null): string {
  if (typeof row.action === "string" && row.action.trim()) return row.action.trim();
  return [verb.replace(/-/g, " "), region].filter(Boolean).join(" ").trim() || "Action";
}

/**
 * A take's action and step lines. An action ends at the row that says it settled (the adapter writes `beat` = the action's words,
 * the nth repeat of the same words as `<words>-<n>`), else where the next action begins, else at the last row. A step runs from
 * its first row to the next step's first row; a row with no `stepName` continues the step before it; with no `stepName` anywhere there are no steps.
 */
export function linesOfRows(file: string, data: TakeData): Line[] {
  const rows = data.rows.filter(isObj);
  if (rows.length === 0) return [];
  const timeOf = (r: Record<string, unknown>) => (typeof r.t === "number" ? r.t : typeof r.frame === "number" ? r.frame / (data.fps || 30) : 0);
  const last = r3(Math.max(...rows.map(timeOf)));
  const lines: Line[] = [];

  const acted = rows.filter((r) => typeof r.action === "string" || typeof r.action_key === "string");
  const repeats = new Map<string, number>();
  acted.forEach((row, i) => {
    const key = typeof row.action_key === "string" ? row.action_key : "";
    const [verb = "", ...rest] = key.split(":");
    const who = key ? rest.join(":") : undefined;
    const regions = isObj(row.regions) ? Object.keys(row.regions) : [];
    const region = regions[0] ?? null;
    const text = sentence(row, verb, region);
    const n = (repeats.get(text) ?? 0) + 1;
    repeats.set(text, n);
    const start = r3(timeOf(row));
    const settled = rows.find((r) => timeOf(r) > timeOf(row) && r.beat === (n === 1 ? text : `${text}-${n}`));
    const next = acted[i + 1];
    const end = settled ? timeOf(settled) : next ? timeOf(next) : last;
    lines.push({ id: `a${i}`, file, start, end: r3(Math.max(start, end)), kind: "action", text, ...(who ? { who } : {}), data: { ...(verb ? { do: verb } : {}), ...(region ? { region } : {}) } });
  });

  const marks: { name: string; at: number }[] = [];
  for (const r of rows) {
    if (typeof r.stepName !== "string" || r.stepName === "") continue;
    if (marks[marks.length - 1]?.name !== r.stepName) marks.push({ name: r.stepName, at: r3(timeOf(r)) });
  }
  marks.forEach((m, i) => lines.push({ id: `st${i}`, file, start: m.at, end: r3(Math.max(m.at, marks[i + 1]?.at ?? last)), kind: "step", text: m.name }));
  return lines.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** A take with no data rows: its manifest's actions (`{frame, do, who, words}`), no steps. */
export function linesOfManifest(file: string, manifest: { fps?: unknown; actions?: unknown }): Line[] {
  const fps = typeof manifest.fps === "number" ? manifest.fps : 30;
  const actions = (Array.isArray(manifest.actions) ? manifest.actions : []).filter(isObj).filter((a) => typeof a.words === "string").sort((a, b) => Number(a.frame ?? 0) - Number(b.frame ?? 0));
  return actions.map((a, i) => {
    const start = r3(Number(a.frame ?? 0) / fps);
    const next = actions[i + 1];
    return { id: `a${i}`, file, start, end: next ? r3(Number(next.frame ?? 0) / fps) : start, kind: "action" as const, text: a.words as string, ...(typeof a.who === "string" && a.who ? { who: a.who } : {}), data: { ...(typeof a.do === "string" ? { do: a.do } : {}), ...(typeof a.region === "string" ? { region: a.region } : {}) } };
  });
}

/** A transcript's words as lines; the ids stay the words' (`w<n>`), and a corrected word keeps what was heard. */
export function wordLines(file: string, transcript: Pick<Transcript, "words">): Line[] {
  return transcript.words.map((w) => ({ id: w.id, file, start: w.start, end: w.end, kind: "word" as const, text: w.text, ...(w.heard !== undefined ? { data: { heard: w.heard } } : {}) }));
}

/**
 * The sounds of an audio-events track as lines (`s<n>`): an events track's events, or each stretch of a curve's channel over `threshold`
 * (0 to 1; a byte is `v / 255`), its text the label, its `peak` the highest value in it.
 */
export function soundLines(file: string, track: EvalTrack, threshold = 0.5): Line[] {
  const out: Omit<Line, "id">[] = [];
  if (track.kind === "events") {
    for (const e of track.events) out.push({ file, start: e.start, end: e.end, kind: "sound", text: e.label, data: e.peak !== undefined ? { peak: e.peak } : {} });
  } else if (track.kind === "curve") {
    const { hop, start, frames, bytes } = track;
    track.labels.forEach((label, c) => {
      let from = -1;
      let peak = 0;
      const close = (to: number) => {
        out.push({ file, start: r3(start + from * hop), end: r3(start + to * hop), kind: "sound", text: label, data: { peak: r3(peak) } });
        from = -1;
        peak = 0;
      };
      for (let i = 0; i < frames; i++) {
        const v = (bytes[c * frames + i] ?? 0) / 255;
        if (v > threshold) {
          if (from < 0) from = i;
          peak = Math.max(peak, v);
        } else if (from >= 0) close(i);
      }
      if (from >= 0) close(frames);
    });
  }
  return out.sort((a, b) => a.start - b.start).map((l, i) => ({ id: `s${i}`, ...l }));
}
