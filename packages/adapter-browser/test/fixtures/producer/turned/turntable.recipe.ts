import { readFileSync } from "node:fs";
import type { WebRecipe } from "@homestudio/contract/browser";
import { fromPerformance, take, type FilmCamera, type Performance, type Vocabulary } from "@homestudio/adapter-browser/performance";

/** The test site's turntable, filmed from a performance of it with its view moves as camera actions (HomeStudio#99). */
const turned = fromPerformance(JSON.parse(readFileSync(new URL("./turntable.recording.json", import.meta.url), "utf8")) as Performance, { camera: true });

const vocabulary: Vocabulary = (who, page) => (who === "stage" ? page.locator("#stage") : who === "list" ? page.locator("#list") : null);

type View = { angle: number; zoom: number };

/** Films a view camera action: eases the turntable's pose to the action's over its move frames, as an app's moveView does. */
const filmView: FilmCamera = async (camera, action) => {
  const to = action.pose as View;
  const from = await camera.page.evaluate(() => (window as unknown as { view: View }).view);
  const frames = action.move ?? 12;
  const set = (v: View) => camera.page.evaluate((v) => (window as unknown as { setView(v: View): void }).setView(v), v);
  if (frames === 0) return set(to);
  for (let i = 1; i <= frames; i++) {
    const k = i / frames;
    await set(i === frames ? to : { angle: from.angle + (to.angle - from.angle) * k, zoom: from.zoom + (to.zoom - from.zoom) * k });
    await camera.hold(1);
  }
};
filmView.words = () => "turn the view";

export default {
  about: turned.about,
  parameters: turned.parameters,
  valueTypes: [
    ...turned.valueTypes,
    {
      name: "cameraAction",
      about: "view: the turntable's pose, eased to over move frames.",
      fields: [
        { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
        { name: "do", type: { kind: "choice", options: [{ id: "view" }] }, required: true },
        { name: "move", type: { kind: "integer", min: 0 } },
        { name: "pose", type: { kind: "value", name: "turntableView" } },
      ],
    },
    {
      name: "turntableView",
      fields: [
        { name: "angle", type: { kind: "number" }, required: true },
        { name: "zoom", type: { kind: "number", min: 0 }, required: true },
      ],
    },
  ],
  async stage(page, { url }) {
    await page.goto(`${url}/turntable.html`);
    await page.locator("body[data-ready=yes]").waitFor({ state: "attached" });
  },
  film: (camera, { params }) => take(camera, turned, vocabulary, params, { filmCamera: filmView }),
  read: () => ({
    angle: (window as unknown as { view: View }).view.angle,
    zoom: (window as unknown as { view: View }).view.zoom,
    presses: Number(document.getElementById("stage")!.dataset.presses),
    scrolled: document.getElementById("list")!.scrollTop,
  }),
} satisfies WebRecipe<Record<string, unknown>>;
