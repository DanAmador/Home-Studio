import type { WebRecipe } from "@homestudio/contract/browser";
import { MAX_FRAMES, tooMany } from "@cjs/limits";

type Params = { frames: number };

/** Loaded as CommonJS (it reads __dirname), its limit from the producer's own lib through a path alias. */
export default {
  about: `Holds for up to ${MAX_FRAMES} frames, filmed from ${require("node:path").basename(__dirname)}.`,
  parameters: [{ name: "frames", type: { kind: "integer", min: 1 }, default: 3 }],
  check: (params) => (tooMany(params.frames) ? [{ code: "invalid_parameter", parameter: "frames", message: `frames is at most ${MAX_FRAMES}.` }] : []),
  async stage(page, { url }) {
    await page.goto(`${url}/index.html`);
    await page.locator("body[data-ready=yes]").waitFor({ state: "attached" });
  },
  async film(camera, { params }) {
    await camera.beat("held").hold(params.frames);
  },
} satisfies WebRecipe<Params>;
