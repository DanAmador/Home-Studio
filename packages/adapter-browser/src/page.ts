import type { Problem } from "@homestudio/contract";
import type { WebRecipe, WebShotSize } from "@homestudio/contract/browser";
import type { Locator, Page } from "playwright-core";

/**
 * The recipe every website has, shipped with the browser adapter, so a site films before anyone
 * writes code for it: open a path, wait until it's ready, then the schedule's actions (hold, point,
 * click, scroll), each at its second of the shot. A producer's own `page.recipe.ts` takes its place.
 *
 * The producer says what, the composition says when: every timing is a value of `seconds` or
 * `schedule`, never a constant here. The picture's size is a view.
 */

type Verb = "hold" | "point" | "click" | "scroll" | "scroll-up";
type Action = { t: number; who?: string; do: Verb; hold?: number };
type Params = { path: string; seconds: number; schedule: Action[]; size: string };

const FPS = 30;
const frames = (seconds: number) => Math.round(seconds * FPS);
/** Where `scroll` to who leaves who's top: a fifth of the way down the page's window. */
const LANDS_AT = 0.2;
/** How much of the window one `scroll` with no who moves. A distance, not a timing. */
const SCREEN = 0.8;

/** Visible text, or a CSS selector when it starts like one (`#id`, `.class`, `[attr]`). */
function whoOf(page: Page, who: string | undefined): Locator | null {
  if (!who) return null;
  if (/^[#.[]/.test(who)) return page.locator(who).first();
  return page.getByText(who, { exact: true }).first();
}

/** The page's window for a picture of `size`: at 1.5 device px per CSS px when its sides allow, else 1. */
export function windowFor(size: string): WebShotSize {
  const [w, h] = size.split("x").map(Number) as [number, number];
  return w % 3 === 0 && h % 3 === 0 ? { width: (w * 2) / 3, height: (h * 2) / 3, scale: 1.5 } : { width: w, height: h, scale: 1 };
}

export const PAGE: WebRecipe<Params> = {
  about: "A page of the site: opened at its path, filmed once it's ready, while the schedule holds, points, clicks and scrolls through it.",
  parameters: [
    { name: "path", title: "Path", about: "The page to open, after the site's URL: / for its home.", type: { kind: "text" }, default: "/", required: true },
    { name: "seconds", title: "Length", type: { kind: "number", min: 1, max: 120, unit: "s" }, default: 8, required: true },
    {
      name: "schedule",
      title: "Schedule",
      about: "What happens on the page, each action at its second of the shot. Between them, the page holds.",
      type: { kind: "values", name: "pageAction" },
      default: [
        { t: 1, do: "scroll", hold: 2 },
        { t: 4, do: "scroll", hold: 2 },
      ],
    },
    {
      name: "size",
      title: "Picture size",
      about: "The frame, WxH in pixels, both even. The page's window is this at 1.5 px per CSS px when both sides divide by 3.",
      type: { kind: "size" },
      default: "1920x1080",
      required: true,
      group: "camera",
      role: "view",
    },
  ],
  valueTypes: [
    {
      name: "pageAction",
      title: "Page action",
      about:
        "hold: nothing moves. point: the pointer goes to who (the middle when unsaid). click: the pointer goes to who and clicks. scroll: the page scrolls until who is near the top, or one screen down when unsaid. scroll-up: one screen up. Each takes hold seconds (1 when unsaid).",
      fields: [
        { name: "t", title: "At", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
        { name: "who", title: "Who", about: "Visible text on the page, or a CSS selector.", type: { kind: "text" } },
        {
          name: "do",
          title: "Does",
          type: { kind: "choice", options: [{ id: "hold" }, { id: "point" }, { id: "click" }, { id: "scroll" }, { id: "scroll-up" }] },
          required: true,
        },
        { name: "hold", title: "For", type: { kind: "number", min: 1 / 30, unit: "s" } },
      ],
    },
  ],
  rules: ["The path starts with /.", "Every action starts before the shot ends, and after the one before it has ended.", "Both sides of the picture are even."],
  check({ path, seconds, schedule, size }) {
    const problems: Problem[] = [];
    const say = (parameter: string, message: string) => problems.push({ code: "invalid_parameter", parameter, message });
    if (!path.startsWith("/")) say("path", `path must start with /, as /about does, not "${path}".`);
    let free = 0;
    // In time order, each named by its place in the schedule as written.
    for (const [i, a] of [...schedule.entries()].sort(([, x], [, y]) => x.t - y.t)) {
      if (a.t >= seconds) say("schedule", `schedule: action ${i + 1} (${a.do} at ${a.t} s) is at or after the shot's end, ${seconds} s.`);
      else if (a.t < free) say("schedule", `schedule: action ${i + 1} (${a.do} at ${a.t} s) starts before the one before it ends, at ${free} s.`);
      free = Math.max(free, a.t + (a.hold ?? 1));
    }
    const [w, h] = size.split("x").map(Number) as [number, number];
    if (w > 7680 || h > 7680) say("size", `size ${size} is larger than 7680 on a side.`);
    return problems;
  },
  size: (params) => windowFor(params.size),

  /** Ready: loaded, the network quiet (or 10 s gone), fonts in, images decoded, and the top of the page in view. */
  async stage(page, { url, params }) {
    await page.goto(`${url}${params.path}`, { waitUntil: "load", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
    await page.evaluate(async () => {
      await document.fonts?.ready;
      const images = Array.from(document.images).filter((img) => !img.complete);
      await Promise.race([Promise.all(images.map((img) => img.decode().catch(() => undefined))), new Promise((r) => setTimeout(r, 5000))]);
      window.scrollTo(0, 0);
    });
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
      // Going to who takes a third of the action, at most 12 frames; the rest is the action itself.
      const reach = Math.min(12, Math.floor(length / 3));
      switch (a.do) {
        case "hold":
          await camera.hold(length);
          break;
        case "point":
          await camera.moveTo(who ?? middle, { frames: length });
          break;
        case "click": {
          // Going to who takes at least a frame; in a one-frame action that's its frame, and the click lands as it ends.
          const going = who ? Math.max(1, reach) : 0;
          if (who) await camera.moveTo(who, { frames: going });
          await camera.click({ after: Math.max(who ? 0 : 1, length - going) });
          break;
        }
        case "scroll":
        case "scroll-up": {
          const box = who ? await who.boundingBox({ timeout: 1000 }).catch(() => null) : null;
          const screen = Math.round(size.height * SCREEN);
          const dy = box ? Math.round(box.y - size.height * LANDS_AT) : a.do === "scroll" ? screen : -screen;
          await camera.scroll(dy, { frames: length });
          break;
        }
      }
    }
    const end = frames(params.seconds);
    if (camera.frame < end) await camera.hold(end - camera.frame);
  },

  /** Per frame: how far down the page is, in CSS px and as a share of how far it goes. */
  read() {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    return { scrollY: Math.round(window.scrollY), scrolled: max > 0 ? Math.round((window.scrollY / max) * 1000) / 1000 : 0 };
  },
};
