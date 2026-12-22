import type { WebRecipe } from "@homestudio/contract/browser";

/** A recipe the producer already has, so a recording can't take its name. */
export default {
  about: "Says hello.",
  async stage(page, { url }) {
    await page.goto(url);
  },
  async film(camera) {
    await camera.hold(2);
  },
} satisfies WebRecipe;
