import { readFile } from "node:fs/promises";
import path from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { NamedTrackQuery, QueryAnswer, TrackEdits } from "@homestudio/contract/tracks";
import { registerTrackRoutes, relayEdits, type TracksListing } from "../src/tracks/routes";
import { BITS, bytesOf, fixture, heads, LAUGHS, laughter, REC } from "./tracks-fixtures";

/** The tracks routes on a bare Fastify app over a temp store and a temp library folder with hand-written sidecars. */

const IN = `/api/library/recordings/${REC}/tracks`;

async function setup(recipe: NamedTrackQuery[] = []) {
  const f = await fixture();
  const app = Fastify();
  registerTrackRoutes(app, { library: f.library, store: f.store, recipeQueries: () => recipe });
  await app.ready();
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => app.inject({ method, url: `${IN}${url}`, payload: payload as never });
  const edits = (): Promise<TrackEdits> => readFile(path.join(f.store.root, "recording-edits", "devlog", "set.mp4.json"), "utf8").then((t) => JSON.parse(t) as TrackEdits);
  return { f, app, call, edits };
}

describe("reading a recording's tracks", () => {
  it("lists the index with the owner's names and counts, and the queries a ref may name", async () => {
    const { call } = await setup([LAUGHS]);
    const res = await call("GET", "");
    expect(res.statusCode).toBe(200);
    const listing = res.json() as TracksListing;
    expect(listing).toMatchObject({ recording: REC, seconds: 20, params: {}, lost: [], problems: [], queries: [{ handle: "laughs" }] });
    expect(listing.tracks.map((t) => [t.id, t.kind, t.count])).toEqual([["sounds", "curve", undefined], ["bits", "segments", 3], ["speakers", "segments", 2], ["people", "regions", 600], ["words", "words", 5]]);
    expect(listing.tracks[0]).toMatchObject({ hop: 0.04, frames: 500, labels: ["Laughter", "Applause"], made: { capability: "sounds" } });
    expect(Object.keys(listing.read)).toContain("edits");
  });

  it("answers one track as read, by kind, and 404s for one that isn't there or a recording the library hasn't", async () => {
    const { app, call } = await setup();
    expect(((await call("GET", "/bits")).json() as { segments: { id: string; by: string }[] }).segments.map((s) => [s.id, s.by])).toEqual([["bits-1", "module"], ["bits-2", "module"], ["bits-3", "module"]]);
    expect((await call("GET", "/people")).json()).toMatchObject({ kind: "regions", data: { fps: 30, rows: expect.any(Array) } });
    const words = (await call("GET", "/words")).json() as { transcript: { words: { id: string; speaker: string }[] } };
    expect(words.transcript.words.map((w) => w.speaker)).toEqual(["S1", "S1", "S2", "S2", "room"]);
    expect((await call("GET", "/nope")).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/library/recordings/devlog/other.mp4/tracks" })).statusCode).toBe(404);
  });

  it("answers a recording nothing has prepped with no tracks", async () => {
    const f = await fixture(true);
    const app = Fastify();
    registerTrackRoutes(app, { library: f.library, store: f.store });
    expect((await app.inject({ method: "GET", url: IN })).json()).toMatchObject({ tracks: [], queries: [], lost: [] });
  });

  it("sends a channel's bytes whole, or its min and max per bin over a stretch", async () => {
    const { call } = await setup();
    const whole = await call("GET", "/sounds/curve/Laughter");
    expect(whole.headers["content-type"]).toBe("application/octet-stream");
    expect(whole.headers["x-curve-frames"]).toBe("500");
    expect([...whole.rawPayload]).toEqual([...bytesOf([laughter()])]);
    const binned = (await call("GET", "/sounds/curve/Laughter?bins=10&from=0&to=20")).json() as { bins: number; max: number[]; min: number[]; from: number; to: number };
    expect(binned).toMatchObject({ bins: 10, from: 0, to: 20 });
    // 2 s a bin: 2–4 s is the second bin, 8–8.4 s the fifth, 12–16 s the seventh and eighth.
    expect(binned.max).toEqual([0, 0.902, 0, 0, 0.902, 0, 0.502, 0.502, 0, 0]);
    const part = (await call("GET", "/sounds/curve/Laughter?bins=2&from=2&to=4")).json() as { max: number[]; from: number; to: number };
    expect(part).toMatchObject({ from: 2, to: 4, max: [0.902, 0.902] });
    expect((await call("GET", "/sounds/curve/Nope")).statusCode).toBe(404);
    expect((await call("GET", "/bits/curve/bit")).statusCode).toBe(404);
    expect((await call("GET", "/sounds/curve/Laughter?bins=0")).statusCode).toBe(400);
  });
});

describe("querying", () => {
  it("reads a saved query at two bars from the same bodies, and an ad-hoc one", async () => {
    const { call } = await setup([LAUGHS]);
    const at = async (params?: Record<string, number>) => (await call("POST", "/query", { handle: "laughs", params })).json() as QueryAnswer;
    const normal = await at();
    expect(normal).toMatchObject({ recording: REC, handle: "laughs", count: 2, params: { bar: 0.6 } });
    expect(normal.spans.map((s) => [s.start, s.end])).toEqual([[2, 4], [8, 8.4]]);
    const lower = await at({ bar: 0.3 });
    expect(lower.count).toBe(3);
    expect(lower.spans[2]).toMatchObject({ start: 12, end: 16 });
    expect(lower.read.sounds).toBe(normal.read.sounds);
    const adhoc = (await call("POST", "/query", { query: { op: "minLength", of: { op: "spans", track: "bits" }, seconds: 3 }, cap: 1 })).json() as QueryAnswer;
    expect(adhoc).toMatchObject({ handle: null, count: 2, truncated: true });
    expect(adhoc.spans.map((s) => s.ids)).toEqual([["bits-1"]]);
  });

  it("refuses what can't be read, with the evaluator's own words", async () => {
    const { call } = await setup([LAUGHS, { id: "c", handle: "level", returns: "curve", query: { op: "channel", track: "sounds", label: "Laughter" } }]);
    expect((await call("POST", "/query", {})).statusCode).toBe(400);
    expect((await call("POST", "/query", { handle: "laughs", query: { op: "spans", track: "bits" } })).statusCode).toBe(400);
    expect((await call("POST", "/query", { handle: "missing" })).json()).toMatchObject({ error: "bad_request", message: 'no query "@missing"' });
    expect((await call("POST", "/query", { handle: "level" })).json()).toMatchObject({ message: expect.stringContaining("returns a curve") });
    expect((await call("POST", "/query", { query: { op: "spans", track: "nope" } })).statusCode).toBe(400);
    expect((await call("POST", "/query", { handle: "laughs", params: { bar: "high" } })).statusCode).toBe(400);
  });
});

describe("the owner's edits", () => {
  it("are kept in the store, laid over the track and read by a query, and the body on disk is as the module made it", async () => {
    const { f, call, edits } = await setup();
    const res = await call("PATCH", "/edits", { segments: { bits: { "bits-1": { start: 0.5, title: "Cold open" }, "bits-2": { removed: true } } }, added: { bits: [{ label: "bit", start: 18, end: 19 }] }, labels: { speakers: { S2: { name: "Heckler" } } } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ recording: REC, segments: { bits: { "bits-1": { start: 0.5, title: "Cold open" } } } });
    expect(await edits()).toMatchObject({ added: { bits: [{ id: "o1" }] }, labels: { speakers: { S2: { name: "Heckler" } } } });
    const bits = (await call("GET", "/bits")).json() as { segments: { id: string; start: number; title?: string; by: string; edited?: string[] }[] };
    expect(bits.segments.map((s) => [s.id, s.start, s.title, s.by, s.edited])).toEqual([["bits-1", 0.5, "Cold open", "module", ["edges", "title"]], ["bits-3", 11, "Closer", "module", undefined], ["o1", 18, undefined, "owner", undefined]]);
    const answer = (await call("POST", "/query", { query: { op: "spans", track: "speakers", labels: ["heckler"] } })).json() as QueryAnswer;
    expect(answer.spans.map((s) => [s.label, s.start])).toEqual([["S2", 10]]);
    expect(JSON.parse(await readFile(path.join(f.meta, "set.mp4.bits.json"), "utf8"))).toEqual(BITS);
    // The edits' version is in what a query says it read, and moves when they do.
    const before = (await call("POST", "/query", { query: { op: "spans", track: "bits" } })).json() as QueryAnswer;
    await call("PATCH", "/edits", { segments: { bits: { "bits-3": { title: "Last" } } } });
    expect(((await call("POST", "/query", { query: { op: "spans", track: "bits" } })).json() as QueryAnswer).read.edits).not.toBe(before.read.edits);
  });

  it("keep a bar on the recording, whether the query is the recipe's or its own, and the same GET then answers by that bar", async () => {
    const { call, edits } = await setup([LAUGHS]);
    expect(((await call("POST", "/query", { handle: "laughs" })).json() as QueryAnswer).count).toBe(2);
    expect((await call("PATCH", "/edits", { params: { laughs: { bar: 0.3 } } })).statusCode).toBe(200);
    expect((await call("POST", "/query", { handle: "laughs" })).json()).toMatchObject({ count: 3, params: { bar: 0.3 } });
    expect(((await call("GET", "")).json() as TracksListing).params).toEqual({ laughs: { bar: 0.3 } });
    expect((await call("PATCH", "/edits", { params: { laughs: { bar: null } } })).statusCode).toBe(200);
    expect((await call("POST", "/query", { handle: "laughs" })).json()).toMatchObject({ count: 2 });
    const own = { id: "own", handle: "long-bits", returns: "spans", params: { secs: { value: 3 } }, query: { op: "minLength", of: { op: "spans", track: "bits" }, seconds: { param: "secs" } } };
    expect((await call("PATCH", "/edits", { queries: { put: [own] } })).statusCode).toBe(200);
    expect((await edits()).queries).toEqual([own]);
    expect(((await call("GET", "")).json() as TracksListing).queries.map((q) => q.handle)).toEqual(["long-bits", "laughs"]);
    expect((await call("POST", "/query", { handle: "long-bits", params: { secs: 5 } })).json()).toMatchObject({ count: 1 });
    expect((await call("PATCH", "/edits", { queries: { remove: ["long-bits"] } })).statusCode).toBe(200);
    expect((await call("POST", "/query", { handle: "long-bits" })).statusCode).toBe(400);
  });

  it("refuse a query that can't be read on this recording, or that names a handle the recipe has, and keep what was there", async () => {
    const { call, edits } = await setup([LAUGHS]);
    const broken = { id: "b", handle: "broken", returns: "spans", query: { op: "spans", track: "nowhere" } };
    expect((await call("PATCH", "/edits", { queries: { put: [broken] } })).json()).toMatchObject({ error: "bad_request", message: 'no track "nowhere" on this recording' });
    expect((await call("PATCH", "/edits", { queries: { put: [{ ...LAUGHS, id: "mine" }] } })).statusCode).toBe(400);
    await expect(edits()).rejects.toThrow();
  });

  it("answer a bad patch with what is wrong and write nothing", async () => {
    const { call, edits } = await setup();
    expect((await call("PATCH", "/edits", {})).statusCode).toBe(400);
    expect((await call("PATCH", "/edits", { nope: 1 })).statusCode).toBe(400);
    expect((await call("PATCH", "/edits", { segments: { bits: { "bits-1": { start: 6, end: 5 } } } })).json()).toMatchObject({ error: "bad_request" });
    expect((await call("PATCH", "/edits", { segments: { gone: { x: {} } } })).statusCode).toBe(404);
    expect((await call("PATCH", "/edits", { labels: { speakers: { S1: { name: "S2" } } } })).statusCode).toBe(409);
    await expect(edits()).rejects.toThrow();
  });

  it("are found again when a body changes: moved by overlap, listed as lost on the tracks until let go", async () => {
    const { f, call, edits } = await setup();
    await call("PATCH", "/edits", { segments: { bits: { "bits-1": { title: "Cold open" }, "bits-3": { title: "Last" } } } });
    // The module ran again: Opener moved to bits-2 a little, and Closer is gone.
    await f.write("set.mp4.bits.json", [{ id: "bits-1", label: "bit", start: 30, end: 33 }, { id: "bits-2", label: "bit", start: 1.2, end: 5.2, title: "Opener" }]);
    const bits = (await call("GET", "/bits")).json() as { segments: { id: string; title?: string }[]; lost: { segment: string; was: unknown }[] };
    expect(bits.segments.map((s) => [s.id, s.title])).toEqual([["bits-2", "Cold open"], ["bits-1", undefined]]);
    expect(bits.lost).toEqual([{ track: "bits", segment: "bits-3", was: { start: 11, end: 17, title: "Closer" }, edit: { title: "Last" } }]);
    const listing = (await call("GET", "")).json() as TracksListing;
    expect(listing.lost).toHaveLength(1);
    expect(listing.tracks.find((t) => t.id === "bits")).toMatchObject({ lost: [{ segment: "bits-3" }] });
    // Reading wrote nothing: the store still says what the owner said.
    expect((await edits()).lost).toBeUndefined();
    expect(Object.keys((await edits()).segments.bits!).sort()).toEqual(["bits-1", "bits-3"]);
    // A write (or a run's relay) keeps the relaid edits, lost among them; a later read says the same.
    await call("PATCH", "/edits", { labels: { speakers: { S1: { name: "Host" } } } });
    expect(Object.keys((await edits()).segments.bits!)).toEqual(["bits-2"]);
    expect((await edits()).lost).toHaveLength(1);
    expect(((await call("GET", "")).json() as TracksListing).lost).toHaveLength(1);
    // Letting them go.
    const gone = await call("DELETE", "/edits/lost");
    expect(gone.statusCode).toBe(200);
    expect((await edits()).lost).toBeUndefined();
    expect(((await call("GET", "")).json() as TracksListing).lost).toEqual([]);
    expect((await edits()).segments.bits!["bits-2"]).toMatchObject({ title: "Cold open" });
  });

  it("are found again after a run with relayEdits, which writes nothing when nothing moved", async () => {
    const { f, call, edits } = await setup();
    await call("PATCH", "/edits", { segments: { bits: { "bits-3": { title: "Last" } } } });
    const deps = { library: f.library, store: f.store };
    const kept = await readFile(path.join(f.store.root, "recording-edits", "devlog", "set.mp4.json"), "utf8");
    expect((await relayEdits(deps, REC)).lost).toBeUndefined();
    expect(await readFile(path.join(f.store.root, "recording-edits", "devlog", "set.mp4.json"), "utf8")).toBe(kept);
    await f.write("set.mp4.bits.json", []);
    expect((await relayEdits(deps, REC)).lost).toHaveLength(1);
    expect((await edits()).lost).toHaveLength(1);
    // A run that failed half way: the track isn't in the index, and the edit waits for it.
    await call("DELETE", "/edits/lost");
    await f.write("set.mp4.bits.json", BITS);
    await call("PATCH", "/edits", { segments: { bits: { "bits-3": { title: "Last" } } } });
    await f.index(heads().filter((h) => h.id !== "bits"));
    expect((await relayEdits(deps, REC)).segments.bits!["bits-3"]).toMatchObject({ title: "Last" });
  });

  it("a recording with no edits has no file, and DELETE lost on it is harmless", async () => {
    const { call } = await setup();
    const res = (await call("DELETE", "/edits/lost")).json() as TrackEdits;
    expect(res).toMatchObject({ recording: REC, segments: {}, queries: [] });
    expect(res).not.toHaveProperty("lost");
  });
});
