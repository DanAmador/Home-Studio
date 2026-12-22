import { cameraCues } from "../src/camera-track";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * The camera across scene cuts (ADR 0009, scenes-blend 392), on a stand-in page: hosts in the order the
 * page plays them, each footage scene's root its host (no HyperFrames inner root), its camera's transform
 * read back. A key blends from the view before over its `data-blend` and holds; the next scene rests on
 * the view the last one ended on, unless it's after a card, of another shape or says `data-carry="false"`.
 */

interface Fake {
  dataset: Record<string, string>;
  style: Record<string, string>;
  offsetWidth: number;
  offsetHeight: number;
  parentElement: Fake | null;
  children: Fake[];
  childNodes: never[];
  setAttribute: () => void;
  querySelector: (selector: string) => Fake | null;
  querySelectorAll: (selector: string) => Fake[];
  closest: (selector: string) => Fake | null;
}

function el(dataset: Record<string, string> = {}, children: Fake[] = []): Fake {
  const self: Fake = {
    dataset,
    style: {},
    offsetWidth: 1920,
    offsetHeight: 1080,
    parentElement: null,
    children,
    childNodes: [],
    setAttribute() {},
    querySelector: () => null,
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
    querySelector(selector: string) {
      const m = /^\[data-(composition-id|hf-original-composition-id)="(.+)"\]$/.exec(selector);
      const key = m?.[1] === "composition-id" ? "compositionId" : "hfOriginalCompositionId";
      return (m && all(page).find((e) => e.dataset[key] === m[2])) ?? null;
    },
  };
  Object.assign(globalThis, { window: { gsap, __homestudioData: {} }, document });
  await import("../src/index");
});

/** A footage scene's host: its camera holding a video, its cues; `shape` is its picture's size. */
function footage(slot: string, start: number, seconds: number, cues: Record<string, string>[] = [], over: { shape?: [number, number]; host?: Record<string, string>; video?: Record<string, string> } = {}): Fake {
  const [width, height] = over.shape ?? [1920, 1080];
  win().__homestudioData[slot] = { fps: 30, width, height, rows: Array.from({ length: Math.ceil(seconds * 30 * Number(over.video?.playbackRate ?? 1)) + 1 }, (_, frame) => ({ frame })) };
  const camera = el();
  const video = el(over.video ?? {});
  camera.querySelector = (s) => (s === "video" ? video : null);
  const cueEls = cues.map((c, i) => Object.assign(el({ ...c }), { id: `${slot}-cue-${i}` }));
  const host = el({ compositionId: slot, start: String(start), duration: String(seconds), trackIndex: "0", ...over.host });
  host.querySelector = (s) => (s.startsWith(".hs-camera") ? camera : null);
  host.querySelectorAll = (s) => (s.startsWith(".cue") ? cueEls : []);
  (host as unknown as { camera: Fake }).camera = camera;
  return host;
}

/** A card: a host whose scene is its own HTML, no camera the runtime moves. */
const card = (slot: string, start: number, seconds: number) => el({ compositionId: slot, start: String(start), duration: String(seconds), trackIndex: "0" });

/** The page's root holding its hosts (and a caption track on its own track), each scene's timeline made in the order given: what each one's camera shows at a second of it. */
function play(hosts: Fake[], order?: Fake[]): Map<string, (t: number) => string> {
  page = el({ compositionId: "film", start: "0" }, [...hosts, el({ compositionId: "captions", start: "0", trackIndex: "5" })]);
  const at = new Map<string, (t: number) => string>();
  for (const h of order ?? all(page)) {
    const slot = h.dataset.hfOriginalCompositionId ?? h.dataset.compositionId!;
    const camera = (h as unknown as { camera?: Fake }).camera;
    if (!camera) continue;
    win().homestudioCues.timeline(slot);
    const own = draw;
    at.set(slot, (t) => {
      own(t);
      return camera.style.transform!;
    });
  }
  return at;
}

const WIDE = "scale(1) translate(0px, 0px)";
/** A zoom key on a quarter of the picture, as set_cue writes one now. */
const key = (start: number, crop: string, over: Record<string, string> = {}) => ({ cue: "zoom", start: String(start), duration: "1", crop, pad: "0", blend: "0.4", ease: "none", ...over });
const LEFT = "0,0,0.5,0.5";
const RIGHT = "0.5,0.5,0.5,0.5";
const scaleOf = (transform: string) => Number(/scale\(([\d.]+)\)/.exec(transform)![1]);

describe("a zoom key", () => {
  it("blends from the view before over its blend, then holds to the scene's end, never easing out", () => {
    const at = play([footage("a", 0, 4, [key(1, LEFT)])]).get("a")!;
    expect(at(0.9)).toBe(WIDE);
    // Halfway through a 0.4 s blend, straight: halfway from the whole picture to half of it.
    expect(scaleOf(at(1.2))).toBeCloseTo(1 / 0.75, 3);
    expect(at(1.4)).toBe("scale(2) translate(0px, 0px)");
    // Its own second is long over: it holds.
    expect(at(3.99)).toBe(at(1.4));
  });

  it("glides straight to the next key, and Wide is a key back to the whole picture", () => {
    const at = play([footage("glide", 0, 6, [key(1, LEFT), key(2, RIGHT), { cue: "zoom", camera: "wide", start: "4", duration: "1", blend: "0.4", ease: "none" }])]).get("glide")!;
    const left = at(1.9);
    const right = at(3);
    expect(right).toBe("scale(2) translate(-960px, -540px)");
    // Halfway from one to the other: no dip to wide on the way.
    expect(at(2.2)).toBe("scale(2) translate(-480px, -270px)");
    expect(left).toBe("scale(2) translate(0px, 0px)");
    expect(at(4.2)).toContain("scale(1.333");
    expect(at(5)).toBe(WIDE);
  });

  it("blends over seconds of the composition, whatever the scene's speed", () => {
    // At twice the speed, 0.4 s is 24 frames of its footage: 0.2 s in is halfway still.
    const at = play([footage("fast", 0, 4, [key(1, LEFT)], { video: { playbackRate: "2" } })]).get("fast")!;
    expect(scaleOf(at(1.2))).toBeCloseTo(1 / 0.75, 3);
    expect(at(1.4)).toBe("scale(2) translate(0px, 0px)");
  });
});

describe("the camera at a scene cut", () => {
  it("carries on from a scene whose last key set_camera wrote: its data-blend is what the runtime carries on", () => {
    // The cues cameraCues writes for a Camera lane track, read back as the page's datasets.
    const written = cameraCues("one", [{ t: 1, do: "frame", who: "r", size: "close" }], 3).map((c) => Object.fromEntries(Object.entries(c.attributes).map(([k, v]) => [k.slice(5), v])));
    expect(written[0]!.blend).toBe("0.4");
    expect(written[0]!.move).toBeUndefined();
    const hosts = [footage("one", 0, 3, written), footage("two", 3, 3)];
    win().__homestudioData.one = { fps: 30, width: 1920, height: 1080, rows: Array.from({ length: 91 }, (_, frame) => ({ frame, regions: { r: [960, 540, 192, 108] } })) };
    const at = play(hosts, [hosts[1]!, hosts[0]!]);
    const end = at.get("one")!(2.99);
    expect(end).not.toBe(WIDE);
    expect(at.get("two")!(0)).toBe(end);
  });

  it("carries on into the next footage scene: no return to wide at the cut, then glides from there to its key", () => {
    const hosts = [footage("one", 0, 3, [key(1, LEFT)]), footage("two", 3, 3, [key(1, RIGHT)])];
    // The second scene's timeline made first: the carry is looked up when it draws, not when it loads.
    const at = play(hosts, [hosts[1]!, hosts[0]!]);
    const end = at.get("one")!(2.99);
    expect(end).toBe("scale(2) translate(0px, 0px)");
    expect(at.get("two")!(0)).toBe(end);
    expect(at.get("two")!(0.9)).toBe(end);
    expect(at.get("two")!(1.2)).toBe("scale(2) translate(-480px, -270px)");
    expect(at.get("two")!(2)).toBe("scale(2) translate(-960px, -540px)");
  });

  it("carries through a scene with no key, and through a group's hosts and a renamed id", () => {
    const grouped = el({ compositionId: "group", start: "3", duration: "6", trackIndex: "0" }, [footage("g1", 0, 3), footage("g2", 3, 3)]);
    const renamed = footage("first", 0, 3, [key(1, RIGHT)], { host: { compositionId: "first__hf1", hfOriginalCompositionId: "first" } });
    const at = play([renamed, grouped, footage("after", 9, 3)]);
    const end = at.get("first")!(2.99);
    expect(end).toBe("scale(2) translate(-960px, -540px)");
    expect(at.get("g1")!(1)).toBe(end);
    expect(at.get("g2")!(1)).toBe(end);
    expect(at.get("after")!(0)).toBe(end);
  });

  it("starts wide after a card, in a picture of another shape, and where its host says data-carry=false", () => {
    const at = play([
      footage("s1", 0, 3, [key(1, LEFT)]),
      footage("s2", 3, 3, [key(1, LEFT)]),
      card("title", 6, 2),
      footage("s3", 8, 3, [key(1, RIGHT)]),
      footage("s4", 11, 3, [], { shape: [1080, 1080] }),
      footage("s5", 14, 3, [key(1, LEFT)]),
      footage("s6", 17, 3, [], { host: { carry: "false" } }),
    ]);
    expect(at.get("s2")!(0)).toBe(at.get("s1")!(2.99));
    expect(at.get("s2")!(0)).not.toBe(WIDE);
    expect(at.get("s3")!(0)).toBe(WIDE);
    expect(at.get("s3")!(2)).toBe("scale(2) translate(-960px, -540px)");
    // A square picture in this 16:9 frame rests on its widest view, not on the 16:9 scene's last.
    expect(at.get("s4")!(0)).toBe(at.get("s4")!(2.9));
    expect(at.get("s4")!(0)).toContain("translate(0px, -236.25px)");
    expect(at.get("s5")!(0)).toBe(WIDE);
    expect(at.get("s6")!(0)).toBe(WIDE);
  });
});

describe("a composition not yet made continuous, its keys saying data-move and no data-blend", () => {
  const held = (start: number, crop: string, over: Record<string, string> = {}) => ({ cue: "zoom", camera: "frame", start: String(start), duration: "1", crop, pad: "0", move: "0", ease: "none", ...over });

  it("starts a scene with no key at rest after a scene whose older key holds a crop to its end, and passes nothing on through it", () => {
    const at = play([footage("held", 0, 3, [held(0, LEFT)]), footage("bare", 3, 3), footage("blended", 6, 3, [key(1, RIGHT)]), footage("bare-2", 9, 3)]);
    expect(at.get("held")!(2.99)).toBe("scale(2) translate(0px, 0px)");
    expect(at.get("bare")!(0)).toBe(WIDE);
    expect(at.get("bare")!(2.99)).toBe(WIDE);
    expect(at.get("blended")!(0)).toBe(WIDE);
    // A key with a blend passes its view on again.
    expect(at.get("bare-2")!(0)).toBe("scale(2) translate(-960px, -540px)");
  });

  it("starts a scene whose first older key comes after its start at rest, and moves from there as it did", () => {
    const at = play([footage("old-a", 0, 3, [held(1, LEFT)]), footage("old-b", 3, 3, [held(1, RIGHT, { move: "12" })])]);
    expect(at.get("old-a")!(2.99)).toBe("scale(2) translate(0px, 0px)");
    expect(at.get("old-b")!(0)).toBe(WIDE);
    expect(at.get("old-b")!(0.9)).toBe(WIDE);
    // 6 of its 12 frames in, straight: halfway from the whole picture.
    expect(scaleOf(at.get("old-b")!(1.2))).toBeCloseTo(1 / 0.75, 3);
    expect(at.get("old-b")!(2)).toBe("scale(2) translate(-960px, -540px)");
  });
});

describe("an older zoom, one without data-blend", () => {
  it("eases in and out inside its scene over 12 frames as it always has, the camera wide around it", () => {
    const at = play([footage("old", 0, 4, [{ cue: "zoom", start: "1", duration: "1", crop: LEFT, pad: "0" }]), footage("next", 4, 2)]);
    const old = at.get("old")!;
    expect(old(0.9)).toBe(WIDE);
    // 3 frames into a 12-frame smooth step: k 0.25, 0.15625 of the way.
    expect(scaleOf(old(1.1))).toBeCloseTo(1 / (1 - 0.15625 * 0.5), 3);
    expect(old(1.5)).toBe("scale(2) translate(0px, 0px)");
    expect(scaleOf(old(1.9))).toBeCloseTo(1 / (1 - 0.15625 * 0.5), 3);
    expect(old(2.5)).toBe(WIDE);
    expect(at.get("next")!(0)).toBe(WIDE);
  });
});
