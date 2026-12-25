import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { hyperframesEnv } from "../src/compositions/check";
import { resolveConfig } from "../src/config";
import { runHyperframes } from "../src/hyperframes-cli";
import { createEngine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";
import { threeScene } from "./three-scene";

// The suite gives each file a home of its own; HyperFrames' browser lives in the real one.
process.env.HOME = userInfo().homedir;

/**
 * The real HyperFrames CLI drawing a real 3D scene, made through the app as a film's is. A render is split between workers,
 * each its own browser: the frames have to be the same however many there are. It needs a graphics card and HyperFrames'
 * browser, which CI's machines don't have.
 */
it.skipIf(!!process.env.CI)("a small 3D scene renders to the same frames with one worker and with three", async () => {
  const made = await makeProducer();
  const store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  try {
    const post = async (url: string, payload: unknown) => {
      const res = await engine.app.inject({ method: "POST", url, payload: payload as never });
      expect(res.statusCode, res.body).toBeLessThan(300);
    };
    await post("/api/compositions", { name: "world", shots: [], width: 320, height: 180 });
    await post("/api/compositions/world/authored", { slot: "box", html: threeScene("box", 3), seconds: 3 });
    const folder = path.join(store, "compositions", "world");
    const out = await mkdtemp(path.join(tmpdir(), "homestudio-three-render-"));

    const framesWith = async (workers: number) => {
      const to = path.join(out, `by-${workers}`);
      const render = () =>
        new Promise<string>((resolve, reject) =>
          runHyperframes(["render", "-o", to, "--format", "png-sequence", "-w", String(workers)], { cwd: folder, env: hyperframesEnv(), timeout: 240_000, maxBuffer: 1 << 26 }, (error, stdout, stderr) =>
            error ? reject(new Error(`${error.message}\n${stdout}\n${stderr}`)) : resolve(`${stdout}\n${stderr}`),
          ),
        );
      // HyperFrames gives its browser a few seconds to say its version, which a busy machine outlasts: that, and only that, is asked again.
      const again = (e: Error) => {
        if (!/Chrome cannot start[\s\S]*ETIMEDOUT/.test(e.message)) throw e;
        return render();
      };
      const said = await render().catch(again).catch(again);
      const files = (await readdir(to)).filter((f) => f.endsWith(".png")).sort();
      return { said, frames: await Promise.all(files.map(async (f) => createHash("sha256").update(await readFile(path.join(to, f))).digest("hex"))) };
    };
    const one = await framesWith(1);
    const three = await framesWith(3);
    expect(one.said).toContain("1 workers");
    expect(three.said).toContain('"workerCount":3');

    expect(one.frames).toHaveLength(90);
    // The box turns in every frame, so none is blank or stuck.
    expect(new Set(one.frames).size).toBe(90);
    expect(three.frames).toEqual(one.frames);
  } finally {
    await engine.close();
  }
}, 600_000);
