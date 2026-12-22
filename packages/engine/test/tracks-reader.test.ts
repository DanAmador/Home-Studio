import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { answer, evaluateNamed, type NamedTrackQuery, type Segment, type Track } from "@homestudio/contract/tracks";
import { applyPatch, emptyEdits, readEdits, relay, writeEdits } from "../src/tracks/edits";
import { loadTracks } from "../src/tracks/body";
import { readTracks } from "../src/tracks/reader";
import { BITS, fixture, heads, LAUGHS, REC, SPEAKERS } from "./tracks-fixtures";

/**
 * The tracks as the engine reads them: the index and sidecars into the contract's TrackSet, the owner's edit layer
 * laid over them, and found again when a body changes. A temp store and a temp library folder with hand-written sidecars.
 */

const load = async (f: Awaited<ReturnType<typeof fixture>>) => loadTracks(f.meta, REC, 20);
const track = (r: ReturnType<typeof readTracks>, id: string): Track => r.tracks.find((t) => t.id === id)!;
const segs = (t: Track) => (t as Extract<Track, { kind: "segments" }>).segments;
const patchOf = async (f: Awaited<ReturnType<typeof fixture>>, patch: Parameters<typeof applyPatch>[2], recipe: NamedTrackQuery[] = []) => applyPatch(await load(f), emptyEdits(REC), patch, recipe);

describe("loading a recording's tracks", () => {
  it("reads the index and every body, and finds a curve's hop, start and frames and a regions track's rates when the head leaves them out", async () => {
    const f = await fixture();
    const loaded = await load(f);
    expect(loaded.heads.map((h) => h.id)).toEqual(["sounds", "bits", "speakers", "people", "words"]);
    expect(loaded.seconds).toBe(20);
    expect(loaded.problems).toEqual([]);
    expect(loaded.heads[0]).toMatchObject({ kind: "curve", hop: 0.04, start: 0, frames: 500 });
    expect(loaded.heads[3]).toMatchObject({ kind: "regions", fps: 30, sampleFps: 30 });
    const sounds = loaded.bodies.get("sounds")!;
    expect(sounds.kind === "curve" && sounds.bytes.length).toBe(1000);
    expect(loaded.bodies.get("bits")!.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is empty for a recording nothing has prepped, and leaves out a head whose body is gone or isn't its kind", async () => {
    const f = await fixture(true);
    expect(await load(f)).toMatchObject({ heads: [], problems: [], seconds: 20 });
    await f.write("set.mp4.bits.json", { not: "a list" });
    await f.write("set.mp4.speakers.json", SPEAKERS);
    await f.index(heads());
    const loaded = await load(f);
    expect(loaded.heads.map((h) => h.id)).toEqual(["speakers"]);
    expect(loaded.problems.map((p) => [p.track, p.message.includes("missing") ? "missing" : "unreadable"])).toEqual([["sounds", "missing"], ["bits", "unreadable"], ["people", "missing"], ["words", "missing"]]);
  });
});

describe("the read view", () => {
  it("gives every word its speaker by most overlap, room where none speaks, and the module's links on the labels", async () => {
    const f = await fixture();
    const r = readTracks(await load(f), emptyEdits(REC));
    const words = (track(r, "words") as Extract<Track, { kind: "words" }>).transcript.words as { id: string; speaker?: string }[];
    // "said" runs 9.8–10.4: 0.2 s in S1, 0.4 s in S2.
    expect(words.map((w) => [w.id, w.speaker])).toEqual([["w0", "S1"], ["w1", "S1"], ["w2", "S2"], ["w3", "S2"], ["w4", "room"]]);
    expect(track(r, "speakers").names).toEqual([{ id: "S1", name: null, link: "P1" }, { id: "S2", name: null, link: "P2" }]);
    expect(track(r, "people").names).toEqual([{ id: "P1", name: null, link: "S1" }, { id: "P2", name: null, link: "S2" }]);
    expect(r.set.tracks.words).toMatchObject({ kind: "words", words: [{ id: "w0", speaker: "S1" }, expect.anything(), expect.anything(), expect.anything(), expect.anything()] });
    expect(Object.keys(r.read)).toEqual(["sounds", "bits", "speakers", "people", "words", "edits"]);
    expect(r.set.tracks.sounds).toMatchObject({ kind: "curve", hop: 0.04, frames: 500 });
  });

  it("answers a query at two bars from the same bodies, with no job: the recording's param, then the call's", async () => {
    const f = await fixture();
    const loaded = await load(f);
    const at = (bar: number | undefined) => answer(readTracks(loaded, emptyEdits(REC), [LAUGHS]).set, { recording: REC, handle: "laughs", params: bar === undefined ? undefined : { bar } });
    expect(at(undefined)).toMatchObject({ count: 2, params: { bar: 0.6 } });
    expect(at(0.3)).toMatchObject({ count: 3, params: { bar: 0.3 } });
    const owned = applyPatch(loaded, emptyEdits(REC), { params: { laughs: { bar: 0.3 } } }, [LAUGHS]);
    expect(answer(readTracks(loaded, owned, [LAUGHS]).set, { recording: REC, handle: "laughs" })).toMatchObject({ count: 3, params: { bar: 0.3 } });
  });
});

describe("the owner's edits laid over the bodies", () => {
  it("changes a module segment's edges, title and tags, deletes one and adds one, and says what was edited", async () => {
    const f = await fixture();
    const loaded = await load(f);
    const edits = applyPatch(loaded, emptyEdits(REC), {
      segments: { bits: { "bits-1": { start: 0.5, end: 5.5, title: "Cold open", tags: ["opener"] }, "bits-2": { removed: true } } },
      added: { bits: [{ label: "bit", start: 18, end: 19.5, title: "Tag" }] },
    });
    expect(edits.segments.bits!["bits-1"]!.was).toEqual({ start: 1, end: 5, title: "Opener" });
    expect(edits.added.bits).toEqual([{ id: "o1", label: "bit", start: 18, end: 19.5, title: "Tag" }]);
    const bits = segs(track(readTracks(loaded, edits), "bits"));
    expect(bits.map((s) => [s.id, s.start, s.end, s.title, s.by, s.edited])).toEqual([
      ["bits-1", 0.5, 5.5, "Cold open", "module", ["edges", "title", "tags"]],
      ["bits-3", 11, 17, "Closer", "module", undefined],
      ["o1", 18, 19.5, "Tag", "owner", undefined],
    ]);
    // The body on disk is as the module made it.
    expect(JSON.parse(await readFile(path.join(f.meta, "set.mp4.bits.json"), "utf8"))).toEqual(BITS);
    // Taking a part back: the title goes, the rest stays; taking the last part back drops the edit.
    const back = applyPatch(loaded, edits, { segments: { bits: { "bits-1": { title: null, tags: null, start: 1 } , "bits-2": { removed: false } } } });
    expect(back.segments.bits!["bits-1"]).toEqual({ was: { start: 1, end: 5, title: "Opener" }, start: 1, end: 5.5 });
    expect(back.segments.bits!["bits-2"]).toBeUndefined();
    expect(applyPatch(loaded, back, { segments: { bits: { "bits-1": null } } }).segments).toEqual({});
  });

  it("changes and drops a segment the owner drew by its own id, numbering the next past it", async () => {
    const f = await fixture();
    const loaded = await load(f);
    let edits = applyPatch(loaded, emptyEdits(REC), { added: { bits: [{ label: "bit", start: 18, end: 19 }, { label: "bit", start: 19, end: 20 }] } });
    edits = applyPatch(loaded, edits, { segments: { bits: { o1: { end: 18.5, title: "Short" }, o2: { removed: true } } } });
    expect(edits.added.bits).toEqual([{ id: "o1", label: "bit", start: 18, end: 18.5, title: "Short" }]);
    expect(applyPatch(loaded, edits, { added: { bits: [{ label: "bit", start: 1, end: 2 }] } }).added.bits!.map((s) => s.id)).toEqual(["o1", "o2"]);
  });

  it("names and links labels, keeping the id the markup uses, and the owner's link wins over the module's", async () => {
    const f = await fixture();
    const loaded = await load(f);
    const edits = await patchOf(f, { labels: { speakers: { S2: { name: "Heckler", link: "P1" } } } });
    expect(edits.labels.speakers!.S2).toEqual({ was: { spans: [[10, 20]] }, name: "Heckler", link: "P1" });
    const r = readTracks(loaded, edits);
    expect(track(r, "speakers").names).toEqual([{ id: "S1", name: null, link: "P1" }, { id: "S2", name: "Heckler", link: "P1" }]);
    // A query naming the owner's name finds the label.
    const heard = answer(r.set, { recording: REC, query: { op: "spans", track: "speakers", labels: ["heckler"] } });
    expect(heard.spans.map((s) => [s.label, s.start, s.end])).toEqual([["S2", 10, 20]]);
    // Words read the names of their speakers track.
    expect(track(r, "words").names.map((n) => n.name)).toEqual([null, "Heckler"]);
  });

  it("refuses what can't be: an unknown track, segment or label, a bad edge, a name taken, a param no query has, a query cycle", async () => {
    const f = await fixture();
    const loaded = await load(f);
    const tries = (patch: Parameters<typeof applyPatch>[2], recipe: NamedTrackQuery[] = []) => () => applyPatch(loaded, emptyEdits(REC), patch, recipe);
    expect(tries({ segments: { nope: {} } })).toThrow(expect.objectContaining({ status: 404 }));
    expect(tries({ segments: { sounds: {} } })).toThrow(/is a curve track, not segments/);
    expect(tries({ segments: { bits: { "bits-9": { title: "x" } } } })).toThrow(expect.objectContaining({ status: 404 }));
    expect(tries({ segments: { bits: { "bits-1": { start: 5, end: 4 } } } })).toThrow(/must start at 0 s or later and end after it starts/);
    expect(tries({ segments: { bits: { "bits-1": { start: 5.5 } } } })).toThrow(/end after it starts/);
    expect(tries({ labels: { speakers: { S9: { name: "x" } } } })).toThrow(expect.objectContaining({ status: 404 }));
    expect(tries({ labels: { speakers: { S1: { name: "s2" } } } })).toThrow(expect.objectContaining({ status: 409 }));
    expect(tries({ labels: { speakers: { S1: { link: "P9" } } } })).toThrow(/No other track has a label "P9"/);
    expect(tries({ params: { laughs: { nope: 1 } } }, [LAUGHS])).toThrow(/has no param "nope"/);
    expect(tries({ params: { missing: { bar: 1 } } })).toThrow(expect.objectContaining({ status: 404 }));
    const a: NamedTrackQuery = { id: "a", handle: "a", returns: "spans", query: { op: "ref", handle: "b" } };
    const b: NamedTrackQuery = { id: "b", handle: "b", returns: "spans", query: { op: "ref", handle: "a" } };
    expect(tries({ queries: { put: [a, b] } })).toThrow(/query cycle/);
    expect(tries({ queries: { put: [{ ...LAUGHS, id: "own" }] } }, [LAUGHS])).toThrow(/two queries are called @laughs/);
  });

  it("keeps the recording's own queries and params, and takes them back; a handle never changes", async () => {
    const f = await fixture();
    const own: NamedTrackQuery = { id: "own-1", handle: "long-bits", returns: "spans", params: { secs: { value: 3 } }, query: { op: "minLength", of: { op: "spans", track: "bits" }, seconds: { param: "secs" } } };
    let edits = await patchOf(f, { queries: { put: [own] }, params: { "long-bits": { secs: 5 } } });
    expect(edits.queries).toEqual([own]);
    expect(edits.params).toEqual({ "long-bits": { secs: 5 } });
    const loaded = await load(f);
    expect(answer(readTracks(loaded, edits).set, { recording: REC, handle: "long-bits" }).spans.map((s) => s.start)).toEqual([11]);
    expect(() => applyPatch(loaded, edits, { queries: { put: [{ ...own, handle: "renamed" }] } })).toThrow(/keeps its handle/);
    edits = applyPatch(loaded, edits, { params: { "long-bits": { secs: null } } });
    expect(edits.params).toEqual({});
    edits = applyPatch(loaded, edits, { queries: { remove: ["long-bits"] } });
    expect(edits.queries).toEqual([]);
  });

  it("writes to the store at recording-edits/<folder>/<file>.json and reads it back, empty when there is none", async () => {
    const f = await fixture();
    expect(await readEdits(f.store, REC)).toEqual(emptyEdits(REC));
    const edits = await patchOf(f, { labels: { speakers: { S1: { name: "Host" } } } });
    await writeEdits(f.store, edits);
    expect(JSON.parse(await readFile(path.join(f.store.root, "recording-edits", "devlog", "set.mp4.json"), "utf8"))).toEqual(edits);
    expect(await readEdits(f.store, REC)).toEqual(edits);
  });
});

describe("finding the edits again after a run", () => {
  const edited = async (f: Awaited<ReturnType<typeof fixture>>) =>
    patchOf(f, {
      segments: { bits: { "bits-1": { title: "Cold open" }, "bits-2": { end: 9.5 }, "bits-3": { removed: true } } },
      labels: { speakers: { S2: { name: "Heckler" } } },
      added: { bits: [{ label: "bit", start: 18, end: 19 }] },
      params: { laughs: { bar: 0.4 } },
    }, [LAUGHS]).then((e) => ({ ...e, queries: [{ ...LAUGHS, id: "own", handle: "mine" }] }));

  it("keeps an edit on its segment when the body is the same", async () => {
    const f = await fixture();
    const edits = await edited(f);
    expect(relay(await load(f), edits)).toEqual(edits);
  });

  it("follows an edit to the segment that took its place, by id and then by time overlap, and puts the rest in lost", async () => {
    const f = await fixture();
    const edits = await edited(f);
    // A re-run renumbered: ids shift by one and the times moved a little. Opener is now bits-2 (1.2–5.2), Middle is bits-3 (7.1–9.1), and Closer is gone.
    const rerun: Segment[] = [
      { id: "bits-1", label: "bit", start: 30, end: 33, title: "New" },
      { id: "bits-2", label: "bit", start: 1.2, end: 5.2, title: "Opener" },
      { id: "bits-3", label: "bit", start: 7.1, end: 9.1, title: "Middle" },
    ];
    await f.write("set.mp4.bits.json", rerun);
    const loaded = await load(f);
    const next = relay(loaded, edits);
    expect(Object.keys(next.segments.bits!).sort()).toEqual(["bits-2", "bits-3"]);
    expect(next.segments.bits!["bits-2"]).toMatchObject({ title: "Cold open", was: { start: 1.2, end: 5.2, title: "Opener" } });
    expect(next.segments.bits!["bits-3"]).toMatchObject({ end: 9.5, was: { start: 7.1, end: 9.1 } });
    expect(next.lost).toEqual([{ track: "bits", segment: "bits-3", was: { start: 11, end: 17, title: "Closer" }, edit: { removed: true } }]);
    // The owner's own segment, params and queries are never touched.
    expect(next.added).toEqual(edits.added);
    expect(next.params).toEqual(edits.params);
    expect(next.queries).toEqual(edits.queries);
    // Read: the edits ride the new ids, the new segment is untouched, and lost shows on the track.
    const r = readTracks(loaded, edits);
    const bits = segs(track(r, "bits"));
    expect(bits.map((s) => [s.id, s.title, s.end])).toEqual([["bits-2", "Cold open", 5.2], ["bits-3", "Middle", 9.5], ["o1", undefined, 19], ["bits-1", "New", 33]]);
    expect(track(r, "bits")).toMatchObject({ lost: [{ segment: "bits-3" }] });
    expect(r.edits.lost).toHaveLength(1);
  });

  it("does not move an edit to a segment that overlaps it by less than half, and lets two edits not share one", async () => {
    const f = await fixture();
    const edits = await patchOf(f, { segments: { bits: { "bits-1": { title: "A" }, "bits-2": { title: "B" } } } });
    // One new segment covers Opener (1–5) and Middle (7–9) in part: it goes to the better overlap, the other is lost.
    await f.write("set.mp4.bits.json", [{ id: "bits-7", label: "bit", start: 0.5, end: 6, title: "Long" }]);
    const next = relay(await load(f), edits);
    expect(Object.keys(next.segments.bits!)).toEqual(["bits-7"]);
    expect(next.segments.bits!["bits-7"]!.title).toBe("A");
    expect(next.lost!.map((l) => l.segment)).toEqual(["bits-2"]);
  });

  it("follows a label edit to the label whose spans cover its old ones, and loses it when none does", async () => {
    const f = await fixture();
    const edits = await edited(f);
    // The diarization swapped its numbering: S2 is now the first half.
    await f.write("set.mp4.speakers.json", [{ id: "speakers-1", label: "S2", start: 0, end: 10 }, { id: "speakers-2", label: "S1", start: 10, end: 20 }]);
    const next = relay(await load(f), edits);
    expect(Object.keys(next.labels.speakers!)).toEqual(["S1"]);
    expect(next.labels.speakers!.S1).toMatchObject({ name: "Heckler", was: { spans: [[10, 20]] } });
    // Then the second speaker is not there at all.
    await f.write("set.mp4.speakers.json", [{ id: "speakers-1", label: "S1", start: 0, end: 4 }]);
    await f.index(heads());
    const gone = relay(await load(f), edits);
    expect(gone.labels.speakers).toBeUndefined();
    expect(gone.lost).toEqual([{ track: "speakers", label: "S2", was: { spans: [[10, 20]] }, edit: { name: "Heckler" } }]);
  });

  it("leaves an edit alone while its track isn't there, so a run that failed half way loses nothing", async () => {
    const f = await fixture();
    const edits = await edited(f);
    await f.index(heads().filter((h) => h.id !== "bits" && h.id !== "speakers"));
    const next = relay(await load(f), edits);
    expect(next).toEqual(edits);
  });

  it("reports lost edits already kept, and adds to them", async () => {
    const f = await fixture();
    const kept = { ...(await patchOf(f, { segments: { bits: { "bits-3": { title: "Gone" } } } })), lost: [{ track: "bits", segment: "old", was: { start: 0, end: 1 }, edit: { title: "x" } }] };
    await f.write("set.mp4.bits.json", [{ id: "bits-1", label: "bit", start: 1, end: 5, title: "Opener" }]);
    expect(relay(await load(f), kept).lost!.map((l) => l.segment)).toEqual(["old", "bits-3"]);
  });
});

describe("a query read from a saved one on the recording", () => {
  it("reads a recipe query and the recording's own, the own first, and refuses a curve where spans are wanted", async () => {
    const f = await fixture();
    const loaded = await load(f);
    const curve: NamedTrackQuery = { id: "c", handle: "laugh-level", returns: "curve", query: { op: "channel", track: "sounds", label: "Laughter" } };
    const set = readTracks(loaded, emptyEdits(REC), [LAUGHS, curve]).set;
    expect(set.queries!.map((q) => q.handle)).toEqual(["laughs", "laugh-level"]);
    expect(evaluateNamed("laughs", set).result).toHaveLength(2);
    expect(() => answer(set, { recording: REC, handle: "laugh-level" })).toThrow(/returns a curve/);
  });
});
