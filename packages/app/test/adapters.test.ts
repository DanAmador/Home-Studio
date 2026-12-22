import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { builtInAdapters } from "../src/adapters";

const made: string[] = [];
afterEach(async () => {
  for (const d of made.splice(0)) await rm(d, { recursive: true, force: true });
});

/** A plug-ins folder holding one plug-in, `private`, with one file. */
async function plugins(file?: string, text = "") {
  const root = await mkdtemp(path.join(tmpdir(), "hs-plugins-"));
  made.push(root);
  await mkdir(path.join(root, "private"));
  if (file) await writeFile(path.join(root, "private", file), text);
  return { HOMESTUDIO_PLUGINS: root } as NodeJS.ProcessEnv;
}

describe("the adapters the app starts with (758)", () => {
  it("are its own two when no plug-in brings one", async () => {
    expect(Object.keys(await builtInAdapters(await plugins())).sort()).toEqual(["browser", "command"]);
  });

  it("and the ones a plug-in beside it exports, but never in place of its own", async () => {
    const env = await plugins("adapters.mjs", "export const adapters = { unity: { label: 'Unity', create: () => null }, command: { label: 'Not mine' } };\n");
    const all = await builtInAdapters(env);
    expect(Object.keys(all).sort()).toEqual(["browser", "command", "unity"]);
    expect(all.unity).toMatchObject({ label: "Unity" });
    expect(all.command).not.toMatchObject({ label: "Not mine" });
  });

  it("name the plug-in that can't be loaded", async () => {
    await expect(builtInAdapters(await plugins("adapters.mjs", "throw new Error('no editor');\n"))).rejects.toThrow(/The plug-in private can't be loaded .*no editor/);
    await expect(builtInAdapters(await plugins("adapters.mjs", "export const other = 1;\n"))).rejects.toThrow(/The plug-in private can't be loaded: .*exports no "adapters"/);
  });
});
