import { existsSync } from "node:fs";
import { readFile, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail, CutBitsAnswer, JobsView, Recording, RecordingPrep, SourceCuts } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { CompositionError, type Compositions } from "../src/compositions/compositions";
import { cutBits, registerCutBits, staleSteps, usableStale } from "../src/cut-bits";
import { registerTrackRoutes } from "../src/tracks/routes";
import { type BitsEngine, LAUGHS, LONG, SCORED, startBits } from "./bits-fixtures";
import type { CallTool, NodeEntry, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { BITS, fixture, heads, REC, type Fixture } from "./tracks-fixtures";

/**
 * Claude cuts a set (prep-recipes#164, 150, 155): `cut_bits` makes a new composition of a recording's bits, each a scene
 * by reference at its edges named for its title, with the recording's voice under them. First the rules on a bare app
 * with the composition and the library stood in for (what the prep says, what is refused, what is taken away again when
 * it fails), then the whole of it on a real engine through the MCP tool. Needs ffmpeg on PATH.
 */

const IN = `/api/library/recordings/${REC}/bits`;

describe("which steps stand in the way", () => {
  const step = (id: string, capability: string, state: RecordingPrep["steps"][number]["state"]): RecordingPrep["steps"][number] => ({ id, capability, module: null, why: "", state, progress: null });
  const rec = (steps: RecordingPrep["steps"], transcript: Recording["transcript"] = { state: "done" }) => ({ prep: { recipe: "default", steps }, transcript });

  it("is the words and the step that made the track, when they are stale, queued or running", () => {
    expect(staleSteps(rec([step("words", "words", "done"), step("bits", "sections", "done")]), "sections")).toEqual([]);
    expect(staleSteps(rec([step("words", "words", "queued"), step("bits", "sections", "running")]), "sections")).toEqual([{ id: "words", state: "queued" }, { id: "bits", state: "running" }]);
    // Stale by a bar the owner moved stands in the way.
    const moved = { ...step("bits", "sections", "stale"), why: "the bar of @laughs was moved (bar 0.6 → 0.5) after it ran" };
    expect(staleSteps(rec([step("words", "words", "done"), moved]), "sections")).toEqual([{ id: "bits", state: "stale" }]);
    expect(staleSteps(rec([step("bits", "sections", "queued")]), "sections")).toEqual([{ id: "bits", state: "queued" }]);
  });

  it("lets a step that is only stale go ahead (a newer module or param since it ran, its outputs there), and names it (ticket 325)", () => {
    const old = rec([step("audio", "audio", "stale"), step("words", "words", "stale"), step("bits", "sections", "stale")]);
    expect(staleSteps(old, "sections")).toEqual([]);
    expect(usableStale(old, "sections")).toEqual([{ id: "words", state: "stale" }, { id: "bits", state: "stale" }]);
    // Still not ready when it is being run, or the words are being heard.
    expect(staleSteps(rec([step("words", "words", "stale"), step("bits", "sections", "queued")]), "sections")).toEqual([{ id: "bits", state: "queued" }]);
  });

  it("leaves out what the cut doesn't stand on, a failed step, and a recording nothing has prepped", () => {
    expect(staleSteps(rec([step("laughter", "audio-events", "stale"), step("people", "people", "queued"), step("bits", "sections", "failed")]), "sections")).toEqual([]);
    expect(staleSteps({ prep: null, transcript: { state: "none" } }, "sections")).toEqual([]);
  });

  it("counts a transcript being heard outside any prep as its words being queued or running", () => {
    expect(staleSteps(rec([], { state: "running", since: "2026-10-27" }), "sections")).toEqual([{ id: "words", state: "running" }]);
    expect(staleSteps(rec([step("words", "words", "running")], { state: "running", since: "2026-10-27" }), "sections")).toEqual([{ id: "words", state: "running" }]);
  });
});

/** The library and the composition stood in for: what a cut asks of them is recorded, and what they answer is a test's to set. */
interface Stage {
  f: Fixture;
  app: FastifyInstance;
  log: [string, ...unknown[]][];
  taken: Set<string>;
  /** The scene whose addition fails, 1-based. */
  failAt: number | null;
  info: Partial<Recording> & { prep: RecordingPrep | null; transcript: Recording["transcript"] };
}

async function stage(): Promise<Stage> {
  const f = await fixture();
  const s = { f, log: [], taken: new Set<string>(), failAt: null, info: { prep: null, transcript: { state: "done" } } } as unknown as Stage;
  const scenes: { slot: string; start: number; seconds: number }[] = [];
  const detail = () => ({ shotsInOrder: [...scenes], seconds: scenes.reduce((a, x) => a + x.seconds, 0), audio: { clips: scenes.map((x) => ({ id: x.slot })) } }) as unknown as CompositionDetail;
  const compositions = {
    create: async (request: { name: string }) => {
      if (s.taken.has(request.name)) throw new CompositionError(409, `A composition "${request.name}" exists already.`);
      s.taken.add(request.name);
      s.log.push(["create", request]);
    },
    read: async () => detail(),
    addRecording: async (name: string, recording: string, within: string | undefined, span: { from: number; to: number }, called: string) => {
      if (s.failAt === scenes.length + 1) throw new CompositionError(409, "the scene couldn't be added");
      s.log.push(["add", name, recording, span, called]);
      scenes.push({ slot: called.toLowerCase().replace(/[^a-z0-9]+/g, "-"), start: scenes.reduce((a, x) => a + x.seconds, 0), seconds: span.to - span.from });
      return detail();
    },
    remove: async (name: string) => {
      s.log.push(["remove", name]);
    },
    asOneChange: async (_name: string, _label: string, run: () => Promise<unknown>) => run(),
  } as unknown as Compositions;
  const library = { root: f.root, read: async (rec: string) => ({ path: rec, kind: "video", seconds: 20, width: 1920, height: 1080, voice: true, missing: false, linked: null, ...s.info }) as Recording };
  s.app = Fastify();
  registerTrackRoutes(s.app, { library, store: f.store });
  registerCutBits(s.app, { library, store: f.store, compositions });
  await s.app.ready();
  return s;
}
const post = (s: Stage, body: unknown) => s.app.inject({ method: "POST", url: IN, payload: body as never });

describe("what is cut, on a bare app", () => {
  let s: Stage;
  beforeEach(async () => {
    s = await stage();
  });
  afterEach(() => s.app.close());

  it("makes a new composition of the sections track's segments in time order, each scene named for its title, at its edges", async () => {
    const res = await post(s, { name: "set-bits", title: "The set" });
    expect(res.statusCode, res.body).toBe(201);
    const answer = res.json() as CutBitsAnswer;
    expect(answer).toMatchObject({ composition: "set-bits", recording: REC, track: "bits", seconds: 12, skipped: [], scoredBy: null, staleSteps: [], voice: true });
    expect(answer.bits.map((b) => [b.slot, b.segment, b.title, b.from, b.to, b.seconds, b.at])).toEqual([["opener", "bits-1", "Opener", 1, 5, 4, 0], ["middle", "bits-2", "Middle", 7, 9, 2, 4], ["closer", "bits-3", "Closer", 11, 17, 6, 6]]);
    expect(answer.bits[2]!.tags).toEqual(["callback"]);
    // Made empty at the recording's own size, saying the span of the recording it is cut from (330 R2), then one add_recording with a span for each.
    expect(s.log).toEqual([
      ["create", { name: "set-bits", shots: [], width: 1920, height: 1080, title: "The set", meta: { source: JSON.stringify({ source: REC, kind: "recording", from: 1, to: 17 }) } }],
      ["add", "set-bits", REC, { from: 1, to: 5 }, "Opener"],
      ["add", "set-bits", REC, { from: 7, to: 9 }, "Middle"],
      ["add", "set-bits", REC, { from: 11, to: 17 }, "Closer"],
    ]);
  });

  it("cuts one segment at a span of its own, so a unit inside a bit ends where it ends, and says that span as its source (338)", async () => {
    const res = await post(s, { name: "unit", segments: ["bits-3"], span: { from: 12, to: 14 } });
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as CutBitsAnswer).bits.map((b) => [b.segment, b.from, b.to, b.seconds])).toEqual([["bits-3", 12, 14, 2]]);
    expect(s.log).toContainEqual(["add", "unit", REC, { from: 12, to: 14 }, "Closer"]);
    expect(JSON.stringify(s.log[0])).toContain(JSON.stringify(JSON.stringify({ source: REC, kind: "recording", from: 12, to: 14 })).slice(1, -1));
    expect((await post(s, { name: "two", span: { from: 12, to: 14 } })).statusCode).toBe(400);
  });

  it("takes the owner's edits to a bit's edges and title, names a segment with no title by its id, and leaves out one shorter than a frame", async () => {
    await s.f.write("set.mp4.bits.json", [...BITS, { id: "bits-4", label: "bit", start: 18, end: 18.01 }, { id: "bits-0", label: "bit", start: 0, end: 0.5 }]);
    await s.app.inject({ method: "PATCH", url: `/api/library/recordings/${REC}/tracks/edits`, payload: { segments: { bits: { "bits-2": { start: 6.5, title: "The middle" } } } } });
    const answer = (await post(s, { name: "x" })).json() as CutBitsAnswer;
    expect(answer.skipped).toEqual(["bits-4"]);
    expect(answer.bits.map((b) => [b.segment, b.from, b.to, s.log.find((l) => l[0] === "add" && (l[3] as { from: number }).from === b.from)?.[4]])).toEqual([["bits-0", 0, 0.5, "bits-0"], ["bits-1", 1, 5, "Opener"], ["bits-2", 6.5, 9, "The middle"], ["bits-3", 11, 17, "Closer"]]);
  });

  it("cuts the segments asked for by id, or those a saved query's spans name, and scores each by a score query", async () => {
    await s.app.inject({ method: "PATCH", url: `/api/library/recordings/${REC}/tracks/edits`, payload: { queries: { put: [LAUGHS, SCORED, LONG] } } });
    const some = (await post(s, { name: "a", segments: ["bits-3", "bits-1"] })).json() as CutBitsAnswer;
    expect(some.bits.map((b) => b.segment)).toEqual(["bits-1", "bits-3"]);
    const long = (await post(s, { name: "b", query: "long-bits", score: "bits-scored" })).json() as CutBitsAnswer;
    expect(long.bits.map((b) => b.segment)).toEqual(["bits-1", "bits-3"]);
    expect(long.scoredBy).toBe("bits-scored");
    // At the bar of 0.6 the opener holds the laugh at 2–4 s and the closer none (12–16 s is 0.5 high).
    expect(long.bits.map((b) => Object.keys(b.scores ?? {}))).toEqual([["laughsPerMinute"], ["laughsPerMinute"]]);
    expect(long.bits[0]!.scores!.laughsPerMinute).toBeGreaterThan(long.bits[1]!.scores!.laughsPerMinute!);
    expect(long.bits.every((b) => typeof b.rank === "number")).toBe(true);
  });

  it("refuses what can't be cut with the reason: nothing made yet, two tracks, an unknown track or segment, both ways to pick, no picture", async () => {
    expect((await post(s, { name: "x", segments: ["bits-9"] })).json()).toMatchObject({ error: "not_found", message: expect.stringContaining('no segment "bits-9"') });
    expect((await post(s, { name: "x", segments: ["bits-1"], query: "laughs" })).statusCode).toBe(400);
    expect((await post(s, { name: "x", track: "nope" })).json()).toMatchObject({ error: "not_found", message: expect.stringContaining("It has: bits, speakers") });
    expect((await post(s, { name: "x", query: "nothing" })).json()).toMatchObject({ error: "bad_request", message: 'no query "@nothing"' });
    // Two tracks a sections step made: the one to cut is named.
    await s.f.write("set.mp4.topics.json", [{ id: "topics-1", label: "topic", start: 0, end: 20, title: "All" }]);
    await s.f.index([...heads(), { id: "topics", kind: "segments", recording: REC, file: "set.mp4.topics.json", labels: ["topic"], made: { ...heads()[1]!.made } }]);
    expect((await post(s, { name: "x" })).json()).toMatchObject({ error: "bad_request", message: expect.stringContaining("more than one sections track (bits, topics)") });
    expect(((await post(s, { name: "x", track: "topics" })).json() as CutBitsAnswer).bits.map((b) => b.title)).toEqual(["All"]);
    // None made: speakers are segments too, but no sections step made them.
    await s.f.index(heads().filter((h) => h.id !== "bits"));
    expect((await post(s, { name: "y" })).json()).toMatchObject({ error: "conflict", message: expect.stringContaining("has no sections track yet (segments tracks it has: speakers)") });
    s.info.kind = "audio";
    expect((await post(s, { name: "z" })).statusCode).toBe(400);
    s.info.kind = "video";
    s.info.missing = true;
    s.info.linked = "/Volumes/gone/set.mp4";
    expect((await post(s, { name: "z" })).statusCode).toBe(409);
    expect(s.log.filter((l) => l[0] === "create").map((l) => (l[1] as { name: string }).name)).toEqual(["x"]);
  });

  it("refuses an existing composition's name with a 409 and touches nothing of it", async () => {
    s.taken.add("mine");
    const res = await post(s, { name: "mine" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "conflict", message: 'A composition "mine" exists already.' });
    expect(s.log).toEqual([]);
  });

  it("takes the composition away again when a scene fails, and says why", async () => {
    s.failAt = 2;
    const res = await post(s, { name: "half" });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe("the scene couldn't be added");
    expect(s.log.map((l) => l[0])).toEqual(["create", "add", "remove"]);
    expect(s.log.at(-1)).toEqual(["remove", "half"]);
  });

  it("refuses to cut from steps that are stale, queued or running and says which, unless told to, and then says so in its answer", async () => {
    const step = (id: string, capability: string, state: RecordingPrep["steps"][number]["state"]) => ({ id, capability, module: null, why: "", state, progress: null });
    s.info.prep = { recipe: "default", steps: [step("words", "words", "done"), step("bits", "sections", "running")] };
    const refused = await post(s, { name: "x" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/^Not cutting devlog\/set\.mp4: its bits step is running, so the bits may not be what the recording says now\./);
    expect(refused.json().message).toContain("`prep` (`steps`, `force: true`)");
    expect(s.log).toEqual([]);

    s.info.prep = { recipe: "default", steps: [step("words", "words", "queued"), step("bits", "sections", "running")] };
    expect((await post(s, { name: "x" })).json().message).toContain("its words step is queued and its bits step is running");

    s.info.prep = { recipe: "default", steps: [step("words", "words", "done"), step("bits", "sections", "done")] };
    s.info.transcript = { state: "running", since: "2026-10-27" };
    expect((await post(s, { name: "x" })).json().message).toContain("its words step is running");

    s.info.prep = { recipe: "default", steps: [step("words", "words", "queued"), step("bits", "sections", "stale")] };
    s.info.transcript = { state: "done" };
    // A prepped recording whose steps are only stale (a module bumped since) is cut from its outputs, and the answer names them (ticket 325).
    s.info.prep = { recipe: "default", steps: [step("audio", "audio", "stale"), step("words", "words", "stale"), step("bits", "sections", "stale")] };
    const old = await post(s, { name: "old" });
    expect(old.statusCode, old.body).toBe(201);
    expect((old.json() as CutBitsAnswer).staleSteps).toEqual([{ id: "words", state: "stale" }, { id: "bits", state: "stale" }]);
    s.info.prep = { recipe: "default", steps: [step("words", "words", "queued"), step("bits", "sections", "stale")] };
    const told = await post(s, { name: "x", stale: true });
    expect(told.statusCode, told.body).toBe(201);
    expect((told.json() as CutBitsAnswer).staleSteps).toEqual([{ id: "words", state: "queued" }, { id: "bits", state: "stale" }]);
    // A bar the owner moved on what the bits were cut on is named as the cause, with the way out that runs nothing (prep-recipes#181 D8).
    s.info.prep = { recipe: "standup-set", steps: [step("words", "words", "done"), { ...step("bits", "sections", "stale"), why: "the bar of @laughs was moved (bar 0.6 → 0.5) after it ran" }] };
    const moved = (await post(s, { name: "x" })).json().message as string;
    expect(moved).toContain("its bits step is stale: the bar of @laughs was moved (bar 0.6 → 0.5) after it ran");
    expect(moved).toContain("move a scoring query's own bar instead");
    expect(moved).toContain("`stale: true`");
    // A step the cut doesn't stand on doesn't stop it.
    s.info.prep = { recipe: "default", steps: [step("words", "words", "done"), step("bits", "sections", "done"), step("laughter", "audio-events", "stale"), step("people", "people", "failed")] };
    expect((await post(s, { name: "again" })).statusCode).toBe(201);
  });

  it("is callable without the route", async () => {
    const answer = await cutBits({ library: { root: s.f.root, read: async () => ({ kind: "video", seconds: 20, width: 100, height: 50, voice: false, missing: false, prep: null, transcript: { state: "done" } }) as unknown as Recording }, store: s.f.store, compositions: { create: async () => undefined, read: async () => ({ shotsInOrder: [], seconds: 0, audio: { clips: [] } }), addRecording: async () => ({ shotsInOrder: [{ slot: "a", start: 0 }], seconds: 4, audio: { clips: [] } }), remove: async () => undefined, asOneChange: async (_n: string, _l: string, run: () => Promise<unknown>) => run() } as unknown as Compositions }, REC, { name: "direct", segments: ["bits-1"] });
    expect(answer).toMatchObject({ voice: false, bits: [{ slot: "a", segment: "bits-1" }] });
  });
});

describe("on a real engine", () => {
  let b: BitsEngine;
  beforeEach(async () => {
    b = await startBits();
    await b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { queries: { put: [LAUGHS, SCORED, LONG] } });
  });
  afterEach(async () => {
    await b.close();
  });

  const detailOf = async (name: string) => (await b.call("GET", `/api/compositions/${name}`)).json() as CompositionDetail;
  const folder = (name: string) => path.join(b.store, "compositions", name);
  /** What a composition's files say, to see none of an existing one change. */
  async function files(name: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const f of ["index.html", "composition.json"]) out[f] = await readFile(path.join(folder(name), f), "utf8");
    for (const f of (await readdir(path.join(folder(name), "compositions"))).sort()) out[`compositions/${f}`] = await readFile(path.join(folder(name), "compositions", f), "utf8");
    return out;
  }

  it("makes a three-scene composition through the tool: each bit named for its title at its edges, the voice over the same slices of files cut to them, scored", async () => {
    const answer = await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "set-bits", score: "bits-scored" });
    expect(answer).toMatchObject({ composition: "set-bits", track: "bits", seconds: 12, scoredBy: "bits-scored", voice: true, skipped: [] });
    expect(answer.bits.map((x) => [x.slot, x.from, x.to, x.at])).toEqual([["opener", 1, 5, 0], ["middle", 7, 9, 4], ["closer", 11, 17, 6]]);
    // Scored: laughs per minute and rank, the opener's laugh at 2–4 s and the closer's at 12–16 s at the bar of 0.6: only the opener (2–4 s) and the middle (8–8.4 s) have one.
    expect(answer.bits.every((x) => typeof x.scores?.laughsPerMinute === "number" && typeof x.rank === "number")).toBe(true);

    const d = await detailOf("set-bits");
    const leaves = placedLeaves(d.shotsInOrder);
    expect(leaves.map((l) => [l.slot, l.recording, l.start, l.seconds, l.head])).toEqual([["opener", REC, 0, 4, 1], ["middle", REC, 4, 2, 7], ["closer", REC, 6, 6, 11]]);
    // The voice (318): each clip over the same slice as its scene, of a file cut to that slice and 2 s either side that its own seconds begin in (0, 5 and 9 s of the recording).
    expect(d.audio.files.map((f) => f.file)).toEqual(["set-2.m4a", "set-3.m4a", "set.m4a"]);
    expect(d.audio.clips.map((c) => [c.file, c.start, c.duration, c.mediaStart])).toEqual([["set.m4a", 0, 4, 1], ["set-2.m4a", 4, 2, 2], ["set-3.m4a", 6, 6, 2]]);
    expect(await readFile(path.join(folder("set-bits"), "index.html"), "utf8")).toContain('data-hs-file-from="9"');
    expect(await readFile(path.join(folder("set-bits"), "index.html"), "utf8")).toContain('data-hs-recording="devlog/set.mp4"');
  });

  it("spells a name in the captions as the run's cast does, read off the recording's prep record (323)", async () => {
    // The set heard "Bean" in the opener and "Junie's" in the closer; the run that prepped it named the bill.
    const meta = path.join(b.store, "library", "devlog", ".meta");
    const transcript = JSON.parse(await readFile(path.join(meta, "set.mp4.transcript.json"), "utf8")) as { words: { id: string; text: string }[] };
    const said: Record<string, string> = { w1: "Bean", w3: "Junie's" };
    await writeFile(path.join(meta, "set.mp4.transcript.json"), JSON.stringify({ ...transcript, words: transcript.words.map((w) => ({ ...w, text: said[w.id] ?? w.text })) }));
    const record = JSON.parse(await readFile(path.join(meta, "set.mp4.prep.json"), "utf8")) as Record<string, unknown>;
    await writeFile(path.join(meta, "set.mp4.prep.json"), JSON.stringify({ ...record, params: { bits: { cast: "host: Nathan; comedians: Juni, Ben" } } }));
    // The words just written over are the prep's stale ones: cut anyway, as said.
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "spelled", stale: true });
    const d = await detailOf("spelled");
    expect(d.captions!.groups.map((g) => g.text).join(" ")).toBe("Ben Juni's");
  });

  it("gives a cut composition the language its words are in, an English one stays en, and one the owner set is kept (411)", async () => {
    const meta = path.join(b.store, "library", "devlog", ".meta");
    const file = path.join(meta, "set.mp4.transcript.json");
    const transcript = JSON.parse(await readFile(file, "utf8")) as { words: { id: string; text: string }[] };
    const say = (...words: string[]) => writeFile(file, JSON.stringify({ ...transcript, words: transcript.words.map((w, i) => ({ ...w, text: words[i]! })) }));
    const lang = async (name: string) => /<html\b[^>]*\blang="([^"]*)"/.exec(await readFile(path.join(folder(name), "index.html"), "utf8"))?.[1];
    await say("ich", "nicht", "und", "der", "die");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "deutsch", stale: true });
    expect(await lang("deutsch")).toBe("de");
    await say("the", "and", "that", "you", "is");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "english", stale: true });
    expect(await lang("english")).toBe("en");
    // Said by the owner (set_about) before a recording is put on it: German words don't change it.
    await say("ich", "nicht", "und", "der", "die");
    await b.ok("create_composition", { name: "owned", shots: [], width: 160, height: 90 });
    await b.ok("set_about", { name: "owned", language: "fr" });
    await b.ok("add_recording", { name: "owned", recording: REC });
    expect(await lang("owned")).toBe("fr");
  });

  it("captions a comedian's cut word by word, one of a recording prepped as a stand-up set, and any other's a group whole (327)", async () => {
    const captions = (name: string) => readFile(path.join(folder(name), "compositions", "captions.html"), "utf8");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "plain" });
    expect(await captions("plain")).not.toContain("data-said");
    expect(await captions("plain")).toContain("text-wrap: balance");
    // The set prepped with the stand-up recipe (comedian-set's prep): its cuts are a comedian's.
    const file = path.join(b.store, "library", "devlog", ".meta", "set.mp4.prep.json");
    await writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, "utf8")) as object), recipe: "standup-set" }));
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "comedian", stale: true });
    expect(await captions("comedian")).toMatch(/class="word"[^>]*data-said="0"/);
    expect(await readFile(path.join(folder("comedian"), "index.html"), "utf8")).toMatch(/data-track-kind="captions"[^>]*data-reveal="words"/);
    // One cut before is a comedian's too: word by word from its next play.
    await b.call("GET", "/api/compositions/plain/files/index.html");
    expect(await captions("plain")).toMatch(/class="word"[^>]*data-said="0"/);
  });

  it("a recipe asks for word-by-word captions in its own `captions.reveal`, improv-scenes and advice-panel by name too, any other's not", async () => {
    const captions = (name: string) => readFile(path.join(folder(name), "compositions", "captions.html"), "utf8");
    const file = path.join(b.store, "library", "devlog", ".meta", "set.mp4.prep.json");
    const prepped = async (recipe: string) => writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, "utf8")) as object), recipe }));
    await prepped("improv-scenes");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "improv", stale: true });
    expect(await captions("improv")).toMatch(/class="word"[^>]*data-said="0"/);
    // A saved copy's setting wins over the name list, either way.
    await mkdir(path.join(b.store, "preps"), { recursive: true });
    await writeFile(path.join(b.store, "preps", "my-show.json"), JSON.stringify({ id: "my-show", name: "Mine", steps: [], captions: { reveal: "words" } }));
    await prepped("my-show");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "mine", stale: true });
    expect(await captions("mine")).toMatch(/class="word"[^>]*data-said="0"/);
    await writeFile(path.join(b.store, "preps", "advice-panel.json"), JSON.stringify({ id: "advice-panel", name: "Mine", steps: [], captions: { reveal: "groups" } }));
    await prepped("advice-panel");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "panel", stale: true });
    expect(await captions("panel")).not.toContain("data-said");
    await prepped("podcast");
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "pod", stale: true });
    expect(await captions("pod")).not.toContain("data-said");
  });

  it("dresses a one-bit cut in a brand kit's look as it is made, no title card from the bit's title (327), and the first Undo takes only the look off", async () => {
    await b.call("PUT", "/api/brands/night-owls", { name: "Night Owls", tagline: "Comedy after dark", colours: { background: "#F07B83", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } });
    const answer = await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "opener-short", segments: ["bits-1"], look: { brand: "night-owls", performer: "Sam Example" } });
    expect(answer.look).toMatchObject({ brand: { id: "night-owls" }, title: null, end: "look-end" });
    expect((await detailOf("opener-short")).shotsInOrder.map((x) => x.slot)).toEqual(["opener", "look-end"]);
    expect(await readFile(path.join(folder("opener-short"), "compositions", `${answer.look!.tag}.html`), "utf8")).not.toContain("Opener");
    // A title given to the look is its card's.
    await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "titled-short", segments: ["bits-1"], look: { brand: "night-owls", title: "Owls at night" } });
    expect((await detailOf("titled-short")).shotsInOrder.map((x) => x.slot)).toEqual(["look-title", "opener", "look-end"]);
    expect(await readFile(path.join(folder("titled-short"), "compositions", "look-title.html"), "utf8")).toContain("Owls at night");
    const undone = await b.ok<{ composition: CompositionDetail }>("undo", { name: "opener-short" });
    expect(undone.composition.shotsInOrder.map((x) => x.slot)).toEqual(["opener"]);
    expect((await b.call("POST", `/api/library/recordings/${REC}/bits`, { name: "no-kit", look: { brand: "nobody" } })).statusCode).toBe(404);
  });

  it("looks the brand up and checks the look's lengths before it cuts anything, so a typo makes nothing to take away again (prep-recipes#181 D6)", async () => {
    await b.call("PUT", "/api/brands/night-owls", { name: "Night Owls", colours: { background: "#F07B83", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" } });
    const typo = await b.call("POST", `/api/library/recordings/${REC}/bits`, { name: "typo", look: { brand: "nite-owls" } });
    expect(typo.statusCode).toBe(404);
    expect(typo.json().message).toContain("nite-owls");
    const long = await b.call("POST", `/api/library/recordings/${REC}/bits`, { name: "too-long", look: { brand: "night-owls", titleSeconds: 60 } });
    expect(long.statusCode).toBe(400);
    expect(long.json().message).toContain("titleSeconds");
    for (const name of ["typo", "too-long"]) expect(existsSync(folder(name))).toBe(false);
    // Nothing was made, so nothing went to the trash either.
    expect(existsSync(path.join(b.store, ".trash", "compositions"))).toBe(false);
  });

  it("retitles the shorts of a bit when the bit is named after they were made, and leaves a title the owner set, and a cut of many bits, alone (loose-ends 187)", async () => {
    const edit = (segments: unknown) => b.call("PATCH", `/api/library/recordings/${REC}/tracks/edits`, { segments });
    const titleOf = async (name: string) => (await detailOf(name)).title;
    await b.ok("cut_bits", { recording: REC, name: "bare-short", segments: ["bits-1"] });
    await b.ok("cut_bits", { recording: REC, name: "named-short", segments: ["bits-1"], title: "Opener" });
    await b.ok("cut_bits", { recording: REC, name: "mine-short", segments: ["bits-1"], title: "My own title" });
    await b.ok("cut_bits", { recording: REC, name: "other-short", segments: ["bits-2"], title: "Middle" });
    await b.ok("cut_bits", { recording: REC, name: "whole-set", title: "Opener" });

    // Moving an edge changes no title.
    expect((await edit({ bits: { "bits-1": { end: 5.5 } } })).statusCode).toBe(200);
    expect(await Promise.all(["bare-short", "named-short", "mine-short"].map(titleOf))).toEqual(["bare-short", "Opener", "My own title"]);
    // Back at the edges the shorts were cut at.
    expect((await edit({ bits: { "bits-1": { end: 5 } } })).statusCode).toBe(200);

    expect((await edit({ bits: { "bits-1": { title: "Cold open" } } })).statusCode).toBe(200);
    expect(await Promise.all(["bare-short", "named-short", "mine-short", "other-short", "whole-set"].map(titleOf))).toEqual(["Cold open", "Cold open", "My own title", "Middle", "Opener"]);
    // Named again: the shorts that took the name take the next.
    expect((await edit({ bits: { "bits-1": { title: "Hot open" } } })).statusCode).toBe(200);
    expect(await Promise.all(["bare-short", "named-short", "mine-short"].map(titleOf))).toEqual(["Hot open", "Hot open", "My own title"]);
    // Each retitle is its own change a short's Undo takes back.
    const undone = await b.ok<{ composition: CompositionDetail }>("undo", { name: "bare-short" });
    expect(undone.composition.title).toBe("Cold open");
  });

  it("is one change: one Undo takes every scene and the voice back, one Redo brings the cut back, and a second Undo has nothing left", async () => {
    await b.ok("cut_bits", { recording: REC, name: "set-bits" });
    expect((await detailOf("set-bits")).shotsInOrder).toHaveLength(3);
    const undone = await b.ok<{ undid: string; composition: CompositionDetail }>("undo", { name: "set-bits" });
    expect(undone.undid).toBe("cut 3 bits of devlog/set.mp4");
    expect(undone.composition.shotsInOrder).toEqual([]);
    expect(undone.composition.audio.clips).toEqual([]);
    expect((await b.tool("undo", { name: "set-bits" })).isError).toBe(true);
    const redone = await b.ok<{ redid: string; composition: CompositionDetail }>("redo", { name: "set-bits" });
    expect(redone.redid).toBe("cut 3 bits of devlog/set.mp4");
    expect(redone.composition.shotsInOrder.map((x) => x.slot)).toEqual(["opener", "middle", "closer"]);
    expect(redone.composition.audio.clips).toHaveLength(3);
  });

  it("tells the studio the composition was made, as any edit of one is told, so an open list reads it again", async () => {
    const told: [string, string | undefined][] = [];
    const was = b.engine.operations.edited;
    b.engine.operations.edited = (name, tool) => {
      told.push([name, tool?.name]);
      was(name, tool);
    };
    await b.ok("cut_bits", { recording: REC, name: "set-bits" });
    expect(told).toContainEqual(["set-bits", "cut_bits"]);
    // A refusal made nothing, so says nothing.
    told.length = 0;
    expect((await b.tool("cut_bits", { recording: REC, name: "set-bits" })).isError).toBe(true);
    expect(told).toEqual([]);
  });

  it("is a turn Claude can make from the words: track_lines gives the ids, cut_words cuts a run by them, picture and sound together", async () => {
    const lines = await b.ok<{ lines: string[] }>("track_lines", { recording: REC }, false);
    expect(lines.lines.map((l) => l.replace(/ \S+: /, " "))).toEqual(["1 0:00 <w0> so", "2 0:04 <w1> I", "3 0:09 <w2> said", "4 0:12 <w3> no", "5 0:18 <w4> later"]);
    const each = await b.ok<{ lines: string[] }>("track_lines", { recording: REC, words: true }, false);
    expect(each.lines[2]).toBe("3 0:09 S2: w2:said");
    await b.ok("cut_bits", { recording: REC, name: "set-bits" });
    const before = await detailOf("set-bits");
    // "I" (w1) is said in the opener, 4 s in; a line's ids are the run to cut.
    const clip = before.audio.clips.find((c) => c.mediaStart <= 4 && c.mediaStart + c.duration >= 4.2)!;
    const [from, to] = /<(\w+)(?:-(\w+))?>/.exec(lines.lines[1]!)!.slice(1);
    await b.ok("cut_words", { name: "set-bits", id: clip.id, from, ...(to ? { to } : {}) });
    const cut = await detailOf("set-bits");
    expect(cut.seconds).toBeLessThan(before.seconds);
    // The picture went with the words: every scene left still plays the set, and the voice clips are in step with them.
    expect(placedLeaves(cut.shotsInOrder).every((l) => l.recording === REC)).toBe(true);
    expect(cut.audio.clips.reduce((a, c) => a + c.duration, 0)).toBeCloseTo(cut.seconds, 1);
    // One Undo takes the cut words back, not the bits.
    const undone = await b.ok<{ composition: CompositionDetail }>("undo", { name: "set-bits" });
    expect(undone.composition.seconds).toBeCloseTo(before.seconds, 2);
    expect(undone.composition.shotsInOrder).toHaveLength(3);
  });

  it("tells a session that edits what the tracks tools are for, and the drawer's prompts the same", async () => {
    const told = (await b.instructions())!;
    for (const name of ["recording_tracks", "track_query", "track_lines", "cut_bits", "cut_words"]) expect(told, name).toContain(`\`${name}\``);
  });

  it("refuses a name that is taken and leaves that composition as it was", async () => {
    await b.call("POST", "/api/compositions", { name: "mine", shots: [], width: 160, height: 90 });
    await b.call("POST", "/api/compositions/mine/recordings", { recording: REC, span: { from: 2, to: 3 } });
    const before = await files("mine");
    const refused = await b.tool("cut_bits", { recording: REC, name: "mine" });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ error: "conflict", message: 'A composition "mine" exists already.' });
    expect(await files("mine")).toEqual(before);
    expect((await detailOf("mine")).shotsInOrder.map((s) => s.slot)).toEqual(["set"]);
    // Twice with a new name is two compositions, never a changed one.
    await b.ok("cut_bits", { recording: REC, name: "first" });
    expect((await b.tool("cut_bits", { recording: REC, name: "first" })).isError).toBe(true);
  });

  it("marks a re-run's units as ranges of the recording wrapped once: untouched ones replaced, touched ones kept, no copies (349, was 340's -2)", async () => {
    const node = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
    const hook = BUILTINS.find((n) => n.id === "hook-trim") as NodeEntry;
    const call = async (name: string, args: Record<string, unknown>) => {
      const { status, body } = await b.engine.operations.tools(true).find((t) => t.name === name)!.call(args, "127.0.0.1:80");
      if (status >= 300) throw new Error(`${name} answered ${status}: ${JSON.stringify(body)}`);
      return body;
    };
    const units = { "bits-1": [1, 5, 2], "bits-2": [7, 9, undefined] } as const;
    /** One run of a workflow over both units: Mark cuts, then Start at the hook on what it marked. */
    const mark = async (run: string, workflow = "w") => {
      const made: Record<string, Ref | undefined>[] = [];
      for (const [id, [from, to, start]] of Object.entries(units)) {
        const inputs: Record<string, Ref> = { bit: { kind: "bit", id, data: { recording: REC, track: "bits", title: `Bit ${id}`, group: "Ann", from, to, ...(start ? { start } : {}) } } };
        const at = { run, item: `cut@bit:${id}`, workflow };
        expect(node.args(inputs, {}, at)).toBeNull();
        await node.before!(inputs, {}, call);
        const out = (await node.outputs(null, inputs, call)) as Record<string, Ref>;
        if (out.cut) {
          const hooked = { cut: out.cut };
          const args = hook.args(hooked, {}, { run, item: `hook@bit:${id}`, workflow });
          if (args) await hook.outputs(await call(hook.toolFor!(hooked), args), hooked, call);
        }
        made.push(out);
      }
      return made;
    };
    const ranges = async () => ((await b.call("GET", "/api/compositions/set/cuts")).json() as SourceCuts).ranges;
    const names = async () => ((await b.call("GET", "/api/compositions")).json() as CompositionDetail[]).map((c) => c.name).sort();

    const first = await mark("20261101-000000-test-0001");
    // The recording is wrapped whole once, named after it; each unit a range of it, named for who is on and its title, the hook its start.
    expect(first.map((o) => [o.cut?.data?.source, o.cut?.data?.name])).toEqual([["set", "Ann · Bit bits-1"], ["set", "Ann · Bit bits-2"]]);
    let now = await ranges();
    expect(now.map((r) => [r.name, r.from, r.to, r.start, r.state, r.madeBy.run, r.madeBy.item, r.madeBy.workflow])).toEqual([
      ["Ann · Bit bits-1", 1, 5, 2, "proposed", "20261101-000000-test-0001", "cut@bit:bits-1", "w"],
      ["Ann · Bit bits-2", 7, 9, undefined, "proposed", "20261101-000000-test-0001", "cut@bit:bits-2", "w"],
    ]);
    // The run's own hook leaves a range untouched.
    expect(now.every((r) => r.edited === undefined)).toBe(true);
    const before = await names();

    // Again: both untouched, both replaced (by the run's first mark, which says so: an earlier run's untouched ones go whatever this run picks), nothing new made but the two ranges.
    const second = await mark("20261101-000000-test-0002");
    expect(second.map((o) => o.cut?.data?.replaced)).toEqual([[now[0]!.id, now[1]!.id], undefined]);
    expect(await names()).toEqual(before);
    now = await ranges();
    expect(now.map((r) => [r.name, r.madeBy.run])).toEqual([["Ann · Bit bits-1", "20261101-000000-test-0002"], ["Ann · Bit bits-2", "20261101-000000-test-0002"]]);

    // The owner approves one and moves the other's end; another workflow marks the same unit. A run of the first workflow keeps both of its own and adds none.
    expect((await b.call("PUT", `/api/compositions/set/cuts/ranges/${now[0]!.id}/state`, { state: "approved" })).statusCode).toBe(200);
    expect((await b.call("POST", `/api/compositions/set/cuts/ranges/${now[1]!.id}/edges`, { to: 9.5 })).statusCode).toBe(200);
    await mark("20261101-000000-test-0003", "other");
    const log = async () => (await readFile(path.join(folder("set"), "edits.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { label: string });
    const edits = (await log()).length;
    const third = await mark("20261101-000000-test-0004");
    expect(third.map((o) => [o.cut, o.kept?.id])).toEqual([[undefined, now[0]!.id], [undefined, now[1]!.id]]);
    const after = await ranges();
    expect(after.filter((r) => r.madeBy.workflow === "w").map((r) => [r.id, r.state, r.to, r.edited?.by])).toEqual([[now[0]!.id, "approved", 5, "person"], [now[1]!.id, "proposed", 9.5, "person"]]);
    // The other workflow's two are its own, and left alone.
    expect(after.filter((r) => r.madeBy.workflow === "other")).toHaveLength(2);
    expect(await names()).toEqual(before);
    // Keeping changes nothing, so it is no edit; each mark before was one, Undo's to take back.
    expect((await log()).length).toBe(edits);
    expect((await log()).slice(-2).map((e) => e.label)).toEqual(['cut "Ann · Bit bits-1" plays from 2 s', 'cut "Ann · Bit bits-2" added, 7–9 s']);
  });

  it("refuses a name a composition can't have, and a recording that isn't in the library", async () => {
    expect((await b.tool("cut_bits", { recording: REC, name: "Not A Name!" })).isError).toBe(true);
    expect(JSON.parse((await b.tool("cut_bits", { recording: "devlog/none.mp4", name: "ok" })).content[0]!.text)).toMatchObject({ error: "not_found" });
    expect((await b.call("GET", "/api/compositions/ok")).statusCode).toBe(404);
  });

  it("cuts some of the bits: by ids, or by a saved query", async () => {
    const some = await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "two", segments: ["bits-3", "bits-2"] });
    expect(some.bits.map((x) => x.slot)).toEqual(["middle", "closer"]);
    const long = await b.ok<CutBitsAnswer>("cut_bits", { recording: REC, name: "long", query: "long-bits" });
    expect(long.bits.map((x) => [x.slot, x.seconds])).toEqual([["opener", 4], ["closer", 6]]);
    expect((await detailOf("long")).shotsInOrder.map((s) => s.slot)).toEqual(["opener", "closer"]);
  });

  it("is a write tool only on /mcp/compose, destructive of nothing, and says it makes a new composition", () => {
    expect(b.engine.operations.tools(false).map((t) => t.name)).not.toContain("cut_bits");
    const tool = b.engine.operations.tools(true).find((t) => t.name === "cut_bits")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(tool.description).toContain("NEW composition");
  });

  it("refuses while the words are being heard again, and says so", async () => {
    const release = b.hold();
    try {
      expect((await b.call("POST", `/api/library/recordings/${REC}/prep`, { steps: ["words"], force: true })).statusCode).toBe(202);
      for (let i = 0; ; i++) {
        const r = (await b.call("GET", `/api/library/recordings/${REC}`)).json() as Recording;
        if (r.prep?.steps.find((x) => x.capability === "words")?.state === "running") break;
        if (i > 400) throw new Error("The words never ran.");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const refused = await b.tool("cut_bits", { recording: REC, name: "waiting" });
      expect(refused.isError).toBe(true);
      expect(JSON.parse(refused.content[0]!.text)).toMatchObject({ error: "conflict", message: expect.stringContaining("its words step is running") });
      expect((await b.call("GET", "/api/compositions/waiting")).statusCode).toBe(404);
      // The tracks tool says the same as `notReady`.
      expect((await b.ok<{ notReady: { capability: string; state: string }[] }>("recording_tracks", { recording: REC }, false)).notReady).toContainEqual(expect.objectContaining({ capability: "words", state: "running" }));
    } finally {
      release();
      for (let i = 0; i < 400; i++) {
        if (((await b.call("GET", "/api/jobs")).json() as JobsView).lanes.preps.length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  });

  it("marks a composition-sourced bit directly without wrapping or stackReach, keeping its file and pins (568)", async () => {
    const node = BUILTINS.find((n) => n.id === "cut-bits") as NodeEntry;
    const calls: [string, Record<string, unknown>][] = [];
    const call: CallTool = async (tool, args) => {
      calls.push([tool, args]);
      if (tool === "add_cut") return { range: { id: "r-step-1", name: args.title, from: args.from, to: args.to }, ranges: [] };
      throw new Error(`unexpected tool ${tool}`);
    };
    const bit: Ref = {
      kind: "bit",
      id: "st0",
      data: { source: "motor-tutorial", from: 2.5, to: 9.25, title: "Open annotation", file: "acme/motor/take-4", pins: { from: "st0", to: "st0" } },
    };
    const inputs = { bit };
    const at = { run: "20261117-000000-tut-0001", item: "cut@bit:st0", workflow: "find-moments" };
    expect(node.args(inputs, {}, at)).toBeNull();
    await node.before!(inputs, {}, call);
    const out = await node.outputs(null, inputs, call);
    expect(calls).toEqual([
      [
        "add_cut",
        {
          name: "motor-tutorial",
          title: "Open annotation",
          from: 2.5,
          to: 9.25,
          run: "20261117-000000-tut-0001",
          item: "cut@bit:st0",
          node: "mark-cuts@2.3.0",
          workflow: "find-moments",
        },
      ],
    ]);
    expect(out).toEqual({
      cut: {
        kind: "cut",
        id: "r-step-1",
        data: { source: "motor-tutorial", name: "Open annotation", file: "acme/motor/take-4", pins: { from: "st0", to: "st0" } },
      },
    });
  });
});
