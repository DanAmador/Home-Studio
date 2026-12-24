import type { CameraAction } from "@homestudio/contract";
import type { CompositionDetail, CutRange } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { fillOf, fit, padOfFill, rest, type Box } from "@homestudio/runtime/camera";
import type { FilmData } from "./auto-frame";
import { freshRuntime } from "./continuous";
import { writeCameraTrack } from "./elements";
import { filmData } from "./film-data";
import { boxesOf, cutBy, LEAD, type Line, linesOf, type PlanOptions, planShots, refound, type Shot, shotsIn, soundOf, stageOf, storedPlan } from "./plan-shots";
import { onUnkept, readAll, writeRanges } from "./ranges";
import { CompositionError, type CompositionFolders, r3 } from "./record";

/**
 * The camera follows whoever talks (two-new-shows 413): a scene's camera track, over a stretch of a composition, written from its
 * shot list (`plan-shots`, 441: the recording's stored plan, else planned here from who speaks), as ordinary camera keys the Camera
 * lane shows and Undo takes back. Each shot is a key framing its people at a shot size: one person by default `chest`, from the
 * waist up (the top of the body box the people track gives, as the key's crop, 433), or `head`, head and shoulders (425); a
 * talker's framing leans toward a neighbour close by so a slice of them shows, who may be cut at its edge, never the talker (440).
 * A move between shots is a quick pan (444): `pan` seconds, a strong ease in and out, landing `LAND` s before the new shot's first
 * word (a shot starts `LEAD` before it), the zoom moving with it; `cut: "far"` cuts instead where the framings don't overlap (441).
 * Every format the composition renders
 * in is checked, since one track plays in all. Steady (433): each person has one box over each shot, the robust bounds of where
 * they stand then (`boxesOf`), so a key is one push in to a fixed part of the picture and holds there, never tracking; nobody is
 * framed closer than `zoom` times the picture (by default by the source's resolution, 440). Alive (440): two or more framed
 * together are framed from the chest up, little headroom on top; each held
 * framing pushes in slowly over its hold (`push` of its scale over `PUSH_SECONDS` or more, short holds less), as camera keys eased
 * over the hold, opening low enough to end at the zoom cap at most and inside the framing; in a framing of two or more it drifts a
 * share (`lean`) of the way toward whoever talks, a key per turn, no faster than the push.
 */

/** How close a turn is framed: a part of one person's body box (`chest`, `head`: closer than any size of the whole box), or a shot size of the whole box. */
export type FollowSize = NonNullable<CameraAction["size"]> | keyof typeof PARTS;

export interface FollowOptions extends PlanOptions {
  /** How close a turn is framed: chest (the default: waist up), head (head and shoulders), close, medium, wide (of the people track's boxes, whole bodies), or a share of the frame. */
  size?: FollowSize;
  /** In a two-shot, the push leans toward a new talker only at turns this many seconds apart. 1.5 when unsaid. */
  gap?: number;
  /** The most the camera magnifies the picture: its widest view of a format's shape over the framing's. When unsaid, by the source's resolution (440): a view never narrower than `pixels` source pixels across, and never past `ZOOM_MOST`. */
  zoom?: number;
  /** The fewest source pixels across a view shows, for the zoom cap when `zoom` is unsaid. 380 when unsaid. */
  pixels?: number;
  /** Seconds a move between shots takes, a whip pan from one framing to the next (444). 0.35 when unsaid. */
  pan?: number;
  /** Where the camera cuts instead of panning: `never` (the default: every move is a pan) or `far`, between framings that don't overlap (441). */
  cut?: "never" | "far";
  /** Seconds a key put back where a stretch ends inside a scene blends over. 0.5 when unsaid. */
  blend?: number;
  /** How a pan eases: a GSAP ease's name. expo.inOut when unsaid: still, a snap across, still. */
  ease?: string;
  /** How much a held framing pushes in over a hold of `PUSH_SECONDS` or longer, a share of its scale (shorter holds push less). 0.2 when unsaid; 0 holds still. */
  push?: number;
  /** In a framing of two or more, the share of the way from its middle to whoever talks that the push drifts toward. 0.35 when unsaid. */
  lean?: number;
}

/**
 * One key of the follow, in seconds of the recording: whom it frames (regions joined with +), at what size, why, and the fixed
 * part of the picture it frames (shares of it): their box over the stretch, the size's part of one person's, made big enough for the zoom cap.
 * Why: its shot's (a turn, a reply, an overlap, an exchange, someone at the picture's `edge`, someone talking who isn't on stage,
 * `away`), or the slow push in of the framing before it (`push`, 440: eased over until the key after it). `blend`: its move in,
 * a pan (444), or 0, a cut (441).
 */
export interface FollowKey {
  at: number;
  who: string;
  size: FollowSize;
  why: string;
  box: Box;
  blend?: number;
}

const GAP = 1.5;
const BLEND = 0.5;
/** A pan between shots (444): this long, landing `LAND` s before the new shot's first word. */
const PAN = 0.35;
const LAND = 0.05;
/** A pan squeezed into a short gap between two speakers (the first's last word to the second's first) is never quicker than this. */
const PAN_LEAST = 0.2;
/** How a pan eases: hardly moving at either end, so it reads as a whip that snaps into place, not a drift. */
const PAN_EASE = "expo.inOut";
/** Two framings overlap, so the move between them glides, when their views share this much of the smaller one. */
const OVERLAP = 0.5;
/** The zoom cap by resolution (440): a view at least this many source pixels across, and never more than ZOOM_MOST times the picture. */
const LEAST_PX = 380;
const ZOOM_MOST = 3.6;
/** Room left above a framed head, a share of the view's height, so a head never touches the top. */
const HEADROOM = 0.07;
const PUSH = 0.2;
const LEAN = 0.35;
/** How much of a neighbour a talker's framing shows, a share of their width, where the frame has room for it (440). */
const SLICE = 0.5;
/** Two or more framed together, from the chest up (440): the top of their joined box. */
const TWO = { x: 0, y: 0, w: 1, h: 0.62 } as const;
/** A hold this long or longer pushes in by all of `push`; a shorter one by its share, so the push is never faster. */
const PUSH_SECONDS = 8;
/** A hold with less than this left after its move doesn't push. */
const PUSH_LEAST = 2;
/** A push starts this long after its framing at least: past render-range's OPENING, so a cut still opens on the framing. */
const PUSH_AFTER = 0.6;
/** A key's blend is at most 30 s (camera-track): a longer push is split. */
const PUSH_SPLIT = 29;
/** How a push eases over its key: slow in, slow out, so a lean's turn starts from where the frame is. */
const PUSH_EASE = "sine.inOut";
/** The room round people framed together: a little, since the camera shows them as wide as it must. */
const ROOM = 0.05;
/**
 * Head and shoulders, as a share of a person's body box: the top half, the middle 60 % across (a box is wide with an arm out or a mic).
 * ponytail: a guess from the body; framed `close`.
 */
export const HEAD = { x: 0.2, y: 0, w: 0.6, h: 0.5 } as const;
/** Waist up, between head and shoulders and the whole body (433): the top 70 %, the middle 70 % across. ponytail: a guess from the body, as `HEAD`. */
export const CHEST = { x: 0.15, y: 0, w: 0.7, h: 0.7 } as const;
/** The follow sizes that frame a part of one person's box, `close` on it. */
const PARTS = { head: HEAD, chest: CHEST } as const;
const partOf = (size: FollowSize): Box | undefined => (typeof size === "string" && size in PARTS ? PARTS[size as keyof typeof PARTS] : undefined);
const crop = (b: Box, c: Box): Box => ({ x: b.x + c.x * b.w, y: b.y + c.y * b.h, w: c.w * b.w, h: c.h * b.h });

/** The next shot size out: head or chest to close (the whole body, still closer than the stage), close to medium, medium to wide, anything else a little wider. */
export function wider(size: FollowSize): NonNullable<CameraAction["size"]> {
  if (partOf(size)) return "close";
  if (size === "close") return "medium";
  if (size === "medium") return "wide";
  const fill = fillOf(size) ?? 0.35;
  if (fill > 0.85) return "close";
  if (fill > 0.6) return "medium";
  if (fill > 0.35) return "wide";
  return r3(Math.max(0.1, fill * 0.7));
}

export { boxesOf };

/** `box` grown round its middle (kept inside the picture) until no view of `ratios` that fits it at `pad` magnifies the picture more than `zoom` (one for all, or each ratio's). */
export function capped(box: Box, pad: number, ratios: number[], zoom: number | number[]): Box {
  const grow = Math.max(1, ...ratios.map((ratio, i) => rest(ratio).w / (typeof zoom === "number" ? zoom : zoom[i]!) / fit(box, pad, ratio).w));
  if (grow <= 1 + 1e-9) return box;
  const w = Math.min(1, box.w * grow);
  const h = Math.min(1, box.h * grow);
  const clamp = (v: number, most: number) => Math.min(Math.max(0, v), most);
  return { x: clamp(box.x + box.w / 2 - w / 2, 1 - w), y: clamp(box.y + box.h / 2 - h / 2, 1 - h), w, h };
}

/** Whether two keys frame the same: the same people at the same size, or the same part of the picture. */
const same = (a: FollowKey, b: FollowKey) => (a.who === b.who && a.size === b.size) || (a.box.x === b.box.x && a.box.y === b.box.y && a.box.w === b.box.w && a.box.h === b.box.h);

/** A box in shares of the picture to 3 places, inside it (a key's crop). */
const inPicture = (b: Box): Box => {
  const x = Math.min(0.999, Math.max(0, r3(b.x)));
  const y = Math.min(0.999, Math.max(0, r3(b.y)));
  return { x, y, w: Math.max(0.001, Math.min(r3(b.w), Math.floor((1 - x) * 1000) / 1000)), h: Math.max(0.001, Math.min(r3(b.h), Math.floor((1 - y) * 1000) / 1000)) };
};

function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/** Whether two framings overlap enough to glide between (for `cut: "far"`): in every format, their views share half of the smaller one or more (and, `followKeys`, someone is in both). */
const overlapping = (a: Box, b: Box, pad: number, shapes: number[]) =>
  shapes.every((ratio) => {
    const [u, v] = [fit(a, pad, ratio), fit(b, pad, ratio)];
    const w = Math.min(u.x + u.w, v.x + v.w) - Math.max(u.x, v.x);
    const h = Math.min(u.y + u.h, v.y + v.h) - Math.max(u.y, v.y);
    return w > 0 && h > 0 && w * h >= OVERLAP * Math.min(u.w * u.h, v.w * v.h);
  });

/**
 * The follow over `window` (seconds of the recording), for frames of `ratios` (each format's shape over the picture's). Pure.
 * Each shot of the plan (`plan.shots`, else planned here from `plan.lines` or the film's own, 441) is a key framing its people in
 * their boxes over the shot, with a pan in from the framing before (or, `cut: "far"`, a cut where they don't overlap). None when nobody
 * on stage talks there.
 */
export function followKeys(film: FilmData, window: { from: number; to: number }, ratios: number[], opts: FollowOptions = {}, plan: { shots?: Shot[]; lines?: Line[]; reactions?: { start: number; end: number }[] } = {}): FollowKey[] {
  const gap = opts.gap ?? GAP;
  const size = opts.size ?? "chest";
  const pushIn = Math.max(0, opts.push ?? PUSH);
  const lean = Math.min(1, Math.max(0, opts.lean ?? LEAN));
  const pan = Math.max(0, opts.pan ?? PAN);
  const { raw, frame } = stageOf(film);
  // A voice keeps to its person when the people track finds them again under a new name (434).
  const lines = refound(plan.lines ?? linesOf(film, window), raw, frame, window);
  const shapes = ratios.length ? ratios : [1];
  // Each shape's zoom cap: said, or by resolution (440). ponytail: the people track's width stands for the source's.
  const zoom = shapes.map((ratio) => opts.zoom ?? Math.min(ZOOM_MOST, Math.max(1, (rest(ratio).w * (film.width > 0 ? film.width : 1080)) / (opts.pixels ?? LEAST_PX))));
  const opening = zoom.map((z) => z / (1 + pushIn));
  // Each person's one box over the stretch, of those on stage there (433); a shot frames them in their box over its own span (441).
  const stage = boxesOf(raw, frame(window.from), frame(window.to));
  const shots = plan.shots ?? planShots(lines, stage, window, plan.reactions ?? [], opts, cutBy(raw, frame));
  if (shots.length === 0) return [];
  const boxesIn = (s: Shot) => {
    const m = boxesOf(raw, frame(s.start), frame(s.end));
    for (const [n, b] of stage) if (!m.has(n)) m.set(n, b);
    return m;
  };
  const padOf = (at: FollowSize) => padOfFill(fillOf(partOf(at) ? "close" : (at as NonNullable<CameraAction["size"]>)) ?? 0.6);
  /** What a framing of `names` frames: their boxes together, or one person's part, grown for the zoom cap (less the push, 440); null when one of them isn't on stage. */
  const framed = (names: string[], at: FollowSize, fixed: Map<string, Box>): Box | null => {
    // A shot of nobody (519): the whole picture.
    if (names.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
    if (names.some((n) => !fixed.has(n))) return null;
    const box = union(names.map((n) => fixed.get(n)!))!;
    const part = partOf(at);
    const what = part ? crop(box, names.length === 1 ? part : TWO) : box;
    const framing = hung(capped(what, padOf(at), shapes, opening), what, padOf(at));
    return names.length === 1 ? beside(framing, names[0]!, padOf(at), fixed) : framing;
  };
  /**
   * One person's framing moved toward their nearest neighbour within one body width (440), so a slice of them shows (`SLICE` of
   * their width), as far as every format's view keeps the one framed whole across, `ROOM` of the view to spare.
   */
  const beside = (b: Box, name: string, pad: number, fixed: Map<string, Box>): Box => {
    const me = fixed.get(name)!;
    const gapTo = (o: Box) => (o.x > me.x ? o.x - (me.x + me.w) : me.x - (o.x + o.w));
    const near = [...fixed].filter(([n, o]) => n !== name && gapTo(o) < me.w).sort((x, y) => gapTo(x[1]) - gapTo(y[1]))[0]?.[1];
    if (!near) return b;
    const side = near.x > me.x ? 1 : -1;
    const views = shapes.map((ratio) => fit(b, pad, ratio));
    const most = Math.min(...views.map((v) => (v.w - me.w) / 2 - ROOM * v.w));
    const want = Math.max(...views.map((v) => (side > 0 ? near.x + SLICE * near.w - (v.x + v.w) : v.x - (near.x + near.w - SLICE * near.w))));
    const by = Math.max(0, Math.min(most, want));
    return by > 0 ? { ...b, x: Math.min(1 - b.w, Math.max(0, b.x + side * by)) } : b;
  };
  /**
   * A framing `b` of `what` (grown for the zoom cap, or with views taller than it needs) moved down until every view's top is
   * just above `what`'s, its pad of headroom: the room is below, where the captions sit (440).
   */
  const hung = (b: Box, what: Box, pad: number): Box => {
    const by = Math.min(...shapes.map((ratio) => {
      const v = fit(b, pad, ratio);
      return what.y - pad * what.h - HEADROOM * v.h - v.y;
    }));
    return by > 1e-9 ? { ...b, y: Math.min(1 - b.h, b.y + by) } : b;
  };

  // A key a shot (441), panned to (444): the pan lands `LAND` before the shot's first word (its line's, where the words say: a
  // line that gave way to the one before starts later than `LEAD` before it; else `LEAD` past the shot's start), so it starts
  // `pan` before that, never before the move before it is done. With `cut: "far"`, framings that don't overlap on someone in both cut, at the shot's start.
  const held: (FollowKey & { fixed: Map<string, Box> })[] = [];
  for (const s of shots) {
    const fixed = boxesIn(s);
    const box = framed(s.people, size, fixed);
    // Someone the people track doesn't show there (an edited plan): the camera holds.
    if (!box) continue;
    const key = { at: r3(s.start), who: s.people.join("+"), size, why: s.why, box: inPicture(box) };
    const last = held.at(-1);
    if (!last) {
      held.push({ ...key, blend: 0, fixed });
      continue;
    }
    if (same(last, key)) continue;
    const shared = last.who.split("+").some((n) => s.people.includes(n));
    const far = opts.cut === "far" && !(shared && overlapping(last.box, key.box, padOf(size), shapes));
    const first = lines.find((l) => l.first !== undefined && s.people.includes(l.who) && Math.abs(l.start - s.start) < 1e-3)?.first ?? s.start + LEAD;
    // The pan leaves the one before alone while they finish: in a gap shorter than `pan`, it is as quick as the gap (`PAN_LEAST` at least).
    const said = lines.filter((l) => l.end <= first + 1e-3 && !s.people.includes(l.who)).map((l) => l.end);
    const room = said.length ? first - LAND - Math.max(...said) : Infinity;
    const p = Math.min(pan, Math.max(PAN_LEAST, room));
    const at = far || !(pan > 0) ? key.at : r3(Math.max(last.at + (last.blend ?? 0), first - LAND - p));
    held.push({ ...key, at, blend: far ? 0 : r3(p), fixed });
  }
  const plain = held.map(({ fixed: _, ...k }) => k);
  if (!(pushIn > 0)) return plain;
  // Each hold pushes in slowly once its move is done (440): a key per turn inside it (a push leans toward who talks), each eased
  // to the next. What shrinks is each format's view of the framing (a wide framing fills a tall format's whole height, and only
  // a smaller view pushes in there), round a middle that drifts no faster than the push grows and keeps the view inside the framing's.
  const runs = lines
    .filter((l) => l.end > window.from && l.start < window.to)
    .map((l) => ({ at: Math.max(l.start, window.from), who: [l.who] }))
    .sort((a, b) => a.at - b.at);
  const out: FollowKey[] = [];
  const middle = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  /** On one axis, the middles a smaller view may have and stay inside every format's view: the highest low to the lowest high (their middle where they don't meet). */
  const room = (lo: number[], hi: number[]) => {
    const a = Math.max(...lo);
    const b = Math.min(...hi);
    return a <= b ? [a, b] : [(a + b) / 2, (a + b) / 2];
  };
  for (const [i, k] of held.entries()) {
    out.push(plain[i]!);
    if (!k.who) continue;
    const fixed = k.fixed;
    const start = k.at + Math.max(k.blend ?? 0, PUSH_AFTER);
    const end = held[i + 1]?.at ?? window.to;
    if (end - start < PUSH_LEAST) continue;
    const total = pushIn * Math.min(1, (end - start) / PUSH_SECONDS);
    const names = k.who.split("+");
    const leans = names.length > 1 && lean > 0;
    // Where a push key starts: its start, each turn inside it (at least `gap` from the last and the end), and every PUSH_SPLIT s.
    const marks = [start];
    for (const t of leans ? runs : []) if (t.at - marks.at(-1)! >= gap && end - t.at >= gap) marks.push(t.at);
    for (let m = 0; m < marks.length; m++) {
      const next = marks[m + 1] ?? end;
      if (next - marks[m]! > PUSH_SPLIT) marks.splice(m + 1, 0, marks[m]! + (next - marks[m]!) / Math.ceil((next - marks[m]!) / PUSH_SPLIT));
    }
    const pad = padOf(k.size);
    const views = shapes.map((ratio) => fit(k.box, pad, ratio));
    const home = middle(k.box);
    const all = names.every((n) => fixed.has(n)) ? union(names.map((n) => fixed.get(n)!)) : null;
    let c = home;
    for (const [m, a] of marks.entries()) {
      const b = marks[m + 1] ?? end;
      const scale = 1 + total * ((b - start) / (end - start));
      const talking = leans ? (runs.findLast((t) => t.at <= a + 1e-6) ?? runs[0])?.who.filter((n) => names.includes(n) && fixed.has(n)) ?? [] : [];
      const toward = talking.length && talking.length < names.length ? middle(union(talking.map((n) => crop(fixed.get(n)!, CHEST)))!) : home;
      const want = { x: home.x + lean * (toward.x - home.x) };
      const most = (pushIn / PUSH_SECONDS) * (b - a);
      const step = (v: number, to: number, side: number) => v + Math.max(-most * side, Math.min(most * side, to - v));
      // The framed keep all across where the smaller view is wide enough: the push and the lean never cut one of them off.
      const [x0, x1] = room(
        views.flatMap((v) => [v.x + v.w / scale / 2, ...(all ? [all.x + all.w - v.w / scale / 2] : [])]),
        views.flatMap((v) => [v.x + v.w - v.w / scale / 2, ...(all ? [all.x + v.w / scale / 2] : [])]),
      );
      const [y0] = room(views.map((v) => v.y + v.h / scale / 2), views.map((v) => v.y + v.h - v.h / scale / 2));
      // Across it leans; down it keeps the framing's top (its headroom), so the push takes the room below: waist up to chest up.
      c = { x: Math.min(x1!, Math.max(x0!, step(c.x, want.x, Math.min(...views.map((v) => v.w))))), y: y0! };
      // The box each format's smaller view fits, never past the zoom cap; rounded out, so it stays under the cap.
      const w = Math.min(...views.map((v) => v.w / scale)) / (1 + 2 * pad);
      const h = Math.min(...views.map((v) => v.h / scale)) / (1 + 2 * pad);
      const box = capped({ x: c.x - w / 2, y: c.y - h / 2, w, h }, pad, shapes, zoom);
      const x = Math.max(0, Math.floor(box.x * 1000) / 1000);
      const y = Math.max(0, Math.floor(box.y * 1000) / 1000);
      out.push({ at: r3(a), who: k.who, size: k.size, why: "push", box: { x, y, w: Math.min(1 - x, Math.ceil(box.w * 1000) / 1000), h: Math.min(1 - y, Math.ceil(box.h * 1000) / 1000) } });
    }
  }
  return out;
}

/** What `followSpeakers` answers: the composition after, and each key it wrote, by scene, in seconds of the scene. */
export interface FollowAnswer {
  composition: CompositionDetail;
  keys: { slot: string; t: number; who: string; size: FollowKey["size"]; why: FollowKey["why"]; blend?: number }[];
}

/**
 * The camera of every scene of a recording that plays in `from`..`to` (seconds of the composition; the whole of it when unsaid)
 * follows whoever talks there, as one change Undo takes back: the shots of its recording's stored plan where they cover the stretch,
 * else the shots planned here (with `links`, or the stored plan's), framed. A scene's keys outside the stretch stay; inside it they are written
 * anew, and where the stretch ends inside a scene, the key that was on there before is put back at its end. Refused (409), changing
 * nothing, when no scene there has two or more people whose speakers the prep found. With `span.id`, the cut the stretch is, what
 * another cut the owner approved plays of it keeps its keys (785).
 */
export function followSpeakers(io: CompositionFolders, name: string, { id, ...span }: { from?: number; to?: number; id?: string } = {}, opts: FollowOptions = {}): Promise<FollowAnswer> {
  return io.one(name, async () => {
    const whole = async () => ({ from: span.from ?? 0, to: span.to ?? (await io.read(name)).seconds ?? Infinity });
    const parts = id ? await onUnkept(io, name, id, await whole(), (part) => followKeysIn(io, name, part, opts)) : [await followKeysIn(io, name, span, opts)];
    // All of it is played by cuts the owner approved: nothing is changed.
    if (parts.length === 0) return { composition: await io.read(name), keys: [] };
    const [keys, from, to] = [parts.flatMap((p) => p.keys), parts[0]!.from, parts.at(-1)!.to];
    // A cut (range) of this exact span is now one that was followed, with these options: moving its edges follows it again (507).
    if (span.from !== undefined && span.to !== undefined) await markFollowed(io, name, span, opts);
    const where = span.from === undefined && span.to === undefined ? "" : ` ${r3(from)}–${r3(to)} s`;
    return { composition: await io.editRead(name, `Composition: ${name}, camera follows who talks${where}`), keys };
  });
}

/** The ranges whose played span is the one just followed keep how it was followed (507). */
async function markFollowed(io: CompositionFolders, name: string, span: { from?: number; to?: number }, opts: FollowOptions): Promise<void> {
  const read = await readAll(io, name);
  const ranges = read.ranges;
  const same = (r: CutRange) => Math.abs((r.start ?? r.from) - span.from!) < 1e-3 && Math.abs(r.to - span.to!) < 1e-3;
  const hit = ranges.filter((r) => same(r) || (Math.abs(r.from - span.from!) < 1e-3 && Math.abs(r.to - span.to!) < 1e-3));
  if (hit.length === 0) return;
  const { from: _f, to: _t, ...kept } = opts as FollowOptions & { from?: number; to?: number };
  for (const r of hit) r.followed = kept;
  await writeRanges(io, name, ranges, read);
}

/**
 * A cut's edges moved (507): when the cut was followed before, the follow runs again over the old span and the new together, with the
 * options it was followed with, so the key that put back what was on at its old end is replaced (the new end gets its own) and the
 * camera never snaps wide inside the clip. Inside the change that moved the edges (no queue of its own), so it is one Undo. A cut
 * never followed is left alone; so is one where nobody can be followed now (409), its edges moved all the same. One framed by hand (790)
 * keeps its framing: what it gained is framed so too, what it let go of goes back.
 */
export async function refollowRange(io: CompositionFolders, name: string, range: CutRange, old: { from: number; to: number }): Promise<void> {
  const now = { from: range.start ?? range.from, to: range.to };
  const moved = async (span: { from: number; to: number }, by: number) => {
    if (span.to - span.from > 0.05) await shiftFraming(io, name, span, by);
  };
  if (!range.followed) {
    if (!range.framed) return;
    const beyond = (a: typeof now, b: typeof now) => [{ from: a.from, to: Math.min(a.to, b.from) }, { from: Math.max(a.from, b.to), to: a.to }];
    for (const part of beyond(now, old)) await moved(part, range.framed);
    for (const part of beyond(old, now)) await moved(part, -range.framed);
    return;
  }
  const span = { from: Math.min(old.from, range.from), to: Math.max(old.to, range.to) };
  try {
    await followKeysIn(io, name, span, range.followed);
    if (range.framed) await moved(now, range.framed);
  } catch (error) {
    if (!(error instanceof CompositionError && error.status === 409)) throw error;
  }
}

/**
 * The picture framed further right (`by` over 0, a share of the picture's width) or left over a stretch (790): every fixed framing there
 * moves across, its size as it was, and the whole picture becomes the part of it a narrower frame shows, moved. What was on before comes
 * back where the stretch ends. Inside a change of its own caller. Answers whether anything moved: a wide frame shows all there is.
 */
export async function shiftFraming(io: CompositionFolders, name: string, span: { from: number; to: number }, by: number): Promise<boolean> {
  await io.writable(name);
  const detail = await io.read(name);
  const film = filmData(io);
  const shapes = detail.formats.filter((f) => f.kind !== "stills").map((f) => f.width / f.height);
  let hit = false;
  for (const scene of placedLeaves(detail.shotsInOrder)) {
    const lo = r3(Math.max(span.from, scene.start) - scene.start);
    const hi = r3(Math.min(span.to, scene.start + scene.seconds) - scene.start);
    if (!scene.recording || !(hi - lo > 0.01)) continue;
    const data = await film({ kind: "recording", recording: scene.recording });
    // One nothing has prepped has its shape in the scene's own data.
    const own = data ? null : /"width":(\d+),"height":(\d+)/.exec((await io.store.readText(io.rel(name, `shots/${scene.slot}/data.js`))) ?? "");
    const picture = data ? data.width / data.height : own ? Number(own[1]) / Number(own[2]) : 16 / 9;
    const home = rest(Math.min(...shapes) / picture);
    let some = false;
    const shifted = (k: CameraAction): CameraAction => {
      const crop = k.crop && !k.who ? k.crop : k.do === "wide" && home.w < 1 ? home : null;
      if (!crop) return k;
      const x = r3(Math.min(1 - crop.w, Math.max(0, crop.x + by)));
      if (Math.abs(x - crop.x) < 5e-4) return k;
      some = true;
      const { who: _who, ...rest } = k;
      return { ...rest, do: "frame", size: k.do === "wide" ? "close" : (k.size ?? "close"), crop: inPicture({ ...crop, x }) };
    };
    const near = (a: number, b: number) => Math.abs(a - b) < 2e-3;
    const old = scene.camera ?? [];
    const inside = old.filter((k) => (k.t > lo || near(k.t, lo)) && k.t < hi && !near(k.t, hi));
    const outside = old.filter((k) => !inside.includes(k));
    const on = (t: number): CameraAction => old.filter((k) => k.t <= t || near(k.t, t)).at(-1) ?? { t: 0, do: "wide" };
    const hold = (k: CameraAction, t: number): CameraAction => ({ ...k, t, blend: 0, blur: undefined });
    const opening = inside.some((k) => near(k.t, lo)) ? [] : [hold(on(lo), lo)];
    const after = hi < scene.seconds - 1e-3 && !old.some((k) => near(k.t, hi)) ? [hold(on(hi), hi)] : [];
    const keys = [...opening, ...inside].map(shifted);
    if (!some) continue;
    hit = true;
    await writeCameraTrack(io, name, scene.slot, [...outside, ...keys, ...after].map((k) => JSON.parse(JSON.stringify(k)) as CameraAction).sort((a, b) => a.t - b.t));
  }
  if (hit) await freshRuntime(io, name);
  return hit;
}

async function followKeysIn(io: CompositionFolders, name: string, span: { from?: number; to?: number }, opts: FollowOptions): Promise<{ keys: FollowAnswer["keys"]; from: number; to: number }> {
  const blend = opts.blend ?? BLEND;
  const ease = opts.ease ?? PAN_EASE;
  {
    await io.writable(name);
    const detail = await io.read(name);
    const end = detail.seconds ?? Infinity;
    const from = Math.max(0, span.from ?? 0);
    const to = Math.min(end, span.to ?? end);
    if (!(to > from)) throw new CompositionError(400, "from must come before to, inside the composition.");
    const formats = detail.formats.filter((f) => f.kind !== "stills");
    const film = filmData(io);
    const written: FollowAnswer["keys"] = [];
    const tracks: { slot: string; actions: CameraAction[] }[] = [];
    for (const scene of placedLeaves(detail.shotsInOrder)) {
      if (!scene.recording) continue;
      const a = Math.max(from, scene.start);
      const b = Math.min(to, scene.start + scene.seconds);
      if (!(b > a)) continue;
      const data = await film({ kind: "recording", recording: scene.recording });
      if (!data) continue;
      const rate = scene.rate > 0 ? scene.rate : 1;
      const ratios = formats.map((f) => f.width / f.height / (data.width / data.height));
      const window = { from: scene.head + (a - scene.start) * rate, to: scene.head + (b - scene.start) * rate };
      const stored = await storedPlan(io, scene.recording);
      const { lines, reactions } = await soundOf(io, detail, scene, data, opts.links ?? stored?.links);
      const keys = followKeys(data, window, ratios, opts, { lines, reactions, ...(stored ? { shots: shotsIn(stored.shots, window) ?? undefined } : {}) });
      if (keys.length === 0) continue;
      const lo = r3(a - scene.start);
      const hi = r3(b - scene.start);
      const old = scene.camera ?? [];
      const kept = old.filter((k) => k.t < lo - 1e-6 || k.t >= hi - 1e-6);
      // Where the stretch ends inside the scene, what was on there before comes back.
      if (hi < scene.seconds - 1e-6 && !old.some((k) => Math.abs(k.t - hi) < 1e-3)) {
        const before = old.filter((k) => k.t < hi).at(-1);
        kept.push(before ? { ...before, t: hi, blend } : { t: hi, do: "wide", blend, ease });
      }
      // A key at the stretch's start (a cut's first frame, or the scene's) opens on its framing, without a blend in (433).
      const at = keys.map((k) => r3(Math.min(hi, Math.max(lo, (k.at - scene.head) / rate))));
      const follow = keys.map((k, i): CameraAction => {
        const t = at[i]!;
        // A push eases over until the key after it (440); a shot pans in, a whip that smears across (444), or cuts (441).
        const move = t <= lo + 1e-6 ? 0 : (k.blend ?? blend);
        const over = k.why === "push" ? { blend: r3((at[i + 1] ?? hi) - t), ease: PUSH_EASE } : { blend: move, ease, ...(move > 0 ? { blur: true } : {}) };
        // The fixed part of the picture, not the region: no tracking inside a hold (433); whom it shows names it in the Camera lane (435).
        if (!k.who) return { t, do: "wide", ...over };
        return { t, do: "frame", shows: k.who, size: partOf(k.size) ? "close" : (k.size as NonNullable<CameraAction["size"]>), crop: k.box, ...over };
      });
      tracks.push({ slot: scene.slot, actions: [...kept, ...follow].sort((x, y) => x.t - y.t) });
      for (const [i, k] of keys.entries()) written.push({ slot: scene.slot, t: follow[i]!.t, who: k.who, size: k.size, why: k.why, ...(k.why === "push" ? {} : { blend: follow[i]!.blend }) });
    }
    if (tracks.length === 0) throw new CompositionError(409, `Nobody to follow in "${name}" there: no scene of a recording with two or more people whose speakers its prep found plays in ${r3(from)}–${r3(to)} s. Prep the recording's people and speakers first.`);
    for (const t of tracks) await writeCameraTrack(io, name, t.slot, t.actions);
    await freshRuntime(io, name);
    return { keys: written, from, to };
  }
}
