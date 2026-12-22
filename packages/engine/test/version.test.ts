import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { diagnosticsText } from "../src/server";
import { storeVersion } from "../src/store";
import { appVersion } from "../src/version";

const root = path.resolve(import.meta.dirname, "../../..");
const rootVersion = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;

describe("the app's one version", () => {
  it("is the root package.json's, with the store version the app writes", () => {
    expect(appVersion(root)).toEqual({ version: rootVersion, storeVersion: storeVersion() });
  });
  it("is unknown for a folder without a package.json", () => {
    expect(appVersion(path.join(root, "nowhere")).version).toBe("unknown");
  });
  it("heads Copy diagnostics", () => {
    expect(diagnosticsText(null, { root }).split("\n")[0]).toBe(`HomeStudio ${rootVersion} (store version ${storeVersion()})`);
  });
  it("is the newest entry of the changelog and the update page", () => {
    expect(readFileSync(path.join(root, "CHANGELOG.md"), "utf8")).toMatch(new RegExp(`^## ${rootVersion.replace(/\./g, "\\.")}$`, "m"));
    expect(readFileSync(path.join(root, "docs/guide/update.html"), "utf8")).toContain(`<h3>${rootVersion}</h3>`);
  });
  it("the update page names every settings file the app reads from its folder, and pnpm install for a new folder", () => {
    const page = readFileSync(path.join(root, "docs/guide/update.html"), "utf8");
    expect(page).toContain("homestudio.config.json");
    expect(page).toContain(".env");
    expect(page).toContain("pnpm install");
    // The files really are kept out of git, so a git pull leaves them.
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toMatch(/^homestudio\.config\.json$/m);
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toMatch(/^\.env$/m);
    // And the app still reads its secrets from `.env` beside the config.
    expect(readFileSync(path.join(root, "packages/app/src/main.ts"), "utf8")).toContain('path.join(dir, ".env")');
  });
});
