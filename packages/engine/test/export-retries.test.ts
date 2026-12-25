import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RenderJob } from "@homestudio/contract/api";
import { listRenders, RenderLane, type Renderer } from "../src/renders";
import { plainError, plainLine } from "../../ui/src/components/workflows/errors";

const CHROME_TIMEOUT_RAW =
  "hyperframes render ended with 1: Error: Chrome cannot start within 30000ms. Set HYPERFRAMES_BROWSER_PATH to a Chrome or Chromium executable.";

async function setup(failTimes: number, errorMessage = CHROME_TIMEOUT_RAW, retryDelays: readonly number[] = [5, 5]) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-export-retries-")));
  const compositions = path.join(root, "compositions");
  await mkdir(path.join(compositions, "demo"), { recursive: true });
  await writeFile(path.join(compositions, "demo", "index.html"), `<div id="root" data-composition-id="demo" data-start="0" data-duration="5"></div>`);

  let attempts = 0;
  const events: RenderJob[] = [];
  const renderer: Renderer = {
    version: "0.8.106",
    render: async (_folder, _entry, output, _quality, onProgress, signal) => {
      attempts += 1;
      if (signal.aborted) throw new Error("Cancelled.");
      if (attempts <= failTimes) {
        throw new Error(errorMessage, { cause: errorMessage });
      }
      onProgress(100, "Render complete");
      await writeFile(output, "mp4 bytes");
    },
  };

  const renders = path.join(root, "renders");
  const lane = new RenderLane({
    root: renders,
    renderer,
    retryDelays,
    emit: (job) => events.push(job),
    now: () => new Date(2026, 11, 25, 12, 0, 0),
    context: {
      folderOf: (name) => (name === "demo" ? path.join(compositions, name) : null),
      describe: async () => ({ width: 1920, height: 1080, seconds: 5, shots: [] }),
      producerCommits: async () => ({}),
      lastEdit: async () => "e-1",
    },
  });

  return { lane, renders, events, attempts: () => attempts };
}

describe("export retries when Chrome cannot start in time (W5)", () => {
  it("waits and retries when Chrome times out once, and finishes the export", async () => {
    const { lane, renders, events, attempts } = await setup(1);
    lane.enqueue({ composition: "demo", label: "once" });

    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1));
    expect(lane.view().ended[0]?.state).toBe("done");
    expect(attempts()).toBe(2);
    expect(events.some((e) => e.progress?.phase.includes("trying again (2/3)"))).toBe(true);
    expect(await listRenders(renders, "demo")).toHaveLength(1);
  });

  it("retries up to twice more before failing (succeeds on the third try)", async () => {
    const { lane, attempts } = await setup(2);
    lane.enqueue({ composition: "demo", label: "twice" });

    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1));
    expect(lane.view().ended[0]?.state).toBe("done");
    expect(attempts()).toBe(3);
  });

  it("fails after three tries with a plain line and allows one Try again", async () => {
    const { lane, attempts } = await setup(3);
    const first = lane.enqueue({ composition: "demo", label: "thrice" });

    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(1));
    const ended = lane.view().ended[0]!;
    expect(ended.id).toBe(first.id);
    expect(ended.state).toBe("failed");
    expect(attempts()).toBe(3);
    expect(ended.error).toBe(CHROME_TIMEOUT_RAW);

    // Feed the engine's real error string into the UI plain-language translator.
    const plain = plainError(ended.error!);
    expect(plain.again).toBe(true);
    expect(plainLine(ended.error!)).toBe("Chrome couldn't start in time — the computer may be busy. Close a few apps and try again.");

    // One Try again queues a single retry job; a duplicate retry while it is live is refused.
    const retried = lane.retry(ended.id, "ui");
    expect(retried.retryOf).toBe(ended.id);
    expect(() => lane.retry(ended.id, "ui")).toThrow(/already being tried again/);
    await vi.waitFor(() => expect(lane.view().ended).toHaveLength(2));
    expect(lane.view().ended[0]?.state).toBe("done");
  });

  it("does not retry when Chrome is not installed, and cancels immediately during a retry wait", async () => {
    const missing = await setup(3, "hyperframes render ended with 1: Error: Could not find Chrome (ver. 131.0.6778.204).");
    missing.lane.enqueue({ composition: "demo", label: "no-chrome" });
    await vi.waitFor(() => expect(missing.lane.view().ended).toHaveLength(1));
    expect(missing.lane.view().ended[0]?.state).toBe("failed");
    expect(missing.attempts()).toBe(1);

    const waiting = await setup(3, CHROME_TIMEOUT_RAW, [60_000, 60_000]);
    const job = waiting.lane.enqueue({ composition: "demo", label: "cancel-wait" });
    await vi.waitFor(() => expect(waiting.events.some((e) => e.progress?.phase.includes("trying again"))).toBe(true));
    waiting.lane.cancel(job.id);
    await vi.waitFor(() => expect(waiting.lane.view().ended).toHaveLength(1));
    expect(waiting.lane.view().ended[0]?.state).toBe("cancelled");
    expect(waiting.attempts()).toBe(1);
  });
});
