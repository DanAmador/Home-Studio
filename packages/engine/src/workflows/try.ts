import type { RunStretch } from "@homestudio/contract/api";
import type { CallTool } from "./nodes";

/** The stages a try leaves out (581): they change cuts or compositions, or make files. */
export const TRY_SKIPS: ReadonlySet<string> = new Set(["dress", "review", "export"]);

export const NOT_IN_A_TRY = "Not run in a try: it dresses, reviews or exports, which only a whole run does.";

type Spanned = { start: number; end: number };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** What overlaps the stretch, clipped to it. */
function within<T extends Spanned>(xs: T[] | undefined, s: RunStretch): T[] | undefined {
  return xs?.filter((x) => x.end > s.from && x.start < s.to).map((x) => ({ ...x, start: r3(Math.max(x.start, s.from)), end: r3(Math.min(x.end, s.to)) }));
}

/**
 * A try's tools (581): what a step reads of the stretched recording is held to the stretch, and a cut it marks is answered
 * here and kept on the run, never added to its source's cuts. The reading tools are the ones every step reads words,
 * segments and spans through (`track_lines`, `track_query`, `recording_tracks`); a step that names no seconds gets the stretch's.
 * ponytail: a tool that reads a recording another way (a prep, `who_said`) still reads it whole, from what its prep made.
 */
export function tryCall(s: RunStretch, call: CallTool): CallTool {
  return async (tool, args) => {
    if (tool === "add_cut") {
      const from = Number(args.from);
      const to = Number(args.to);
      return { range: { id: `try-${from}-${to}`, name: typeof args.title === "string" ? args.title : `Try ${from}-${to} s`, from, to, try: true } };
    }
    if (args.recording !== s.recording) return call(tool, args);
    if (tool === "track_lines") {
      const from = Math.max(typeof args.from === "number" ? args.from : 0, s.from);
      const to = Math.min(typeof args.to === "number" ? args.to : Infinity, s.to);
      if (!(to > from)) return { recording: s.recording, lines: [], total: 0, first: null, last: null, markers: [], speakers: [] };
      const answer = (await call(tool, { ...args, from, to })) as { truncated?: true; next?: number };
      if (answer.next !== undefined && answer.next >= s.to) {
        const { truncated: _t, next: _n, ...rest } = answer;
        return rest;
      }
      return answer;
    }
    if (tool === "track_query") {
      const answer = (await call(tool, args)) as { spans?: Spanned[]; count?: number };
      const spans = within(answer.spans, s) ?? [];
      return { ...answer, spans, count: spans.length };
    }
    if (tool === "recording_tracks") {
      const brief = (await call(tool, args)) as { tracks?: { segments?: Spanned[] }[] };
      return { ...brief, tracks: brief.tracks?.map((t) => (t.segments ? { ...t, segments: within(t.segments, s) } : t)) };
    }
    return call(tool, args);
  };
}
