import type { WebRecipe } from "@homestudio/contract/browser";
import type { Locator, Page } from "playwright-core";

/**
 * semantic-graph's deployed scene, graph.example.com/scene: its Graphify sample graph (393
 * nodes in folder groups, a force layout, three.js), filmed through a schedule of camera actions.
 *
 * The producer says what, the composition says when: every timing is a value of `schedule` or
 * `seconds`, never a constant here, so a composition can move an action by its `t`.
 */

type Verb = "hold" | "point" | "zoom-in" | "zoom-out" | "orbit";
type Action = { t: number; who?: string; do: Verb; hold?: number };
type Params = { seconds: number; schedule: Action[] };

const FPS = 30;
/** How far one zoom turns the wheel, and one orbit drags, in CSS px. Distances, not timings. */
const ZOOM_PX = 700;
const ORBIT_PX = 360;
const frames = (seconds: number) => Math.round(seconds * FPS);

/** A group's label (`services`, `top level`) or any visible text; a CSS selector when it starts like one. */
function whoOf(page: Page, who: string | undefined): Locator | null {
  if (!who) return null;
  if (/^[#.[]/.test(who)) return page.locator(who).first();
  return page.getByText(who, { exact: true }).first();
}

export default {
  about: "graph.example.com's scene with its sample graph, as its schedule of camera actions films it: point, zoom in or out, orbit, hold.",
  parameters: [
    { name: "seconds", title: "Length", type: { kind: "number", min: 1, max: 60, unit: "s" }, default: 10, required: true },
    {
      name: "schedule",
      title: "Schedule",
      about: "The camera's actions, each at its second of the shot.",
      type: { kind: "values", name: "graphSceneAction" },
      default: [
        { t: 0.5, do: "point", who: "services", hold: 1 },
        { t: 2, do: "zoom-in", who: "services", hold: 2 },
        { t: 5, do: "orbit", hold: 2.5 },
        { t: 8, do: "zoom-out", hold: 1.5 },
      ],
    },
  ],
  valueTypes: [
    {
      name: "graphSceneAction",
      title: "Camera action",
      about:
        "hold: nothing moves. point: the pointer goes to who. zoom-in and zoom-out: the wheel turns at who (the middle when unsaid). orbit: a drag sideways turns the graph. Each takes hold seconds (1 when unsaid).",
      fields: [
        { name: "t", title: "At", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
        { name: "who", title: "Who", about: "A group's label, any visible text, or a CSS selector.", type: { kind: "text" } },
        {
          name: "do",
          title: "Does",
          type: { kind: "choice", options: [{ id: "hold" }, { id: "point" }, { id: "zoom-in" }, { id: "zoom-out" }, { id: "orbit" }] },
          required: true,
        },
        { name: "hold", title: "For", type: { kind: "number", min: 1 / 30, unit: "s" } },
      ],
    },
  ],
  rules: ["Every action starts before the shot ends, and after the one before it has ended."],
  check({ seconds, schedule }) {
    const problems = [];
    let free = 0;
    for (const [i, a] of [...schedule.entries()].sort(([, x], [, y]) => x.t - y.t)) {
      const ends = a.t + (a.hold ?? 1);
      if (a.t >= seconds) problems.push(`action ${i + 1} (${a.do} at ${a.t} s) is at or after the shot's end, ${seconds} s.`);
      else if (a.t < free) problems.push(`action ${i + 1} (${a.do} at ${a.t} s) starts before the one before it ends, at ${free} s.`);
      free = Math.max(free, ends);
    }
    return problems.map((message) => ({ code: "invalid_parameter" as const, parameter: "schedule", message: `schedule: ${message}` }));
  },

  /** The scene, its sample graph loaded and its layout at rest: the ready hook. */
  async stage(page, { url }) {
    await page.goto(`${url}/scene`, { waitUntil: "load" });
    await page.getByRole("button", { name: /Try a sample graph/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Try a sample graph/ }).click();
    // Ready: every group's label is up and none has moved for a second, so the layout is at rest.
    await page.waitForFunction(
      () => {
        const labels = [...document.querySelectorAll("button[aria-label$=' nodes']")];
        const at = labels.map((b) => b.getBoundingClientRect()).map((r) => `${Math.round(r.x)},${Math.round(r.y)}`).join(";");
        const w = window as unknown as { __hsLast?: string; __hsSince?: number };
        if (labels.length === 0 || at !== w.__hsLast) {
          w.__hsLast = at;
          w.__hsSince = Date.now();
          return false;
        }
        return Date.now() - (w.__hsSince ?? Date.now()) > 1000;
      },
      undefined,
      { timeout: 60_000, polling: 250 },
    );
    // A clean picture: no toast, no hint.
    for (const name of ["Close toast", "Dismiss the controls hint"]) {
      await page.getByRole("button", { name, exact: true }).click({ timeout: 2000 }).catch(() => undefined);
    }
  },

  async film(camera, { params }) {
    const { page } = camera;
    const size = page.viewportSize() ?? { width: 1280, height: 720 };
    const middle = { x: size.width / 2, y: size.height / 2 };
    for (const a of [...params.schedule].sort((x, y) => x.t - y.t)) {
      const start = frames(a.t);
      if (camera.frame < start) await camera.hold(start - camera.frame);
      const length = Math.max(1, frames(a.hold ?? 1));
      const who = whoOf(page, a.who);
      camera.beat(a.who ? `${a.do} ${a.who}` : a.do);
      // Going to who takes a third of the action, at most 12 frames; the rest is the move itself.
      const reach = Math.min(12, Math.floor(length / 3));
      switch (a.do) {
        case "hold":
          await camera.hold(length);
          break;
        case "point":
          await camera.moveTo(who ?? middle, { frames: length });
          break;
        case "zoom-in":
        case "zoom-out":
          if (reach > 0) await camera.moveTo(who ?? middle, { frames: reach });
          await camera.scroll(a.do === "zoom-in" ? -ZOOM_PX : ZOOM_PX, { frames: length - reach });
          break;
        case "orbit": {
          // A drag that starts on a node moves the node, so it starts in the strip under the toolbar, where none sits.
          const from = { x: middle.x - ORBIT_PX / 2, y: 96 };
          if (reach > 0) await camera.moveTo(who ?? from, { frames: reach });
          const box = who ? await who.boundingBox() : null;
          const x = box ? box.x + box.width / 2 : from.x;
          const y = box ? box.y + box.height / 2 : from.y;
          await camera.drag({ x: x + ORBIT_PX, y }, { frames: length - reach });
          break;
        }
      }
    }
    const end = frames(params.seconds);
    if (camera.frame < end) await camera.hold(end - camera.frame);
  },

  /** Per frame: the graph's size from its group labels, and where the labels sit, which says how the camera moved. */
  read() {
    const labels = [...document.querySelectorAll("button[aria-label$=' nodes']")];
    const centres = labels.map((b) => b.getBoundingClientRect()).map((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }));
    const xs = centres.map((c) => c.x);
    const ys = centres.map((c) => c.y);
    const mean = (v: number[]) => (v.length ? Math.round((v.reduce((s, n) => s + n, 0) / v.length) * 10) / 10 : null);
    return {
      nodes: labels.reduce((sum, b) => sum + Number(/(\d+) nodes$/.exec(b.getAttribute("aria-label") ?? "")?.[1] ?? 0), 0),
      groups: labels.length,
      spread: xs.length ? Math.round(Math.max(...xs) - Math.min(...xs)) : null,
      labelX: mean(xs),
      labelY: mean(ys),
    };
  },

  /** Each group's label, by its name. */
  regions() {
    const boxes: Record<string, Element | null> = {};
    for (const b of document.querySelectorAll("button[aria-label$=' nodes']")) {
      const name = (b.getAttribute("aria-label") ?? "").replace(/, \d+ nodes$/, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
      if (name) boxes[name] = b;
    }
    return boxes;
  },
} satisfies WebRecipe<Params>;
