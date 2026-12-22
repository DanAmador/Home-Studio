import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, JobsView, RenderJob, RenderRecord } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { EditEntry } from "../src/compositions/edits";
import { editedMessage, refusalOf } from "../src/compositions/studio-bridge";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * HyperFrames' studio API in the engine (ADR 0006): each composition a project, read and patched the way HyperFrames
 * Studio's inspector does in HomeStudio's studio, and what it writes recorded as one change Undo takes back, the studio's in the edit log.
 */

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const make = async (name: string) => {
  const res = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name, shots: [{ producer: "t", shot: "alpha" }] } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as CompositionDetail;
};
/** The composition's edit log, newest first. */
const log = async (name: string): Promise<EditEntry[]> =>
  (await readFile(path.join(store, "compositions", name, "edits.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as EditEntry)
    .reverse();
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 50));
};

describe("HyperFrames' studio API over the compositions", () => {
  it("lists each composition as a project and reads its files", async () => {
    const made = await make("first");
    const list = await engine.app.inject({ method: "GET", url: "/api/projects" });
    expect(list.json()).toMatchObject({ projects: [{ id: "first", title: "first" }] });
    const file = `compositions/${made.shotsInOrder[0]!.slot}.html`;
    const read = await engine.app.inject({ method: "GET", url: `/api/projects/first/files/${encodeURIComponent(file)}` });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({ filename: file, missing: false });
    expect((await engine.app.inject({ method: "GET", url: "/api/projects/nope/files/index.html" })).statusCode).toBe(404);
    const record = await engine.app.inject({ method: "PUT", url: "/api/projects/first/files/composition.json", headers: { "if-match": "x", "content-type": "text/plain" }, payload: "{}" });
    expect(record.statusCode).toBe(409);
  });

  it("records a write once writes pause, as a change of the studio's Undo takes back", async () => {
    const made = await make("first");
    const slot = made.shotsInOrder[0]!.slot;
    const file = `compositions/${slot}.html`;
    const url = `/api/projects/first/files/${encodeURIComponent(file)}`;
    const read = (await engine.app.inject({ method: "GET", url })).json() as { content: string; version: string };
    const edited = `${read.content}\n<!-- edited -->\n`;
    const put = await engine.app.inject({ method: "PUT", url, headers: { "if-match": read.version, "content-type": "text/plain" }, payload: edited });
    expect(put.statusCode, put.body).toBeLessThan(300);
    await until(async () => (await log("first"))[0]!.label.includes("inspector"));
    expect((await log("first"))[0]).toMatchObject({ kind: "outside", label: `${slot}'s HTML edited in the inspector`, by: "studio", files: [file] });
    const undone = await engine.app.inject({ method: "POST", url: "/api/compositions/first/undo" });
    expect(undone.statusCode, undone.body).toBe(200);
    expect(await readFile(path.join(store, "compositions/first", file), "utf8")).toBe(read.content);
  });

  it("records a write still in its pause before an Undo, so the Undo takes that write back", async () => {
    const made = await make("first");
    const file = `compositions/${made.shotsInOrder[0]!.slot}.html`;
    const url = `/api/projects/first/files/${encodeURIComponent(file)}`;
    const read = (await engine.app.inject({ method: "GET", url })).json() as { content: string; version: string };
    const put = await engine.app.inject({ method: "PUT", url, headers: { "if-match": read.version, "content-type": "text/plain" }, payload: `${read.content}\n<!-- edited -->\n` });
    expect(put.statusCode, put.body).toBeLessThan(300);
    // At once, inside the pause: the write is recorded first and is what's undone; the composition's making stays.
    const undone = await engine.app.inject({ method: "POST", url: "/api/compositions/first/undo" });
    expect(undone.statusCode, undone.body).toBe(200);
    expect(undone.json()).toMatchObject({ undid: expect.stringContaining("edited in the inspector") });
    expect(await readFile(path.join(store, "compositions/first", file), "utf8")).toBe(read.content);
    const redone = await engine.app.inject({ method: "POST", url: "/api/compositions/first/redo" });
    expect(redone.statusCode, redone.body).toBe(200);
    expect(await readFile(path.join(store, "compositions/first", file), "utf8")).toContain("<!-- edited -->");
  });

  it("deletes an element of a scene with what animates it, as a change Undo takes back", async () => {
    const made = await make("first");
    const file = `compositions/${made.shotsInOrder[0]!.slot}.html`;
    const url = `/api/projects/first/files/${encodeURIComponent(file)}`;
    const read = (await engine.app.inject({ method: "GET", url })).json() as { content: string; version: string };
    const withTitle = read.content.replace("</template>", `<div id="title" class="head">Mutagen</div>\n<script>window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.to("#title", { opacity: 0, duration: 1 }, 0.5);</script>\n</template>`);
    expect(withTitle).not.toBe(read.content);
    await engine.app.inject({ method: "PUT", url, headers: { "if-match": read.version, "content-type": "text/plain" }, payload: withTitle });
    await until(async () => (await log("first"))[0]!.label.includes("inspector"));
    const removed = await engine.app.inject({ method: "POST", url: `/api/projects/first/file-mutations/remove-elements/${encodeURIComponent(file)}`, payload: { targets: [{ id: "title" }] } });
    expect(removed.statusCode, removed.body).toBe(200);
    const after = await readFile(path.join(store, "compositions/first", file), "utf8");
    expect(after).not.toContain('id="title"');
    expect(after).not.toContain('"#title"');
    const undone = await engine.app.inject({ method: "POST", url: "/api/compositions/first/undo" });
    expect(undone.statusCode, undone.body).toBe(200);
    expect(await readFile(path.join(store, "compositions/first", file), "utf8")).toContain('id="title"');
  });

  it("names a scene's HTML and the root's, two named and the rest counted", () => {
    expect(editedMessage("p", ["compositions/open.html"])).toBe("Composition: p, open's HTML edited in the inspector");
    expect(editedMessage("p", ["index.html", "compositions/a.html", "x.json", "y.json"])).toBe("Composition: p, the root's HTML, a's HTML and 2 more files edited in the inspector");
  });
});

describe("a render asked for through HyperFrames' studio API", () => {
  let renderEngine: Engine;
  let renderStore: string;
  let hold: Promise<void> | null = null;
  /** What the renderer writes as the render, "mp4" unless a test wants a file larger than one chunk. */
  let film: Buffer | string = "mp4";
  const renderer: Renderer = {
    version: "0.8.106",
    render: async (_folder, _entry, output, _quality, onProgress, signal) => {
      onProgress(40, "Capturing frames");
      await new Promise<void>((resolve, reject) => {
        void (hold ?? Promise.resolve()).then(resolve);
        signal.addEventListener("abort", () => reject(new Error("Cancelled.")), { once: true });
      });
      await writeFile(output, film);
    },
  };
  const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => renderEngine.app.inject({ method, url, payload: payload as never });
  const jobs = async () => ((await call("GET", "/api/jobs")).json() as JobsView);

  beforeEach(async () => {
    hold = null;
    film = "mp4";
    const made = await makeProducer();
    renderStore = await makeStore();
    const config = resolveConfig({ port: 80, store: renderStore, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    renderEngine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, renderer });
    const res = await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] });
    expect(res.statusCode, res.body).toBe(201);
  });
  afterEach(async () => renderEngine.close());

  it("refuses what a HomeStudio render can't be as a client error that says why, and queues nothing", async () => {
    for (const [body, said] of [
      [{ format: "webm" }, /webm.*mp4/],
      [{ format: "mov" }, /mov.*mp4/],
      [{ resolution: "landscape-4k" }, /landscape-4k.*picture size/],
      [{ variables: { title: "x" } }, /variables \(title\)/],
      [{ composition: "compositions/open.html" }, /one file.*not a format/],
    ] as const) {
      const res = await call("POST", "/api/projects/first/render", { fps: 30, quality: "standard", ...body });
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: string }).error).toMatch(said);
    }
    expect((await jobs()).lanes.renders).toEqual([]);
    expect(refusalOf({ format: "mp4", composition: "index.html", variables: {}, resolution: "auto" })).toBeNull();
  });

  it("queues the composition's own format as the owner's Export does, mirrors its progress, and serves the render's own file", async () => {
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    const res = await call("POST", "/api/projects/first/render", { fps: 30, quality: "high", format: "mp4" });
    expect(res.statusCode, res.body).toBe(200);
    const { jobId } = res.json() as { jobId: string };
    let job!: RenderJob;
    await vi.waitFor(async () => {
      job = (await jobs()).lanes.renders[0]!;
      expect(job.state).toBe("rendering");
    }, { timeout: 5000 });
    expect(job).toMatchObject({ composition: "first", quality: "delivery", requestedBy: "ui", format: expect.stringMatching(/^\d+x\d+$/) });
    release();
    await vi.waitFor(async () => expect((await jobs()).ended[0]?.state).toBe("done"), { timeout: 5000 });
    const progress = await call("GET", `/api/render/${jobId}/progress`);
    expect(progress.body).toContain('"status":"complete"');
    expect(progress.body).toContain('"progress":100');
    const view = await call("GET", `/api/render/${jobId}/view`);
    expect(view.statusCode).toBe(200);
    expect(view.body).toBe("mp4");
    const [record] = (await call("GET", "/api/renders?composition=first")).json() as RenderRecord[];
    expect(record).toMatchObject({ composition: "first", quality: "delivery", format: job.format });
    expect(existsSync(`${renderStore}/renders/first/${record!.format}/${record!.id}/render.mp4`)).toBe(true);
  });

  describe("serving a finished render", () => {
    /** 300 kB, more than four of a file stream's 64 kB chunks, every byte told apart from its neighbours by its place. */
    const BIG = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7 + (i >> 8)) % 251));
    const finished = async () => {
      film = BIG;
      const { jobId } = (await call("POST", "/api/projects/first/render", { fps: 30, quality: "standard", format: "mp4" })).json() as { jobId: string };
      await vi.waitFor(async () => expect((await jobs()).ended[0]?.state).toBe("done"), { timeout: 5000 });
      return jobId;
    };
    const get = (url: string, range?: string) => renderEngine.app.inject({ method: "GET", url, headers: range ? { range } : {} });

    it("answers a range of the view with 206, the bytes asked for and the Content-Range that says where they sit", async () => {
      const jobId = await finished();
      const url = `/api/render/${jobId}/view`;
      const whole = await get(url);
      expect(whole.statusCode).toBe(200);
      expect(whole.headers["accept-ranges"]).toBe("bytes");
      expect(whole.headers["content-length"]).toBe(String(BIG.length));
      expect(whole.rawPayload.equals(BIG)).toBe(true);
      // Mid-file, across a chunk boundary of the stream.
      const mid = await get(url, "bytes=70000-140000");
      expect(mid.statusCode).toBe(206);
      expect(mid.headers["content-range"]).toBe(`bytes 70000-140000/${BIG.length}`);
      expect(mid.headers["content-length"]).toBe("70001");
      expect(mid.rawPayload.equals(BIG.subarray(70000, 140001))).toBe(true);
      // Open-ended, and the last bytes.
      const rest = await get(url, "bytes=250000-");
      expect(rest.headers["content-range"]).toBe(`bytes 250000-299999/${BIG.length}`);
      expect(rest.rawPayload.equals(BIG.subarray(250000))).toBe(true);
      const tail = await get(url, "bytes=-1000");
      expect(tail.statusCode).toBe(206);
      expect(tail.headers["content-range"]).toBe(`bytes 299000-299999/${BIG.length}`);
      expect(tail.rawPayload.equals(BIG.subarray(299000))).toBe(true);
      const past = await get(url, `bytes=${BIG.length}-`);
      expect(past.statusCode).toBe(416);
      expect(past.headers["content-range"]).toBe(`bytes */${BIG.length}`);
    });

    it("sends the view and the download as a stream of chunks and never the file whole", async () => {
      const jobId = await finished();
      for (const [route, disposition] of [["view", "inline"], ["download", "attachment"]] as const) {
        const res = await renderEngine.app.inject({ method: "GET", url: `/api/render/${jobId}/${route}`, payloadAsStream: true });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-disposition"]).toMatch(new RegExp(`^${disposition}`));
        expect(res.headers["content-length"]).toBe(String(BIG.length));
        const chunks: Buffer[] = [];
        for await (const chunk of res.stream()) chunks.push(chunk as Buffer);
        expect(chunks.length).toBeGreaterThan(1);
        expect(Math.max(...chunks.map((c) => c.length))).toBeLessThan(BIG.length);
        expect(Buffer.concat(chunks).equals(BIG)).toBe(true);
      }
      // A download is the whole file whatever it is asked.
      const download = await get(`/api/render/${jobId}/download`, "bytes=10-20");
      expect(download.statusCode).toBe(200);
      expect(download.rawPayload.equals(BIG)).toBe(true);
    });

    it("leaves a job that is not the lane's, or one with no render yet, to HyperFrames to answer", async () => {
      expect((await get("/api/render/not-a-job/view")).statusCode).toBe(404);
      expect((await get("/api/render/not-a-job/download")).statusCode).toBe(404);
      hold = new Promise(() => undefined);
      const { jobId } = (await call("POST", "/api/projects/first/render", {})).json() as { jobId: string };
      await vi.waitFor(async () => expect((await jobs()).lanes.renders[0]?.state).toBe("rendering"), { timeout: 5000 });
      expect((await get(`/api/render/${jobId}/view`)).statusCode).toBe(404);
    });
  });

  it("cancels the lane's job when HyperFrames' cancel is called", async () => {
    hold = new Promise(() => undefined);
    const { jobId } = (await call("POST", "/api/projects/first/render", {})).json() as { jobId: string };
    await vi.waitFor(async () => expect((await jobs()).lanes.renders[0]?.progress?.percent).toBe(40), { timeout: 5000 });
    const cancelled = await call("POST", `/api/render/${jobId}/cancel`);
    expect(cancelled.json()).toEqual({ status: "cancelled" });
    await vi.waitFor(async () => expect((await jobs()).ended[0]).toMatchObject({ state: "cancelled", composition: "first" }), { timeout: 5000 });
    // What it had reached stays on HyperFrames' state: the renderer's 40%.
    expect((await call("GET", `/api/render/${jobId}/progress`)).body).toMatch(/"progress":40,"status":"cancelled","stage":"Capturing frames"/);
  });

  it("deletes the render through the lane's own delete, so its folder and its record both go", async () => {
    const { jobId } = (await call("POST", "/api/projects/first/render", { fps: 30, quality: "standard", format: "mp4" })).json() as { jobId: string };
    await vi.waitFor(async () => expect((await jobs()).ended[0]?.state).toBe("done"), { timeout: 5000 });
    const [record] = (await call("GET", "/api/renders?composition=first")).json() as RenderRecord[];
    const folder = `${renderStore}/renders/first/${record!.format}/${record!.id}`;
    expect(existsSync(folder)).toBe(true);
    const deleted = await call("DELETE", `/api/render/${jobId}`);
    expect(deleted.statusCode, deleted.body).toBe(204);
    expect(existsSync(folder)).toBe(false);
    expect((await call("GET", "/api/renders?composition=first")).json()).toEqual([]);
  });

  it("refuses to delete a render still rendering, and says to cancel it instead", async () => {
    hold = new Promise(() => undefined);
    const { jobId } = (await call("POST", "/api/projects/first/render", {})).json() as { jobId: string };
    await vi.waitFor(async () => expect((await jobs()).lanes.renders[0]?.state).toBe("rendering"), { timeout: 5000 });
    const refused = await call("DELETE", `/api/render/${jobId}`);
    expect(refused.statusCode, refused.body).toBe(409);
    expect((refused.json() as { error: string }).error).toMatch(/cancel it instead/);
  });
});
