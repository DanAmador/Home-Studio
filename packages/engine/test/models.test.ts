import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ModelDownload } from "../src/compositions/transcript";
import { modelsDir, systemCacheDir, systemCacheRoot } from "../src/config";
import { ModelShelf } from "../src/models";
import { shareModels } from "../src/storage";

const dirs: string[] = [];
const tmp = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-models-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

describe("the models folder", () => {
  it("is one for every store on this computer, and a cache put elsewhere keeps its own", () => {
    const shared = path.join(systemCacheRoot(), "models");
    expect(modelsDir(systemCacheDir("/a/one"))).toBe(shared);
    expect(modelsDir(systemCacheDir("/b/two"))).toBe(shared);
    const own = path.resolve("/elsewhere/cache");
    expect(modelsDir(own)).toBe(path.join(own, "models"));
  });

  it.skipIf(process.platform === "darwin")("takes over what a store's own cache held, without touching what is already shared", async () => {
    const root = await tmp();
    vi.stubEnv(process.platform === "win32" ? "LOCALAPPDATA" : "XDG_CACHE_HOME", root);
    try {
      const cache = systemCacheDir("/a/one");
      const shared = modelsDir(cache);
      await mkdir(path.join(cache, "models", "sherpa-onnx"), { recursive: true });
      await mkdir(path.join(shared, "sherpa-onnx"), { recursive: true });
      await writeFile(path.join(cache, "models", "sherpa-onnx", "a.onnx"), "a");
      await writeFile(path.join(cache, "models", "sherpa-onnx", "b.onnx"), "mine");
      await writeFile(path.join(shared, "sherpa-onnx", "b.onnx"), "shared");
      await shareModels(cache);
      expect(await readFile(path.join(shared, "sherpa-onnx", "a.onnx"), "utf8")).toBe("a");
      expect(await readFile(path.join(shared, "sherpa-onnx", "b.onnx"), "utf8")).toBe("shared");
      expect(existsSync(path.join(cache, "models", "sherpa-onnx", "a.onnx"))).toBe(false);
      expect(existsSync(path.join(cache, "models", "sherpa-onnx", "b.onnx"))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("a model's download", () => {
  const body = "the model";
  const model = (dir: string): ModelDownload => ({ id: "m", name: "M", why: "w", to: "hear words", url: "https://example.com/m", bytes: body.length, sha256: createHash("sha256").update(body).digest("hex"), file: path.join(dir, "m.onnx") });
  const settled = async (shelf: ModelShelf) => vi.waitFor(async () => {
    const [m] = (await shelf.view()).models;
    expect(m!.running).toBe(false);
    return m!;
  });

  it("is asked for by name, and is here once it arrived whole", async () => {
    const shelf = new ModelShelf([model(await tmp())], async () => new Response(body));
    expect((await shelf.view()).models[0]).toMatchObject({ here: false, running: false });
    expect(shelf.download("other")).toBe(false);
    expect(shelf.download("m")).toBe(true);
    expect((await shelf.view()).models[0]).toMatchObject({ running: true });
    expect(await settled(shelf)).toMatchObject({ here: true, error: null });
  });

  it("says a dropped network in words, and a retry carries on", async () => {
    let tries = 0;
    const shelf = new ModelShelf([model(await tmp())], async () => {
      if (tries++ === 0) throw new TypeError("fetch failed");
      return new Response(body);
    });
    shelf.download("m");
    expect(await settled(shelf)).toMatchObject({ here: false, error: "The network dropped. What arrived is kept; Retry carries on." });
    shelf.download("m");
    expect(await settled(shelf)).toMatchObject({ here: true, error: null });
  });
});
