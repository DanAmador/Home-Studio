import type { WebRecipe } from "@homestudio/contract/browser";

/** A producer's own recipe called page: it takes the built-in one's place. */
export default {
  about: "This producer's own page.",
  async stage(page, { url }) {
    await page.goto(`${url}/index.html`);
  },
  async film(camera) {
    await camera.hold(2);
  },
} satisfies WebRecipe;
