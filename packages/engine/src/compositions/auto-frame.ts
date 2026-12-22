import { camKeys, type CamKey } from "@homestudio/contract/cam-keys";
import { bridgeOf, fit, rest, smooth, regionTracks, type Box } from "@homestudio/runtime/camera";

/**
 * Auto (spec Goal 5): a format's framing of a producer's film, worked out from its data track before
 * anything plays: whom the recipe's camera is on (`cam`), who hits whom (`<role>Hit`, `<role>HitBy`),
 * where each body is (`regions`). One box per media frame, smoothed once here, so a seek and a render
 * read the same box. It never splits the frame: where the subjects don't fit its shape it follows the
 * one acting and says so (`lost`). Pure.
 */

export type Row = { frame: number; regions?: unknown; [column: string]: unknown };
export interface FilmData {
  fps: number;
  width: number;
  height: number;
  parameters: Record<string, unknown>;
  rows: Row[];
  /** Who talks when, a span per line of a speaker linked to a person (`label`), where the recording's speakers are linked (441). */
  talk?: { start: number; end: number; label?: string }[];
  /** Each person's face box (rows like `rows`' regions, its own frames), where a recording's faces track has them (446). */
  faces?: Row[];
}
export interface Hit {
  frame: number;
  victim: string;
  attacker: string | null;
}
export interface AutoPath {
  /** The subject box per media frame, shares of the picture; null where nothing's framed (the widest view). */
  boxes: (Box | null)[];
  /** The room round it per frame (`fit`'s pad), tighter on an impact. */
  pads: number[];
  /** Where a crop of this shape can't hold the action, seconds of the film. */
  lost: { from: number; to: number }[];
}

const PAD = 0.25;
const BEFORE = 0.5;
const AFTER = 0.7;
/** Around an impact, attacker and victim both have to be seen for this long either side. */
const IMPACT = 0.2;
const LOST_MIN = 0.4;
const PUNCH = 0.3;
const PUNCH_SECONDS = 0.4;

// A game's `cam` is read by the contract's one parser (`@homestudio/contract/cam-keys`), which the
// studio's Look at picker writes back through: Auto reads only `at` and `who` off a key.
export { camKeys, type CamKey };

/** Each frame a body's `<role>Hit` turns on, with `<role>HitBy` the attacker. */
export function hitsOf(rows: Row[]): Hit[] {
  const out: Hit[] = [];
  const was = new Map<string, boolean>();
  for (const row of rows) {
    for (const [column, value] of Object.entries(row)) {
      const m = /^(.+)Hit$/.exec(column);
      if (!m) continue;
      const on = value === true || value === 1;
      if (on && !was.get(m[1]!)) {
        const by = row[`${m[1]}HitBy`];
        out.push({ frame: row.frame, victim: m[1]!, attacker: typeof by === "string" && by ? by : null });
      }
      was.set(m[1]!, on);
    }
  }
  return out;
}

function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  if (boxes.length === 1) return { ...boxes[0]! }; // a lone body's box exactly, not x+w-x
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/** Whether a box with `pad` round it fits a view of `ratio`'s shape inside the picture. */
const fits = (box: Box, pad: number, ratio: number) => {
  const most = rest(ratio);
  return box.w * (1 + 2 * pad) <= most.w + 1e-9 && box.h * (1 + 2 * pad) <= most.h + 1e-9;
};

const rectOf = (target: string, film: FilmData): Box | null => {
  const m = /^rect:([\d.]+),([\d.]+),([\d.]+),([\d.]+)$/.exec(target);
  return m ? { x: Number(m[1]) / film.width, y: Number(m[2]) / film.height, w: Number(m[3]) / film.width, h: Number(m[4]) / film.height } : null;
};

export function autoPath(film: FilmData, ratio: number, opts: { pad?: number; target?: string | null } = {}): AutoPath {
  const pad = opts.pad ?? PAD;
  // A sampled track (a library recording's people, which says its `sampleFps`) holds its regions between rows (`bridgeOf`) and says how
  // long its film is; a producer's, with a row on every frame, says neither, and is worked out exactly as it always was.
  const bridge = bridgeOf(film);
  const length = bridge > 0 && typeof film.parameters.frames === "number" && Number.isFinite(film.parameters.frames) ? Math.floor(film.parameters.frames) : 0;
  const frames = Math.max(1, length, film.rows.reduce((n, r) => Math.max(n, r.frame + 1), 0));
  const tracks = regionTracks(film.rows, film.width, film.height, { bridge, ...(length > 0 ? { frames } : {}) });
  // A body's box on a frame its region is gone is the last one it had, and before it first shows the first it shows at
  // (the runtime's `regionAt`, without the easing), so a dropout neither moves nor splits what's framed.
  const held = new Map<string, Box[]>();
  for (const [name, track] of tracks) {
    const first = track.find((b): b is Box => !!b);
    if (!first) continue;
    let last = first;
    held.set(name, track.map((b) => (last = b ?? last)));
  }
  const on = (name: string, f: number) => !!tracks.get(name)?.[f];
  const heldAt = (name: string, f: number) => held.get(name)?.[f] ?? null;
  const heldUnion = (names: string[], f: number) => union(names.map((n) => heldAt(n, f)).filter((b): b is Box => !!b));
  /** Whether a body's region showed within the last half second. */
  const gone = Math.round(BEFORE * (film.fps > 0 ? film.fps : 30));
  const recent = (name: string, f: number) => {
    const track = tracks.get(name);
    for (let g = f; g >= Math.max(0, f - gone); g--) if (track?.[g]) return true;
    return false;
  };
  /** The bodies on screen on a frame. */
  const shown = (f: number) => [...held.keys()].filter((n) => on(n, f));
  const target = opts.target?.trim() || null;

  // A hand-set box holds still; named regions are followed as they are.
  if (target) {
    const rect = rectOf(target, film);
    if (rect) return { boxes: Array.from({ length: frames }, () => rect), pads: Array.from({ length: frames }, () => 0), lost: [] };
    const names = target === "all" ? null : target.split("+").map((s) => s.trim());
    const raw = Array.from({ length: frames }, (_, f) => heldUnion(names ?? shown(f), f));
    return { boxes: smooth(raw), pads: Array.from({ length: frames }, () => pad), lost: [] };
  }

  const keys = camKeys(film.parameters.cam);
  const hits = hitsOf(film.rows);
  const fps = film.fps > 0 ? film.fps : 30;
  const keyAt = (t: number) => keys.filter((k) => k.at <= t + 1e-9).at(-1) ?? null;
  /** The hit whose window holds `t` and whose impact is nearest it (the later one on a tie). */
  const hitAt = (t: number) => {
    let best: Hit | null = null;
    for (const h of hits) {
      const impact = h.frame / fps;
      if (t < impact - BEFORE || t > impact + AFTER) continue;
      if (!best || Math.abs(t - impact) <= Math.abs(t - best.frame / fps) + 1e-9) best = h;
    }
    return best;
  };
  const raw: (Box | null)[] = [];
  const missed: boolean[] = [];
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const key = keyAt(t);
    // A game writes `all` for the whole cast: every body the film has a region for.
    // A body flung out of the picture drops out of `all` once it's been gone for half a second.
    const named = key ? (key.who.includes("all") ? [...held.keys()].filter((n) => recent(n, f)) : key.who.filter((n) => held.has(n))) : [];
    let subjects = named.length ? named : shown(f);
    let lost = false;
    const keyBox = heldUnion(subjects, f);
    if (named.length && keyBox && !fits(keyBox, pad, ratio)) lost = true;
    const hit = hitAt(t);
    if (hit) {
      const pair = [hit.attacker, hit.victim].filter((n): n is string => !!n && held.has(n));
      const both = heldUnion(pair, f);
      if (both && fits(both, pad, ratio)) subjects = pair;
      else {
        subjects = t < hit.frame / fps && hit.attacker && held.has(hit.attacker) ? [hit.attacker] : [hit.victim];
        if (both && Math.abs(t - hit.frame / fps) <= IMPACT + 1e-9) lost = true;
      }
    }
    if (lost && !hit && named.length) subjects = [named.find((n) => on(n, f)) ?? named[0]!];
    raw.push(heldUnion(subjects, f));
    missed.push(lost);
  }

  const pads = Array.from({ length: frames }, (_, f) => {
    const since = hits.map((h) => (f - h.frame) / fps).filter((s) => s >= 0 && s < PUNCH_SECONDS);
    if (since.length === 0) return pad;
    const k = 1 - Math.min(...since) / PUNCH_SECONDS;
    return pad * (1 - PUNCH * k * k);
  });

  const lost: { from: number; to: number }[] = [];
  for (let f = 0; f < frames; ) {
    if (!missed[f]) {
      f++;
      continue;
    }
    let g = f;
    while (g < frames && missed[g]) g++;
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    if ((g - f) / fps >= LOST_MIN - 1e-9) lost.push({ from: r3(f / fps), to: r3(g / fps) });
    f = g;
  }
  return { boxes: smooth(raw), pads, lost };
}

/** The view a frame of `ratio`'s shape shows for a path's box at `frame` (the runtime's `fit`), for checks outside the browser. */
export const viewAt = (path: AutoPath, frame: number, ratio: number) => {
  const f = Math.min(path.boxes.length - 1, Math.max(0, frame));
  const box = path.boxes[f];
  return box ? fit(box, path.pads[f] ?? PAD, ratio) : rest(ratio);
};
