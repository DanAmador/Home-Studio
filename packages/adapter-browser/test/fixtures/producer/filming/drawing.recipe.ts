import type { WebRecipe } from "@homestudio/contract/browser";
import { filmingPage, type FilmingCamera } from "@homestudio/adapter-browser/performance";
import { dragOnPad } from "../../e2e/form.helper";

export default {
  about: "Films a helper that drags on the pad as the e2e suite's dragOnCanvas does.",
  async stage(page, { url }) {
    await page.goto(`${url}/form.html`);
  },
  async film(camera) {
    await dragOnPad(filmingPage(camera as FilmingCamera), { startX: 50, startY: 50, deltaX: 300, deltaY: 100 });
    await camera.hold(3);
  },
  read: () => ({ from: document.getElementById("pad")!.dataset.from ?? null, to: document.getElementById("pad")!.dataset.to ?? null }),
} satisfies WebRecipe<Record<string, never>>;
