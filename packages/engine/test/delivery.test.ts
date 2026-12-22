import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDelivery, SentVideo } from "@homestudio/contract/api";
import { appendSent, metadataFor } from "../src/compositions/delivery";
import type { EditEntry } from "../src/compositions/edits";
import { CompositionFolders } from "../src/compositions/record";
import { resolveConfig } from "../src/config";
import { ProducerFiles } from "../src/producer-files";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * What a composition goes out as, and which of its renders goes (HomeStudio#118): one record for the video,
 * not one per take, kept in its folder (`delivery.json`). The point of the feature is that picking the take
 * that ships is NOT an edit: it doesn't change the cut, so it must leave the composition's history alone.
 */

let engine: Engine;
let root: string;

beforeEach(async () => {
  const made = await makeProducer();
  root = await makeStore();
  const config = resolveConfig({ port: 80, store: root, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  const made2 = await call("POST", "/api/compositions", { name: "cut", shots: [{ producer: "t", shot: "alpha" }] });
  expect(made2.statusCode, made2.body).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

const delivery = async (edit?: unknown): Promise<CompositionDelivery> => {
  const res = edit === undefined ? await call("GET", "/api/compositions/cut/delivery") : await call("PUT", "/api/compositions/cut/delivery", edit);
  expect(res.statusCode, res.body).toBe(200);
  return JSON.parse(res.body) as CompositionDelivery;
};

/** The composition's edit log, read from its folder. The answer of the route that names the folder must be a 200: a helper that read nothing on a failure would pass the "is not an edit" tests whatever happened. */
const edits = async (): Promise<EditEntry[]> => {
  const res = await call("GET", "/api/compositions/cut");
  expect(res.statusCode, res.body).toBe(200);
  const { folder } = JSON.parse(res.body) as { folder: string };
  const text = await readFile(path.join(folder, "edits.jsonl"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as EditEntry);
};

describe("a composition's delivery", () => {
  it("is measured by a log that does grow for a real edit, so the not-an-edit checks below can fail", async () => {
    const before = await edits();
    const detail = (await call("GET", "/api/compositions/cut")).json() as { shotsInOrder: Array<{ slot: string }> };
    const slot = detail.shotsInOrder[0]!.slot;
    const res = await engine.app.inject({ method: "PUT", url: `/api/compositions/cut/scenes/${slot}/speed`, payload: { rate: 0.5 } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await edits()).length).toBeGreaterThan(before.length);
  });

  it("is empty until something is written, and keeps only what each change names", async () => {
    expect(await delivery()).toEqual({ title: "", description: "", tags: [], record: "", fields: [], destinations: [], ships: {}, formats: {}, madeForKids: false, categoryId: "28", sent: [], updatedAt: null });

    const first = await delivery({ title: "The teaser", tags: ["launch", " launch ", "q4"] });
    expect(first.title).toBe("The teaser");
    // Tags are trimmed, and a repeat is dropped.
    expect(first.tags).toEqual(["launch", "q4"]);
    expect(first.updatedAt).not.toBeNull();

    // What a change doesn't name is left as it was.
    const second = await delivery({ record: "https://crm.example.com/1" });
    expect(second.title).toBe("The teaser");
    expect(second.tags).toEqual(["launch", "q4"]);
    expect(second.record).toBe("https://crm.example.com/1");
    // And it is read back from the folder, not held in the engine.
    expect(await delivery()).toEqual(second);
  });

  it("picks the take that ships per format, and ships none again", async () => {
    const picked = await delivery({ ships: { "16x9": "20261018-200041-v5" } });
    expect(picked.ships).toEqual({ "16x9": "20261018-200041-v5" });

    // Another format is its own pick; the first is left alone.
    const both = await delivery({ ships: { "9x16": "20261018-210000-v6" } });
    expect(both.ships).toEqual({ "16x9": "20261018-200041-v5", "9x16": "20261018-210000-v6" });

    const fewer = await delivery({ ships: { "16x9": null } });
    expect(fewer.ships).toEqual({ "9x16": "20261018-210000-v6" });
  });

  it("is not an edit: writing it leaves the composition's history where it was", async () => {
    const before = await edits();
    await delivery({ title: "The teaser", ships: { "16x9": "20261018-200041-v5" } });
    await delivery({ description: "What it says where it is posted" });
    // A later read of the composition is the one that would notice a change behind the engine's back.
    expect((await call("GET", "/api/compositions/cut")).statusCode).toBe(200);
    await delivery({ record: "https://crm.example.com/1" });
    const after = await edits();
    expect(after.length).toBe(before.length);
    expect(after.some((e) => e.kind === "outside")).toBe(false);
  });

  it("refuses what it can't keep: a render that is a path, an unknown destination, a tag too long", async () => {
    const path_ = await call("PUT", "/api/compositions/cut/delivery", { ships: { "16x9": "../../etc/passwd" } });
    expect(path_.statusCode).toBe(400);
    expect(path_.body).toContain("isn't a render of 16x9");

    const format = await call("PUT", "/api/compositions/cut/delivery", { ships: { "../x": "20261018-200041-v5" } });
    expect(format.statusCode).toBe(400);

    const destination = await call("PUT", "/api/compositions/cut/delivery", { destinations: ["myspace"] });
    expect(destination.statusCode).toBe(400);

    const tag = await call("PUT", "/api/compositions/cut/delivery", { tags: ["x".repeat(60)] });
    expect(tag.statusCode).toBe(400);

    // Nothing of a refused change is kept.
    expect(await delivery()).toMatchObject({ ships: {}, destinations: [], tags: [] });
  });

  it("is a composition's own: a name with no composition is a 404", async () => {
    expect((await call("GET", "/api/compositions/nothing/delivery")).statusCode).toBe(404);
    expect((await call("PUT", "/api/compositions/nothing/delivery", { title: "x" })).statusCode).toBe(404);
  });
});

describe("a composition's delivery, per format", () => {
  it("keeps a format's own words beside another's, and takes one away with null", async () => {
    await delivery({ formats: { "9x16": { title: "Short title", tags: ["short"] } } });
    const both = await delivery({ formats: { "16x9": { description: "The long one" } } });
    expect(both.formats).toEqual({
      "9x16": { title: "Short title", description: "", tags: ["short"] },
      "16x9": { title: "", description: "The long one", tags: [] },
    });

    // Naming a field of a format changes that field and leaves the format's others as they were.
    const more = await delivery({ formats: { "9x16": { description: "Now with a description" } } });
    expect(more.formats["9x16"]).toEqual({ title: "Short title", description: "Now with a description", tags: ["short"] });
    expect(more.formats["16x9"]).toEqual(both.formats["16x9"]);

    const fewer = await delivery({ formats: { "9x16": null } });
    expect(Object.keys(fewer.formats)).toEqual(["16x9"]);
    expect(await delivery()).toEqual(fewer);
  });

  it("holds a format's words to the caps the shared ones keep", async () => {
    const title = await call("PUT", "/api/compositions/cut/delivery", { formats: { "9x16": { title: "x".repeat(201) } } });
    expect(title.statusCode).toBe(400);
    const description = await call("PUT", "/api/compositions/cut/delivery", { formats: { "9x16": { description: "x".repeat(2001) } } });
    expect(description.statusCode).toBe(400);
    const tag = await call("PUT", "/api/compositions/cut/delivery", { formats: { "9x16": { tags: ["x".repeat(60)] } } });
    expect(tag.statusCode).toBe(400);
    const tags = await call("PUT", "/api/compositions/cut/delivery", { formats: { "9x16": { tags: Array.from({ length: 31 }, (_, i) => `t${i}`) } } });
    expect(tags.statusCode).toBe(400);
    const format = await call("PUT", "/api/compositions/cut/delivery", { formats: { "../x": { title: "x" } } });
    expect(format.statusCode).toBe(400);
    expect((await delivery()).formats).toEqual({});
  });

  it("keeps whether it is made for kids and its category, and refuses a category that isn't a number", async () => {
    const said = await delivery({ madeForKids: true, categoryId: "22" });
    expect(said).toMatchObject({ madeForKids: true, categoryId: "22" });

    for (const categoryId of ["gaming", "2 8", "-1", "", "28; drop"]) {
      const refused = await call("PUT", "/api/compositions/cut/delivery", { categoryId });
      expect(refused.statusCode, categoryId).toBe(400);
    }
    expect((await call("PUT", "/api/compositions/cut/delivery", { madeForKids: "yes" })).statusCode).toBe(400);
    expect(await delivery()).toMatchObject({ madeForKids: true, categoryId: "22" });
  });

  it("does not take what has been sent from the owner: a body that carries it is refused", async () => {
    const sent: SentVideo = { destination: "youtube", format: "16x9", render: "20261018-200041-v5", videoId: "abc", url: "https://youtu.be/abc", at: "2026-10-21T10:00:00.000Z" };
    const res = await call("PUT", "/api/compositions/cut/delivery", { sent: [sent] });
    expect(res.statusCode).toBe(400);
    expect((await delivery()).sent).toEqual([]);
  });

  it("is still not an edit when it is a format's words, a category or what was sent", async () => {
    const before = await edits();
    await delivery({ formats: { "9x16": { title: "Short" } }, madeForKids: true, categoryId: "22" });
    await appendSent(folders(), "cut", [sentOf("abc")]);
    expect((await call("GET", "/api/compositions/cut")).statusCode).toBe(200);
    const after = await edits();
    expect(after.length).toBe(before.length);
    expect(after.some((e) => e.kind === "outside")).toBe(false);
  });
});

describe("what a format goes out with", () => {
  const base = (over: Partial<CompositionDelivery>): CompositionDelivery => ({
    title: "", description: "", tags: [], record: "", fields: [], destinations: [], ships: {}, formats: {}, madeForKids: false, categoryId: "28", sent: [], updatedAt: null, ...over,
  });

  it("falls back from the format's own to the shared to the composition's, field by field", () => {
    const d = base({ title: "Shared title", tags: ["shared"], formats: { "9x16": { title: "Short title", description: "", tags: [] } } });
    // Its own title; no description of its own or shared, so the composition's about; the shared tags.
    expect(metadataFor(d, "9x16", "Composition", "About it")).toEqual({ title: "Short title", description: "About it", tags: ["shared"] });
    // A format with no entry says it all the shared way.
    expect(metadataFor(d, "16x9", "Composition", "About it")).toEqual({ title: "Shared title", description: "About it", tags: ["shared"] });
    // Nothing said anywhere is the composition's own, and no tags.
    expect(metadataFor(base({}), "16x9", "Composition", "About it")).toEqual({ title: "Composition", description: "About it", tags: [] });
    // A format's own tags win over the shared ones, and its own description over the shared one.
    const own = base({ description: "Shared", tags: ["shared"], formats: { "1x1": { title: "", description: "Square", tags: ["square"] } } });
    expect(metadataFor(own, "1x1", "Composition", "About it")).toEqual({ title: "Composition", description: "Square", tags: ["square"] });
  });

  it("hands back lists nobody else holds", () => {
    const d = base({ tags: ["shared"] });
    metadataFor(d, "16x9", "c", "a").tags.push("changed");
    expect(d.tags).toEqual(["shared"]);
  });
});

const sentOf = (videoId: string, over: Partial<SentVideo> = {}): SentVideo => ({
  destination: "youtube", format: "16x9", render: "20261018-200041-v5", videoId, url: `https://youtu.be/${videoId}`, at: "2026-10-21T10:00:00.000Z", ...over,
});

/** The folders the engine writes a delivery with, as the upload will reach them: the store is the engine's own, and nothing else is shared. */
const folders = () => new CompositionFolders(new Store(root), () => null, new ProducerFiles(new Store(root)), "ffmpeg", async (name) => ({ name }) as never);

describe("what has been sent", () => {
  it("is added to and never replaced: a video sent again keeps the first one's link", async () => {
    const first = await appendSent(folders(), "cut", [sentOf("abc")]);
    expect(first.sent).toEqual([sentOf("abc")]);
    expect(first.updatedAt).not.toBeNull();

    // The same render sent again is a second video, and the first is still there.
    const second = await appendSent(folders(), "cut", [sentOf("def"), sentOf("ghi", { format: "9x16", render: "20261018-210000-v6" })]);
    expect(second.sent.map((v) => v.videoId)).toEqual(["abc", "def", "ghi"]);
    // And it is what the route reads back from the folder.
    expect(await delivery()).toEqual(second);
  });

  it("is left alone by an edit of the rest of the delivery", async () => {
    await appendSent(folders(), "cut", [sentOf("abc")]);
    const edited = await delivery({ title: "A new title", formats: { "9x16": { title: "Short" } }, ships: { "16x9": "20261018-200041-v5" } });
    expect(edited.sent).toEqual([sentOf("abc")]);
    const later = await appendSent(folders(), "cut", [sentOf("def")]);
    expect(later).toMatchObject({ title: "A new title", ships: { "16x9": "20261018-200041-v5" } });
    expect(later.sent.map((v) => v.videoId)).toEqual(["abc", "def"]);
  });

  it("keeps none of a batch with a video that isn't one, and says what is missing from it", async () => {
    await appendSent(folders(), "cut", [sentOf("abc")]);
    for (const bad of [sentOf("x", { videoId: "" }), sentOf("x", { render: "../../etc" }), sentOf("x", { format: "../x" }), sentOf("x", { destination: "myspace" as never }), { ...sentOf("x"), at: undefined } as never]) {
      await expect(appendSent(folders(), "cut", [sentOf("good"), bad])).rejects.toMatchObject({ status: 400 });
    }
    expect((await delivery()).sent.map((v) => v.videoId)).toEqual(["abc"]);
  });

  it("is a composition's own: a name with no composition is a 404, and writes nothing", async () => {
    await expect(appendSent(folders(), "nothing", [sentOf("abc")])).rejects.toMatchObject({ status: 404 });
  });

  it("carries through a sent entry it can't read, when the rest is written or more is added", async () => {
    // One the validator rejects (a destination this version doesn't know) beside a good one: both are videos that exist.
    const odd = { destination: "vimeo", format: "16x9", render: "20261018-200041-v5", videoId: "zzz", url: "https://vimeo.example/zzz", at: "2026-10-20T10:00:00.000Z" };
    const file = path.join(folders().folder("cut"), "delivery.json");
    const rawSent = async () => (JSON.parse(await readFile(file, "utf8")) as { delivery: { sent: unknown[] } }).delivery.sent;
    const written = { version: 1, delivery: { title: "", description: "", tags: [], record: "", fields: [], destinations: [], ships: {}, sent: [sentOf("abc"), odd], updatedAt: null } };
    await writeFile(file, JSON.stringify(written));

    // What is shown is what is understood; what is kept is all of it.
    expect((await delivery()).sent).toEqual([sentOf("abc")]);
    await delivery({ title: "Something unrelated" });
    expect(await rawSent()).toEqual([sentOf("abc"), odd]);

    await appendSent(folders(), "cut", [sentOf("def")]);
    expect(await rawSent()).toEqual([sentOf("abc"), odd, sentOf("def")]);
  });

  it("reads an older file as it is: nothing sent, no format words, the default category", async () => {
    // Written before a delivery had any of this, by the version that made it (HomeStudio#118).
    const older = { version: 1, delivery: { title: "Old", description: "", tags: ["a"], record: "", fields: [], destinations: ["youtube"], ships: {}, updatedAt: "2026-10-01T00:00:00.000Z" } };
    await writeFile(path.join(folders().folder("cut"), "delivery.json"), JSON.stringify(older));
    expect(await delivery()).toEqual({ ...older.delivery, formats: {}, madeForKids: false, categoryId: "28", sent: [] });
  });
});
