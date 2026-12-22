import type { WebRecipe } from "@homestudio/contract/browser";

/** A recipe whose stage fails: its film fails with the recipe's words, and leaves no shot. */
export default {
  about: "Fails while staging.",
  async stage() {
    throw new Error("nothing to see");
  },
  async film(camera) {
    await camera.hold(1);
  },
} satisfies WebRecipe;
