import { readFile } from "node:fs/promises";
import path from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { patchLabel, type TrackEdits } from "@homestudio/contract/tracks";
import { editing } from "../src/compositions/edits";
import { stacksFile, TrackEditHistory } from "../src/tracks/history";
import { Store } from "../src/store";
import { registerTrackRoutes, relayEdits } from "../src/tracks/routes";
import { fixture, LAUGHS, REC } from "./tracks-fixtures";

/** Undo and the log for the owner's track edits: the routes over a throwaway store and library. */

const IN = `/api/library/recordings/${REC}/tracks/edits`;

async function setup() {
  const f = await fixture();
  return { f, ...(await serve(f, f.store)) };
}

/** The routes over a store, with the recipe's Laughs query (its bar); a new Store on the same folder is an engine that restarted. */
async function serve(f: Awaited<ReturnType<typeof fixture>>, store: Store) {
  const app = Fastify();
  registerTrackRoutes(app, { library: f.library, store, recipeQueries: () => [LAUGHS] });
  await app.ready();
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => app.inject({ method, url: `${IN}${url}`, payload: payload as never });
  const edits = (): Promise<TrackEdits> => readFile(path.join(f.store.root, "recording-edits", "devlog", "set.mp4.json"), "utf8").then((t) => JSON.parse(t) as TrackEdits);
  return { app, call, edits };
}

describe("Undo of the owner's track edits", () => {
  it("takes back a bit's edges, a title and a speaker's name one at a time, and Redo brings each back", async () => {
    const { call, edits } = await setup();
    expect((await call("GET", "/undo")).json()).toEqual({ next: null });
    expect((await call("POST", "/undo")).statusCode).toBe(404);
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 6 } } } });
    await call("PATCH", "", { segments: { bits: { "bits-1": { title: "Cold open" } } } });
    await call("PATCH", "", { labels: { speakers: { S2: { name: "Heckler" } } } });
    expect((await call("GET", "/undo")).json()).toEqual({ next: "a speaker's name" });

    expect((await call("POST", "/undo")).json()).toMatchObject({ undid: "a speaker's name", edits: { labels: {} } });
    expect((await edits()).labels).toEqual({});
    expect((await call("GET", "/redo")).json()).toEqual({ next: "a speaker's name" });
    await call("POST", "/undo");
    expect((await edits()).segments.bits!["bits-1"]).toMatchObject({ end: 6 });
    expect((await edits()).segments.bits!["bits-1"]!.title).toBeUndefined();
    await call("POST", "/undo");
    expect((await edits()).segments).toEqual({});

    expect((await call("POST", "/redo")).json()).toMatchObject({ redid: "a bit's edges" });
    await call("POST", "/redo");
    await call("POST", "/redo");
    expect((await edits()).labels).toMatchObject({ speakers: { S2: { name: "Heckler" } } });
    expect((await edits()).segments.bits!["bits-1"]).toMatchObject({ end: 6, title: "Cold open" });
    expect((await call("POST", "/redo")).statusCode).toBe(404);
  });

  it("drops Redo when a new edit is made after an Undo", async () => {
    const { call } = await setup();
    await call("PATCH", "", { params: {} as never, segments: { bits: { "bits-1": { end: 6 } } } });
    await call("POST", "/undo");
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 7 } } } });
    expect((await call("GET", "/redo")).json()).toEqual({ next: null });
  });

  it("logs each edit, undo and redo, and who made it", async () => {
    const { call } = await setup();
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 6 } } } });
    await call("PATCH", "", { segments: { bits: { "bits-2": { removed: true } } } });
    await call("POST", "/undo");
    await call("POST", "/redo");
    const log = ((await call("GET", "/log")).json() as { entries: { kind: string; label: string; by: string; of?: string; id: string; at: string }[] }).entries;
    expect(log.map((e) => [e.kind, e.label, e.by])).toEqual([
      ["edit", "a bit's edges", "studio"],
      ["edit", "a bit removed", "studio"],
      ["undo", "a bit removed", "studio"],
      ["redo", "a bit removed", "studio"],
    ]);
    expect(log[2]!.of).toBe(log[1]!.id);
    expect(Number.isNaN(Date.parse(log[0]!.at))).toBe(false);
    expect(((await call("GET", "/log?limit=1")).json() as { entries: unknown[] }).entries).toHaveLength(1);
  });

  it("says an agent's tool made an edit when the server's hook says so, and keeps only the newest commands", async () => {
    const { f } = await setup();
    const history = new TrackEditHistory(f.store, { limit: 2 });
    const e = (n: number): TrackEdits => ({ recording: REC, segments: {}, added: {}, labels: {}, params: { q: { bar: n } }, queries: [] });
    await editing.run({ by: "agent", tool: "edit_track" }, () => history.record(REC, "one", e(0), e(1)));
    await history.record(REC, "two", e(1), e(2));
    await history.record(REC, "three", e(2), e(3));
    expect(await history.record(REC, "nothing", e(3), e(3))).toBeNull();
    expect((await history.entries(REC)).map((x) => [x.label, x.by, x.tool])).toEqual([["one", "agent", "edit_track"], ["two", "studio", undefined], ["three", "studio", undefined]]);
    expect(await history.next(REC)).toEqual({ undo: "three", redo: null });
    // The file keeps only those too.
    const kept = JSON.parse((await f.store.readText(stacksFile(REC)))!) as { undo: { label: string }[]; redo: unknown[] };
    expect([kept.undo.map((c) => c.label), kept.redo]).toEqual([["two", "three"], []]);
    await f.store.writeJson("recording-edits/devlog/set.mp4.json", e(3));
    const restarted = new TrackEditHistory(new Store(f.store.root), { limit: 2 });
    await restarted.undo(REC);
    await restarted.undo(REC);
    await expect(restarted.undo(REC)).rejects.toThrow("Nothing to undo");
  });

  it("keeps Undo and Redo through a restart", async () => {
    const { f, call } = await setup();
    await call("PATCH", "", { params: { laughs: { bar: 0.4 } } });
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 6 } } } });
    await call("PATCH", "", { labels: { speakers: { S2: { name: "Heckler" } } } });
    await call("POST", "/undo");

    const again = await serve(f, new Store(f.store.root));
    expect((await again.call("GET", "/undo")).json()).toEqual({ next: "a bit's edges" });
    expect((await again.call("GET", "/redo")).json()).toEqual({ next: "a speaker's name" });
    await again.call("POST", "/undo");
    expect((await again.call("POST", "/undo")).json()).toMatchObject({ undid: "the bar" });
    expect((await again.edits()).params).toEqual({});
    expect((await again.call("POST", "/undo")).statusCode).toBe(404);

    // Undone to the start, the file keeps what Redo brings back, through another restart.
    const third = await serve(f, new Store(f.store.root));
    for (const label of ["the bar", "a bit's edges", "a speaker's name"]) expect((await third.call("POST", "/redo")).json()).toMatchObject({ redid: label });
    expect((await third.edits()).params).toMatchObject({ laughs: { bar: 0.4 } });
    expect((await third.edits()).labels).toMatchObject({ speakers: { S2: { name: "Heckler" } } });
  });

  it("reads a missing, broken or misshapen stacks file as nothing to undo", async () => {
    const { f } = await setup();
    for (const text of [null, "{not json", '"a string"', '{"undo":[{"id":1}],"redo":[]}', '{"undo":[]}']) {
      if (text === null) await f.store.remove(stacksFile(REC));
      else await f.store.writeText(stacksFile(REC), text);
      const history = new TrackEditHistory(new Store(f.store.root));
      expect(await history.next(REC)).toEqual({ undo: null, redo: null });
      await expect(history.undo(REC)).rejects.toThrow("Nothing to undo");
    }
  });

  it("writes nothing over what changed since: a prep run's re-lay lets the stacks go, and a changed file is a 409", async () => {
    const { f, call, edits } = await setup();
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 6 } } } });
    // Some other writer changes the file behind the history.
    await f.store.writeJson("recording-edits/devlog/set.mp4.json", { ...(await edits()), segments: {} });
    expect((await call("POST", "/undo")).statusCode).toBe(409);
    expect((await call("GET", "/undo")).json()).toEqual({ next: null });
    // A run that moves an edit's place (its segment gone from the body) is re-laid and the stacks go with it.
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 6 } } } });
    await f.store.writeJson("recording-edits/devlog/set.mp4.json", { ...(await edits()), segments: { bits: { "bits-9": { was: { start: 50, end: 60 }, end: 61 } } } });
    await relayEdits({ library: f.library, store: f.store }, REC);
    expect((await call("GET", "/undo")).json()).toEqual({ next: null });
    expect((await edits()).lost).toHaveLength(1);
    // And after a restart: the stacks' file went with them.
    expect(await f.store.readText(stacksFile(REC))).toBeNull();
    expect((await (await serve(f, new Store(f.store.root))).call("GET", "/undo")).json()).toEqual({ next: null });
  });

  it("takes back letting lost edits go", async () => {
    const { f, call, edits } = await setup();
    await f.store.writeJson("recording-edits/devlog/set.mp4.json", { ...(await edits().catch(() => ({ recording: REC, segments: {}, added: {}, labels: {}, params: {}, queries: [] }))), segments: { bits: { "bits-9": { was: { start: 50, end: 60 }, end: 61 } } } });
    await call("PATCH", "", { segments: { bits: { "bits-1": { end: 6 } } } });
    expect((await edits()).lost).toHaveLength(1);
    await call("DELETE", "/lost");
    expect((await edits()).lost).toBeUndefined();
    expect((await call("GET", "/undo")).json()).toEqual({ next: "lost edits let go" });
    await call("POST", "/undo");
    expect((await edits()).lost).toHaveLength(1);
  });
});

describe("the words an edit goes by", () => {
  it("says what the patch changed", () => {
    expect(patchLabel({ segments: { bits: { a: { start: 1 } } } })).toBe("a bit's edges");
    expect(patchLabel({ segments: { bits: { a: { title: "x" } } } })).toBe("a title");
    expect(patchLabel({ params: { laughs: { bar: 0.4 } } })).toBe("the bar");
    expect(patchLabel({ labels: { speakers: { S1: { name: "Ben" } } }, params: { laughs: { bar: 0.4 } } })).toBe("a speaker's name and the bar");
    expect(patchLabel({})).toBe("track edit");
  });
});
