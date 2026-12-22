import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectsAnswer } from "@homestudio/contract/api";
import { loadConfiguration } from "../src/configuration";
import { loadOrCreateConfig, DEFAULT_CONFIG, resolveConfig } from "../src/config";
import { useConfiguration } from "../src/configuration";
import { modelDownloads, needsLaughModel } from "../src/compositions/transcript";
import { createEngine } from "../src/server";

/** Each configuration opens on its own store and lists only that store's work (636). */
const cleanup: string[] = [];
afterEach(async () => {
  useConfiguration(null);
  for (const d of cleanup.splice(0)) await rm(d, { recursive: true, force: true });
});
const tmp = async () => {
  const d = await mkdtemp(path.join(tmpdir(), "hs-store-"));
  cleanup.push(d);
  return d;
};
const env = { HOMESTUDIO_FFMPEG: "ffmpeg", HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS };

async function projectsOf(store: string, configuration: string) {
  const config = resolveConfig({ port: 80, store, producers: [], configuration }, store, env);
  const engine = await createEngine({ config, adapters: {}, commitOf: async () => null });
  try {
    const r = await engine.app.inject({ method: "GET", url: "/api/projects-list" });
    return (r.json() as ProjectsAnswer).projects.filter((p) => p.name !== null).map((p) => ({ name: p.name, title: p.title, kind: p.kind }));
  } finally {
    await engine.close();
  }
}

describe("a store per configuration", () => {
  it("names its own folder in Documents, Everything keeps the old one, a setting wins", () => {
    const at = (o: object, e: NodeJS.ProcessEnv = env) => resolveConfig({ port: 80, producers: [], ...o }, "/tmp/x", e).store;
    expect(at({ configuration: "comedian" })).toBe(path.join(homedir(), "Documents", "HomeStudio Comedian"));
    expect(at({ configuration: "acme" })).toBe(path.join(homedir(), "Documents", "HomeStudio Acme"));
    expect(at({ configuration: "everything" })).toBe(path.join(homedir(), "HomeStudio"));
    expect(at({})).toBe(path.join(homedir(), "HomeStudio"));
    expect(at({ configuration: "comedian", store: "/tmp/mine" })).toBe(path.resolve("/tmp/mine"));
    expect(at({ configuration: "comedian" }, { ...env, HOMESTUDIO_STORE: "/tmp/env" })).toBe(path.resolve("/tmp/env"));
  });

  it("the settings a first start writes leave the store to the configuration", () => {
    expect("store" in DEFAULT_CONFIG).toBe(false);
  });

  it("a fresh Comedian store lists one sample show, a fresh Acme store one sample tutorial", async () => {
    expect(await projectsOf(await tmp(), "comedian")).toEqual([expect.objectContaining({ name: "sample-show", kind: "show" })]);
    expect(await projectsOf(await tmp(), "acme")).toEqual([expect.objectContaining({ name: "sample-tutorial", kind: "tutorial" })]);
  });

  it("neither lists a project from another store on the same machine, and a restart adds no second sample", async () => {
    const owner = await tmp();
    await writeFile(path.join(owner, "projects.json"), JSON.stringify({ projects: { "panel-show": { madeBy: { by: "person" }, picks: [] }, "overdrive-trailer": { madeBy: { by: "person" }, picks: [] } } }));
    const comedian = await tmp();
    const first = await projectsOf(comedian, "comedian");
    expect(first.map((p) => p.name)).toEqual(["sample-show"]);
    expect((await projectsOf(comedian, "comedian")).map((p) => p.name)).toEqual(["sample-show"]);
    expect((await projectsOf(await tmp(), "acme")).map((p) => p.name)).toEqual(["sample-tutorial"]);
    // the owner's store keeps just its own work: Everything seeds nothing
    expect((await projectsOf(owner, "everything")).map((p) => p.name).sort()).toEqual(["overdrive-trailer", "panel-show"]);
  });

  it("a store that has a projects file is never seeded, and a corrupt one is left alone", async () => {
    const store = await tmp();
    await mkdir(store, { recursive: true });
    await writeFile(path.join(store, "projects.json"), JSON.stringify({ projects: {} }));
    expect(await projectsOf(store, "comedian")).toEqual([]);
    const bad = await tmp();
    await writeFile(path.join(bad, "projects.json"), "{ nope");
    await projectsOf(bad, "comedian").catch(() => undefined);
    expect(await readFile(path.join(bad, "projects.json"), "utf8")).toBe("{ nope");
  });

  it("picks up a configuration placed beside the app folder on first start and gates laugh models (648)", async () => {
    for (const [id, expectedSample, expectLaugh] of [
      ["comedian", "sample-show", true],
      ["acme", "sample-tutorial", false],
    ] as const) {
      const appDir = await tmp();
      const storeDir = await tmp();
      await rm(storeDir, { recursive: true, force: true });
      const shippedJson = JSON.parse(await readFile(path.join(loadConfiguration(id).folder, "configuration.json"), "utf8")) as Record<string, unknown>;
      await mkdir(path.join(appDir, "configuration"), { recursive: true });
      await writeFile(path.join(appDir, "configuration", "configuration.json"), JSON.stringify({ ...shippedJson, fixed: true }));

      const { config, created } = await loadOrCreateConfig({ HOMESTUDIO_STORE: storeDir, HOMESTUDIO_FFMPEG: "ffmpeg" }, appDir);
      expect(created).toBe(true);
      expect(config.configuration?.id).toBe(id);
      expect(config.configuration?.fixed).toBe(true);
      expect(resolveConfig({ port: 80, producers: [] }, appDir, { HOMESTUDIO_FFMPEG: "ffmpeg" }).store).toBe(
        path.join(homedir(), "Documents", String(shippedJson.store)),
      );
      expect(needsLaughModel(config.configuration)).toBe(expectLaugh);
      expect(modelDownloads(path.join(storeDir, "models"), config.configuration).some((d) => /laugh/i.test(d.id))).toBe(expectLaugh);

      const engine = await createEngine({ config, adapters: {}, commitOf: async () => null });
      try {
        const res = await engine.app.inject({ method: "GET", url: "/api/projects-list", headers: { host: `127.0.0.1:${config.port}` } });
        expect(res.statusCode, res.body).toBe(200);
        const list = res.json() as ProjectsAnswer;
        expect(list.projects.filter((p) => p.name !== null).map((p) => p.name)).toEqual([expectedSample]);
      } finally {
        await engine.close();
      }
    }
  });
});
