import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Export, ExportsView, RenderJob } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { fileManagerCommand } from "../src/exports";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { unzipped } from "./unzip";

describe("the exports routes", () => {
  let engine: Engine;
  let release: (() => void) | null = null;
  let hold: Promise<void> | null = null;
  let failWith: string | null = null;
  let ffmpeg = "homestudio-no-such-ffmpeg";
  let restart: () => Promise<void>;
  let rendersFolder = "";
  const opened: string[] = [];
  const renderer: Renderer = {
    version: "0.8.82",
    render: async (_folder, _entry, output) => {
      await hold;
      if (failWith) throw new Error(failWith);
      await writeFile(output, "mp4");
    },
  };
  const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const exportsList = async (query = "") => (await call("GET", `/api/exports${query}`)).json() as ExportsView;
  const done = () => vi.waitFor(async () => expect((await exportsList("?state=done")).exports.length).toBeGreaterThan(0), { timeout: 5000 });

  beforeEach(async () => {
    hold = null;
    release = null;
    failWith = null;
    const made = await makeProducer();
    const store = await makeStore();
    rendersFolder = path.join(store, "renders");
    restart = async () => {
      const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: ffmpeg });
      opened.length = 0;
      engine = await createEngine({ reveal: async (target, kind) => (opened.push(`${kind}:${target}`), true), config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => "hs-commit", renderer });
    };
    ffmpeg = "homestudio-no-such-ffmpeg";
    await restart();
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  });
  afterEach(async () => {
    release?.();
    await engine.close();
  });

  it("lists a finished render with its job, its mp4's URL and its composition's title", async () => {
    await call("POST", "/api/renders", { composition: "first", label: "teaser", quality: "draft", requestedBy: "ui" });
    await done();
    const { exports, total } = await exportsList();
    expect(total).toBe(1);
    const [one] = exports as [Export];
    expect(one).toMatchObject({ composition: "first", state: "done", label: "teaser", quality: "draft", requestedBy: "ui", bytes: 3, hyperframes: "0.8.82" });
    expect(one.id).toBe(`first/${one.format}/${one.render}`);
    expect(one.job).toBeTruthy();
    expect(one.title).toBeTruthy();
    expect(one.commits.homestudio).toBe("hs-commit");
    expect(one.shots.map((s) => [s.producer, s.shot])).toEqual([["t", "alpha"]]);
    // The mp4 is where the URL says.
    expect((await call("GET", one.file!)).statusCode).toBe(200);
  });

  it("cuts an export's picture from its mp4, and says so when it can't", async () => {
    await call("POST", "/api/renders", { composition: "first" });
    await done();
    const [one] = (await exportsList()).exports as [Export];
    const picture = one.file!.replace(/render\.mp4$/, "thumb.jpg");
    expect((await call("GET", picture)).statusCode).toBe(501);
    expect((await call("GET", "/api/renders/first/16x9/20000101-000000/thumb.jpg")).statusCode).toBe(404);
    // A real mp4 where the render's was, and an engine with ffmpeg.
    await engine.close();
    ffmpeg = "ffmpeg";
    await restart();
    const [again] = (await exportsList()).exports as [Export];
    expect(again.id).toBe(one.id);
    const mp4 = (await call("GET", `/api/exports/${again.id}`)).json() as Export;
    const found = path.join(rendersFolder, ...mp4.id.split("/"), "render.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x180:d=2", "-pix_fmt", "yuv420p", found]);
    const cut = await call("GET", picture);
    expect([cut.statusCode, cut.headers["content-type"]]).toEqual([200, "image/jpeg"]);
    expect(cut.rawPayload.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("lists a render that is still running, and filters by state", async () => {
    hold = new Promise((resolve) => (release = resolve));
    await call("POST", "/api/renders", { composition: "first" });
    await vi.waitFor(async () => expect((await exportsList("?state=rendering")).exports).toHaveLength(1));
    expect((await exportsList()).exports[0]).toMatchObject({ state: "rendering", file: null, shots: [] });
    expect((await exportsList("?state=done")).exports).toEqual([]);
    expect((await call("GET", "/api/exports?state=sleeping")).statusCode).toBe(400);
  });

  it("reads one export with its shots' lineage, by its path, and answers 404 for one it hasn't", async () => {
    await call("POST", "/api/renders", { composition: "first" });
    await done();
    const [listed] = (await exportsList()).exports as [Export];
    expect(listed.shots[0]).not.toHaveProperty("lineage");

    const one = (await call("GET", `/api/exports/${listed.id}`)).json() as Export;
    expect(one.id).toBe(listed.id);
    expect(one.shots[0]!.lineage).toMatchObject({ found: true, recipe: expect.any(String) });
    expect(one.shots[0]!.lineage!.parameters).toBeTruthy();
    // Nothing edited the composition since it rendered, and its scene plays no linked footage.
    expect(one.asRendered).toBe(true);
    expect(one.shots[0]!.footage).toEqual([]);

    const withLineage = (await exportsList("?composition=first&lineage=true")).exports[0]!;
    expect(withLineage.shots[0]!.lineage?.found).toBe(true);

    for (const url of ["/api/exports/first/16x9/20200101-000000", "/api/exports/nothing-here", "/api/exports/..%2Fcompositions/x"]) {
      const answer = await call("GET", url);
      expect([answer.statusCode, answer.json().error], url).toEqual([404, "not_found"]);
    }
  });

  it("downloads the finished renders a filter keeps as one zip, named readably, and answers 404 when it keeps none", async () => {
    await call("POST", "/api/renders", { composition: "first", label: "teaser", quality: "draft" });
    await done();
    const [one] = (await exportsList()).exports as [Export];
    for (const query of ["", `?composition=first&format=${one.format}`, `?id=${encodeURIComponent(one.id)}`]) {
      const zip = await call("GET", `/api/exports/zip${query}`);
      expect([zip.statusCode, zip.headers["content-type"], zip.headers["content-disposition"]], query).toEqual([200, "application/zip", expect.stringMatching(/^attachment; filename="exports[\w.-]*\.zip"$/)]);
      expect((await unzipped(zip.rawPayload, ["-Z1"])).toString().trim(), query).toBe(`first-${one.format}.mp4`);
    }
    expect((await unzipped((await call("GET", "/api/exports/zip")).rawPayload, ["-p"], `first-${one.format}.mp4`)).toString()).toBe("mp4");
    // A run that made none of them, a composition it hasn't, an id it hasn't.
    for (const query of ["?run=20261101-000000-nothing", "?composition=nothing-here", "?id=first%2Fx%2Fy"]) {
      const none = await call("GET", `/api/exports/zip${query}`);
      expect([none.statusCode, none.json().error], query).toEqual([404, "not_found"]);
    }
    expect((await exportsList("?run=20261101-000000-nothing")).total).toBe(0);
  });

  describe("job control", () => {
    const endedWith = async (state: Export["state"]) => vi.waitFor(async () => expect((await exportsList(`?state=${state}`)).exports.length).toBeGreaterThan(0), { timeout: 5000 });

    it("renders a finished export again as a request of its own, at the quality asked for", async () => {
      await call("POST", "/api/renders", { composition: "first", label: "teaser", quality: "draft" });
      await done();
      const [first] = (await exportsList()).exports as [Export];

      const answer = await call("POST", `/api/exports/${first.id}/render-again`, { quality: "delivery", requestedBy: "ui" });
      expect(answer.statusCode).toBe(202);
      const job = answer.json() as RenderJob;
      expect(job).toMatchObject({ composition: "first", label: "teaser", format: first.format, quality: "delivery", requestedBy: "ui", state: expect.stringMatching(/queued|rendering/) });
      // Its own request: not the batch of the render it repeats.
      expect(job.batch).toBeTruthy();
      expect(job.batch).not.toBe(first.batch);
      await vi.waitFor(async () => expect((await exportsList("?state=done")).total).toBe(2), { timeout: 5000 });
      const renders = (await exportsList()).exports;
      expect(renders.map((e) => e.quality).sort()).toEqual(["delivery", "draft"]);
    });

    it("refuses to render again an export it doesn't have (404) and a body it doesn't know (400)", async () => {
      const gone = await call("POST", "/api/exports/first/16x9/20200101-000000/render-again", {});
      expect([gone.statusCode, gone.json().error]).toEqual([404, "not_found"]);
      const odd = await call("POST", "/api/exports/first/16x9/20200101-000000/render-again", { quality: "best" });
      expect(odd.statusCode).toBe(400);
    });

    it("retries a failed render as a new job, and the failed one leaves the list for it", async () => {
      failWith = "hyperframes render ended with 1: no space left";
      await call("POST", "/api/renders", { composition: "first", label: "oops", quality: "draft" });
      await endedWith("failed");
      const [failed] = (await exportsList("?state=failed")).exports as [Export];
      expect(failed.error).toMatch(/no space left/);
      expect(failed.job).toBeTruthy();

      failWith = null;
      const answer = await call("POST", `/api/render-jobs/${failed.job}/retry`, { requestedBy: "ui" });
      expect(answer.statusCode).toBe(202);
      expect(answer.json()).toMatchObject({ retryOf: failed.job, label: "oops", quality: "draft", format: failed.format, requestedBy: "ui" });
      await done();
      const { exports } = await exportsList();
      // The failed job is the retry's now: one export, done.
      expect(exports).toHaveLength(1);
      expect(exports[0]).toMatchObject({ state: "done", label: "oops" });
    });

    it("refuses to retry a render that finished (409) or a job it doesn't have (404)", async () => {
      await call("POST", "/api/renders", { composition: "first" });
      await done();
      const [one] = (await exportsList()).exports as [Export];
      const finished = await call("POST", `/api/render-jobs/${one.job}/retry`, {});
      expect([finished.statusCode, finished.json().error]).toEqual([409, "conflict"]);
      const unknown = await call("POST", "/api/render-jobs/no-such-job/retry", {});
      expect([unknown.statusCode, unknown.json().error]).toEqual([404, "not_found"]);
    });

    it("puts a waiting render next, behind the one running", async () => {
      hold = new Promise((resolve) => (release = resolve));
      await call("POST", "/api/renders", { composition: "first", label: "running" });
      await call("POST", "/api/renders", { composition: "first", label: "second" });
      const third = ((await call("POST", "/api/renders", { composition: "first", label: "third" })).json() as RenderJob[])[0]!;
      await vi.waitFor(async () => expect((await exportsList("?state=rendering")).exports).toHaveLength(1));
      expect((await exportsList()).exports.map((e) => e.label)).toEqual(["running", "second", "third"]);

      const answer = await call("POST", `/api/render-jobs/${third.id}/run-next`, {});
      expect(answer.statusCode).toBe(200);
      expect((await exportsList()).exports.map((e) => e.label)).toEqual(["running", "third", "second"]);

      const running = (await exportsList("?state=rendering")).exports[0]!;
      const tooLate = await call("POST", `/api/render-jobs/${running.job}/run-next`, {});
      expect([tooLate.statusCode, tooLate.json().error]).toEqual([409, "conflict"]);
      expect((await call("POST", "/api/render-jobs/no-such-job/run-next", {})).statusCode).toBe(404);
    });
  });

  it("reveals a finished render's file, selected in its folder, answering the folder's path", async () => {
    await call("POST", "/api/renders", { composition: "first", quality: "draft", requestedBy: "ui" });
    await done();
    const [one] = (await exportsList()).exports as [Export];
    const res = await call("POST", `/api/exports/${one.id}/show-in-folder`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { path: string; opened: boolean };
    expect(body.opened).toBe(true);
    expect(opened).toEqual([`file:${path.join(body.path, decodeURIComponent(one.file!.split("/").pop()!))}`]);
    expect(body.path.endsWith(path.join(path.sep, "first", one.format!, one.render!))).toBe(true);
    expect((await call("POST", "/api/exports/first/16x9/nope/show-in-folder")).statusCode).toBe(404);
  });

  it("moves a deleted render to the store's trash, not away for good", async () => {
    await call("POST", "/api/renders", { composition: "first", quality: "draft", requestedBy: "ui" });
    await done();
    const [one] = (await exportsList()).exports as [Export];
    expect((await call("DELETE", `/api/renders/${one.id}`)).statusCode).toBe(204);
    const trash = (await call("GET", "/api/trash")).json() as { items: { kind: string }[] };
    expect(trash.items.some((i) => i.kind === "exports")).toBe(true);
  });

  it("names the file manager per OS, and none on a Linux with no display", () => {
    expect(fileManagerCommand("/r", "darwin", {})).toEqual({ command: "open", args: ["/r"] });
    expect(fileManagerCommand("C:\\r", "win32", {})?.command).toBe("explorer.exe");
    expect(fileManagerCommand("/r", "linux", { DISPLAY: ":0" })?.command).toBe("xdg-open");
    expect(fileManagerCommand("/r", "linux", {})).toBeNull();
  });
});
