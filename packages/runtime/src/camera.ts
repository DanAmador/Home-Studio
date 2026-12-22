/**
 * The camera, the words and the boxes of a shot's marks and a composition's cues (issues #30, #39):
 * a zoom fits its box with room round it, following its target region frame by frame, eased in and
 * out; words sit by the box or on the picture. One implementation for the UI's monitor and for the
 * runtime a composition renders with, so what you see while editing is what renders. Pure.
 *
 * Everything is in shares of the shot's picture (0..1 across its width and height). The frame it
 * fills may have another shape (a 9:16 composition of a 16:9 shot): `ratio` is the frame's
 * width/height over the picture's, and a view always has that shape.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where words sit: by the box, at a place on the frame, or on a spot of it (shares of the frame). */
export type TextAt = "above" | "below" | "top" | "middle" | "bottom" | { x: number; y: number };

/** Each region the data track records, by frame, as a share of the picture; null while it's out of it. */
export type Tracks = Map<string, (Box | null)[]>;

/** The part of the picture that fills the frame: its top-left and size, shares of the picture. */
export type View = Box;

/** A zoom, highlight or caption, as far as placing it goes: what it's on, its box, the room round it. */
export interface Framed {
  kind: string;
  target: string | null;
  crop: Box;
  pad: number;
  /** A zoom that keeps the box its target had when it started, instead of following it. */
  hold?: boolean;
  /** How a zoom eases in and out: a GSAP ease's name (`power2.inOut`); a smooth step when unsaid. */
  ease?: string;
  /**
   * A keyframe of a camera track (HomeStudio#98), a camera action applied after: it moves there from
   * wherever the camera was, over `move` frames, and stays until the next keyframe or its own end,
   * never easing out. Without a target it's `wide`, the whole picture. Zoom cues play over the track.
   */
  camera?: boolean;
  /** A keyframe's move, in frames: EASE_FRAMES when unsaid, 0 at once. */
  move?: number;
  /** A keyframe whose move is a whip pan (444): it smears across while it moves (`whipBlur`). */
  blur?: boolean;
  /** A shot size: the share of the frame the box fills on its binding side, in place of `pad`. */
  fill?: number;
}

/** When a cue is on, in frames of the shot. `orphan`: pinned to an event this shot doesn't have. */
export interface Span {
  from: number;
  to: number;
  orphan?: boolean;
}

/** The whole picture, for a frame of the picture's own shape. */
export const FULL: View = { x: 0, y: 0, w: 1, h: 1 };
/** Frames a zoom takes to ease in, and again to ease out. */
export const EASE_FRAMES = 12;
/** A cue pinned to one frame still shows for this many while the clip plays, or you'd never catch it. */
export const LINGER = 10;
/** How much of the way to its region's new box the followed box moves each frame: low enough not to jitter, high enough to keep up. */
const FOLLOW = 0.3;
/** The closest a zoom goes in: a twentieth of the picture. */
const MIN_VIEW = 0.05;

/**
 * Shot sizes by name (HomeStudio#97): how much of the frame a subject's box fills, in the frame's own
 * shape, the same for a button, a person and a part of a model.
 */
export const SHOT_SIZES = { wide: 0.35, medium: 0.6, close: 0.85 } as const;

/** A shot size as a share of the frame: a preset's name, or a share over 0 and up to 1 (a number, or one written as text). Null for anything else. */
export function fillOf(size: unknown): number | null {
  if (typeof size === "string" && size in SHOT_SIZES) return SHOT_SIZES[size as keyof typeof SHOT_SIZES];
  const n = typeof size === "number" ? size : typeof size === "string" && size.trim() !== "" ? Number(size) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : null;
}

/** The room round a box that makes it fill `fill` of the frame: `fit`'s pad. */
export const padOfFill = (fill: number): number => (1 / fill - 1) / 2;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const smoothstep = (k: number) => k * k * (3 - 2 * k);

/** The widest view of `ratio`'s shape inside the picture, centred: what a frame of another shape shows at rest. */
export function rest(ratio = 1): View {
  const w = ratio < 1 ? ratio : 1;
  const h = ratio < 1 ? 1 : 1 / ratio;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/**
 * How many frames apart two rows may be and still show one region between them (ticket 171): a track sampled a few times
 * a second (`parameters.sampleFps`, a library recording's people) holds a person for 1.5 samples, so a sample the detector
 * missed is no gap. 0 for a track with a row on every frame (a producer's shot), which has nothing to bridge.
 */
export function bridgeOf(film: { fps: number; parameters?: Record<string, unknown> }): number {
  const sampleFps = film.parameters?.sampleFps;
  return typeof sampleFps === "number" && sampleFps > 0 && sampleFps < film.fps ? Math.ceil((film.fps / sampleFps) * 1.5) : 0;
}

/**
 * A `regions` column's boxes (clip pixels `[x, y, w, h]`) as shares of a `width`×`height` picture, by frame. With a `bridge`
 * a region that shows on two rows at most that many frames apart shows on every frame between, its box moving in a straight
 * line from one to the other: a sampled track then moves and counts people on every frame, not in steps. `frames` is how long
 * the film is, when its last row isn't its last frame.
 */
export function regionTracks(rows: { frame: number; regions?: unknown }[], width: number, height: number, opts: { bridge?: number; frames?: number } = {}): Tracks {
  const tracks: Tracks = new Map();
  if (width <= 0 || height <= 0) return tracks;
  const frames = Math.max(opts.frames ?? 0, rows.reduce((n, r) => Math.max(n, r.frame + 1), 0));
  for (const row of rows) {
    const regions = row.regions;
    if (!regions || typeof regions !== "object") continue;
    for (const [name, value] of Object.entries(regions as Record<string, unknown>)) {
      if (!tracks.has(name)) tracks.set(name, Array.from({ length: frames }, () => null));
      if (Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === "number")) {
        const [x, y, w, h] = value as number[];
        tracks.get(name)![row.frame] = { x: x! / width, y: y! / height, w: w! / width, h: h! / height };
      }
    }
  }
  const bridge = opts.bridge ?? 0;
  if (bridge > 1) {
    for (const track of tracks.values()) {
      let from = -1;
      for (let f = 0; f < track.length; f++) {
        const box = track[f];
        if (!box) continue;
        const before = from >= 0 ? track[from] : null;
        if (before && f - from > 1 && f - from <= bridge) {
          for (let g = from + 1; g < f; g++) {
            const k = (g - from) / (f - from);
            track[g] = { x: lerp(before.x, box.x, k), y: lerp(before.y, box.y, k), w: lerp(before.w, box.w, k), h: lerp(before.h, box.h, k) };
          }
        }
        from = f;
      }
    }
  }
  return tracks;
}

/** A track eased frame by frame, holding its last box while the region is gone, so a followed camera neither jitters nor jumps. */
export function smooth(track: (Box | null)[], follow = FOLLOW): (Box | null)[] {
  let at: Box | null = null;
  return track.map((box) => {
    if (box) at = at ? { x: lerp(at.x, box.x, follow), y: lerp(at.y, box.y, follow), w: lerp(at.w, box.w, follow), h: lerp(at.h, box.h, follow) } : box;
    return at;
  });
}

export const smoothAll = (tracks: Tracks): Tracks => new Map([...tracks].map(([name, track]) => [name, smooth(track)]));

/** One region's (smoothed) box at `frame`; before it first shows, the box it first shows at. Null when it never shows. */
function regionAt(name: string, frame: number, tracks: Tracks): Box | null {
  const track = tracks.get(name);
  if (!track || track.length === 0) return null;
  return track[clamp(Math.round(frame), 0, track.length - 1)] ?? track.find((b) => b !== null) ?? null;
}

/** The smallest box round all of them. */
function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/**
 * Where a cue's box is at `frame`, on the picture: its crop of its target's (smoothed) box, or its
 * crop of the picture when it has no target. A target of regions joined by `+` (as a format's
 * framing takes them) is the box round every one of them that shows. Before a region first shows,
 * the box it first shows at. Null when none of the target's regions ever shows in this shot.
 */
export function boxAt(cue: Pick<Framed, "target" | "crop">, frame: number, tracks: Tracks): Box | null {
  const { crop } = cue;
  if (!cue.target) return crop;
  const names = cue.target.trim() === "all" ? [...tracks.keys()] : cue.target.split("+");
  const shown = names
    .map((name) => regionAt(name.trim(), frame, tracks))
    .filter((b): b is Box => b !== null);
  if (shown.length === 0) return null;
  const t = shown.length === 1 ? shown[0]! : union(shown);
  return { x: t.x + crop.x * t.w, y: t.y + crop.y * t.h, w: crop.w * t.w, h: crop.h * t.h };
}

/** The view of `ratio`'s shape that fills the frame with a box and `pad` of its size round it, kept inside the picture. */
export function fit(box: Box, pad: number, ratio = 1): View {
  const needW = box.w * (1 + 2 * pad);
  const needH = box.h * (1 + 2 * pad);
  let w = Math.max(needW, needH * ratio, MIN_VIEW);
  let h = w / ratio;
  // Never wider or taller than the picture: shrink to its widest view of this shape.
  const most = rest(ratio);
  if (w > most.w || h > most.h) {
    w = most.w;
    h = most.h;
  }
  return { x: clamp(box.x + box.w / 2 - w / 2, 0, 1 - w), y: clamp(box.y + box.h / 2 - h / 2, 0, 1 - h), w, h };
}

/** The last frame a span shows: one pinned to a single frame lingers. */
const endOf = (span: Span) => (span.to === span.from ? span.to + LINGER : span.to);

type Curve = (k: number) => number;

/** GSAP's eases as their `in` curves (docs: gsap.com/docs/v3/Eases), so a cue names one as GSAP does without the camera needing GSAP. */
const power = (p: number): Curve => (k) => Math.pow(k, p);
const IN: Record<string, Curve> = {
  power0: (k) => k,
  power1: power(2),
  quad: power(2),
  power2: power(3),
  cubic: power(3),
  power3: power(4),
  quart: power(4),
  power4: power(5),
  quint: power(5),
  strong: power(5),
  sine: (k) => 1 - Math.cos((k * Math.PI) / 2),
  expo: (k) => (k === 0 ? 0 : Math.pow(2, 10 * (k - 1))),
  circ: (k) => 1 - Math.sqrt(1 - k * k),
  back: (k) => k * k * (2.70158 * k - 1.70158),
};

/**
 * A GSAP ease by its name (`power2.inOut`, `sine.out`, `expo`; a bare name is its `out`, as in GSAP;
 * `none` and `linear` are straight), as a curve from 0 to 1. A name it doesn't know, or none, is a
 * smooth step. Elastic, bounce and custom eases aren't here: the camera eases in and out, never springs.
 */
export function easing(name: string | undefined): Curve {
  const [family = "", way = "out"] = (name ?? "").trim().split(".");
  if (family === "none" || family === "linear") return (k) => k;
  const curve = IN[family];
  if (!curve) return smoothstep;
  if (way === "in") return curve;
  if (way === "inOut") return (k) => (k < 0.5 ? curve(k * 2) / 2 : 1 - curve((1 - k) * 2) / 2);
  return (k) => 1 - curve(1 - k);
}

/** How far in a zoom is at `frame`: 0 outside its span, easing to 1 over EASE_FRAMES at each end, by `ease` (a GSAP name). */
export function easeAt(span: Span, frame: number, ease?: string): number {
  const end = endOf(span);
  if (span.orphan || frame < span.from || frame > end) return 0;
  const room = Math.max(1, Math.min(EASE_FRAMES, (end - span.from) / 2));
  return easing(ease)(clamp(Math.min(frame - span.from, end - frame) / room, 0, 1));
}

/** Whether a cue is on at `frame`. */
export const isOn = (span: Span | undefined, frame: number): boolean => !!span && !span.orphan && frame >= span.from && frame <= endOf(span);

const lerpView = (a: View, b: View, k: number): View => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), w: lerp(a.w, b.w, k), h: lerp(a.h, b.h, k) });

/** The camera's view at rest at a frame: the frame's widest centred view, or a path's (Auto's, for a recording's scene). */
export type RestAt = (frame: number) => View;

/** The view a cue frames at `frame`: its box (held from its start, or followed) fitted with its room or shot size; null when its target never shows. */
function framedView(cue: Framed, from: number, frame: number, tracks: Tracks, ratio: number): View | null {
  const box = boxAt(cue, cue.hold ? from : frame, tracks);
  return box ? fit(box, cue.fill ? padOfFill(cue.fill) : cue.pad, ratio) : null;
}

/**
 * A camera track's keyframes' spans chained: each runs from its start until the next keyframe starts,
 * the last to its own end or the shot's last frame (`end`), whichever is later, so a keyframe holds
 * until the next one or the shot's end whatever its own duration says. Every other cue's span is as it was.
 */
/** How a scene plays its footage: how far into it it starts (seconds) and how fast (HomeStudio#102). */
export interface Play {
  head: number;
  rate: number;
  fps: number;
}

/** The frame of its footage a scene shows at `second` of the scene: `head + second × rate`, held within frames 0 to `last`. */
export function footageFrame(second: number, play: Play, last: number): number {
  return Math.min(Math.max(0, Math.round((play.head + Math.max(0, second) * play.rate) * play.fps)), Math.max(0, last));
}

export function chainKeys<C extends Framed & { id: string }>(cues: C[], spans: Map<string, Span>, end = -Infinity): Map<string, Span> {
  const out = new Map(spans);
  const keys = cues.filter((c) => c.camera && spans.has(c.id)).sort((a, b) => spans.get(a.id)!.from - spans.get(b.id)!.from);
  keys.forEach((k, i) => {
    const next = keys[i + 1];
    const own = spans.get(k.id)!;
    out.set(k.id, { ...own, to: next ? Math.max(own.from, spans.get(next.id)!.from) : Math.max(own.to, end) });
  });
  return out;
}

/**
 * A cut opens on its framing (two-new-shows 433, 436), as a render of it does (render-range's `openFramed`): from frame `at`, a key
 * starting within `within` frames after it is on, without a blend; else the key on there has landed. Frames before `at` keep their
 * keys, the landing key's blend squeezed into them. The cues and spans `cameraAt` plays, changed only where they open the cut.
 */
export function openAt<C extends Framed & { id: string }>(cues: C[], spans: Map<string, Span>, at: number, within: number): { cues: C[]; spans: Map<string, Span> } {
  const keys = cues.filter((c) => c.camera && spans.has(c.id) && !spans.get(c.id)!.orphan).sort((a, b) => spans.get(a.id)!.from - spans.get(b.id)!.from);
  const next = keys.find((k) => spans.get(k.id)!.from > at && spans.get(k.id)!.from <= at + within);
  const open = next ?? keys.filter((k) => spans.get(k.id)!.from <= at).at(-1);
  if (!open) return { cues, spans };
  const span = spans.get(open.id)!;
  const move = next ? 0 : Math.min(open.move ?? EASE_FRAMES, Math.max(0, at - span.from));
  const out = new Map(spans);
  if (next) out.set(open.id, { ...span, from: at });
  return { cues: cues.map((c) => (c === open ? { ...c, move } : c)), spans: out };
}

/** The camera track's view at `frame`: the keyframe on, moved to from the view the track had just before it began; the rest view before the first. */
function trackAt<C extends Framed & { id: string }>(keys: C[], spans: Map<string, Span>, frame: number, tracks: Tracks, ratio: number, home: RestAt): View {
  const on = keys
    .filter((k) => {
      const s = spans.get(k.id);
      return !!s && !s.orphan && frame >= s.from && frame <= s.to;
    })
    .sort((a, b) => spans.get(b.id)!.from - spans.get(a.id)!.from)[0];
  if (!on) return home(frame);
  const span = spans.get(on.id)!;
  const to = framedView(on, span.from, frame, tracks, ratio) ?? home(frame);
  const move = on.move ?? EASE_FRAMES;
  if (move <= 0 || frame >= span.from + move) return to;
  const before = trackAt(keys.filter((k) => spans.get(k.id)!.from < span.from), spans, span.from - 1, tracks, ratio, home);
  return lerpView(before, to, easing(on.ease)(clamp((frame - span.from) / move, 0, 1)));
}

/**
 * The camera at `frame`: the camera track's keyframes (HomeStudio#98) under the zoom cues, and of
 * those on, the one that started last, eased from the track's view (the frame's rest view without one). `restAt` is that
 * rest view by frame, for a scene whose footage Auto frames (ticket 171): the widest centred view of the frame's shape when not given.
 */
export function cameraAt<C extends Framed & { id: string }>(cues: C[], spans: Map<string, Span>, frame: number, tracks: Tracks, ratio = 1, restAt?: RestAt): View {
  const home: RestAt = restAt ?? (() => rest(ratio));
  const zooms = cues.filter((c) => c.kind === "zoom");
  const base = trackAt(zooms.filter((c) => c.camera), spans, frame, tracks, ratio, home);
  const on = zooms
    .filter((c) => !c.camera && easeAt(spans.get(c.id)!, frame) > 0)
    .sort((a, b) => spans.get(b.id)!.from - spans.get(a.id)!.from)[0];
  if (!on) return base;
  const to = framedView(on, spans.get(on.id)!.from, frame, tracks, ratio);
  if (!to) return base;
  return lerpView(base, to, easeAt(spans.get(on.id)!, frame, on.ease));
}

/** How much a whip pan smears (444): its blur's deviation, a share of how far the picture moves a frame (about a half-open shutter's), at most `WHIP_MOST` of the frame's width. */
const WHIP_BLUR = 0.15;
const WHIP_MOST = 0.04;

/** Whether a camera key that blurs (a whip pan, 444) is moving at `frame`: past its first frame and before it lands. */
export function whipping<C extends Framed & { id: string }>(cues: C[], spans: Map<string, Span>, frame: number): boolean {
  const on = cues
    .filter((c) => {
      const s = c.camera ? spans.get(c.id) : undefined;
      return !!s && !s.orphan && frame >= s.from && frame <= s.to;
    })
    .sort((a, b) => spans.get(b.id)!.from - spans.get(a.id)!.from)[0];
  const from = on ? spans.get(on.id)!.from : 0;
  return !!on?.blur && frame > from && frame < from + (on.move ?? EASE_FRAMES);
}

/**
 * A whip pan's motion blur at a frame (444), across only, a share of the frame's width: from how fast the picture under the
 * frame's middle moves there (the views a frame `before`, `now` and `after`), so it is strongest at the pan's middle and fades to
 * nothing where it starts and lands.
 */
export function whipBlur(before: View, now: View, after: View): number {
  const mid = (v: View) => v.x + v.w / 2;
  return Math.min(WHIP_MOST, (WHIP_BLUR * Math.abs(mid(after) - mid(before))) / 2 / now.w);
}

/** A point of the picture where the camera shows it on the frame (shares of the frame). */
export const onFrame = (p: { x: number; y: number }, view: View) => ({ x: (p.x - view.x) / view.w, y: (p.y - view.y) / view.h });
export const boxOnFrame = (b: Box, view: View): Box => ({ ...onFrame(b, view), w: b.w / view.w, h: b.h / view.h });

/**
 * Where words go on the frame: a point, and whether they hang below it, sit above it, or centre on
 * it. Above and below follow the box (as the camera shows it); without one they fall back to the
 * bottom of the frame.
 */
export function textPlace(textAt: TextAt, box: Box | null): { x: number; y: number; hang: "above" | "below" | "centre" } {
  if (typeof textAt === "object") return { ...textAt, hang: "centre" };
  if (textAt === "above" && box) return { x: box.x + box.w / 2, y: box.y, hang: "above" };
  if (textAt === "below" && box) return { x: box.x + box.w / 2, y: box.y + box.h, hang: "below" };
  if (textAt === "top") return { x: 0.5, y: 0.06, hang: "below" };
  if (textAt === "middle") return { x: 0.5, y: 0.5, hang: "centre" };
  return { x: 0.5, y: 0.94, hang: "above" };
}

/** How present a cue is at `frame`: fading in and out over `fade` frames at its ends, for words and boxes, bar the sides in `join`. */
export function presence(span: Span, frame: number, fade = 6, join: { from?: boolean; to?: boolean } = {}): number {
  if (!isOn(span, frame)) return 0;
  const end = endOf(span);
  // A side joined to a cue of the same kind (ADR 0009) has no fade: the two hand over without either dropping to nothing.
  return smoothstep(clamp(Math.min(join.from ? Infinity : frame - span.from + 1, join.to ? Infinity : end - frame + 1) / fade, 0, 1));
}

/** Frames a press's ripple spreads for, when a cursor cue doesn't say. */
export const RIPPLE_FRAMES = 16;

interface PointerRow {
  frame?: number;
  pointer?: unknown;
}

const pointerOf = (row: PointerRow | undefined): { x: number; y: number; down: boolean } | null => {
  const p = row?.pointer as { x?: unknown; y?: unknown; down?: unknown } | null | undefined;
  return p && typeof p.x === "number" && typeof p.y === "number" ? { x: p.x, y: p.y, down: p.down === true } : null;
};

/**
 * The cursor at `frame`, drawn from the data track's `pointer` (px of a `width`×`height` picture,
 * pressed or not), as shares of the picture; null on a frame without one. A press ripples from where
 * it began for `ripple` frames (`k` 0 to 1 as it spreads), the last press's ripple showing.
 */
export function cursorAt(rows: PointerRow[], frame: number, width: number, height: number, ripple = RIPPLE_FRAMES): { x: number; y: number; down: boolean; ripple: { x: number; y: number; k: number } | null } | null {
  const at = pointerOf(rows[frame]);
  if (!at || width <= 0 || height <= 0) return null;
  let wave: { x: number; y: number; k: number } | null = null;
  for (let f = frame; f >= 0 && f > frame - ripple; f--) {
    const p = pointerOf(rows[f]);
    if (p?.down && !pointerOf(rows[f - 1])?.down) {
      wave = { x: p.x / width, y: p.y / height, k: (frame - f) / ripple };
      break;
    }
  }
  return { x: at.x / width, y: at.y / height, down: at.down, ripple: wave };
}

/** How big the cursor is drawn: grown with the camera's zoom by its square root, at most twice, and a little smaller while pressed. */
export function cursorScale(view: View, down: boolean, ratio = 1): number {
  const zoom = rest(ratio).w / view.w;
  return Math.min(2, Math.sqrt(Math.max(1, zoom))) * (down ? 0.85 : 1);
}
