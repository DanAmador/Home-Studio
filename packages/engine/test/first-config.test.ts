import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrepRecipe } from "@homestudio/contract/prep";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, loadOrCreateConfig, userConfigDir } from "../src/config";
import { exportConfigurationBundle, readConfiguration, useConfiguration, writeConfigurationPrep, writeConfigurationRunPresets, writeConfigurationWorkflow } from "../src/configuration";
import { shippedWorkflows } from "../src/workflows/builtins";

const made: string[] = [];
afterEach(async () => {
  useConfiguration(null);
  for (const d of made.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("a first start writes its settings file where the built UI is looked for", () => {
  it("at the repo's root when started from a package inside it, as pnpm start does", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hs-first-"));
    made.push(root);
    await writeFile(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    const inner = path.join(root, "packages", "app");
    await mkdir(inner, { recursive: true });
    const { file, created, config } = await loadOrCreateConfig({ HOMESTUDIO_STORE: path.join(root, "store") }, inner);
    expect(created).toBe(true);
    expect(file).toBe(path.join(root, "homestudio.config.json"));
    expect(existsSync(path.join(inner, "homestudio.config.json"))).toBe(false);
    expect(config.root).toBe(root);
    expect(JSON.parse(await readFile(file, "utf8")).producers).toEqual([]);
  });

  it("names the editor when started as a release (752), and nothing for dev or a test", async () => {
    const start = async (env: NodeJS.ProcessEnv) => {
      const root = await mkdtemp(path.join(tmpdir(), "hs-first-"));
      made.push(root);
      const { file, config } = await loadOrCreateConfig({ HOMESTUDIO_STORE: path.join(root, "store"), HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS, ...env }, root);
      return { written: JSON.parse(await readFile(file, "utf8")).configuration as string | undefined, id: config.configuration?.id };
    };
    expect(await start({ npm_lifecycle_event: "start" })).toEqual({ written: "editor", id: "editor" });
    expect(await start({ HOMESTUDIO_RELEASE: "1" })).toEqual({ written: "editor", id: "editor" });
    expect((await start({ npm_lifecycle_event: "dev" })).written).toBeUndefined();
    expect((await start({ npm_lifecycle_event: "start", HOMESTUDIO_RELEASE: "0" })).written).toBeUndefined();
    expect((await start({ npm_lifecycle_event: "start", HOMESTUDIO_CONFIGURATION: "acme" })).written).toBeUndefined();
  });

  it("writes packaged settings to the user's config folder and finds them again from a fresh program folder (770)", async () => {
    const userHome = await mkdtemp(path.join(tmpdir(), "hs-user-home-"));
    const program1 = await mkdtemp(path.join(tmpdir(), "hs-prog1-"));
    const program2 = await mkdtemp(path.join(tmpdir(), "hs-prog2-"));
    const elsewhere = await mkdtemp(path.join(tmpdir(), "hs-cwd-"));
    made.push(userHome, program1, program2, elsewhere);
    const configurations = path.resolve(import.meta.dirname, "../configurations");
    for (const dir of [program1, program2]) {
      for (const id of ["comedian", "editor"]) await cp(path.join(configurations, id), path.join(dir, "configurations", id), { recursive: true });
    }

    const baseEnv: NodeJS.ProcessEnv = {
      HOME: userHome,
      USERPROFILE: userHome,
      APPDATA: path.join(userHome, "AppData", "Roaming"),
      XDG_CONFIG_HOME: path.join(userHome, ".config"),
      HOMESTUDIO_STORE: path.join(userHome, "store"),
    };
    const expectedFile = path.join(userConfigDir(baseEnv), "homestudio.config.json");

    const first = await loadOrCreateConfig({ ...baseEnv, HOMESTUDIO_HOME: program1 }, elsewhere);
    expect(first.created).toBe(true);
    expect(first.file).toBe(expectedFile);
    expect(existsSync(expectedFile)).toBe(true);
    expect(existsSync(path.join(program1, "homestudio.config.json"))).toBe(false);

    // Persist a user setting and remove the first program folder completely.
    const raw = JSON.parse(await readFile(expectedFile, "utf8")) as Record<string, unknown>;
    await writeFile(expectedFile, `${JSON.stringify({ ...raw, updateNotice: true }, null, 2)}\n`);
    await rm(program1, { recursive: true, force: true });

    // A fresh program folder finds the same config and skips first-start creation.
    const second = await loadOrCreateConfig({ ...baseEnv, HOMESTUDIO_HOME: program2 }, elsewhere);
    expect(second.created).toBe(false);
    expect(second.file).toBe(expectedFile);
    expect(second.config.updateNotice).toBe(true);
    expect(existsSync(path.join(program2, "homestudio.config.json"))).toBe(false);

    const loaded = await loadConfig({ ...baseEnv, HOMESTUDIO_HOME: program2 }, elsewhere);
    expect(loaded.file).toBe(expectedFile);
    expect(loaded.updateNotice).toBe(true);
  });

  it("copies a configuration placed inside the program folder into the user config folder so deleting the old program folder still starts (770)", async () => {
    const comedianJson = JSON.parse(
      await readFile(path.resolve(import.meta.dirname, "../configurations/comedian/configuration.json"), "utf8"),
    ) as Record<string, unknown>;
    const customConfig = { ...comedianJson, id: "club-night", name: "Club Night", fixed: true };

    for (const layout of ["subfolder", "root-file", "bundle"] as const) {
      const userHome = await mkdtemp(path.join(tmpdir(), `hs-beside-home-${layout}-`));
      const program1 = await mkdtemp(path.join(tmpdir(), `hs-beside-prog1-${layout}-`));
      const program2 = await mkdtemp(path.join(tmpdir(), `hs-beside-prog2-${layout}-`));
      const elsewhere = await mkdtemp(path.join(tmpdir(), `hs-beside-cwd-${layout}-`));
      made.push(userHome, program1, program2, elsewhere);

      if (layout === "subfolder") {
        await mkdir(path.join(program1, "configuration", "brand-kits"), { recursive: true });
        await writeFile(path.join(program1, "configuration", "configuration.json"), `${JSON.stringify(customConfig, null, 2)}\n`);
        await writeFile(path.join(program1, "configuration", "brand-kits", "club.json"), JSON.stringify({ id: "club" }));
      } else if (layout === "root-file") {
        await writeFile(path.join(program1, "configuration.json"), `${JSON.stringify(customConfig, null, 2)}\n`);
        await writeFile(path.join(program1, "unrelated-binary.txt"), "do not copy");
      } else {
        const srcCfg = await mkdtemp(path.join(tmpdir(), "hs-bundle-src-"));
        made.push(srcCfg);
        await mkdir(path.join(srcCfg, "brand-kits"), { recursive: true });
        await writeFile(path.join(srcCfg, "configuration.json"), `${JSON.stringify(customConfig, null, 2)}\n`);
        await writeFile(path.join(srcCfg, "brand-kits", "club.json"), JSON.stringify({ id: "club" }));
        const bundle = exportConfigurationBundle(readConfiguration(srcCfg));
        await writeFile(path.join(program1, "club-night.homestudio-configuration.json"), `${JSON.stringify(bundle, null, 2)}\n`);
      }

      const baseEnv: NodeJS.ProcessEnv = {
        HOME: userHome,
        USERPROFILE: userHome,
        APPDATA: path.join(userHome, "AppData", "Roaming"),
        XDG_CONFIG_HOME: path.join(userHome, ".config"),
        HOMESTUDIO_STORE: path.join(userHome, "store"),
      };
      const cfgDir = userConfigDir(baseEnv);
      const expectedFile = path.join(cfgDir, "homestudio.config.json");

      const first = await loadOrCreateConfig({ ...baseEnv, HOMESTUDIO_HOME: program1 }, elsewhere);
      expect(first.created).toBe(true);
      expect(first.file).toBe(expectedFile);
      expect(first.config.configuration?.id).toBe("club-night");
      expect(first.config.configuration?.folder.startsWith(cfgDir)).toBe(true);

      const saved = JSON.parse(await readFile(expectedFile, "utf8")) as { configuration?: string };
      expect(saved.configuration).toBe(layout === "bundle" ? "./club-night" : "./configuration");
      expect(saved.configuration?.includes("..")).toBe(false);
      if (layout === "root-file") {
        expect(existsSync(path.join(cfgDir, "configuration", "unrelated-binary.txt"))).toBe(false);
      }
      if (layout === "bundle") {
        expect(existsSync(path.join(program1, "club-night"))).toBe(false);
      }

      // Delete the first program folder completely and start from a fresh second program folder.
      await rm(program1, { recursive: true, force: true });

      const second = await loadOrCreateConfig({ ...baseEnv, HOMESTUDIO_HOME: program2 }, elsewhere);
      expect(second.created).toBe(false);
      expect(second.file).toBe(expectedFile);
      expect(second.config.configuration?.id).toBe("club-night");
      expect(second.config.configuration?.fixed).toBe(true);
      if (layout === "subfolder" || layout === "bundle") {
        expect(second.config.configuration?.ownBrands).toHaveProperty("club");
      }
    }
  });

  it("keeps what the user saved into that configuration when the settings file is deleted for a fresh start (770)", async () => {
    const comedian = JSON.parse(await readFile(path.resolve(import.meta.dirname, "../configurations/comedian/configuration.json"), "utf8")) as Record<string, unknown>;
    const custom = JSON.stringify({ ...comedian, id: "club-night", name: "Club Night" });

    for (const layout of ["subfolder", "root-file", "bundle"] as const) {
      const [userHome, program, elsewhere] = await Promise.all(["home", "prog", "cwd"].map((name) => mkdtemp(path.join(tmpdir(), `hs-kept-${name}-`)))) as [string, string, string];
      made.push(userHome, program, elsewhere);
      const source = layout === "root-file" ? program : path.join(layout === "bundle" ? elsewhere : program, "configuration");
      await mkdir(path.join(source, "brand-kits"), { recursive: true });
      await writeFile(path.join(source, "configuration.json"), custom);
      await writeFile(path.join(source, "brand-kits", "club.json"), JSON.stringify({ id: "club" }));
      if (layout === "bundle") await writeFile(path.join(program, "club-night.homestudio-configuration.json"), JSON.stringify(exportConfigurationBundle(readConfiguration(source))));

      const env: NodeJS.ProcessEnv = {
        HOME: userHome,
        USERPROFILE: userHome,
        APPDATA: path.join(userHome, "AppData", "Roaming"),
        XDG_CONFIG_HOME: path.join(userHome, ".config"),
        HOMESTUDIO_STORE: path.join(userHome, "store"),
        HOMESTUDIO_HOME: program,
      };
      const first = await loadOrCreateConfig(env, elsewhere);
      const folder = first.config.configuration!.folder;
      expect(first.config.configuration!.ownBrands, layout).toHaveProperty("club");

      // Saved the way the studio saves them.
      useConfiguration(first.config.configuration);
      const shipped = shippedWorkflows()[0]!;
      writeConfigurationWorkflow({ ...shipped, id: "late-show", name: "Late show" });
      writeConfigurationRunPresets("late-show", []);
      writeConfigurationPrep({ id: "my-prep", name: "My prep", modules: [] } as unknown as PrepRecipe);
      const saved = ["workflows/late-show.json", "run-presets/late-show.json", "preps/my-prep.json"].map((name) => path.join(folder, name));
      const before = await Promise.all(saved.map((file) => readFile(file, "utf8")));

      await rm(first.file);
      const again = await loadOrCreateConfig(env, elsewhere);
      expect(again.created, layout).toBe(true);
      expect(again.config.configuration!.folder, layout).toBe(folder);
      expect(await Promise.all(saved.map((file) => readFile(file, "utf8"))), layout).toEqual(before);
      expect(again.config.configuration!.ownWorkflows.map((w) => w.id), layout).toContain("late-show");
      expect(again.config.configuration!.ownBrands, layout).toHaveProperty("club");
    }
  });

  it("places userConfigDir in the OS config folder for Mac, Windows and Linux (770)", () => {
    expect(userConfigDir({ HOME: "/Users/pat" }, "darwin")).toBe(path.join("/Users/pat", "Library", "Application Support", "HomeStudio"));
    expect(userConfigDir({ APPDATA: "/Users/pat/AppData/Roaming", USERPROFILE: "/Users/pat" }, "win32")).toBe(path.join("/Users/pat/AppData/Roaming", "HomeStudio"));
    expect(userConfigDir({ USERPROFILE: "/Users/pat" }, "win32")).toBe(path.join("/Users/pat", "AppData", "Roaming", "HomeStudio"));
    expect(userConfigDir({ XDG_CONFIG_HOME: "/home/pat/.cfg", HOME: "/home/pat" }, "linux")).toBe(path.join("/home/pat/.cfg", "HomeStudio"));
    expect(userConfigDir({ HOME: "/home/pat" }, "linux")).toBe(path.join("/home/pat", ".config", "HomeStudio"));
  });
});
