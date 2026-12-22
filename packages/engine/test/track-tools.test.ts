import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QueryAnswer } from "@homestudio/contract/tracks";
import { notReady, tracksBrief } from "../src/tracks/tools";
import { type BitsEngine, LAUGHS, LONG, REC, SCORED, startBits } from "./bits-fixtures";

/**
 * Claude reads a recording's tracks (prep-recipes#164, 154): `recording_tracks`, `track_query` and `track_lines` over MCP
 * on a real engine and a throwaway store, with the sidecars of a prepped set written by hand. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeEach(async () => {
  b = await startBits();
  // The owner's own: two queries and a name for a speaker.
  const patched = await b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { queries: { put: [LAUGHS, SCORED, LONG] }, labels: { speakers: { S2: { name: "Heckler" } } } });
  expect(patched.statusCode, patched.body).toBe(200);
});
afterEach(async () => {
  await b.close();
});

interface Brief {
  recording: string;
  seconds: number;
  tracks: { id: string; kind: string; made: string; summary: string; labels: { id: string; name: string | null; link: string | null; count?: number; seconds?: number; peak?: number }[]; segments?: { id: string; title?: string; start: number; end: number; tags?: string[] }[] }[];
  queries: { handle: string; returns: string; params: Record<string, number>; count: number | null; seconds: number | null }[];
  prep: { recipe: string; steps: { id: string; capability: string; state: string }[] } | null;
  notReady: { id: string }[];
}
interface Lines {
  lines: string[];
  total: number;
  first: number | null;
  last: number | null;
  markers: { handle: string; count: number }[];
  speakers: { id: string; name: string | null }[];
  truncated?: true;
  next?: number;
}

describe("the tools", () => {
  it("are read tools, served on /mcp as well as /mcp/compose", async () => {
    for (const write of [false, true]) {
      const brief = await b.tool("recording_tracks", { recording: REC }, write);
      expect(brief.isError ?? false, brief.content[0]?.text).toBe(false);
    }
    const compose = await b.engine.operations.tools(true);
    const read = b.engine.operations.tools(false).map((t) => t.name);
    for (const name of ["recording_tracks", "track_query", "track_lines"]) {
      expect(read, name).toContain(name);
      expect(compose.find((t) => t.name === name)?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
    expect(read).not.toContain("cut_bits");
  });
});

describe("recording_tracks", () => {
  it("says what is there in words, with no body: names, segments whole, a curve as its peaks, the queries read now, the prep", async () => {
    const brief = await b.ok<Brief>("recording_tracks", { recording: REC }, false);
    expect(brief).toMatchObject({ recording: REC, seconds: 20 });
    expect(brief.tracks.map((t) => [t.id, t.kind])).toEqual([["sounds", "curve"], ["bits", "segments"], ["speakers", "segments"], ["people", "regions"], ["words", "words"]]);
    const by = Object.fromEntries(brief.tracks.map((t) => [t.id, t]));
    expect(by.bits!.made).toBe("sections: sections.fake 1.0.0 (fake), 2026-10-27");
    expect(by.bits!.segments).toEqual([
      { id: "bits-1", label: "bit", start: 1, end: 5, seconds: 4, title: "Opener" },
      { id: "bits-2", label: "bit", start: 7, end: 9, seconds: 2, title: "Middle" },
      { id: "bits-3", label: "bit", start: 11, end: 17, seconds: 6, title: "Closer", tags: ["callback"] },
    ]);
    // The owner's name for a speaker, with how much it talks; a curve is a channel and its peak, never numbers.
    expect(by.speakers!.labels).toEqual([{ id: "S1", name: null, link: "P1", count: 1, seconds: 10 }, { id: "S2", name: "Heckler", link: "P2", count: 1, seconds: 10 }]);
    expect(by.sounds!.labels.map((l) => [l.id, l.peak])).toEqual([["Laughter", 0.902], ["Applause", 0]]);
    expect(by.sounds!.summary).toContain("Laughter 0.902");
    expect(by.people!.summary).toContain("regions P1 (S1), P2 (S2)");
    expect(by.words!.summary).toBe("5 words, spoken by S1, Heckler");
    expect(JSON.stringify(brief)).not.toContain("bytes");
    // The saved queries: their handles, the knobs as they stand and what they find now.
    expect(brief.queries.map((q) => [q.handle, q.returns, q.params, q.count])).toEqual([["laughs", "spans", { bar: 0.6 }, 2], ["bits-scored", "spans", {}, 3], ["long-bits", "spans", {}, 2]]);
    // The prep, as the library says it, and nothing to wait for.
    expect(brief.prep?.steps.map((s) => [s.id, s.capability, s.state])).toEqual([["probe", "probe", "done"], ["audio", "audio", "done"], ["peaks", "peaks", "done"], ["words", "words", "done"], ["bits", "sections", "done"]]);
    expect(brief.notReady).toEqual([]);
  });

  it("follows the owner's bar and edits: a moved bar changes a query's count, an edited bit its edges", async () => {
    await b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { params: { laughs: { bar: 0.3 } }, segments: { bits: { "bits-2": { title: "The middle", end: 9.5 } } } });
    const brief = await b.ok<Brief>("recording_tracks", { recording: REC }, false);
    expect(brief.queries.find((q) => q.handle === "laughs")).toMatchObject({ params: { bar: 0.3 }, count: 3 });
    expect(brief.tracks.find((t) => t.id === "bits")!.segments![1]).toMatchObject({ id: "bits-2", title: "The middle", end: 9.5, by: "edited" });
  });

  it("answers a recording the library hasn't with an error, and one nothing has prepped with no tracks", async () => {
    const missing = await b.tool("recording_tracks", { recording: "devlog/none.mp4" }, false);
    expect(missing.isError).toBe(true);
    expect(JSON.parse(missing.content[0]!.text)).toMatchObject({ error: "not_found" });
  });

  it("names the steps that are stale, queued, running or failed, so Claude says so before it cuts", () => {
    const prep = { recipe: "default", steps: [
      { id: "words", capability: "words", module: "w", why: "", state: "done" as const, progress: null },
      { id: "bits", capability: "sections", module: "s", why: "its input changed", state: "stale" as const, progress: null },
      { id: "laughter", capability: "audio-events", module: "a", why: "", state: "running" as const, progress: null },
      { id: "people", capability: "people", module: null, why: "no module", state: "unavailable" as const, progress: null },
    ] };
    expect(notReady(prep).map((s) => [s.id, s.state])).toEqual([["bits", "stale"], ["laughter", "running"]]);
    expect(notReady(null)).toEqual([]);
    expect(tracksBrief({ recording: REC, seconds: 1, edits: { recording: REC, segments: {}, added: {}, labels: {}, params: {}, queries: [] }, tracks: [], set: { seconds: 1, tracks: {} }, read: {}, problems: [] }, prep).notReady).toHaveLength(2);
  });
});

describe("track_query", () => {
  it("reads a saved query at the recording's bar and at another for one call, and an ad-hoc one", async () => {
    const normal = await b.ok<QueryAnswer>("track_query", { recording: REC, handle: "laughs" }, false);
    expect(normal).toMatchObject({ recording: REC, handle: "laughs", count: 2, params: { bar: 0.6 } });
    expect(normal.spans.map((s) => [s.start, s.end])).toEqual([[2, 4], [8, 8.4]]);
    expect(normal.truncated).toBeUndefined();
    const lower = await b.ok<QueryAnswer>("track_query", { recording: REC, handle: "laughs", params: { bar: 0.3 } }, false);
    expect(lower.count).toBe(3);
    // The call's bar was for the call: the recording's own is as it was.
    expect((await b.ok<QueryAnswer>("track_query", { recording: REC, handle: "laughs" }, false)).count).toBe(2);
    const adhoc = await b.ok<QueryAnswer>("track_query", { recording: REC, query: { op: "minLength", of: { op: "spans", track: "bits" }, seconds: 3 } }, false);
    expect(adhoc).toMatchObject({ handle: null, count: 2 });
    expect(adhoc.spans.map((s) => s.ids)).toEqual([["bits-1"], ["bits-3"]]);
  });

  it("gives a score query's scores and rank, and says what is said in each span with withWords", async () => {
    const scored = await b.ok<QueryAnswer>("track_query", { recording: REC, handle: "bits-scored", withWords: true }, false);
    expect(scored.spans.map((s) => s.ids)).toEqual([["bits-1"], ["bits-2"], ["bits-3"]]);
    expect(scored.spans.every((s) => s.scores?.laughsPerMinute !== undefined && s.rank !== undefined)).toBe(true);
    // 1–5 s holds "I" (4 s); 7–9 s holds no word; 11–17 s holds "no".
    expect(scored.spans.map((s) => (s as { words?: string }).words)).toEqual(["I", "", "no"]);
  });

  it("answers at most 300 spans and says it truncated; `cap` asks for fewer", async () => {
    // A hundred and more events more than the cap, written beside the recording.
    const events = Array.from({ length: 400 }, (_, i) => ({ id: `t${i}`, label: "tick", start: i * 0.04, end: i * 0.04 + 0.02 }));
    const meta = path.join(b.store, "library", "devlog", ".meta");
    await writeFile(path.join(meta, "set.mp4.ticks.json"), JSON.stringify(events));
    const index = JSON.parse(await readFile(path.join(meta, "set.mp4.tracks.json"), "utf8")) as { tracks: unknown[] };
    index.tracks.push({ id: "ticks", kind: "events", recording: REC, file: "set.mp4.ticks.json", labels: ["tick"], made: { capability: "ticks", module: "ticks.fake", implementation: "fake", version: "1", params: {}, inputs: [], hash: "h", madeAt: "2026-10-27T00:00:00.000Z" } });
    await writeFile(path.join(meta, "set.mp4.tracks.json"), JSON.stringify(index));
    const all = await b.ok<QueryAnswer>("track_query", { recording: REC, query: { op: "spans", track: "ticks" } }, false);
    expect(all).toMatchObject({ count: 400, truncated: true });
    expect(all.spans).toHaveLength(300);
    const few = await b.ok<QueryAnswer>("track_query", { recording: REC, query: { op: "spans", track: "ticks" }, cap: 5 }, false);
    expect(few.spans).toHaveLength(5);
    expect(few.truncated).toBe(true);
    // The route the UI reads is not capped.
    const whole = (await b.call("POST", `/api/library/recordings/${REC}/tracks/query`, { query: { op: "spans", track: "ticks" } })).json() as QueryAnswer;
    expect(whole.spans).toHaveLength(400);
    const refused = await b.tool("track_query", { recording: REC, handle: "laughs", cap: 301 }, false);
    expect(refused.isError).toBe(true);
  });

  it("refuses what can't be read, in the evaluator's words", async () => {
    const none = await b.tool("track_query", { recording: REC }, false);
    expect(none.isError).toBe(true);
    expect(JSON.parse(none.content[0]!.text)).toMatchObject({ error: "bad_request" });
    const missing = await b.tool("track_query", { recording: REC, handle: "nothing" }, false);
    expect(JSON.parse(missing.content[0]!.text)).toMatchObject({ error: "bad_request", message: 'no query "@nothing"' });
  });
});

describe("track_lines", () => {
  it("reads the words as numbered lines with the speakers' names and where a query's spans begin", async () => {
    const lines = await b.ok<Lines>("track_lines", { recording: REC, markers: ["laughs"] }, false);
    // "so" (S1), a pause, "I" (S1), a pause, "said" (S2: most of it), a pause, "no", a pause, "later". The laugh at 2 s follows "so" and the one at 8 s follows "I".
    expect(lines.lines).toEqual(["1 0:00 <w0> S1: so [LAUGHS 1 2s]", "2 0:04 <w1> S1: I [LAUGHS 2 0.4s]", "3 0:09 <w2> Heckler: said", "4 0:12 <w3> Heckler: no", "5 0:18 <w4> Heckler: later"]);
    expect(lines).toMatchObject({ total: 5, first: 1, last: 5, markers: [{ handle: "laughs", count: 2 }] });
    expect(lines.speakers).toEqual([{ id: "S1", name: null }, { id: "S2", name: "Heckler" }]);
  });

  it("names each line's words by their ids, `<w0-w4>` for a run and the one for a single word, and every word's with `words`", async () => {
    const each = await b.ok<Lines>("track_lines", { recording: REC, words: true }, false);
    expect(each.lines[0]).toBe("1 0:00 S1: w0:so");
    // With a pause as wide as the whole recording only the speaker ends a line: S1's two words are one, a range of ids.
    const run = await b.ok<Lines>("track_lines", { recording: REC, gap: 60 }, false);
    expect(run.lines[0]).toBe("1 0:00 <w0-w1> S1: so I");
  });

  it("keeps the lines in a range with the whole transcript's numbers, takes a bar for the call, and pages with next", async () => {
    const part = await b.ok<Lines>("track_lines", { recording: REC, from: 9, to: 13 }, false);
    expect(part.lines).toEqual(["3 0:09 <w2> Heckler: said", "4 0:12 <w3> Heckler: no"]);
    expect(part).toMatchObject({ total: 5, first: 3, last: 4 });
    const lowered = await b.ok<Lines>("track_lines", { recording: REC, markers: ["laughs"], params: { laughs: { bar: 0.3 } }, from: 9 }, false);
    // The laugh from 12 s begins after the last word that began before it: the end of line 3.
    expect(lowered.lines[0]).toBe("3 0:09 <w2> Heckler: said [LAUGHS 3 4s]");
    const paged = await b.ok<Lines>("track_lines", { recording: REC, limit: 2 }, false);
    expect(paged).toMatchObject({ truncated: true, next: 9.8, first: 1, last: 2 });
    const rest = await b.ok<Lines>("track_lines", { recording: REC, from: paged.next }, false);
    expect(rest.first).toBe(3);
  });

  it("refuses a query that isn't spans, and a recording with no words", async () => {
    await b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { queries: { put: [{ id: "c", handle: "level", returns: "curve", query: { op: "channel", track: "sounds", label: "Laughter" } }] } });
    const curve = await b.tool("track_lines", { recording: REC, markers: ["level"] }, false);
    expect(JSON.parse(curve.content[0]!.text)).toMatchObject({ error: "bad_request", message: expect.stringContaining("returns a curve") });
    const meta = path.join(b.store, "library", "devlog", ".meta");
    await writeFile(path.join(meta, "set.mp4.tracks.json"), JSON.stringify({ recording: REC, seconds: 20, tracks: [] }));
    const empty = await b.tool("track_lines", { recording: REC }, false);
    expect(JSON.parse(empty.content[0]!.text)).toMatchObject({ error: "not_found", message: expect.stringContaining("no words yet") });
  });
});
