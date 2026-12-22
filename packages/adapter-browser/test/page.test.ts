import { describe, expect, it } from "vitest";
import type { Camera, Target, WebRecipe } from "@homestudio/contract/browser";
import type { Page } from "playwright-core";
import { checkParameters, withDefaults } from "../src/check";
import { PAGE, windowFor } from "../src/page";

type Action = { t: number; who?: string; do: "hold" | "point" | "click" | "scroll" | "scroll-up"; hold?: number };
type Params = { path: string; seconds: number; schedule: Action[]; size: string };

const recipe = PAGE as unknown as WebRecipe<Params>;
const defaults = withDefaults(PAGE.parameters ?? [], {}) as Params;
const check = (params: Partial<Params>) => recipe.check!({ ...defaults, ...params });
const messages = (params: Partial<Params>) => check(params).map((p) => p.message);

describe("the page recipe's defaults", () => {
  it("are the home page, 8 s, two scrolls and a 1080p picture", () => {
    expect(defaults).toEqual({
      path: "/",
      seconds: 8,
      schedule: [
        { t: 1, do: "scroll", hold: 2 },
        { t: 4, do: "scroll", hold: 2 },
      ],
      size: "1920x1080",
    });
  });

  it("pass its own specs and its own check", () => {
    expect(checkParameters(PAGE.parameters ?? [], PAGE.valueTypes ?? [], {})).toEqual([]);
    expect(check({})).toEqual([]);
  });
});

describe("the page recipe's check", () => {
  it("refuses a path without a leading /, on path", () => {
    expect(check({ path: "about" })).toEqual([{ code: "invalid_parameter", parameter: "path", message: 'path must start with /, as /about does, not "about".' }]);
    expect(check({ path: "/about" })).toEqual([]);
  });

  it("refuses an action at the shot's end or after it, on schedule", () => {
    expect(check({ seconds: 4, schedule: [{ t: 4, do: "hold" }] })).toEqual([
      { code: "invalid_parameter", parameter: "schedule", message: "schedule: action 1 (hold at 4 s) is at or after the shot's end, 4 s." },
    ]);
    expect(messages({ seconds: 4, schedule: [{ t: 9, do: "click", who: "Go" }] })).toEqual(["schedule: action 1 (click at 9 s) is at or after the shot's end, 4 s."]);
    expect(check({ seconds: 4, schedule: [{ t: 3.9, do: "hold" }] })).toEqual([]);
  });

  it("lets an action that starts before the end run past it", () => {
    expect(check({ seconds: 4, schedule: [{ t: 3, do: "hold", hold: 5 }] })).toEqual([]);
  });

  it("refuses an action that starts before the one before it ends, a hold of 1 s when unsaid", () => {
    expect(messages({ schedule: [{ t: 1, do: "hold" }, { t: 1.5, do: "point" }] })).toEqual(["schedule: action 2 (point at 1.5 s) starts before the one before it ends, at 2 s."]);
    expect(messages({ schedule: [{ t: 1, do: "scroll", hold: 3 }, { t: 3, do: "hold" }] })).toEqual(["schedule: action 2 (hold at 3 s) starts before the one before it ends, at 4 s."]);
    expect(messages({ schedule: [{ t: 2, do: "hold" }, { t: 2, do: "click" }] })).toEqual(["schedule: action 2 (click at 2 s) starts before the one before it ends, at 3 s."]);
  });

  it("lets an action start the moment the one before it ends", () => {
    expect(check({ schedule: [{ t: 1, do: "hold", hold: 2 }, { t: 3, do: "hold" }] })).toEqual([]);
    expect(check({ schedule: [{ t: 0, do: "hold" }, { t: 1, do: "hold" }, { t: 2, do: "hold" }] })).toEqual([]);
  });

  it("measures an overlap from the latest end so far, not only the action just before", () => {
    // The first runs to 6 s; the second ends at 3 s, so the third, at 4 s, still overlaps the first.
    expect(messages({ schedule: [{ t: 1, do: "hold", hold: 5 }, { t: 2, do: "hold" }, { t: 4, do: "hold" }] })).toEqual([
      "schedule: action 2 (hold at 2 s) starts before the one before it ends, at 6 s.",
      "schedule: action 3 (hold at 4 s) starts before the one before it ends, at 6 s.",
    ]);
  });

  it("checks the schedule in time order, whatever order it's written in", () => {
    expect(check({ schedule: [{ t: 4, do: "hold" }, { t: 1, do: "hold" }] })).toEqual([]);
  });

  it("names an action by its place in the schedule as written, not in time order", () => {
    // Written second, at 1 s; the first, at 1.5 s, starts before it ends.
    expect(messages({ schedule: [{ t: 1.5, do: "point" }, { t: 1, do: "hold" }] })).toEqual(["schedule: action 1 (point at 1.5 s) starts before the one before it ends, at 2 s."]);
    expect(messages({ seconds: 4, schedule: [{ t: 6, do: "hold" }, { t: 1, do: "hold" }] })).toEqual(["schedule: action 1 (hold at 6 s) is at or after the shot's end, 4 s."]);
  });

  it("refuses a picture larger than 7680 on a side, on size", () => {
    expect(check({ size: "7682x1080" })).toEqual([{ code: "invalid_parameter", parameter: "size", message: "size 7682x1080 is larger than 7680 on a side." }]);
    expect(messages({ size: "1080x7682" })).toEqual(["size 1080x7682 is larger than 7680 on a side."]);
    expect(check({ size: "7680x4320" })).toEqual([]);
  });

  it("says every problem at once", () => {
    expect(check({ path: "x", seconds: 2, schedule: [{ t: 3, do: "hold" }], size: "8000x8000" }).map((p) => p.parameter)).toEqual(["path", "schedule", "size"]);
  });
});

describe("the page recipe's specs", () => {
  const specs = PAGE.parameters ?? [];
  const types = PAGE.valueTypes ?? [];
  const problems = (params: Record<string, unknown>) => checkParameters(specs, types, params as never).map((p) => [p.parameter, p.message]);

  it("hold the length to 1–120 s", () => {
    expect(problems({ seconds: 0.5 })).toEqual([["seconds", "seconds must be at least 1."]]);
    expect(problems({ seconds: 121 })).toEqual([["seconds", "seconds must be at most 120."]]);
  });

  it("hold every action to a known verb, a t of at least 0 and a hold of at least one frame", () => {
    expect(problems({ schedule: [{ t: 1, do: "jump" }] })).toEqual([["schedule", "schedule [0] do must be one of hold, point, click, scroll, scroll-up."]]);
    expect(problems({ schedule: [{ t: -1, do: "hold" }] })).toEqual([["schedule", "schedule [0] t must be at least 0."]]);
    expect(problems({ schedule: [{ t: 1, do: "hold", hold: 0 }] })).toEqual([["schedule", `schedule [0] hold must be at least ${1 / 30}.`]]);
    expect(problems({ schedule: [{ do: "hold" }] })).toEqual([["schedule", "schedule [0] needs t."]]);
  });

  it("hold the picture to even sides", () => {
    expect(problems({ size: "1921x1080" })).toEqual([["size", "size must be a size written WxH, both sides even."]]);
  });
});

describe("the page's window", () => {
  it("is two thirds of the picture at 1.5 px per CSS px when both sides divide by 3", () => {
    expect(windowFor("1920x1080")).toEqual({ width: 1280, height: 720, scale: 1.5 });
    expect(windowFor("1080x1920")).toEqual({ width: 720, height: 1280, scale: 1.5 });
    expect(PAGE.size).toBeTypeOf("function");
    expect((PAGE.size as (p: Params) => unknown)({ ...defaults, size: "1080x1080" })).toEqual({ width: 720, height: 720, scale: 1.5 });
  });

  it("is the picture itself, at 1, when a side doesn't divide by 3", () => {
    expect(windowFor("1280x720")).toEqual({ width: 1280, height: 720, scale: 1 });
    expect(windowFor("1922x1080")).toEqual({ width: 1922, height: 1080, scale: 1 });
  });
});

/** A camera that only counts: what `film` asked of it, and the frames each took. */
function fakeCamera(boxes: Record<string, { x: number; y: number; width: number; height: number } | null> = {}) {
  const calls: unknown[][] = [];
  let frame = 0;
  const locator = (who: string) => ({ who, boundingBox: async () => boxes[who] ?? null, first() { return this; } });
  const page = {
    viewportSize: () => ({ width: 1280, height: 720 }),
    locator: (selector: string) => locator(selector),
    getByText: (text: string) => locator(text),
  } as unknown as Page;
  const camera = {
    page,
    get frame() {
      return frame;
    },
    async hold(n: number) {
      calls.push(["hold", n]);
      frame += n;
    },
    async moveTo(target: Target, options: { frames?: number } = {}) {
      calls.push(["moveTo", "who" in target ? target.who : target, options.frames]);
      frame += Math.max(1, options.frames ?? 18);
    },
    async click(options: { after?: number } = {}) {
      calls.push(["click", options.after]);
      frame += options.after ?? 12;
    },
    async scroll(dy: number, options: { frames?: number } = {}) {
      calls.push(["scroll", dy, options.frames]);
      frame += Math.max(1, options.frames ?? 18);
    },
    beat(name: string) {
      calls.push(["beat", name]);
      return camera;
    },
  } as unknown as Camera;
  return { camera, calls, frames: () => frame };
}

const film = (camera: Camera, params: Partial<Params>) => recipe.film(camera, { params: { ...defaults, ...params }, url: "http://site.test", setup: undefined });

describe("the page recipe's film", () => {
  it("holds until each action's second, then films it for its hold, and holds to the shot's end", async () => {
    const { camera, calls, frames } = fakeCamera();
    await film(camera, {});
    // The defaults: 1 s held, one screen (80% of 720) down over 2 s, 1 s held, again, 2 s held: 8 s.
    expect(calls).toEqual([
      ["hold", 30],
      ["beat", "scroll"],
      ["scroll", 576, 60],
      ["hold", 30],
      ["beat", "scroll"],
      ["scroll", 576, 60],
      ["hold", 60],
    ]);
    expect(frames()).toBe(240);
  });

  it("films the actions in time order, whatever order they're written in", async () => {
    const { camera, calls } = fakeCamera();
    await film(camera, { seconds: 4, schedule: [{ t: 2, do: "scroll-up" }, { t: 0, do: "hold", hold: 0.5 }] });
    expect(calls).toEqual([["beat", "hold"], ["hold", 15], ["hold", 45], ["beat", "scroll-up"], ["scroll", -576, 30], ["hold", 30]]);
  });

  it("points at who, or the middle of the window when unsaid, over the whole hold", async () => {
    const { camera, calls } = fakeCamera();
    await film(camera, { seconds: 3, schedule: [{ t: 0, do: "point", who: "#go" }, { t: 1, do: "point" }] });
    expect(calls).toEqual([["beat", "point #go"], ["moveTo", "#go", 30], ["beat", "point"], ["moveTo", { x: 640, y: 360 }, 30], ["hold", 30]]);
  });

  it("clicks who after going to it in a third of the hold, at most 12 frames, or where the pointer is", async () => {
    const { camera, calls, frames } = fakeCamera();
    await film(camera, { seconds: 4, schedule: [{ t: 0, do: "click", who: "Sign up", hold: 0.5 }, { t: 1, do: "click", who: "More", hold: 2 }, { t: 3, do: "click" }] });
    expect(calls).toEqual([
      ["beat", "click Sign up"],
      ["moveTo", "Sign up", 5],
      ["click", 10],
      ["hold", 15],
      ["beat", "click More"],
      ["moveTo", "More", 12],
      ["click", 48],
      ["beat", "click"],
      ["click", 30],
    ]);
    expect(frames()).toBe(120);
  });

  it("scrolls who to a fifth of the way down the window, or a screen when who isn't there", async () => {
    const { camera, calls } = fakeCamera({ "#pricing": { x: 0, y: 1500, width: 100, height: 40 } });
    await film(camera, { seconds: 4, schedule: [{ t: 0, do: "scroll", who: "#pricing" }, { t: 1, do: "scroll", who: "Nowhere" }, { t: 2, do: "scroll-up", who: "#pricing" }] });
    expect(calls.filter((c) => c[0] === "scroll")).toEqual([
      ["scroll", 1500 - 144, 30],
      ["scroll", 576, 30],
      // scroll-up to who goes where who is, the same as scroll.
      ["scroll", 1500 - 144, 30],
    ]);
  });

  it("lets an action that runs past the end film on, and holds nothing after it", async () => {
    const { camera, calls, frames } = fakeCamera();
    await film(camera, { seconds: 2, schedule: [{ t: 1, do: "hold", hold: 3 }] });
    expect(calls).toEqual([["hold", 30], ["beat", "hold"], ["hold", 90]]);
    expect(frames()).toBe(120);
  });

  it("films at least one frame for an action shorter than a frame", async () => {
    const { camera, calls } = fakeCamera();
    await film(camera, { seconds: 1, schedule: [{ t: 0, do: "hold", hold: 0.01 }] });
    expect(calls.slice(0, 2)).toEqual([["beat", "hold"], ["hold", 1]]);
  });
});
