import type { WebRecipe } from "@homestudio/contract/browser";

type Size = "wide" | "medium" | "close";
type CameraAction = { t: number; do: "frame" | "wide" | "tilt"; who?: "button"; size?: Size; move?: number };
type Params = { camera: CameraAction[] };

const SHARE: Record<Size, number> = { wide: 0.35, medium: 0.6, close: 0.85 };
const NAMES: Record<string, string> = { button: "the button" };

/**
 * A producer that films camera actions in the picture (HomeStudio#98): its `cameraAction` value type
 * says it films `frame`, `wide` and its own `tilt`, and its camera track is a view parameter. It
 * frames the button by scaling the page round it, tilts by turning it, and records each as a camera
 * event where it begins.
 */
export default {
  about: "Frames the test page's button, tilts, and goes wide again, in the picture.",
  parameters: [
    {
      name: "camera",
      title: "Camera",
      type: { kind: "values", name: "cameraAction" },
      role: "view",
      default: [
        { t: 0.2, do: "frame", who: "button", size: "close", move: 6 },
        { t: 0.6, do: "tilt", move: 6 },
        { t: 1, do: "wide", move: 6 },
      ],
    },
  ],
  valueTypes: [
    {
      name: "cameraAction",
      about: "frame: the button at a shot size. tilt: turns the page a little. wide: the whole page again.",
      fields: [
        { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
        { name: "do", type: { kind: "choice", options: [{ id: "frame" }, { id: "wide" }, { id: "tilt" }] }, required: true },
        { name: "who", type: { kind: "choice", options: [{ id: "button" }] } },
        { name: "size", type: { kind: "choice", options: [{ id: "wide" }, { id: "medium" }, { id: "close" }] } },
        { name: "move", type: { kind: "integer", min: 0 } },
      ],
    },
  ],
  async stage(page, { url }) {
    await page.goto(`${url}/index.html`);
    await page.locator("body[data-ready=yes]").waitFor({ state: "attached" });
    await page.addStyleTag({ content: "#box { animation: none !important; }" });
  },
  async film(camera, { params }) {
    const page = camera.page;
    const view = page.viewportSize() ?? { width: 1280, height: 720 };
    for (const action of [...params.camera].sort((a, b) => a.t - b.t)) {
      const at = Math.round(action.t * 30);
      if (at > camera.frame) await camera.hold(at - camera.frame);
      const box = action.who ? await page.locator("#btn").boundingBox() : null;
      const transform =
        action.do === "frame" && box
          ? (() => {
              // The button's box fills the size's share of the frame on its binding side, centred.
              const scale = SHARE[action.size ?? "medium"] / Math.max(box.width / view.width, box.height / view.height);
              const cx = box.x + box.width / 2;
              const cy = box.y + box.height / 2;
              return `translate(${view.width / 2 - cx * scale}px, ${view.height / 2 - cy * scale}px) scale(${scale})`;
            })()
          : action.do === "tilt"
            ? "rotate(4deg)"
            : "none";
      camera.cameraAction({ do: action.do, ...(action.who ? { who: action.who } : {}), ...(action.size ? { size: action.size } : {}), ...(action.do === "frame" && action.who ? { words: `frame ${NAMES[action.who]}, ${action.size ?? "medium"}` } : {}) });
      await page.evaluate((t) => {
        document.body.style.transformOrigin = "0 0";
        document.body.style.transform = t;
      }, transform);
      await camera.hold(Math.max(1, action.move ?? 12));
    }
    await camera.hold(6);
  },
  regions() {
    return { button: document.getElementById("btn") };
  },
} satisfies WebRecipe<Params>;
