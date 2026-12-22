import type { WebRecipe } from "@homestudio/contract/browser";
import { filmingPage, type FilmingCamera } from "@homestudio/adapter-browser/performance";
import { dragAcrossPad, saveName } from "../../e2e/form.helper";

export default {
  about: "Films the form's helpers as they are, through the filming page.",
  parameters: [{ name: "name", type: { kind: "text" }, default: "Ada" }],
  async stage(page, { url }) {
    await page.goto(`${url}/form.html`);
  },
  async film(camera, { params }) {
    const page = filmingPage(camera as FilmingCamera);
    camera.beat("start");
    await saveName(page, params.name);
    camera.beat("saved");
    await dragAcrossPad(page);
    camera.beat("dragged");
    await camera.hold(3);
  },
  read: () => ({
    typed: (document.getElementById("name") as HTMLInputElement).value,
    status: document.getElementById("status")!.textContent,
    agreed: (document.getElementById("agree") as HTMLInputElement).checked,
    dragging: !(document.getElementById("hint") as HTMLElement).hidden,
    from: document.getElementById("pad")!.dataset.from ?? null,
    to: document.getElementById("pad")!.dataset.to ?? null,
    now: Math.round(performance.now()),
  }),
} satisfies WebRecipe<{ name: string }>;
