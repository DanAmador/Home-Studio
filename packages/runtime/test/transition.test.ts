import { beforeAll, describe, expect, it } from "vitest";

/**
 * Scenes blend into each other (ADR 0009, scenes-blend 395), on a stand-in page: hosts in the order the page plays
 * them, each scene's root its host (no HyperFrames inner root). The engine gives the scene before a transition a
 * tail (`data-tail`, its host that much longer); the two roots blend over it by the entering host's ease, both
 * scenes drawing it from their own time; a card's root, with no runtime of its own, is drawn by its neighbour.
 * At a blending joint the cues at the edge don't fade, and the camera still carries the view the scene ended on.
 */

interface Fake {
  dataset: Record<string, string>;
  style: Record<string, string>;
  className: string;
  innerHTML: string;
  textContent: string;
  offsetWidth: number;
  offsetHeight: number;
  parentElement: Fake | null;
  children: Fake[];
  childNodes: never[];
  setAttribute: () => void;
  append: (child: Fake) => void;
  querySelector: (selector: string) => Fake | null;
  querySelectorAll: (selector: string) => Fake[];
  closest: (selector: string) => Fake | null;
  compareDocumentPosition: (other: Fake) => number;
}

function el(dataset: Record<string, string> = {}, children: Fake[] = []): Fake {
  const self: Fake = {
    dataset,
    style: {},
    className: "",
    innerHTML: "",
    textContent: "",
    offsetWidth: 1920,
    offsetHeight: 1080,
    parentElement: null,
    children,
    childNodes: [],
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
    // Siblings only, as the hosts of one file are: 4 when `other` comes later, 2 when before.
    compareDocumentPosition(other) {
      const row = self.parentElement?.children ?? [];
      return row.indexOf(other) > row.indexOf(self) ? 4 : 2;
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
  const gsap = { timeline: () => ({ to: (_t: object, vars: { duration: number; onUpdate: (this: { time(): number }) => void }) => (draw = Object.assign((t: number) => vars.onUpdate.call({ time: () => t }), { seconds: vars.duration })) }) };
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

/** A footage scene's host: its camera holding a video, its cues, and what its host says (a tail, a transition). */
function footage(slot: string, start: number, seconds: number, host: Record<string, string> = {}, cues: Record<string, string>[] = []): Fake {
  // Its footage runs on past the scene, as a take trimmed at its end does.
  win().__homestudioData[slot] = { fps: 30, width: 1920, height: 1080, rows: Array.from({ length: Math.ceil((seconds + 1) * 30) + 1 }, (_, frame) => ({ frame })) };
  const camera = el();
  const video = el();
  camera.querySelector = (s) => (s === "video" ? video : null);
  const cueEls = cues.map((c, i) => Object.assign(el({ ...c }), { id: `${slot}-cue-${i}` }));
  const tail = Number(host.tail ?? 0);
  const out = el({ compositionId: slot, start: String(start), duration: String(seconds + tail), trackIndex: "0", ...host });
  out.querySelector = (s) => (s.startsWith(".hs-camera") ? camera : null);
  out.querySelectorAll = (s) => (s.startsWith(".cue") ? cueEls : []);
  Object.assign(out, { camera, cueEls });
  return out;
}

/** A card: a host whose scene is its own HTML, no runtime of its own. */
const card = (slot: string, start: number, seconds: number, host: Record<string, string> = {}) => el({ compositionId: slot, start: String(start), duration: String(seconds), trackIndex: "0", ...host });

/** The page holding the hosts, given in the order of the file, each footage scene's timeline made: seek one to a second of it. */
function play(hosts: Fake[]): Map<string, ((t: number) => void) & { seconds: number }> {
  page = el({ compositionId: "film", start: "0" }, hosts);
  const at = new Map<string, ((t: number) => void) & { seconds: number }>();
  for (const h of hosts) {
    if (!(h as unknown as { camera?: Fake }).camera) continue;
    win().homestudioCues.timeline(h.dataset.compositionId!);
    at.set(h.dataset.compositionId!, draw as never);
  }
  return at;
}

const smooth = (k: number) => k * k * (3 - 2 * k);
const look = (h: Fake) => ({ opacity: h.style.opacity ?? "", transform: h.style.transform ?? "", clipPath: h.style.clipPath ?? "" });
const AS_IS = { opacity: "", transform: "", clipPath: "" };

describe("a crossfade", () => {
  it("fades the entering scene in over the tail of the one before, both scenes drawing the same picture", () => {
    const a = footage("xa", 0, 3, { tail: "0.5" });
    const b = footage("xb", 3, 3, { transition: "crossfade", blend: "0.5" });
    const at = play([a, b]);
    // A quarter of the way in, from either scene's clock.
    at.get("xb")!(0.125);
    expect(Number(b.style.opacity)).toBeCloseTo(smooth(0.25), 5);
    b.style.opacity = "";
    at.get("xa")!(3.125);
    expect(Number(b.style.opacity)).toBeCloseTo(smooth(0.25), 5);
    expect(look(a)).toEqual(AS_IS);
    // Done: as it is, and the one before seeked through its tail to its end leaves it whole.
    at.get("xa")!(3.5);
    expect(b.style.opacity).toBe("1");
    at.get("xb")!(0.7);
    expect(look(b)).toEqual(AS_IS);
    // The scene before is seeked through its tail, to draw the joint.
    expect(at.get("xa")!.seconds).toBeGreaterThanOrEqual(3.5);
  });

  it("fades the one before out instead when the entering host comes first in the file, so it looks the same", () => {
    const a = footage("ra", 0, 3, { tail: "0.4" });
    const b = footage("rb", 3, 3, { transition: "crossfade", blend: "0.4" });
    page = el({ compositionId: "film", start: "0" }, [b, a]);
    win().homestudioCues.timeline("ra");
    win().homestudioCues.timeline("rb");
    const atB = draw;
    atB(0.2);
    expect(Number(a.style.opacity)).toBeCloseTo(1 - smooth(0.5), 5);
    expect(b.style.opacity).toBe("");
  });

  it("into a card: the scene before draws the card's root, from its own clock", () => {
    const a = footage("ca", 0, 3, { tail: "0.5" });
    const c = card("cc", 3, 2, { transition: "crossfade", blend: "0.5", ease: "none" });
    const at = play([a, c]).get("ca")!;
    at(1);
    expect(look(c)).toEqual(AS_IS);
    at(3.25);
    expect(Number(c.style.opacity)).toBeCloseTo(0.5, 5);
    at(3.5);
    expect(c.style.opacity).toBe("1");
  });
});

describe("a slide and a push", () => {
  it("slide-left brings the entering scene in from the right and clips the one before to what it doesn't cover", () => {
    const a = footage("sa", 0, 3, { tail: "0.5" });
    const b = footage("sb", 3, 3, { transition: "slide-left", blend: "0.5", ease: "none" });
    play([a, b]).get("sb")!(0.25);
    expect(b.style.transform).toBe("translateX(50%)");
    expect(a.style.clipPath).toBe("inset(0 50% 0 0)");
    expect(a.style.transform).toBe("");
  });

  it("slide-right comes in from the left", () => {
    const a = footage("ta", 0, 3, { tail: "0.5" });
    const b = footage("tb", 3, 3, { transition: "slide-right", blend: "0.5", ease: "none" });
    play([a, b]).get("ta")!(3.1);
    expect(b.style.transform).toBe("translateX(-80%)");
    expect(a.style.clipPath).toBe("inset(0 0 0 20%)");
  });

  it("push moves both: the entering scene in from the right, the one before out to the left", () => {
    const a = footage("pa", 0, 3, { tail: "0.5" });
    const b = footage("pb", 3, 3, { transition: "push", blend: "0.5", ease: "none" });
    play([a, b]).get("pb")!(0.25);
    expect(b.style.transform).toBe("translateX(50%)");
    expect(a.style.transform).toBe("translateX(-50%)");
    expect(a.style.clipPath).toBe("");
  });
});

describe("a scene between two joints", () => {
  it("enters one and leaves the other without either undoing the other", () => {
    const a = footage("ma", 0, 3, { tail: "0.5" });
    const b = footage("mb", 3, 3, { tail: "0.5", transition: "crossfade", blend: "0.5", ease: "none" });
    const c = footage("mc", 6, 3, { transition: "slide-left", blend: "0.5", ease: "none" });
    const at = play([a, b, c]);
    at.get("mb")!(0.25);
    expect(Number(b.style.opacity)).toBeCloseTo(0.5, 5);
    expect(b.style.clipPath).toBe("");
    at.get("mb")!(3.25);
    expect(b.style.opacity).toBe("");
    expect(b.style.clipPath).toBe("inset(0 50% 0 0)");
    expect(c.style.transform).toBe("translateX(50%)");
    at.get("mb")!(1.5);
    expect(look(b)).toEqual(AS_IS);
  });
});

describe("a cut", () => {
  it("draws nothing: no transition, a cut, or a transition the engine laid no tail for", () => {
    const hosts = [footage("na", 0, 3), footage("nb", 3, 3, { transition: "crossfade", blend: "0.5" }), footage("nc", 6, 3, { tail: "0.5" }), footage("nd", 9, 3, { transition: "cut", blend: "0.5" })];
    const at = play(hosts);
    for (const [slot, t] of [["nb", 0.2], ["na", 2.9], ["nc", 3.2], ["nd", 0.1]] as const) at.get(slot)!(t);
    for (const h of hosts) expect(h.style).toEqual({});
  });
});

describe("cues and the camera at a crossfading joint", () => {
  // Older highlights, no blend: at a cut they would fade out and in over 6 frames (394), so only the joint keeps them whole.
  const light = (start: number, duration: number) => ({ cue: "highlight", start: String(start), duration: String(duration), crop: "0.1,0.1,0.3,0.3" });
  const opacityOf = (h: Fake, i: number) => {
    const box = (h as unknown as { cueEls: Fake[] }).cueEls[i]!.children.find((c) => c.className === "hs-box");
    return !box || box.style.display === "none" ? 0 : Number(box.style.opacity);
  };

  it("a highlight ending with the scene plays on through the tail, and one starting the next scene doesn't fade in", () => {
    const a = footage("ha", 0, 3, { tail: "0.5" }, [light(2, 1)]);
    const b = footage("hb", 3, 3, { transition: "crossfade", blend: "0.5" }, [light(0, 1)]);
    const at = play([a, b]);
    for (const t of [2.9, 3, 3.2, 3.45]) {
      at.get("ha")!(t);
      expect(opacityOf(a, 0)).toBe(1);
    }
    at.get("hb")!(0);
    expect(opacityOf(b, 0)).toBe(1);
    // Its other ends fade as before, and past the tail it is gone.
    at.get("ha")!(2);
    expect(opacityOf(a, 0)).toBeLessThan(0.2);
    at.get("hb")!(1);
    expect(opacityOf(b, 0)).toBeLessThan(0.2);
    at.get("ha")!(3.6);
    expect(opacityOf(a, 0)).toBe(0);
  });

  it("the entering scene starts on the view the scene before ended on at its own end, not at its tail's", () => {
    const key = { cue: "zoom", start: "1", duration: "1", crop: "0,0,0.5,0.5", pad: "0", blend: "0.4", ease: "none" };
    const a = footage("ka", 0, 3, { tail: "0.5" }, [key]);
    const b = footage("kb", 3, 3, { transition: "crossfade", blend: "0.5" });
    const at = play([a, b]);
    at.get("ka")!(3);
    const ended = (a as unknown as { camera: Fake }).camera.style.transform;
    expect(ended).toBe("scale(2) translate(0px, 0px)");
    at.get("kb")!(0);
    expect((b as unknown as { camera: Fake }).camera.style.transform).toBe(ended);
  });
});

describe("a seek that passes over a scene", () => {
  /** Each scene's timeline nested in the page's at its host's start, as HyperFrames nests them: the page's playhead is `clock.at`. */
  const nested = (hosts: Fake[], clock: { at: number }) => {
    page = el({ compositionId: "film", start: "0" }, hosts);
    const at = new Map<string, (t: number) => void>();
    for (const h of hosts) {
      if (!(h as unknown as { camera?: Fake }).camera) continue;
      const tl = win().homestudioCues.timeline(h.dataset.compositionId!) as Record<string, unknown>;
      Object.assign(tl, { parent: { time: () => clock.at }, startTime: () => Number(h.dataset.start) });
      at.set(h.dataset.compositionId!, draw);
    }
    return at;
  };

  it("draws a neighbour only where the page is: the next scene drawn at its start leaves this one entering", () => {
    const a = footage("ga", 0, 3, { tail: "0.5" });
    const b = footage("gb", 3, 3, { tail: "0.5", transition: "push", blend: "0.5", ease: "none" });
    const c = footage("gc", 6, 3, { transition: "push", blend: "0.5", ease: "none" });
    const clock = { at: 3.25 };
    const at = nested([a, b, c], clock);
    at.get("ga")!(3.25);
    at.get("gb")!(0.25);
    // Scrubbed back from c's joint: GSAP draws c at its start, which is not where the page is.
    at.get("gc")!(0);
    expect(b.style.transform).toBe("translateX(50%)");
    expect(a.style.transform).toBe("translateX(-50%)");
  });

  it("still leaves a card whole when the scene before is passed over to its end", () => {
    const a = footage("la", 0, 3, { tail: "0.5" });
    const c = card("lc", 3, 2, { transition: "crossfade", blend: "0.5", ease: "none" });
    const clock = { at: 3.25 };
    const at = nested([a, c], clock).get("la")!;
    at(3.25);
    expect(Number(c.style.opacity)).toBeCloseTo(0.5, 5);
    clock.at = 4.5;
    at(3.5);
    expect(c.style.opacity).toBe("1");
  });
});
