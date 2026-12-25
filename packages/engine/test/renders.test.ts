import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Job, RenderJob, RenderRecord } from "@homestudio/contract/api";
import { ffmpegLoudness, ffmpegPiecesCutter, ffmpegShrinker, KEPT_FAILED, keptPieces, laneRecords, leftOutOf, listRenders, RenderLane, RenderRequestError, shrunkSize, type PiecesCutter, type Renderer } from "../src/renders";

/** A renderer that writes a fake mp4 once the test lets it, reporting progress on the way, and stops on abort. */
function fakeRenderer() {
  const calls: { folder: string; entry: string; output: string; quality: string }[] = [];
  let release: (() => void) | null = null;
  let failWith: Error | null = null;
  const renderer: Renderer = {
    version: "0.8.82",
    render: (folder, entry, output, quality, onProgress, signal) => {
      calls.push({ folder, entry, output, quality });
      onProgress(10, "Capturing frame 60/600");
      onProgress(10, "Capturing frame 61/600");
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
        release = () => {
          if (failWith) return reject(failWith);
          onProgress(100, "Render complete");
          void writeFile(output, "mp4 bytes").then(resolve);
        };
      });
    },
  };
  return { renderer, calls, finish: () => release?.(), fail: (e: Error) => (failWith = e) };
}

async function setup(now = () => new Date(2026, 9, 5, 12, 19, 0), links: string[] = []) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-renders-")));
  const compositions = path.join(root, "compositions");
  await mkdir(path.join(compositions, "cover-demo"), { recursive: true });
  await writeFile(
    path.join(compositions, "cover-demo", "index.html"),
    `<div id="root" data-composition-id="cover-demo" data-start="0" data-duration="20">
  <div id="one" data-composition-id="one" data-composition-src="compositions/one.html" data-start="0" data-duration="10"></div>
  <div id="two" data-composition-id="two" data-composition-src="compositions/two.html" data-start="10" data-duration="10"></div>
</div>`,
  );
  const fake = fakeRenderer();
  const cuts: { input: string; output: string; seconds: number; quality: string }[] = [];
  const events: RenderJob[] = [];
  /** The compositions whose last edit the lane asked for. */
  const edited: string[] = [];
  /** The composition's newest edit, when a test sets one. */
  const head: { value: string | null } = { value: null };
  const lane = new RenderLane({
    root: path.join(root, "renders"),
    renderer: fake.renderer,
    cut: async (input, output, seconds, quality) => {
      cuts.push({ input, output, seconds, quality });
      await writeFile(output, "cut bytes");
    },
    emit: (job) => events.push(job),
    now,
    context: {
      folderOf: (name) => (name === "cover-demo" ? path.join(compositions, name) : null),
      describe: async () => ({
        width: 1920,
        height: 1080,
        seconds: 20,
        shots: [
          { slot: "one", producer: "arcade", shot: "one", start: 0, seconds: 10, filmedAt: null },
          { slot: "two", producer: "arcade", shot: "two", start: 10, seconds: 10, filmedAt: null },
        ],
      }),
      // What it refers to is linked in while the renderer runs, and out again after (ADR 0005).
      linkRefs: async (name, entry) => {
        links.push(`in ${name} ${entry}`);
        return async () => void links.push(`out ${name}`);
      },
      producerCommits: async (ids) => Object.fromEntries(ids.map((id) => [id, `${id}-commit`])),
      lastEdit: async (name) => (edited.push(name), head.value ?? `${name}-edit`),
    },
  });
  return { root, lane, fake, events, edited, head, links, cuts, renders: path.join(root, "renders"), folder: path.join(compositions, "cover-demo") };
}

const states = (events: RenderJob[]) => [...new Set(events.map((e) => e.state))];

describe("RenderLane", () => {
  it("links what the composition refers to in only while it renders, whether the render is done, fails or is cancelled", async () => {
    const links: string[] = [];
    const { lane, fake } = await setup(undefined, links);
    lane.enqueue({ composition: "cover-demo", label: "one" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(links).toEqual(["in cover-demo index.html"]);
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1));
    expect(links).toEqual(["in cover-demo index.html", "out cover-demo"]);

    fake.fail(new Error("boom"));
    const failing = lane.enqueue({ composition: "cover-demo", label: "two" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("failed"));
    expect(links.slice(2)).toEqual(["in cover-demo index.html", "out cover-demo"]);

    const cancelled = lane.enqueue({ composition: "cover-demo", label: "three" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(3));
    lane.cancel(cancelled.id);
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("cancelled"));
    expect(links.slice(4)).toEqual(["in cover-demo index.html", "out cover-demo"]);
    expect(failing.id).not.toBe(cancelled.id);
  });

  it("renders a composition into renders/<composition>/<start time>-<label>/, with render.json saying what, from what, and how", async () => {
    const { lane, fake, events, edited, renders } = await setup();
    const job = lane.enqueue({ composition: "cover-demo", label: "teaser", quality: "draft" }, "hs-commit");
    expect(job).toMatchObject({ kind: "render", lane: "renders", state: "queued", worker: "renderer", quality: "draft", commits: { homestudio: "hs-commit" } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(fake.calls[0]).toMatchObject({ output: path.join(renders, "cover-demo", "20261005-121900-teaser", "render.mp4"), quality: "draft" });
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));

    const record = JSON.parse(readFileSync(path.join(renders, "cover-demo", "20261005-121900-teaser", "render.json"), "utf8")) as RenderRecord;
    expect(record).toMatchObject({
      version: 1,
      id: "20261005-121900-teaser",
      composition: "cover-demo",
      label: "teaser",
      file: "render.mp4",
      bytes: 9,
      width: 1920,
      height: 1080,
      seconds: 20,
      quality: "draft",
      commits: { homestudio: "hs-commit", edit: "cover-demo-edit", producers: { arcade: "arcade-commit" } },
      hyperframes: "0.8.82",
    });
    // The composition's last edit names what was rendered; no store commit is made or named.
    expect(record.commits).not.toHaveProperty("store");
    expect(edited).toEqual(["cover-demo"]);
    expect(states(events)).toEqual(["queued", "rendering", "done"]);
    // One announcement per whole percent, not one per frame.
    expect(events.filter((e) => e.progress?.percent === 10)).toHaveLength(1);
    expect(await listRenders(renders, "cover-demo")).toMatchObject([{ id: "20261005-121900-teaser" }]);
  });

  it("records the edit the composition had when the render began, so an edit made while it renders is one since (712)", async () => {
    const { lane, fake, head, renders } = await setup();
    head.value = "edit-1";
    lane.enqueue({ composition: "cover-demo", label: "teaser" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    head.value = "edit-2";
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));
    const record = JSON.parse(readFileSync(path.join(renders, "cover-demo", "20261005-121900-teaser", "render.json"), "utf8")) as RenderRecord;
    expect(record.commits.edit).toBe("edit-1");
  });

  it("never overwrites a render: a second in the same second gets -2", async () => {
    const { lane, fake, renders } = await setup();
    for (let i = 0; i < 2; i++) {
      lane.enqueue({ composition: "cover-demo" });
      await vi.waitFor(() => expect(fake.calls).toHaveLength(i + 1));
      fake.finish();
      await vi.waitFor(() => expect(lane.view().ended).toHaveLength(i + 1));
    }
    expect((await listRenders(renders, "cover-demo")).map((r) => r.id).sort()).toEqual(["20261005-121900", "20261005-121900-2"]);
  });

  it("lists a record written by hand without its date, and the ones beside it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "homestudio-hand-"));
    for (const [id, more] of [["a", {}], ["b", { startedAt: "2026-01-01T00:00:00.000Z" }]] as const) {
      await mkdir(path.join(root, "trailer", id), { recursive: true });
      await writeFile(path.join(root, "trailer", id, "render.json"), JSON.stringify({ id, composition: "trailer", ...more }));
    }
    const listed = await listRenders(root, "trailer");
    expect(listed.map((r) => r.id)).toEqual(["a", "b"]);
    expect(listed[0]).toMatchObject({ shots: [], bytes: 0, startedAt: expect.stringMatching(/^\d{4}-/) });
    await rm(root, { recursive: true, force: true });
  });

  it("runs one render at a time, in order", async () => {
    const { lane, fake } = await setup();
    lane.enqueue({ composition: "cover-demo", label: "one" });
    lane.enqueue({ composition: "cover-demo", label: "two" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(lane.view().live.map((j) => `${j.label}:${j.state}`)).toEqual(["one:rendering", "two:queued"]);
    fake.finish();
    await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
    expect(fake.calls[1]!.output).toContain("-two");
  });

  it("leaves no folder for a render that failed, and says why", async () => {
    const { lane, fake, renders } = await setup();
    fake.fail(new Error("hyperframes render ended with 1: lint errors"));
    lane.enqueue({ composition: "cover-demo" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]).toMatchObject({ state: "failed", render: null, error: "hyperframes render ended with 1: lint errors" }));
    expect(existsSync(path.join(renders, "cover-demo", "20261005-121900"))).toBe(false);
  });

  it("cancels a waiting render at once, and a running one by stopping the renderer, leaving no folder", async () => {
    const { lane, fake, renders } = await setup();
    const running = lane.enqueue({ composition: "cover-demo", label: "run" });
    const waiting = lane.enqueue({ composition: "cover-demo", label: "wait" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(lane.cancel(waiting.id)).toMatchObject({ state: "cancelled" });
    lane.cancel(running.id);
    await vi.waitFor(() => expect(lane.view().ended.map((j) => `${j.label}:${j.state}`)).toEqual(["run:cancelled", "wait:cancelled"]));
    expect(existsSync(path.join(renders, "cover-demo", "20261005-121900-run"))).toBe(false);
    expect(fake.calls).toHaveLength(1);
    expect(() => lane.cancel(running.id)).toThrow(RenderRequestError);
  });

  it("deletes a finished render's folder, in a format's folder or not", async () => {
    const { lane, fake, renders } = await setup();
    lane.enqueue({ composition: "cover-demo", label: "keep" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1));
    const tall = path.join(renders, "cover-demo", "9x16", "20261005-110000-tall");
    await mkdir(tall, { recursive: true });
    await writeFile(path.join(tall, "render.json"), "{}");

    await lane.remove("cover-demo", "9x16", "20261005-110000-tall");
    expect(existsSync(tall)).toBe(false);
    await lane.remove("cover-demo", null, "20261005-121900-keep");
    expect(existsSync(path.join(renders, "cover-demo", "20261005-121900-keep"))).toBe(false);
  });

  it("refuses to delete a render still running (409), and one it doesn't have or that isn't one folder's name (404)", async () => {
    const { lane, fake, root, renders } = await setup();
    lane.enqueue({ composition: "cover-demo", label: "run" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    await expect(lane.remove("cover-demo", null, "20261005-121900-run")).rejects.toMatchObject({ status: 409 });
    expect(existsSync(path.join(renders, "cover-demo", "20261005-121900-run"))).toBe(true);

    await mkdir(path.join(root, "compositions", "cover-demo", "kept"), { recursive: true });
    for (const [composition, format, id] of [
      ["cover-demo", null, "20261005-000000"],
      ["cover-demo", "9x16", "20261005-121900-run"],
      ["cover-demo", null, ".."],
      ["cover-demo", null, "../../compositions/cover-demo"],
      ["..", null, "compositions"],
      ["cover-demo", "..", "cover-demo"],
      ["cover-demo", null, ""],
    ] as const) await expect(lane.remove(composition, format, id), `${composition}/${format}/${id}`).rejects.toMatchObject({ status: 404 });
    expect(existsSync(path.join(root, "compositions", "cover-demo", "kept"))).toBe(true);
  });

  it("refuses an unknown composition (404) and a label that can't name a folder (400)", async () => {
    const { lane } = await setup();
    expect(() => lane.enqueue({ composition: "nope" })).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => lane.enqueue({ composition: "cover-demo", label: "Bad Label" })).toThrow(expect.objectContaining({ status: 400 }));
  });

  it("renders a range through its own root from the scene playing at its start, cuts what's before it, and says so in render.json", async () => {
    const { lane, fake, cuts, renders, folder } = await setup();
    lane.enqueue({ composition: "cover-demo", quality: "draft", range: { from: 12.5, to: 16 }, batch: "b1" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    const dir = path.join(renders, "cover-demo", "20261005-121900");
    // The range root starts at two's start (10 s); the renderer writes beside render.mp4, and 2.5 s is cut off after.
    expect(fake.calls[0]).toMatchObject({ entry: "index.range.html", output: path.join(dir, "range.mp4") });
    expect(readFileSync(path.join(folder, "index.range.html"), "utf8")).toContain('id="two" data-composition-id="two" data-composition-src="compositions/two.html" data-start="0"');
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));
    expect(cuts).toEqual([{ input: path.join(dir, "range.mp4"), output: path.join(dir, "render.mp4"), seconds: 2.5, quality: "draft" }]);
    expect(existsSync(path.join(dir, "range.mp4"))).toBe(false);
    expect(existsSync(path.join(folder, "index.range.html"))).toBe(false);
    const record = JSON.parse(readFileSync(path.join(dir, "render.json"), "utf8")) as RenderRecord;
    expect(record).toMatchObject({ range: { from: 12.5, to: 16 }, seconds: 3.5, bytes: 9, batch: "b1" });
    expect(record.shots.map((s) => s.slot)).toEqual(["two"]);
  });

  it("plays a caption track that crosses a range's start from a wound copy of its file, and takes the copies away after", async () => {
    const { lane, fake, folder } = await setup();
    const index = readFileSync(path.join(folder, "index.html"), "utf8");
    await writeFile(path.join(folder, "index.html"), index.replace("</div>\n</div>", `</div>\n  <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-track-kind="captions" data-start="0" data-duration="20"></div>\n</div>`));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "compositions", "captions.html"), `<template id="captions">\n  <div data-composition-id="captions"></div>\n</template>\n`);
    lane.enqueue({ composition: "cover-demo", range: { from: 12.5, to: 16 } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(readFileSync(path.join(folder, "index.range.html"), "utf8")).toContain('data-composition-src="homestudio-made/range/compositions/captions.html"');
    expect(readFileSync(path.join(folder, "homestudio-made/range/compositions/captions.html"), "utf8")).toContain('var id = "captions", by = 10,');
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));
    expect(existsSync(path.join(folder, "homestudio-made", "range"))).toBe(false);
    expect(existsSync(path.join(folder, "compositions", "captions.html"))).toBe(true);
  });

  it("renders a range from a scene's start straight to render.mp4, with nothing to cut", async () => {
    const { lane, fake, cuts, renders } = await setup();
    lane.enqueue({ composition: "cover-demo", range: { from: 10, to: 30 } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(fake.calls[0]).toMatchObject({ entry: "index.range.html", output: path.join(renders, "cover-demo", "20261005-121900", "render.mp4") });
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));
    expect(cuts).toEqual([]);
    // Held to the composition: it ends where the composition does.
    expect(JSON.parse(readFileSync(path.join(renders, "cover-demo", "20261005-121900", "render.json"), "utf8"))).toMatchObject({ range: { from: 10, to: 20 }, seconds: 10 });
  });

  it("renders a range that is the whole composition as the whole cut", async () => {
    const { lane, fake, renders } = await setup();
    lane.enqueue({ composition: "cover-demo", range: { from: 0, to: 25 } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(fake.calls[0]!.entry).toBe("index.html");
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));
    expect(JSON.parse(readFileSync(path.join(renders, "cover-demo", "20261005-121900", "render.json"), "utf8"))).toMatchObject({ range: null, seconds: 20 });
  });

  it("refuses a range that runs backwards or is too short (400), and fails one that starts after the composition ends", async () => {
    const { lane } = await setup();
    expect(() => lane.enqueue({ composition: "cover-demo", range: { from: 5, to: 4 } })).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => lane.enqueue({ composition: "cover-demo", range: { from: 5, to: 5.05 } })).toThrow(expect.objectContaining({ status: 400 }));
    lane.enqueue({ composition: "cover-demo", range: { from: 21, to: 25 } });
    await vi.waitFor(() => expect(lane.view().ended[0]).toMatchObject({ state: "failed", error: 'The range starts at 21 s, after "cover-demo" ends (20 s).' }));
  });

  it("renders again first, into a new folder, a render the last engine was running, after removing what it half wrote", async () => {
    const { lane, fake, renders } = await setup();
    const half = path.join(renders, "cover-demo", "20261005-110000");
    await mkdir(half, { recursive: true });
    const saved: RenderJob = {
      kind: "render", lane: "renders", id: "r-1", composition: "cover-demo", label: null, render: "20261005-110000", state: "rendering",
      progress: { percent: 40, phase: "Capturing" }, error: null, quality: "looks", format: null, requestedBy: "ui", worker: "renderer",
      commits: { homestudio: null }, enqueuedAt: "2026-10-05T09:00:00.000Z", startedAt: "2026-10-05T09:00:01.000Z", endedAt: null,
    };
    await lane.start({ jobs: [saved], ended: [] });
    expect(existsSync(half)).toBe(false);
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(fake.calls[0]!.output).toContain("20261005-121900");
  });
});

/** An ended render job as a previous engine left it in its history. */
const endedJob = (id: string, state: RenderJob["state"], at: number): RenderJob => ({
  kind: "render", lane: "renders", id, composition: "cover-demo", label: null, render: null, state, progress: null,
  error: state === "failed" ? "boom" : null, quality: "looks", format: null, range: null, batch: null, requestedBy: "ui", worker: "renderer",
  commits: { homestudio: null }, enqueuedAt: new Date(at).toISOString(), startedAt: null, endedAt: new Date(at + 1000).toISOString(),
});

describe("RenderLane run next, retry and what it keeps", () => {
  it("makes a waiting render the next to run, and refuses the running one, an ended one and one it doesn't have", async () => {
    const { lane, fake, events } = await setup();
    const running = lane.enqueue({ composition: "cover-demo", label: "run" });
    const first = lane.enqueue({ composition: "cover-demo", label: "a" });
    const second = lane.enqueue({ composition: "cover-demo", label: "b" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));

    const moved = lane.runNext(second.id);
    expect(moved).toMatchObject({ id: second.id, state: "queued" });
    expect(lane.view().live.map((j) => j.label)).toEqual(["run", "b", "a"]);
    // The change is announced, so a page reads the queue again.
    expect(events.at(-1)).toMatchObject({ id: second.id });
    // Already next: nothing moves.
    expect(lane.runNext(second.id).id).toBe(second.id);
    expect(lane.view().live.map((j) => j.label)).toEqual(["run", "b", "a"]);

    expect(() => lane.runNext(running.id)).toThrow(RenderRequestError);
    expect(() => lane.runNext("no-such-job")).toThrow(expect.objectContaining({ status: 404 }));
    lane.cancel(first.id);
    expect(() => lane.runNext(first.id)).toThrow(expect.objectContaining({ status: 409 }));

    fake.finish();
    await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
    expect(fake.calls[1]!.output).toContain("-b");
  });

  it("renders a failed or cancelled job again as a new job of the same request, said to be a retry of it", async () => {
    const { lane } = await setup();
    // This lane has no formats to render in, so a render of one fails at once: a failed job to retry.
    const asked = lane.enqueue({ composition: "cover-demo", label: "teaser", quality: "delivery", format: "9x16", batch: "b1", range: { from: 2, to: 8 }, requestedBy: "agent" });
    await vi.waitFor(() => expect(lane.view().ended[0]).toMatchObject({ id: asked.id, state: "failed" }));

    const again = lane.retry(asked.id, "ui", "hs-2");
    expect(again).toMatchObject({
      state: "queued", composition: "cover-demo", label: "teaser", quality: "delivery", format: "9x16", batch: "b1",
      range: { from: 2, to: 8 }, requestedBy: "ui", retryOf: asked.id, commits: { homestudio: "hs-2" },
    });
    expect(again.id).not.toBe(asked.id);
    // It fails the same way. Once it has ended, the first can be tried once more.
    await vi.waitFor(() => expect(lane.view().ended[0]).toMatchObject({ id: again.id, state: "failed" }));
    expect(lane.retry(asked.id).retryOf).toBe(asked.id);
  });

  it("refuses a retry of a job whose retry is still waiting or rendering (409)", async () => {
    const { lane, fake } = await setup();
    lane.enqueue({ composition: "cover-demo", label: "busy" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    // Cancelled while it waits behind the running one; its retry then waits behind it too.
    const waiting = lane.enqueue({ composition: "cover-demo", label: "wait" });
    lane.cancel(waiting.id);
    const retry = lane.retry(waiting.id);
    expect(retry.state).toBe("queued");
    expect(() => lane.retry(waiting.id)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it("refuses to retry what is waiting, rendering or done (409), and what it doesn't have (404)", async () => {
    const { lane, fake } = await setup();
    const done = lane.enqueue({ composition: "cover-demo", label: "ok" });
    const waiting = lane.enqueue({ composition: "cover-demo", label: "wait" });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    expect(() => lane.retry(done.id)).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => lane.retry(waiting.id)).toThrow(expect.objectContaining({ status: 409 }));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended[0]?.state).toBe("done"));
    expect(() => lane.retry(done.id)).toThrow(/finished|render it again/i);
    expect(() => lane.retry("no-such-job")).toThrow(expect.objectContaining({ status: 404 }));
  });

  it("keeps the failed renders it would have forgotten past the last 50 that ended, up to KEPT_FAILED", async () => {
    const { lane } = await setup();
    const t0 = Date.parse("2026-09-01T00:00:00.000Z");
    // Oldest first: more failed renders than it keeps, then 60 that were done, so every failed one is outside the window.
    const failed = Array.from({ length: KEPT_FAILED + 5 }, (_, i) => endedJob(`failed-${i}`, "failed", t0 + i * 10_000));
    const done = Array.from({ length: 60 }, (_, i) => endedJob(`done-${i}`, "done", t0 + 1_000_000 + i * 10_000));
    await lane.start({ jobs: [], ended: [...failed, ...done] });

    const kept = lane.view().ended.map((j) => j.id);
    // The newest 50 of any kind, newest first, then the failed ones older than them, newest first.
    expect(kept.slice(0, 50)).toEqual(done.slice(-50).reverse().map((j) => j.id));
    expect(kept.slice(50)).toEqual(failed.slice(-KEPT_FAILED).reverse().map((j) => j.id));
    expect(kept).toHaveLength(50 + KEPT_FAILED);
    // A kept one can be tried again.
    expect(lane.retry("failed-" + (KEPT_FAILED + 4)).retryOf).toBe("failed-" + (KEPT_FAILED + 4));
  });
});

describe("laneRecords", () => {
  it("writes both lanes' live jobs into one jobs list, films first", () => {
    const saves: Job[][] = [];
    const { films, renders } = laneRecords({ saveJobs: (jobs) => void saves.push(jobs), ended: () => undefined });
    const film = { kind: "film", id: "f" } as Job;
    const render = { kind: "render", id: "r" } as Job;
    renders.saveJobs([render]);
    films.saveJobs([film]);
    films.saveJobs([]);
    expect(saves.map((s) => s.map((j) => j.id))).toEqual([["r"], ["f", "r"], ["r"]]);
  });
});

describe("a render's loudness", () => {
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", ...args]);
  /** ebur128's integrated loudness and true peak of a file's sound, the way a platform measures it. */
  const measure = (file: string) => {
    const err = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    const summary = err.slice(err.lastIndexOf("Summary"));
    return { lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(summary)![1]), peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(summary)![1]) };
  };
  const never = new AbortController().signal;

  it("is set to -14 LUFS with the picture copied, from a quiet take, -25 LUFS (a bed under -26 is raised only 12 dB, ticket 325)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-loudness-"));
    const file = path.join(dir, "render.mp4");
    ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10:duration=6", "-f", "lavfi", "-i", "sine=f=300:d=6:sample_rate=48000", "-af", "volume=-3dB", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file);
    expect(measure(file).lufs).toBeLessThan(-22);
    const picture = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" });

    await ffmpegLoudness("ffmpeg")(file, -14, never);

    const after = measure(file);
    expect(after.lufs).toBeGreaterThan(-15);
    expect(after.lufs).toBeLessThan(-13);
    expect(after.peak).toBeLessThanOrEqual(-1);
    expect(execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" })).toBe(picture);
    expect(existsSync(`${file}.loud.mp4`)).toBe(false);
  });

  it("raises a quiet bed by 12 dB at most, and says so (ticket 325)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-loudness-"));
    const file = path.join(dir, "render.mp4");
    ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10:duration=6", "-f", "lavfi", "-i", "sine=f=300:d=6:sample_rate=48000", "-af", "volume=-23dB", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file);
    const before = measure(file).lufs;
    expect(before).toBeLessThan(-44);
    expect(before).toBeGreaterThan(-47);
    const said: string[] = [];
    await ffmpegLoudness("ffmpeg")(file, -14, never, (phase) => void said.push(phase));
    // +12 dB, not the +31 that -14 would ask.
    expect(measure(file).lufs - before).toBeGreaterThan(11.4);
    expect(measure(file).lufs - before).toBeLessThan(12.6);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/12 dB at most/);
    // A bed within reach of the target is brought all the way, and nothing is said.
    const near = path.join(dir, "near.mp4");
    ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10:duration=6", "-f", "lavfi", "-i", "sine=f=300:d=6:sample_rate=48000", "-af", "volume=-2dB", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", near);
    await ffmpegLoudness("ffmpeg")(near, -14, never, (phase) => void said.push(phase));
    expect(measure(near).lufs).toBeGreaterThan(-15);
    expect(said).toHaveLength(1);
  });

  it("brings a take whose peaks stand far over its loudness to -14 too, where one gain and the limiter land 6 dB short (two-new-shows 437)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-loudness-"));
    const file = path.join(dir, "render.mp4");
    // A quiet tone with a loud 10 ms burst four times a second: -21.6 LUFS, its bursts 18 dB over it, as a live stage mic's plosives.
    ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10:duration=8", "-f", "lavfi", "-i", "aevalsrc=(0.03+0.6*lt(mod(t\\,0.25)\\,0.01))*sin(2*PI*300*t):s=48000:d=8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file);
    expect(measure(file).lufs).toBeLessThan(-21);
    await ffmpegLoudness("ffmpeg")(file, -14, never);
    const after = measure(file);
    expect(Math.abs(after.lufs + 14)).toBeLessThan(1);
    expect(after.peak).toBeLessThanOrEqual(-1);
    expect(existsSync(`${file}.loud.mp4`)).toBe(false);
  });

  it("leaves a render with no sound as it is", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-loudness-"));
    const file = path.join(dir, "render.mp4");
    ff("-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", file);
    const before = readFileSync(file);
    await ffmpegLoudness("ffmpeg")(file, -14, never);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("is asked of every render at -14 unless the request says another or null, and kept when it's retried", async () => {
    const { lane, fake } = await setup();
    const asked: number[] = [];
    (lane as unknown as { options: { normalize: unknown } }).options.normalize = async (_file: string, lufs: number) => void asked.push(lufs);
    lane.enqueue({ composition: "cover-demo", label: "one" });
    lane.enqueue({ composition: "cover-demo", label: "two", loudness: -16 });
    lane.enqueue({ composition: "cover-demo", label: "three", loudness: null });
    for (let n = 1; n <= 3; n++) {
      await vi.waitFor(() => expect(fake.calls).toHaveLength(n));
      fake.finish();
      await vi.waitFor(() => expect(lane.view().ended).toHaveLength(n));
    }
    expect(asked).toEqual([-14, -16]);
    expect(lane.view().ended.map((j) => j.loudness).sort()).toEqual([-14, -16, null].sort());
  });
});

describe("a render's size (520)", () => {
  /** The lane of `setup`, its composition `width`x`height`, a 9x16 format of that size, and a fake shrinker that says what it was asked. */
  async function sized(width: number, height: number) {
    const set = await setup();
    const shrunk: { file: string; width: number; height: number; quality: string }[] = [];
    const options = (set.lane as unknown as { options: { shrink: unknown; context: Record<string, unknown> } }).options;
    options.shrink = async (file: string, w: number, h: number, quality: string) => void shrunk.push({ file, width: w, height: h, quality });
    const describe = options.context.describe as () => Promise<Record<string, unknown>>;
    options.context.describe = async () => ({ ...(await describe()), width, height });
    options.context.formatRoot = async () => ({ entry: "index.9x16.html", width, height });
    return { ...set, shrunk };
  }
  const record = (renders: string, id: string, format = "9x16") => JSON.parse(readFileSync(path.join(renders, "cover-demo", format, id, "render.json"), "utf8")) as RenderRecord;
  const rendered = async (lane: RenderLane, fake: ReturnType<typeof fakeRenderer>, n: number) => {
    await vi.waitFor(() => expect(fake.calls).toHaveLength(n));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(n));
  };

  it("shrinks a 2160x3840 render to 1080x1920, at draft and at delivery, and render.json says the file's size", async () => {
    const { lane, fake, renders, shrunk } = await sized(2160, 3840);
    lane.enqueue({ composition: "cover-demo", label: "draft", quality: "draft", format: "9x16" });
    await rendered(lane, fake, 1);
    lane.enqueue({ composition: "cover-demo", label: "final", quality: "delivery", format: "9x16" });
    await rendered(lane, fake, 2);
    expect(shrunk).toEqual([
      { file: path.join(renders, "cover-demo", "9x16", "20261005-121900-draft", "render.mp4"), width: 1080, height: 1920, quality: "draft" },
      { file: path.join(renders, "cover-demo", "9x16", "20261005-121900-final", "render.mp4"), width: 1080, height: 1920, quality: "delivery" },
    ]);
    expect(record(renders, "20261005-121900-draft")).toMatchObject({ width: 1080, height: 1920 });
    expect(record(renders, "20261005-121900-final")).toMatchObject({ width: 1080, height: 1920 });
    expect(record(renders, "20261005-121900-final")).not.toHaveProperty("full");
  });

  it("keeps the composition's size when full size is asked for, and a retry keeps asking", async () => {
    const { lane, fake, renders, shrunk } = await sized(2160, 3840);
    const job = lane.enqueue({ composition: "cover-demo", label: "big", quality: "delivery", format: "9x16", full: true });
    expect(job.full).toBe(true);
    await rendered(lane, fake, 1);
    expect(shrunk).toEqual([]);
    expect(record(renders, "20261005-121900-big")).toMatchObject({ width: 2160, height: 3840, full: true });

    fake.fail(new Error("boom"));
    const failing = lane.enqueue({ composition: "cover-demo", label: "again", format: "9x16", full: true });
    await rendered(lane, fake, 2);
    expect(lane.retry(failing.id).full).toBe(true);
  });

  it("leaves a render that is 1080p already, wide or tall, and a composition without a format", async () => {
    const tall = await sized(1080, 1920);
    tall.lane.enqueue({ composition: "cover-demo", label: "tall", format: "9x16" });
    await rendered(tall.lane, tall.fake, 1);
    expect(tall.shrunk).toEqual([]);
    expect(record(tall.renders, "20261005-121900-tall")).toMatchObject({ width: 1080, height: 1920 });

    const wide = await sized(3840, 2160);
    wide.lane.enqueue({ composition: "cover-demo", label: "wide" });
    await rendered(wide.lane, wide.fake, 1);
    expect(wide.shrunk).toMatchObject([{ width: 1920, height: 1080 }]);
    expect(record(wide.renders, "20261005-121900-wide", "")).toMatchObject({ width: 1920, height: 1080 });
  });

  it("sizes the short edge to 1080 with even sides, its shape kept", () => {
    expect(shrunkSize(2160, 3840)).toEqual({ width: 1080, height: 1920 });
    expect(shrunkSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(shrunkSize(1440, 1800)).toEqual({ width: 1080, height: 1350 });
    expect(shrunkSize(1081, 1923)).toEqual({ width: 1080, height: 1922 });
    expect(shrunkSize(1080, 1920)).toBeNull();
    expect(shrunkSize(720, 1280)).toBeNull();
  });

  it("is shrunk by ffmpeg in place, its sound copied", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-shrink-"));
    const file = path.join(dir, "render.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x568:rate=10:duration=1", "-f", "lavfi", "-i", "sine=f=300:d=1:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file]);
    const probe = () => execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,bit_rate", "-of", "json", file], { encoding: "utf8" });
    const audioBefore = (JSON.parse(probe()) as { streams: { codec_type: string; bit_rate?: string }[] }).streams.find((s) => s.codec_type === "audio");
    await ffmpegShrinker("ffmpeg")(file, 160, 284, "draft", new AbortController().signal);
    const streams = (JSON.parse(probe()) as { streams: { codec_type: string; width?: number; height?: number; bit_rate?: string }[] }).streams;
    expect(streams.find((s) => s.codec_type === "video")).toMatchObject({ width: 160, height: 284 });
    expect(streams.find((s) => s.codec_type === "audio")?.bit_rate).toBe(audioBefore?.bit_rate);
    expect(existsSync(`${file}.small.mp4`)).toBe(false);
  });
});

describe("cutting taken-out stretches inside a range render (549)", () => {
  it("computes kept pieces shifted into render-file seconds and calls cutPieces instead of head cut", async () => {
    expect(keptPieces(12.5, 16, 2.5, [{ from: 13.5, to: 14.5 }])).toEqual([{ from: 2.5, to: 3.5 }, { from: 4.5, to: 6 }]);
    expect(keptPieces(10, 20, 0, [{ from: 12, to: 14 }, { from: 16, to: 18 }], 3)).toEqual([
      { from: 0, to: 2 },
      { from: 4, to: 6 },
      { from: 8, to: 13 },
    ]);

    const { lane, fake, cuts, renders } = await setup();
    const pieceCalls: { input: string; output: string; pieces: { from: number; to: number }[]; quality: string }[] = [];
    const cutPieces: PiecesCutter = async (input, output, pieces, quality) => {
      pieceCalls.push({ input, output, pieces, quality });
      await writeFile(output, "pieces bytes");
    };
    (lane as unknown as { options: { cutPieces: PiecesCutter } }).options.cutPieces = cutPieces;

    // With head > 0 (scene two starts at 10, from = 12.5 -> head = 2.5) and one out stretch.
    lane.enqueue({ composition: "cover-demo", quality: "draft", range: { from: 12.5, to: 16, out: [{ from: 13.5, to: 14.5 }] } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
    const dir1 = path.join(renders, "cover-demo", "20261005-121900");
    expect(fake.calls[0]!.output).toBe(path.join(dir1, "range.mp4"));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1));
    expect(cuts).toEqual([]);
    expect(pieceCalls).toEqual([{ input: path.join(dir1, "range.mp4"), output: path.join(dir1, "render.mp4"), pieces: [{ from: 2.5, to: 3.5 }, { from: 4.5, to: 6 }], quality: "draft" }]);
    expect(existsSync(path.join(dir1, "range.mp4"))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(dir1, "render.json"), "utf8"))).toMatchObject({
      seconds: 2.5,
      range: { from: 12.5, to: 16, out: [{ from: 13.5, to: 14.5 }] },
    });

    // With head === 0 (starts on scene two at 10), renderer still writes range.mp4 for cutPieces.
    lane.enqueue({ composition: "cover-demo", quality: "looks", range: { from: 10, to: 18, out: [{ from: 12, to: 14 }] } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
    const dir2 = path.join(renders, "cover-demo", "20261005-121900-2");
    expect(fake.calls[1]!.output).toBe(path.join(dir2, "range.mp4"));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(2));
    expect(pieceCalls[1]).toEqual({ input: path.join(dir2, "range.mp4"), output: path.join(dir2, "render.mp4"), pieces: [{ from: 0, to: 2 }, { from: 4, to: 8 }], quality: "looks" });
    expect(JSON.parse(readFileSync(path.join(dir2, "render.json"), "utf8"))).toMatchObject({ seconds: 6 });

    // Full composition (0..20) with out is NOT dropped to range: null.
    lane.enqueue({ composition: "cover-demo", quality: "draft", range: { from: 0, to: 20, out: [{ from: 5, to: 8 }] } });
    await vi.waitFor(() => expect(fake.calls).toHaveLength(3));
    fake.finish();
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(3));
    expect(pieceCalls[2]!.pieces).toEqual([{ from: 0, to: 5 }, { from: 8, to: 20 }]);
    expect(JSON.parse(readFileSync(path.join(renders, "cover-demo", "20261005-121900-3", "render.json"), "utf8"))).toMatchObject({ seconds: 17 });
  });

  it("ffmpegPiecesCutter cuts and joins real video+audio and silent video to the exact kept duration", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "homestudio-pieces-"));
    const input = path.join(dir, "in.mp4");
    const output = path.join(dir, "out.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=8", "-f", "lavfi", "-i", "sine=f=440:d=8:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", input]);

    const probe = (file: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,duration", "-of", "json", file], { encoding: "utf8" })) as { format: { duration: string }; streams: { codec_type: string; duration: string }[] };
    await ffmpegPiecesCutter("ffmpeg")(input, output, [{ from: 0, to: 2 }, { from: 4, to: 7 }], "draft", new AbortController().signal);
    const info = probe(output);
    expect(Number(info.format.duration)).toBeCloseTo(5, 1);
    expect(Number(info.streams.find((s) => s.codec_type === "video")!.duration)).toBeCloseTo(5, 1);
    expect(Number(info.streams.find((s) => s.codec_type === "audio")!.duration)).toBeCloseTo(5, 1);

    // Silent input (no audio stream) also succeeds cleanly.
    const silentIn = path.join(dir, "silent-in.mp4");
    const silentOut = path.join(dir, "silent-out.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", silentIn]);
    await ffmpegPiecesCutter("ffmpeg")(silentIn, silentOut, [{ from: 0, to: 1.5 }, { from: 3.5, to: 5 }], "draft", new AbortController().signal);
    expect(Number(probe(silentOut).format.duration)).toBeCloseTo(3, 1);

    // End-to-end through RenderLane with real ffmpegPiecesCutter: a cut with `out` renders shorter by that stretch, and without `out` keeps full length.
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-real-pieces-")));
    const comp = path.join(root, "compositions", "demo");
    await mkdir(comp, { recursive: true });
    await writeFile(path.join(comp, "index.html"), `<div id="root" data-composition-id="demo" data-start="0" data-duration="8"><div id="one" data-composition-id="one" data-composition-src="compositions/one.html" data-start="0" data-duration="8"></div></div>`);
    const lane = new RenderLane({
      root: path.join(root, "renders"),
      renderer: {
        version: "0.8.82",
        render: async (_folder, _entry, outFile) => {
          execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=8", "-f", "lavfi", "-i", "sine=f=440:d=8:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", outFile]);
        },
      },
      cutPieces: ffmpegPiecesCutter("ffmpeg"),
      emit: () => undefined,
      context: {
        folderOf: () => comp,
        describe: async () => ({ width: 160, height: 90, seconds: 8, shots: [] }),
        producerCommits: async () => ({}),
        lastEdit: async () => "e1",
      },
    });
    lane.enqueue({ composition: "demo", label: "whole", quality: "draft", range: { from: 0, to: 8 } });
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1), { timeout: 45_000, interval: 100 });
    lane.enqueue({ composition: "demo", label: "cut", quality: "draft", range: { from: 0, to: 8, out: [{ from: 2, to: 4.5 }] } });
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(2), { timeout: 45_000, interval: 100 });
    const ended = lane.view().ended;
    const cutJob = ended.find((j) => j.label === "cut")!;
    const wholeJob = ended.find((j) => j.label === "whole")!;
    const cutMp4 = path.join(root, "renders", "demo", cutJob.render!, "render.mp4");
    const wholeMp4 = path.join(root, "renders", "demo", wholeJob.render!, "render.mp4");
    expect(Number(probe(wholeMp4).format.duration)).toBeCloseTo(8, 1);
    expect(Number(probe(cutMp4).format.duration)).toBeCloseTo(5.5, 1);
  }, 120_000);
});

describe("a render's limit, Cancel and missing footage (710)", () => {
  const lane = async (html: string, extra: Partial<ConstructorParameters<typeof RenderLane>[0]> = {}, linkRefs?: () => Promise<() => Promise<void>>) => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-renders-710-")));
    const folder = path.join(root, "compositions", "c");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "index.html"), html);
    const events: RenderJob[] = [];
    let rendered = 0;
    const renderer: Renderer = {
      version: "t",
      render: (_f, _e, _o, _q, _p, signal) => {
        rendered++;
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    };
    const l = new RenderLane({
      root: path.join(root, "renders"),
      renderer,
      emit: (job) => events.push(job),
      context: {
        folderOf: () => folder,
        describe: async () => ({ width: 640, height: 360, seconds: 2, shots: [] }),
        producerCommits: async () => ({}),
        lastEdit: async () => "e",
        linkRefs: linkRefs ?? (async () => async () => undefined),
      },
      ...extra,
    });
    return { l, events, root, folder, rendered: () => rendered };
  };

  it("stops a render that hangs at its limit and says so", async () => {
    const { l, root } = await lane("<div></div>", { limit: () => 60 });
    l.enqueue({ composition: "c", label: "hung" });
    await vi.waitFor(() => expect(l.view().ended[0]?.state).toBe("failed"), { timeout: 3000 });
    expect(l.view().ended[0]?.error).toMatch(/ran past its limit/);
    await rm(root, { recursive: true, force: true });
  });

  it("ends a cancel pressed while the footage is being linked, within a second, and takes the links out", async () => {
    let undone = false;
    let release!: () => void;
    const linking = new Promise<() => Promise<void>>((resolve) => (release = () => resolve(async () => void (undone = true))));
    const { l, root, rendered } = await lane("<div></div>", {}, () => linking);
    const job = l.enqueue({ composition: "c", label: "slow-link" });
    await vi.waitFor(() => expect(l.view().live[0]?.state).toBe("rendering"));
    const started = Date.now();
    l.cancel(job.id);
    await vi.waitFor(() => expect(l.view().ended[0]?.state).toBe("cancelled"), { timeout: 1000 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(rendered()).toBe(0);
    release();
    await vi.waitFor(() => expect(undone).toBe(true));
    await rm(root, { recursive: true, force: true });
  });

  it("lets HyperFrames play files from outside the folder only for footage on another drive, in a composition made here (editor-by-hand 817)", async () => {
    // What a render's linking leaves: a symbolic link for a file on another drive, a second name of the file for one on this drive.
    const cases = [
      { drive: "another", madeHere: true, outside: true },
      { drive: "another", madeHere: false, outside: null },
      { drive: "this", madeHere: true, outside: false },
    ] as const;
    for (const c of cases) {
      const asked: (boolean | undefined)[] = [];
      const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-renders-817-")));
      const folder = path.join(root, "compositions", "c");
      const at = path.join(folder, "refs", "library", "Drive");
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, "index.html"), `<video src="refs/library/Drive/take-1.mp4"></video>`);
      await writeFile(path.join(root, "take-1.mp4"), "footage");
      const l = new RenderLane({
        root: path.join(root, "renders"),
        renderer: { version: "t", render: async (_f, _e, output, _q, _p, _s, outside) => (asked.push(outside), writeFile(output, "mp4 bytes")) },
        emit: () => undefined,
        context: {
          folderOf: () => folder,
          describe: async () => ({ width: 640, height: 360, seconds: 2, shots: [] }),
          producerCommits: async () => ({}),
          lastEdit: async () => "e",
          linkRefs: async () => {
            await mkdir(at, { recursive: true });
            await (c.drive === "another" ? symlink : link)(path.join(root, "take-1.mp4"), path.join(at, "take-1.mp4"));
            return () => rm(path.join(folder, "refs"), { recursive: true, force: true });
          },
          madeHere: async () => c.madeHere,
        },
      });
      l.enqueue({ composition: "c", label: "drive" });
      await vi.waitFor(() => expect(l.view().ended).toHaveLength(1));
      // One brought in is refused before the renderer starts, which would leave the footage out and end well.
      expect(asked, JSON.stringify(c)).toEqual(c.outside === null ? [] : [c.outside]);
      expect(l.view().ended[0]?.error ?? null).toBe(
        c.outside === null ? "The video renderer can't use refs/library/Drive/take-1.mp4: it is on another drive, and this video was brought in from elsewhere. Move it into HomeStudio's library, then export again." : null,
      );
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads which files HyperFrames left out, though it ends well", () => {
    expect(leftOutOf(`[WARN] [Render] Media "take" source is missing: it is outside the project folder {"renderJobId":"1","src":"refs/library/Drive/take-1.mp4"}`)).toEqual(["refs/library/Drive/take-1.mp4"]);
    expect(leftOutOf(`Media "take" references refs/library/D/h.mp4, which is outside the project in a private location; it was left out of the render.`)).toEqual(["refs/library/D/h.mp4"]);
    expect(leftOutOf("[FileServer] 404 Not Found: /refs/library/D/back drop.png\n[FileServer] 404 Not Found: /favicon.ico")).toEqual(["refs/library/D/back drop.png"]);
    expect(leftOutOf("[INFO] Extracting frames from video 1/1")).toEqual([]);
  });

  it("names the recordings that are not there before the renderer starts", async () => {
    const { l, root, rendered } = await lane(`<video src="refs/library/Drive/take-1.mp4"></video><video src="refs/library/Drive/take-2.mp4"></video>`);
    l.enqueue({ composition: "c", label: "gone" });
    await vi.waitFor(() => expect(l.view().ended[0]?.state).toBe("failed"));
    const error = l.view().ended[0]?.error ?? "";
    expect(error).toContain("Drive/take-1.mp4");
    expect(error).toContain("Drive/take-2.mp4");
    expect(rendered()).toBe(0);
    await rm(root, { recursive: true, force: true });
  });
});
