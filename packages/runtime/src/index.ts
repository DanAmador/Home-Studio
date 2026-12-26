import { boxAt, boxOnFrame, bridgeOf, cameraAt, chainKeys, openAt, cursorAt, cursorScale, easing, fillOf, footageFrame, isOn, onFrame, presence, regionTracks, RIPPLE_FRAMES, smoothAll, textPlace, whipBlur, whipping, type Box, type Framed, type Span, type TextAt, type Tracks } from "./camera";
import { frameFootage, pathView, type FootagePath } from "./footage-frame";
import { fitImages, type ImageFit, photoWhole } from "./image-fit";

/**
 * The cue runtime a composition carries (`.hyper/homestudio-cues.js`, issue #30). Each shot's
 * sub-composition asks it for its paused timeline: one proxy tween whose update draws the shot at
 * the time asked for, so a seek anywhere draws the same frame (one paused timeline, seeked).
 *
 * Its built-in cues are a mark's kinds: `zoom` moves the camera onto its box (following its target
 * region, or holding its first box with `data-hold`, eased by `data-ease`, a GSAP ease's name),
 * `highlight` outlines its box (with `data-label` on its edge), `caption` puts its words on the frame;
 * a zoom's or a highlight's words show too, and a `kicker` part of any cue's words leads them as a tag.
 * A target may join regions with `+`, or be `all`. A zoom with `data-camera`, or one with `data-blend`,
 * is a key of the camera track (HomeStudio#98, ADR 0009): it frames its target (at a shot size,
 * `data-size`: wide, medium, close or a share of the frame), blending there from the view before over
 * `data-blend` seconds of the composition (an older key's `data-move`, frames of its footage), and holds
 * until the next key, never easing out by itself; `data-camera="wide"`, or no target, is the whole
 * picture. A zoom with neither eases in and out inside its scene, over the track, as zooms always did.
 * At a scene cut the camera carries on: a scene rests, until its first key, on the view the scene
 * before it ended on, unless it's a card, its picture has another shape, or its host says
 * `data-carry="false"`. Only a key with `data-blend` passes its view on (a scene without zooms passes on
 * what it carried), so a composition not yet made continuous starts every scene at rest, as it did.
 * A scene's host may say `data-transition` (crossfade, slide-left, slide-right, push): the engine has the scene
 * before it play on under it for the overlap (`data-tail` on that host, seconds), and the two blend over it by
 * the entering host's `data-ease`; at that joint neither side's highlights or captions fade, the scenes' own
 * blend carries them. A cut, or a host whose neighbour has no tail, draws nothing. `cursor` draws the shot's pointer from its data track, for
 * footage filmed without one: it grows with the zoom, shrinks while pressed and ripples on a press
 * (`data-size`, `data-ripple`). A producer adds its own kinds with `define` (a game's `stat`, `ratio`).
 */

interface ShotData {
  fps: number;
  width: number;
  height: number;
  rows: { frame: number; regions?: unknown; [column: string]: unknown }[];
  /** How many frames the film has, when its rows aren't one per frame (a library recording's, sampled): its length, and where its last frame is. Without it the rows are one per frame. */
  frames?: number;
  /** What the track says of itself: `sampleFps`, when its rows are a few a second. */
  parameters?: Record<string, unknown>;
}

interface Cue extends Framed {
  id: string;
  el: HTMLElement;
  start: number;
  duration: number;
  text: string;
  /** Its words' `kicker` part, which leads them as a tag. */
  kicker: string;
  label: string;
  textAt: TextAt;
  /** Its fade, in seconds of the composition, when it says one (`data-blend`). */
  blend: number | undefined;
  /** The cue it is a piece of, when a split made it. */
  piece: string;
}

/** What a producer's own cue kind is handed every frame. */
export interface DrawContext {
  el: HTMLElement;
  /** Seconds into the shot. */
  t: number;
  frame: number;
  row: ShotData["rows"][number] | undefined;
  /** How present the cue is: 0 off, easing to 1 while on. */
  presence: number;
  /** A box of the picture (shares) where the camera shows it, in pixels of the frame. */
  project: (box: Box) => Box;
  /** A region's box at this frame, shares of the picture, followed and eased; null while it's out of the picture. */
  region: (name: string) => Box | null;
}

type Drawer = (context: DrawContext) => void;
type Timeline = { to: (target: object, vars: Record<string, unknown>) => unknown };
type Gsap = { timeline: (vars: { paused: boolean }) => Timeline };

const BUILT_IN = new Set(["zoom", "highlight", "caption", "note", "cursor"]);

/** A scene the runtime plays, by slot: what a format's framing gives its camera at rest (`frame`, made after its timeline), and what the scene after it carries on from (ADR 0009). */
interface Played {
  set: (path: FootagePath) => void;
  /** Whether its camera shows footage: a card's doesn't, and a card passes nothing on. */
  footage: boolean;
  width: number;
  height: number;
  /** The view the scene passes on to the next: its camera's on its last frame when its last zoom is a key with a blend, what it carried in when it has no zoom, else none (ADR 0009: a composition never made continuous plays as it did). */
  end: () => Box | null;
  /** The cues of the fading kinds that start where the scene starts, and those that end where it ends, for a neighbour to join to. */
  starts: Edge[];
  ends: Edge[];
}
/** What a cue at a scene's edge tells its neighbour: its kind, the cue it is a piece of, and whether it says a blend. */
interface Edge {
  kind: string;
  piece: string;
  blended: boolean;
}
/** Whether two cues meeting at a joint hand over without a fade: of one kind, and pieces of one split cue or one of them says a blend (an older pair, neither, fades out and in as it always did). */
const joins = (a: Edge, b: Edge) => a.kind === b.kind && ((a.piece !== "" && a.piece === b.piece) || a.blended || b.blended);
/** The kinds that fade with the blend and join at a joint. */
const FADING = new Set(["highlight", "caption"]);
const scenes = new Map<string, Played>();
/** What a scene's host may say it blends in from the one before by (ADR 0009, scenes-blend 395); a cut draws nothing. */
const BLENDING = new Set(["crossfade", "slide-left", "slide-right", "push"]);
/** The host of the scene that plays before (-1) and after (1) each one's, by slot, once it's found. */
const near = { "-1": new Map<string, HTMLElement | null>(), "1": new Map<string, HTMLElement | null>() };
const drawers = new Map<string, Drawer>();

declare global {
  interface Window {
    __homestudioData?: Record<string, ShotData>;
    homestudioCues?: { timeline: (slot: string) => Timeline; define: (kind: string, draw: Drawer) => void; frame?: (slot: string, paths: FootagePath[], seconds: number) => void; fit?: (slot: string, fits: ImageFit[], seconds: number) => void };
    gsap?: Gsap;
  }
}

const num = (raw: string | undefined, fallback: number) => {
  const n = Number(raw);
  return raw === undefined || raw.trim() === "" || !Number.isFinite(n) ? fallback : n;
};

function boxOf(raw: string | undefined): Box {
  const n = (raw ?? "").split(",").map(Number);
  return n.length === 4 && n.every(Number.isFinite) ? { x: n[0]!, y: n[1]!, w: n[2]!, h: n[3]! } : { x: 0, y: 0, w: 1, h: 1 };
}

function textAtOf(raw: string | undefined): TextAt {
  if (raw === "above" || raw === "below" || raw === "top" || raw === "middle" || raw === "bottom") return raw;
  const n = (raw ?? "").split(",").map(Number);
  return n.length === 2 && n.every(Number.isFinite) ? { x: n[0]!, y: n[1]! } : "bottom";
}

/** A scene's host. A render names a scene inside another composition's scene by an instance id (`<slot>__hf1`), keeping its own in `data-hf-original-composition-id` (HomeStudio#115). */
const hostOf = (slot: string): HTMLElement | null => document.querySelector<HTMLElement>('[data-composition-id="' + slot + '"]') ?? document.querySelector<HTMLElement>('[data-hf-original-composition-id="' + slot + '"]');

/** The shot's own root: inside a HyperFrames host, the authored one it carries. */
function rootOf(slot: string): HTMLElement {
  const host = hostOf(slot);
  const root = host?.querySelector<HTMLElement>("[data-hf-inner-root]") ?? host;
  if (!root) throw new Error(`HomeStudio cues: no element has data-composition-id="${slot}".`);
  return root;
}

/** The slot a host's scene played its timeline under: its id, or the one it was renamed from. */
function slotOf(host: HTMLElement): string {
  const id = host.dataset.compositionId ?? "";
  return scenes.has(id) ? id : (host.dataset.hfOriginalCompositionId ?? id);
}

/** The hosts in an element on one track, in the order they play. */
const hostsIn = (parent: Element | null, track: string): HTMLElement[] =>
  ([...(parent?.children ?? [])] as HTMLElement[]).filter((e) => e.dataset?.compositionId !== undefined && (e.dataset.trackIndex ?? "0") === track).sort((a, b) => num(a.dataset.start, 0) - num(b.dataset.start, 0));

/** A host's last (`dir` -1) or first (1) scene: itself, or the last or first of those it holds (a group, another composition), at any depth. */
function edgeScene(host: HTMLElement, dir: -1 | 1): HTMLElement {
  const inner = hostsIn(host.querySelector("[data-hf-inner-root]") ?? host, host.dataset.trackIndex ?? "0");
  return inner.length ? edgeScene(dir < 0 ? inner[inner.length - 1]! : inner[0]!, dir) : host;
}

/** The host of the scene that plays just before (`dir` -1) or after (1) `host`'s, by the page's hosts: the next one on its track, or, at the edge of a group, the one beyond the group, a group standing for its edge scene. */
function hostNear(host: HTMLElement, dir: -1 | 1): HTMLElement | null {
  for (let at: HTMLElement | null = host; at; at = at.parentElement?.closest<HTMLElement>("[data-composition-id]") ?? null) {
    const row = hostsIn(at.parentElement, at.dataset.trackIndex ?? "0");
    const i = row.indexOf(at);
    if (i >= 0 && row[i + dir]) return edgeScene(row[i + dir]!, dir);
  }
  return null;
}

/** The host beside `host` in its own file, before (-1) or after (1): the only neighbour the engine overlaps a scene with. */
function sibling(host: HTMLElement, dir: -1 | 1): HTMLElement | null {
  const row = hostsIn(host.parentElement, host.dataset.trackIndex ?? "0");
  const i = row.indexOf(host);
  return i >= 0 ? (row[i + dir] ?? null) : null;
}

/** A joint a scene blends across: the host entering and the one it overlaps, the kind, and how long and how it eases. */
interface Joint {
  enter: HTMLElement;
  exit: HTMLElement;
  kind: string;
  blend: number;
  ease: string | undefined;
}

/** The joint between `exit` and the host after it, when that one blends in and the engine gave `exit` a tail to blend over. */
function jointAfter(exit: HTMLElement | null): Joint | null {
  const enter = exit && sibling(exit, 1);
  const blend = num(exit?.dataset.tail, 0);
  return exit && enter && blend > 0 && BLENDING.has(enter.dataset.transition ?? "") ? { enter, exit, kind: enter.dataset.transition!, blend, ease: enter.dataset.ease || undefined } : null;
}

/** What a joint changes on a scene's root: only what its kind moves. Empty, the root as it is. */
type Look = Partial<Record<"opacity" | "transform" | "clipPath", string>>;
const AS_IS: Required<Look> = { opacity: "", transform: "", clipPath: "" };

/** A host's root, the one a joint moves: inside a HyperFrames host, the authored one it carries. */
const rootIn = (host: HTMLElement): HTMLElement => host.querySelector<HTMLElement>("[data-hf-inner-root]") ?? host;

/**
 * A root's look `t` seconds after a joint's entering scene starts, as the entering one (`enter`) or the one before;
 * null outside the blend. The entering one fades in, slides in from the right (`slide-left`) or the left
 * (`slide-right`), or pushes the one before out to the left (`push`), by the joint's ease. Whichever host paints on
 * top it looks the same: a crossfade fades the upper one (in, or the one before out), and a slide clips the one
 * before to what the entering one doesn't cover. Both ends are drawn, so a seek that jumps past one leaves it as it is.
 */
function lookAt(j: Joint, t: number, enter: boolean): Look | null {
  if (!(t >= 0 && t <= j.blend)) return null;
  const k = easing(j.ease)(Math.min(1, t / j.blend));
  const side = j.kind === "slide-right" ? -1 : 1;
  const pc = (share: number) => `${Math.round(share * 100000) / 1000}%`;
  if (j.kind === "crossfade") {
    // 4 is DOCUMENT_POSITION_FOLLOWING: the entering host comes later, so it paints over the one before.
    const over = typeof j.exit.compareDocumentPosition !== "function" || !!(j.exit.compareDocumentPosition(j.enter) & 4);
    return over === enter ? { opacity: String(enter ? k : 1 - k) } : {};
  }
  if (enter) return { transform: `translateX(${pc(side * (1 - k))})` };
  if (j.kind === "push") return { transform: `translateX(${pc(-k)})` };
  return { clipPath: side > 0 ? `inset(0 ${pc(k)} 0 0)` : `inset(0 0 0 ${pc(k)})` };
}

/**
 * A scene's joints drawn at `t` seconds into it, on its own root and, while a blend is under way, on its neighbour's.
 * The own root is drawn whole from both its joints at once (it may enter one and leave the other), so one never
 * undoes the other. A neighbour's root is given only what the joint moves, and only when the composition really is
 * at `t` (`live`): a seek that passes over a scene draws it at its start or end, which is not where the page is. A
 * card has no runtime of its own, so the scene beside it draws its root, its edge included when passed over.
 * ponytail: a card pushed in and pushed out again can keep the wrong offset after a scrub backwards over the next scene; a render, frame after frame, never does.
 */
function drawJoints(root: HTMLElement, into: Joint | null, out: Joint | null, t: number, end: number, live: boolean): void {
  const entering = into && lookAt(into, t, true);
  const leaving = out && lookAt(out, t - end, false);
  Object.assign(root.style, AS_IS, entering ?? leaving ?? {});
  const card = (h: HTMLElement) => !scenes.has(slotOf(h));
  if (entering && (live || card(into!.exit))) Object.assign(rootIn(into!.exit).style, lookAt(into!, t, false));
  if (leaving && (live || card(out!.enter))) Object.assign(rootIn(out!.enter).style, lookAt(out!, t - end, true));
}

/** The scene playing before or after the one in `slot`, once it has loaded. */
function neighbour(slot: string, host: HTMLElement | null, dir: -1 | 1): Played | undefined {
  if (!host) return undefined;
  const memo = near[dir];
  let other = memo.get(slot);
  if (other === undefined) {
    other = hostNear(host, dir);
    // ponytail: found once; a host beside it whose scene hasn't loaded yet (or never plays one, a card) is looked for again at each draw.
    if (!other || scenes.has(slotOf(other))) memo.set(slot, other);
  }
  return other && slotOf(other) !== slot ? scenes.get(slotOf(other)) : undefined;
}

/** A child of a cue the runtime draws into, made once. Its own text stays the cue's words as data. */
function part(el: HTMLElement, className: string, inner?: string): HTMLElement {
  let found = el.querySelector<HTMLElement>(':scope > .' + className);
  if (!found) {
    found = document.createElement("div");
    found.className = className;
    found.setAttribute("data-layout-allow-overflow", "");
    if (inner) found.innerHTML = inner;
    el.append(found);
  }
  return found;
}

/** How long a photo's timeline runs, in seconds. ponytail: a clip of one past an hour stops drawing its cues there. */
const PHOTO_LASTS = 3600;

function timeline(slot: string): Timeline {
  const gsap = window.gsap;
  if (!gsap) throw new Error("HomeStudio cues: GSAP isn't loaded.");
  const data = window.__homestudioData?.[slot];
  const host = hostOf(slot);
  const root = rootOf(slot);
  const camera = root.querySelector<HTMLElement>('.hs-camera[data-hs-slot="' + slot + '"]') ?? root.querySelector<HTMLElement>(".hs-camera");
  const fps = data?.fps ?? 30;
  // A photo that is a clip (editor-by-hand 839) is shown whole, so its camera is the video's frame, in each format its own, not the photo's shape.
  const photo = camera?.querySelector<HTMLImageElement>('img[id$="-footage"]') ?? null;
  const clipW = (photo && Number(root.dataset.width)) || (data?.width ?? 1920);
  const clipH = (photo && Number(root.dataset.height)) || (data?.height ?? 1080);
  const rows = data?.rows ?? [];
  // A row says which frame it is, so a sampled track (a library recording's) reads as a dense one does; `frames` is the film's length when the rows don't say it.
  // A photo has no end: longer than any clip of one is.
  const frames = photo ? PHOTO_LASTS * fps : data?.frames && data.frames > 0 ? Math.floor(data.frames) : rows.reduce((n, r) => Math.max(n, r.frame + 1), rows.length);
  const byFrame: ShotData["rows"] = [];
  for (const row of rows) byFrame[row.frame] = row;
  const tracks: Tracks = smoothAll(regionTracks(rows, clipW, clipH, { bridge: bridgeOf({ fps, parameters: data?.parameters }), ...(data?.frames ? { frames } : {}) }));
  // Where the scene starts in its footage and how fast it plays it (HomeStudio#102): its footage's own
  // `data-media-start` and `data-playback-rate`, so a head trim or a speed keeps the data track on the picture.
  const footage = camera?.querySelector<HTMLVideoElement>("video") ?? null;
  const num0 = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
  const rate = Math.min(10, Math.max(0.1, num0(footage?.dataset.playbackRate, 1)));
  const play = { head: Math.max(0, num0(footage?.dataset.mediaStart, 0) - num0(footage?.dataset.start, 0)), rate, fps };
  const last = frames - 1;
  const frameOf = (second: number) => footageFrame(second, play, last);

  // A cue hidden (trimmed out of its scene, or hidden in HyperFrames Studio) isn't drawn. Neither is one on a hidden text
  // row, which the composition's root says: all its cues but the camera's keys, which are on no row of text.
  const unseen = document.querySelector('[data-hs-hidden~="text"]') !== null;
  const unhidden = [...root.querySelectorAll<HTMLElement>(".cue[data-cue]:not([data-hidden])")].filter((el) => {
    const out = unseen && el.dataset.camera === undefined;
    if (out) el.style.display = "none";
    return !out;
  });
  const cues: Cue[] = unhidden.map((el) => {
    // Read before anything is drawn into it: its text is its words, a `kicker` part apart.
    if (el.dataset.hsText === undefined) {
      const kicker = el.querySelector<HTMLElement>(":scope > .kicker");
      el.dataset.hsKicker = kicker?.textContent?.trim() ?? "";
      el.dataset.hsText = [...el.childNodes]
        .filter((n) => n !== kicker)
        .map((n) => n.textContent ?? "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    }
    const kind = el.dataset.cue ?? "";
    const blend = num(el.dataset.blend, NaN);
    if (!BUILT_IN.has(kind) && !drawers.has(kind)) console.warn(`HomeStudio cues: #${el.id} is a "${kind}" cue, which nothing here draws.`);
    return {
      id: el.id,
      el,
      kind,
      start: num(el.dataset.start, 0),
      duration: num(el.dataset.duration, 0),
      target: el.dataset.target || null,
      crop: boxOf(el.dataset.crop),
      pad: num(el.dataset.pad, 0.25),
      hold: el.dataset.hold !== undefined && el.dataset.hold !== "false",
      blur: el.dataset.blur !== undefined && el.dataset.blur !== "false",
      ease: el.dataset.ease || undefined,
      // A key (ADR 0009): a camera key, or a zoom that says its blend. A zoom with neither is an older zoom, eased in and out.
      camera: el.dataset.camera !== undefined || (kind === "zoom" && el.dataset.blend !== undefined),
      fill: fillOf(el.dataset.size) ?? undefined,
      // A blend is seconds of the composition: frames of the footage at the scene's speed. An older key's `data-move` is footage frames.
      move: Number.isFinite(blend) ? Math.max(0, blend) * rate * fps : el.dataset.move !== undefined && el.dataset.move.trim() !== "" && Number.isFinite(Number(el.dataset.move)) ? Math.max(0, Number(el.dataset.move)) : undefined,
      text: el.dataset.hsText ?? "",
      kicker: el.dataset.hsKicker ?? "",
      label: el.dataset.label ?? "",
      textAt: textAtOf(el.dataset.textAt),
      blend: el.dataset.blend !== undefined && Number.isFinite(blend) ? Math.max(0, blend) : undefined,
      piece: el.dataset.pieceOf ?? "",
    };
  });
  const length = Math.max((frames / fps - play.head) / rate, ...cues.map((c) => c.start + c.duration), 0.001);
  // A scene the next blends into plays on under it for its tail (scenes-blend 395): its own end is its host's window less that.
  const tail = Math.max(0, num(host?.dataset.tail, 0));
  const sceneEnd = num(host?.dataset.duration, length) - tail;
  const EDGE = 0.02;
  const into = host ? jointAfter(sibling(host, -1)) : null;
  const out = host ? jointAfter(host) : null;
  // At a blending joint the scenes' own blend carries the cues at its edge: those ending with the scene play on through the tail, under the next.
  const through = (c: Cue) => !!out && FADING.has(c.kind) && c.start + c.duration >= sceneEnd - EDGE;
  // A camera track's keyframes hold until the next one, the last until the shot's last frame; a cue's words and box show over its own span.
  // In frames of the footage, as the data track is.
  const own = new Map<string, Span>(cues.map((c) => [c.id, { from: Math.round((play.head + c.start * rate) * fps), to: Math.round((play.head + (c.start + c.duration + (through(c) ? tail : 0)) * rate) * fps) }]));
  const spans = chainKeys(cues, own, frames - 1);
  const edgeOf = (c: Cue): Edge => ({ kind: c.kind, piece: c.piece, blended: c.blend !== undefined });
  const starts = cues.filter((c) => FADING.has(c.kind) && c.start <= EDGE).map(edgeOf);
  const ends = cues.filter((c) => FADING.has(c.kind) && c.start + c.duration >= sceneEnd - EDGE).map(edgeOf);
  /** Whether a cue's start or end is joined to a cue of its kind: beside it in the scene, or at the edge of the scene beside this one. */
  const joined = (c: Cue): { from: boolean; to: boolean } => {
    if (!FADING.has(c.kind)) return { from: false, to: false };
    const me = edgeOf(c);
    const sides = cues.filter((o) => o !== c && FADING.has(o.kind));
    const prev = c.start <= EDGE ? neighbour(slot, host, -1)?.ends : undefined;
    const next = c.start + c.duration >= sceneEnd - EDGE ? neighbour(slot, host, 1)?.starts : undefined;
    return {
      from: (!!into && c.start <= EDGE) || sides.some((o) => Math.abs(o.start + o.duration - c.start) <= EDGE && joins(edgeOf(o), me)) || !!prev?.some((o) => joins(o, me)),
      to: through(c) || sides.some((o) => Math.abs(c.start + c.duration - o.start) <= EDGE && joins(me, edgeOf(o))) || !!next?.some((o) => joins(me, o)),
    };
  };

  if (camera) {
    camera.style.width = `${clipW}px`;
    camera.style.height = `${clipH}px`;
    camera.style.transformOrigin = "0 0";
    camera.setAttribute("data-layout-allow-overflow", "");
    if (photo) photoWhole(photo, camera, { width: clipW, height: clipH }, data?.width && data.height ? { width: data.width, height: data.height } : null);
  }

  /** The camera's whip blur (444): an SVG filter of its own, blurring across only, made the first time it pans fast; its id. */
  let whip: Element | null = null;
  const whipId = `hs-whip-${slot.replace(/[^\w-]/g, "_")}`;
  const whipFilter = (deviation: number): string => {
    if (!whip) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden");
      svg.innerHTML = `<filter id="${whipId}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="0 0" edgeMode="duplicate"/></filter>`;
      document.body.appendChild(svg);
      whip = svg.querySelector("feGaussianBlur");
    }
    whip?.setAttribute("stdDeviation", `${Math.round(deviation * 10) / 10} 0`);
    return whipId;
  };
  let drawn = "";
  let tl: (Timeline & { parent?: { time?: () => number } | null; startTime?: () => number }) | undefined;
  /** Whether the composition is at `t` of this scene: its timeline's parent's playhead where it has one (GSAP nesting), else taken as so. */
  const live = (t: number): boolean => {
    const at = tl?.parent?.time?.();
    const from = tl?.startTime?.();
    return typeof at !== "number" || typeof from !== "number" || Math.abs(at - from - t) < 1e-3;
  };
  /** What a format's build says of the scene's camera at rest (`frame`, ticket 171): Auto's path for a library recording, set after the timeline is made. */
  const home: { path: FootagePath | null } = { path: null };
  const size = (): [number, number] => [root.offsetWidth || Number(root.dataset.width) || clipW, root.offsetHeight || Number(root.dataset.height) || clipH];
  /**
   * The view the camera carries in from the scene before (ADR 0009), its rest until its first key: that scene's last view,
   * when both show footage of one shape. Null for a scene that starts wide: a card, the first, one after a card or of
   * another shape, one whose host says `data-carry="false"`, and one Auto frames, which rests on Auto's path.
   */
  const carried = (): Box | null => {
    if (!footage || !host || home.path || host.dataset.carry === "false") return null;
    const scene = neighbour(slot, host, -1);
    return scene?.footage && scene.width === clipW && scene.height === clipH ? scene.end() : null;
  };
  /**
   * The keys the camera plays: as they are, or, where the studio previews a cut (its host's `data-hs-opens`, a second of the scene,
   * 436), opening that cut on its framing as its render does: a key within half a second after on at once, else the key on there landed.
   */
  let opened: { at: string; cues: Cue[]; spans: Map<string, Span> } = { at: "", cues, spans };
  const keysNow = () => {
    const at = host?.dataset.hsOpens ?? "";
    if (opened.at === at) return opened;
    const second = Number(at);
    opened = at.trim() !== "" && Number.isFinite(second) ? { at, ...openAt(cues, spans, frameOf(second), 0.5 * rate * fps) } : { at, cues, spans };
    return opened;
  };
  const viewAt = (frame: number, frameW: number, frameH: number, carry: Box | null): Box => {
    const ratio = frameW / frameH / (clipW / clipH);
    const path = home.path;
    const keys = keysNow();
    return cameraAt(keys.cues, keys.spans, frame, tracks, ratio, carry ? () => carry : path ? (f) => pathView(path, f, fps, ratio, frameW) : undefined);
  };
  let shown = 0;
  const draw = (time: number) => {
    const t = Math.max(0, time);
    shown = t;
    // The joints first: they move with the time, and a scene whose footage has run out draws the same frame through its tail.
    if (into || out) drawJoints(root, into, out, t, sceneEnd, live(t));
    const frame = frameOf(t);
    const [frameW, frameH] = size();
    const carry = carried();
    const join = cues.map((c) => joined(c));
    const signature = `${frame}|${frameW}x${frameH}|${host?.dataset.hsOpens ?? ""}|${JSON.stringify(carry)}|${JSON.stringify(join)}|${cues.map((c) => JSON.stringify(c.el.dataset)).join("|")}`;
    if (signature === drawn) return;
    drawn = signature;

    const ratio = frameW / frameH / (clipW / clipH);
    const view = viewAt(frame, frameW, frameH, carry);
    if (camera) {
      camera.style.transform = `scale(${frameW / (view.w * clipW)}) translate(${-view.x * clipW}px, ${-view.y * clipH}px)`;
      // A whip pan smears across while it moves (444), in the camera's own pixels (the filter is drawn before its scale); none under half a pixel.
      const smear = whipping(keysNow().cues, keysNow().spans, frame) ? whipBlur(viewAt(Math.max(0, frame - 1), frameW, frameH, carry), view, viewAt(Math.max(0, Math.min(last, frame + 1)), frameW, frameH, carry)) * frameW : 0;
      camera.style.filter = smear >= 0.5 ? `url(#${whipFilter(smear * view.w * clipW / frameW)})` : "";
    }
    const project = (b: Box): Box => {
      const f = boxOnFrame(b, view);
      return { x: f.x * frameW, y: f.y * frameH, w: f.w * frameW, h: f.h * frameH };
    };

    for (const [i, cue] of cues.entries()) {
      const span = own.get(cue.id)!;
      // A cue's fade is its blend (seconds of the composition, frames of the footage at the scene's speed), else 6 frames as it always was.
      const on = presence(span, frame, cue.blend === undefined ? 6 : Math.max(1, cue.blend * rate * fps), join[i]);
      const box = boxAt(cue, frame, tracks);
      const drawer = drawers.get(cue.kind);
      if (drawer) {
        drawer({ el: cue.el, t, frame, row: byFrame[frame], presence: on, project, region: (name) => boxAt({ target: name, crop: { x: 0, y: 0, w: 1, h: 1 } }, frame, tracks) });
        continue;
      }
      if (cue.kind === "cursor") {
        drawCursor(cue, isOn(span, frame), byFrame, frame, clipW, clipH, (p) => {
          const f = onFrame(p, view);
          return { x: f.x * frameW, y: f.y * frameH };
        }, cursorScale(view, false, ratio), Math.min(frameW, frameH));
        continue;
      }
      if (cue.kind === "highlight") {
        const outline = part(cue.el, "hs-box");
        const p = box && project(box);
        outline.style.display = p && on > 0 ? "" : "none";
        if (p) Object.assign(outline.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h}px`, opacity: String(on) });
        if (cue.label) {
          const label = part(outline, "hs-label");
          label.textContent = cue.label;
          label.style.fontSize = `${Math.round(Math.min(frameW, frameH) * 0.022)}px`;
        }
      }
      if ((cue.text || cue.kicker) && cue.kind !== "note" && cue.el.dataset.camera === undefined) {
        const words = part(cue.el, "hs-words", '<span><b class="hs-kicker"></b><i></i></span>');
        const [kicker, line] = [...words.firstElementChild!.children] as HTMLElement[];
        kicker!.textContent = cue.kicker;
        kicker!.style.display = cue.kicker ? "" : "none";
        line!.textContent = cue.text;
        const fb = box ? boxOnFrame(box, view) : null;
        const at = textPlace(cue.textAt, fb);
        const shift = at.hang === "above" ? "-100%" : at.hang === "below" ? "0%" : "-50%";
        Object.assign(words.style, {
          left: `${Math.min(1, Math.max(0, at.x)) * frameW}px`,
          top: `${Math.min(1, Math.max(0, at.y)) * frameH}px`,
          transform: `translate(-50%, ${shift})`,
          padding: at.hang === "centre" ? "0" : `${Math.round(frameH * 0.008)}px 0`,
          fontSize: `${Math.round(Math.min(frameW, frameH) * (cue.kind === "caption" ? 0.05 : 0.035))}px`,
          opacity: String(on),
          display: on > 0 ? "" : "none",
        });
      }
    }
  };

  const endFrame = frameOf(sceneEnd);
  let ending = false;
  scenes.set(slot, {
    set: (path) => {
      home.path = path;
      drawn = "";
      draw(0);
    },
    footage: !!footage,
    width: clipW,
    height: clipH,
    starts,
    ends,
    end: () => {
      // A loop of hosts (none should be) passes nothing on rather than looping forever.
      if (ending) return null;
      const last = cues.filter((c) => c.kind === "zoom").reduce<Cue | undefined>((at, c) => (!at || c.start >= at.start ? c : at), undefined);
      // An older zoom or key (`data-move`, or none) ends the scene the way it always did, and the next starts at rest.
      if (last && last.el.dataset.blend === undefined) return null;
      ending = true;
      try {
        const carry = carried();
        if (!last) return carry;
        const [w, h] = size();
        return viewAt(endFrame, w, h, carry);
      } finally {
        ending = false;
      }
    },
  });
  draw(0);
  // A cut picked or let go in the studio (`data-hs-opens`, 436) draws the frame showing again, as its cut opens.
  if (host && typeof MutationObserver !== "undefined") new MutationObserver(() => draw(shown)).observe(host, { attributes: true, attributeFilter: ["data-hs-opens"] });
  tl = gsap.timeline({ paused: true });
  tl.to(
    { p: 0 },
    {
      p: 1,
      // A scene with a tail is seeked through it, to draw its joint.
      duration: tail > 0 ? Math.max(length, sceneEnd + tail) : length,
      ease: "none",
      onUpdate(this: { time(): number }) {
        draw(this.time());
      },
    },
  );
  return tl!;
}

/** The arrow, a 22-unit-high outline, its tip at 3,2. */
const ARROW = '<svg viewBox="0 0 22 22" width="100%" height="100%"><path d="M3 2 L3 18 L7.5 13.8 L10.6 20.5 L13.4 19.3 L10.4 12.7 L16.5 12.4 Z"/></svg>';

/**
 * A `cursor` cue: the data track's pointer drawn where the camera shows it, its tip on the point,
 * `data-size` px tall on a frame whose shorter side is 1080 (32 when unsaid), grown with the zoom and
 * shrunk while pressed; a press ripples for `data-ripple` frames (16; 0 for none). Its look is CSS's
 * (`.hs-cursor`, `.hs-ripple`), so a composition restyles it, or hides it with `data-hidden`.
 */
function drawCursor(cue: Cue, on: boolean, rows: ShotData["rows"], frame: number, clipW: number, clipH: number, place: (p: { x: number; y: number }) => { x: number; y: number }, grown: number, frameSide: number): void {
  const arrow = part(cue.el, "hs-cursor", ARROW);
  const wave = part(cue.el, "hs-ripple");
  const at = on ? cursorAt(rows, frame, clipW, clipH, Math.max(0, num(cue.el.dataset.ripple, RIPPLE_FRAMES))) : null;
  arrow.style.display = at ? "" : "none";
  wave.style.display = at?.ripple ? "" : "none";
  if (!at) return;
  const size = (num(cue.el.dataset.size, 32) * frameSide) / 1080;
  const tip = place(at);
  const scale = grown * (at.down ? 0.85 : 1);
  Object.assign(arrow.style, {
    width: `${size}px`,
    height: `${size}px`,
    transformOrigin: `${(3 / 22) * 100}% ${(2 / 22) * 100}%`,
    transform: `translate(${tip.x - (size * 3) / 22}px, ${tip.y - (size * 2) / 22}px) scale(${scale})`,
  });
  if (at.ripple) {
    const from = place(at.ripple);
    const r = size * grown * (0.3 + 1.2 * at.ripple.k);
    Object.assign(wave.style, { width: `${2 * r}px`, height: `${2 * r}px`, transform: `translate(${from.x - r}px, ${from.y - r}px)`, opacity: String(1 - at.ripple.k) });
  }
}

/** Lets a producer draw its own cue kind (a game's `stat`, a body's numbers under it). */
function define(kind: string, draw: Drawer): void {
  drawers.set(kind, draw);
}

// Every sub-composition loads this script; the first load wins, so producers' `define` calls stick.
/** A format's framing of a scene's footage (`footage-frame.ts`), drawn from inside its paused timeline. Put after the script that registers the timeline. */
function frame(slot: string, paths: FootagePath[], seconds: number): void {
  const tl = (window as unknown as { __timelines?: Record<string, Timeline & { to: (t: object, v: Record<string, unknown>, at?: number) => unknown }> }).__timelines?.[slot];
  if (!tl) throw new Error(`HomeStudio framing: no timeline "${slot}" to frame its footage in.`);
  // The scene's camera at rest is Auto's path where the build gave one (a library recording's slot, ticket 171); every other path frames its own element.
  const camera = paths.find((p) => p.camera);
  if (camera) scenes.get(slot)?.set(camera);
  if (paths.some((p) => !p.camera)) frameFootage(rootOf(slot), tl, paths, seconds);
}

/** A format's images shown whole where their scene crops them to a box of another shape (`image-fit.ts`), drawn from inside its paused timeline. Put after the script that registers the timeline. */
function fit(slot: string, fits: ImageFit[], seconds: number): void {
  const tl = (window as unknown as { __timelines?: Record<string, Timeline & { to: (t: object, v: Record<string, unknown>, at?: number) => unknown }> }).__timelines?.[slot];
  if (!tl) throw new Error(`HomeStudio framing: no timeline "${slot}" to fit its images in.`);
  fitImages(rootOf(slot), tl, fits, seconds);
}

window.homestudioCues ??= { timeline, define, frame, fit };
// A page where an older build of this script loaded first has no `frame` yet.
window.homestudioCues.frame ??= frame;
window.homestudioCues.fit ??= fit;
