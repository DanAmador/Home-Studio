import { beforeAll, describe, expect, it } from "vitest";

/**
 * Highlights fade over their blend and hand over at a joint (ADR 0009, scenes-blend 394), on a stand-in
 * page: hosts in the order the page plays them, each with its highlight cues, the outline's opacity read back.
 * A cue with `data-blend` fades over that long (seconds of the composition); one without fades over 6 frames
 * as it always did. Where a cue ends at its scene's end and the next scene's of its kind starts at its start,
 * or the two are pieces of one split cue, the joined sides have no fade, so neither drops to nothing.
 */

interface Fake {
  dataset: Record<string, string>;
  style: Record<string, string>;
  className: string;
  innerHTML: string;
  textContent: string;
  parentElement: Fake | null;
  children: Fake[];
  childNodes: never[];
  offsetWidth: number;
  offsetHeight: number;
  setAttribute: () => void;
  append: (child: Fake) => void;
  querySelector: (selector: string) => Fake | null;
  querySelectorAll: (selector: string) => Fake[];
  closest: (selector: string) => Fake | null;
}

function el(dataset: Record<string, string> = {}, children: Fake[] = []): Fake {
  const self: Fake = {
    dataset,
    style: {},
    className: "",
    innerHTML: "",
    textContent: "",
    parentElement: null,
    children,
    childNodes: [],
    offsetWidth: 1920,
    offsetHeight: 1080,
    setAttribute() {},
    append(child) {
      this.children.push(child);
    },
    querySelector: (selector) => self.children.find((c) => selector === `:scope > .${c.className}`) ?? null,
    querySelectorAll: () => [],
    closest(selector) {
      for (let at: Fake | null = self; at; at = at.parentElement) if (selector === "[data-composition-id]" && at.dataset.compositionId !== undefined) return at;
      return null;
    },
  };
  for (const c of children) c.parentElement = self;
  return self;
}

const all = (at: Fake): Fake[] => [at, ...at.children.flatMap(all)];

type Win = { __homestudioData: Record<string, unknown>; homestudioCues: { timeline: (slot: string) => unknown } };
const win = () => (globalThis as unknown as { window: Win }).window;
let page: Fake;
let draw: (t: number) => void = () => {};

beforeAll(async () => {
  const gsap = { timeline: () => ({ to: (_t: object, vars: { onUpdate: (this: { time(): number }) => void }) => (draw = (t) => vars.onUpdate.call({ time: () => t })) }) };
  const document = {
    createElement: () => el(),
    querySelector(selector: string) {
      const m = /^\[data-(composition-id|hf-original-composition-id)="(.+)"\]$/.exec(selector);
      const key = m?.[1] === "composition-id" ? "compositionId" : "hfOriginalCompositionId";
      return (m && all(page).find((e) => e.dataset[key] === m[2])) ?? null;
    },
  };
  Object.assign(globalThis, { window: { gsap, __homestudioData: {} }, document });
  await import("../src/index");
});

/** A scene's host holding highlight (or other) cues given as their data. */
function scene(slot: string, start: number, seconds: number, cues: Record<string, string>[]): Fake {
  win().__homestudioData[slot] = { fps: 30, width: 1920, height: 1080, rows: Array.from({ length: Math.ceil(seconds * 30) + 1 }, (_, frame) => ({ frame })) };
  const cueEls = cues.map((c, i) => Object.assign(el({ ...c }), { id: `${slot}-cue-${i}` }));
  const host = el({ compositionId: slot, start: String(start), duration: String(seconds), trackIndex: "0" });
  host.querySelector = () => null;
  host.querySelectorAll = (s) => (s.startsWith(".cue") ? cueEls : []);
  (host as unknown as { cueEls: Fake[] }).cueEls = cueEls;
  return host;
}

const light = (start: number, duration: number, over: Record<string, string> = {}) => ({ cue: "highlight", start: String(start), duration: String(duration), crop: "0.1,0.1,0.3,0.3", ...over });

/** What each cue of each scene shows at a second of its scene: its outline's opacity, 0 when it isn't drawn. */
function play(hosts: Fake[]): (slot: string, cue: number, t: number) => number {
  page = el({ compositionId: "film", start: "0" }, hosts);
  const timelines = new Map<string, (t: number) => void>();
  for (const h of hosts) {
    win().homestudioCues.timeline(h.dataset.compositionId!);
    timelines.set(h.dataset.compositionId!, draw);
  }
  return (slot, cue, t) => {
    timelines.get(slot)!(t);
    const outline = (hosts.find((h) => h.dataset.compositionId === slot) as unknown as { cueEls: Fake[] }).cueEls[cue]!.children.find((c) => c.className === "hs-box");
    return !outline || outline.style.display === "none" ? 0 : Number(outline.style.opacity);
  };
}

const smooth = (k: number) => k * k * (3 - 2 * k);
const seconds = (from: number, to: number, step = 1 / 30) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

describe("two highlights meeting at a scene cut", () => {
  const hosts = () => [scene("a", 0, 3, [light(1, 2, { blend: "0.5" })]), scene("b", 3, 3, [light(0, 1.5, { blend: "0.5" })])];

  it("never drop to zero opacity across the joint: the joined sides have no fade", () => {
    const at = play(hosts());
    expect(at("a", 0, 2.99)).toBe(1);
    expect(at("a", 0, 3)).toBe(1);
    expect(at("b", 0, 0)).toBe(1);
    for (const t of seconds(1.1, 3)) expect(at("a", 0, t)).toBeGreaterThan(0);
    for (const t of seconds(0, 1.4)) expect(at("b", 0, t)).toBeGreaterThan(0);
  });

  it("still fade in at the first one's start and out at the last one's end, over the blend", () => {
    const at = play(hosts());
    // 0.5 s is 15 frames; 7.5 frames in is halfway.
    expect(at("a", 0, 1)).toBeLessThan(0.1);
    expect(at("a", 0, 1 + 7 / 30)).toBeCloseTo(smooth(8 / 15), 5);
    expect(at("a", 0, 2)).toBe(1);
    expect(at("b", 0, 1.5 - 7 / 30)).toBeCloseTo(smooth(8 / 15), 5);
    expect(at("b", 0, 1.5)).toBeLessThan(0.1);
  });
});

describe("a highlight without data-blend", () => {
  it("fades over 6 frames at both ends as before, also where another meets it at a cut", () => {
    const at = play([scene("old-a", 0, 3, [light(1, 2)]), scene("old-b", 3, 3, [light(0, 1.5)])]);
    expect(at("old-a", 0, 1)).toBeCloseTo(smooth(1 / 6), 5);
    expect(at("old-a", 0, 1 + 3 / 30)).toBeCloseTo(smooth(4 / 6), 5);
    expect(at("old-a", 0, 2)).toBe(1);
    expect(at("old-a", 0, 3)).toBeCloseTo(smooth(1 / 6), 5);
    expect(at("old-b", 0, 0)).toBeCloseTo(smooth(1 / 6), 5);
  });

  it("joins a cue that says a blend, but not a cue of another kind", () => {
    const at = play([scene("m-a", 0, 3, [light(1, 2)]), scene("m-b", 3, 3, [light(0, 1, { blend: "0.5" })]), scene("m-c", 6, 3, [{ cue: "caption", start: "0", duration: "1", crop: "0,0,1,1" }])]);
    expect(at("m-a", 0, 3)).toBe(1);
    expect(at("m-b", 0, 0)).toBe(1);
    // Its end meets a caption, not a highlight: it fades out.
    expect(at("m-b", 0, 1)).toBeLessThan(1);
  });
});

describe("the two pieces of a split cue", () => {
  it("hand over at the cut without a fade, though neither says a blend", () => {
    const at = play([scene("p", 0, 4, [light(1, 1, { pieceOf: "h1" }), light(2, 1, { pieceOf: "h1" })])]);
    for (const t of seconds(1.2, 2.7)) {
      expect(at("p", 0, t) + at("p", 1, t)).toBeGreaterThan(0.99);
    }
    expect(at("p", 0, 2)).toBe(1);
    expect(at("p", 1, 2)).toBe(1);
    // The outer ends fade as they did.
    expect(at("p", 0, 1)).toBeCloseTo(smooth(1 / 6), 5);
    expect(at("p", 1, 3)).toBeCloseTo(smooth(1 / 6), 5);
  });

  it("fade out and in as before when they are two cues, not pieces of one", () => {
    const at = play([scene("q", 0, 4, [light(1, 1), light(2, 1)])]);
    expect(at("q", 0, 2)).toBeCloseTo(smooth(1 / 6), 5);
    expect(at("q", 1, 2)).toBeCloseTo(smooth(1 / 6), 5);
  });
});
