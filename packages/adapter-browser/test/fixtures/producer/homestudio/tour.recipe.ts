import type { WebRecipe } from "@homestudio/contract/browser";
import { holdFor } from "@fixture/frames";

type Action = { t: number; who?: string; do: "hold" | "click"; hold?: number };
type Params = { frames: number; label: string; schedule: Action[] };

/** The test site's tour: its parameters, a schedule of its own value type, and every camera call a shot needs. */
export default {
  about: "Holds on the test page, then presses its button.",
  parameters: [
    { name: "frames", type: { kind: "integer", min: 1, max: 120 }, default: 6 },
    { name: "label", type: { kind: "text" }, default: "go" },
    { name: "schedule", type: { kind: "values", name: "tourAction" }, default: [] },
  ],
  valueTypes: [
    {
      name: "tourAction",
      about: "hold: nothing happens. click: presses who.",
      fields: [
        { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
        { name: "who", type: { kind: "text" } },
        { name: "do", type: { kind: "choice", options: [{ id: "hold" }, { id: "click" }] }, required: true },
        { name: "hold", type: { kind: "number", min: 1 / 30, unit: "s" } },
      ],
    },
  ],
  rules: ["label isn't stop."],
  check: (params) => (params.label === "stop" ? [{ code: "invalid_parameter", parameter: "label", message: "label can't be stop." }] : []),
  async stage(page, { url }) {
    await page.goto(`${url}/index.html`);
    await page.locator("body[data-ready=yes]").waitFor({ state: "attached" });
  },
  async film(camera, { params }) {
    await camera.beat("open").hold(holdFor(params.frames));
    await camera.note(JSON.stringify(params.schedule)).moveTo(camera.page.locator("#btn"), { frames: 3 });
    await camera.beat(params.label).click({ after: 2 });
    await camera.moveTo({ x: 100, y: 300 }, { frames: 2 });
    await camera.scroll(200, { frames: 3 });
  },
  read: () => ({
    rafs: (window as unknown as { __rafs: number }).__rafs,
    ticks: (window as unknown as { __ticks: number }).__ticks,
    now: performance.now(),
    box: new DOMMatrix(getComputedStyle(document.getElementById("box")!).transform).m41,
    button: document.getElementById("btn")!.textContent,
    scrolled: document.getElementById("list")!.scrollTop,
  }),
  regions() {
    return { button: document.getElementById("btn"), missing: document.getElementById("nothing") };
  },
} satisfies WebRecipe<Params>;
