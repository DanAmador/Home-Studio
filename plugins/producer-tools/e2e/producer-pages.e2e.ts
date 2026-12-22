// The plug-in's own pages, opened as the owner opens them (757): with this folder present the suite's studio has the e2e
// producer (producers.json, copied into the throwaway folder by the harness), so a take's page and a recipe's page open.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { SEED } from "../../../packages/ui/e2e/studio";
import { launch, newScreen, openScreen } from "../../../packages/ui/e2e/screen";

const { url, root } = inject("studio");
const PRODUCER = "e2e-producer";
const TAKE = "e2e-take";
let browser: Browser;

beforeAll(async () => {
  // One take of the producer's recipe, as a film leaves it: the seed's recording as its clip, and its manifest.
  const shot = path.join(root, "plugins/producer-tools/shots", TAKE);
  mkdirSync(shot, { recursive: true });
  copyFileSync(path.join(root, SEED.file), path.join(shot, "clip.mp4"));
  const manifest = { recipe: "intro", parameters: { title: "Hello", seconds: 3 }, commit: "e2e", fps: 30, width: 320, height: 180, frames: 180, filmedAt: new Date().toISOString(), label: "E2E take" };
  writeFileSync(path.join(shot, "manifest.json"), JSON.stringify(manifest));
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

describe("the producer tools plug-in's pages open", () => {
  it("a take's page", async () => {
    await openScreen(await newScreen(browser), url, `#/${PRODUCER}/${TAKE}`, /filmed on its own/, "plugin-shot");
  });

  it("a recipe's page", async () => {
    await openScreen(await newScreen(browser), url, `#/${PRODUCER}/:recipes/intro`, "A title card that slides in.", "plugin-recipe");
  });

  it("the films and takes page", async () => {
    await openScreen(await newScreen(browser), url, "#/:films", /Films|takes/i, "plugin-films");
  });
});
