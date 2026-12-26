import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConfigurationSummary, ProjectsAnswer, WorkflowForm } from "@homestudio/contract/api";
import { loadOrCreateConfig } from "../src/config";
import { useConfiguration } from "../src/configuration";
import { createEngine } from "../src/server";

/** What the download opens as (854): the general editor, unless its settings file already says another. */
const made: string[] = [];
afterEach(async () => {
  useConfiguration(null);
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** Starts a release on a fresh store, with the settings file given or none, and asks it what a page would. */
async function release(settings?: string) {
  const root = await mkdtemp(path.join(tmpdir(), "hs-release-"));
  made.push(root);
  await mkdir(path.join(root, "store"));
  const at = path.join(root, "homestudio.config.json");
  if (settings !== undefined) await writeFile(at, settings);
  const env = { HOMESTUDIO_RELEASE: "1", HOMESTUDIO_FFMPEG: "ffmpeg", HOMESTUDIO_STORE: path.join(root, "store"), HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS };
  const { config, file, created } = await loadOrCreateConfig(env, root);
  expect(file).toBe(at);
  const engine = await createEngine({ config, adapters: {}, commitOf: async () => null });
  const headers = { host: `127.0.0.1:${config.port}` };
  const get = async <T>(url: string) => (await engine.app.inject({ method: "GET", url, headers })).json() as T;
  try {
    return {
      created,
      settings: await readFile(file, "utf8"),
      says: await get<ConfigurationSummary>("/api/configuration"),
      projects: (await get<ProjectsAnswer>("/api/projects-list")).projects.filter((p) => p.name !== null).map((p) => ({ name: p.name, kind: p.kind })),
      castRequired: (await get<WorkflowForm>("/api/workflows/find-moments/form")).questions.find((q) => q.id === "cast")?.required,
      workflows: (await get<{ id: string }[]>("/api/workflows")).map((w) => w.id),
    };
  } finally {
    await engine.close();
  }
}

describe("the configuration a release runs (854)", () => {
  it("a fresh store opens as the editor: three project kinds, no owner tools, who is on stage optional", async () => {
    const got = await release();
    expect(got.created).toBe(true);
    expect(JSON.parse(got.settings)).toMatchObject({ configuration: "editor" });
    expect(got.says).toMatchObject({ id: "editor", name: "HomeStudio", projectKinds: ["blank", "trailer", "show"], ownerTools: false });
    expect(got.projects).toEqual([{ name: "sample-project", kind: "blank" }]);
    expect(got.castRequired).toBe(false);
    expect(got.workflows).toContain("find-moments");
    // Sending to YouTube needs the owner's own Google keys.
    expect(got.workflows).not.toContain("publish-approved-cuts");
  });

  it("a settings file that says comedian keeps working, and is not rewritten", async () => {
    const settings = `${JSON.stringify({ port: 4710, producers: [], configuration: "comedian" }, null, 2)}\n`;
    const got = await release(settings);
    expect(got.created).toBe(false);
    expect(got.settings).toBe(settings);
    expect(got.says).toMatchObject({ id: "comedian", name: "Comedian", projectKinds: ["show"], ownerTools: false });
    expect(got.projects).toEqual([{ name: "sample-show", kind: "show" }]);
    expect(got.castRequired).toBe(true);
    expect(got.workflows).toContain("publish-approved-cuts");
  });
});
