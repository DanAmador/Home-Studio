import type { ClipCopy, Mark, ShotBrief } from "@homestudio/contract/api";
import { actionIds, shotActionsOf } from "./action-events";

/**
 * What a shot did, in words, read from its manifest: its clip's copy (title, what it shows) and the
 * brief a compose agent reads of it. Pure: a manifest in, data out.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/**
 * A shot's clip copy as its manifest says it: the clip's title (else the name its producer gave the take, its
 * `label` (731), else the clip's name), and what it shows (the clip's own about, else the performance's or
 * recipe's). Null where the manifest says nothing.
 */
export function clipCopyOf(manifest: unknown): ClipCopy {
  if (!isObj(manifest)) return { title: null, about: null };
  const clip = isObj(manifest.clip) ? manifest.clip : null;
  return { title: text(clip?.title) ?? text(manifest.label) ?? text(clip?.name), about: text(clip?.about) ?? text(manifest.about) };
}

type Box = [number, number, number, number];
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const isBox = (v: unknown): v is Box => Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number");

/**
 * A shot's brief (HomeStudio#83): what it did, in words. Each action and beat its manifest lists, on
 * its frame, with the id a mark pins to (`action:<verb>:<who>#n`, or `action:<words>#n` for a shot
 * filmed before actions had keys, and `beat:<name>#n`: the nth of those, as the data track's events
 * count them); the region each action acted on and its box as it was acted on;
 * every region the data track records; each camera action filmed into the picture (`camera:<verb>:<who>#n`);
 * and the marks placed on all of it.
 */
export function briefOf(input: { producer: string; shot: string; manifest: unknown; rows: unknown[]; marks: Mark[] }): ShotBrief {
  const m = isObj(input.manifest) ? input.manifest : {};
  const fps = num(m.fps, 30) || 30;
  const frames = num(m.frames, input.rows.length);
  const at = (frame: number) => r3(frame / fps);
  const rows = new Map(input.rows.filter(isObj).map((r) => [num(r.frame, -1), r]));
  const boxOf = (frame: number, region: string | null): Box | null => {
    const regions = region ? rows.get(frame)?.regions : null;
    const box = isObj(regions) ? regions[region!] : null;
    return isBox(box) ? box : null;
  };
  // The nth of each kind and words, in frame order: the id a data-track event has.
  const counted = new Map<string, number>();
  const idOf = (kind: string, subject: string) => {
    const key = `${kind}:${subject}`;
    const n = (counted.get(key) ?? 0) + 1;
    counted.set(key, n);
    return `${key}#${n}`;
  };
  const listed = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : []).sort((a, b) => num(a.frame, 0) - num(b.frame, 0));
  /**
   * Where an action's region was when it was acted on: on the action's frame, or else on the last frame
   * before it that showed it, back to the action before (a click that opens another page takes its target
   * off the screen on the frame it lands), else the first frame after it that does, up to the next action (a
   * helper verb's click, which is measured from when it reaches its control, after the action began).
   */
  const pressedBox = (frame: number, after: number, until: number, region: string | null): Box | null => {
    for (let f = frame; f > after; f--) {
      const box = boxOf(f, region);
      if (box) return box;
    }
    for (let f = frame + 1; f < until; f++) {
      const box = boxOf(f, region);
      if (box) return box;
    }
    return null;
  };
  const ids = actionIds(shotActionsOf(m, input.rows) ?? { keyed: false, actions: [] });
  const actions = listed(m.actions)
    .filter((a) => typeof a.words === "string")
    .map((a, i, all) => {
      const frame = num(a.frame, 0);
      const region = text(a.region);
      const before = i > 0 ? num(all[i - 1]!.frame, -1) : -1;
      const next = i + 1 < all.length ? num(all[i + 1]!.frame, frames) : frames;
      return { event: ids[i]!.own, frame, at: at(frame), do: String(a.do ?? ""), who: String(a.who ?? ""), words: a.words as string, region, box: pressedBox(frame, before, next, region) };
    });
  const beats = listed(m.beats)
    .filter((b) => typeof b.name === "string")
    .map((b) => ({ event: idOf("beat", b.name as string), name: b.name as string, frame: num(b.frame, 0), at: at(num(b.frame, 0)) }));

  // Camera actions filmed into the picture (HomeStudio#98): the data track's `camera` events, by verb and who.
  const camera = listed(m.camera)
    .filter((c) => typeof c.do === "string" && typeof c.words === "string")
    .map((c) => {
      const frame = num(c.frame, 0);
      const who = text(c.who);
      const named = ["wide", "medium", "close"] as const;
      const size = named.find((n) => n === c.size) ?? (typeof c.size === "number" ? c.size : null);
      return { event: idOf("camera", who ? `${c.do}:${who}` : String(c.do)), frame, at: at(frame), do: String(c.do), who, size, words: c.words as string };
    });

  const seen = new Map<string, { from: number; to: number; frames: number }>();
  for (const [frame, row] of [...rows].sort(([a], [b]) => a - b)) {
    if (!isObj(row.regions)) continue;
    for (const [name, box] of Object.entries(row.regions)) {
      if (!isBox(box)) continue;
      const r = seen.get(name);
      if (r) Object.assign(r, { to: frame, frames: r.frames + 1 });
      else seen.set(name, { from: frame, to: frame, frames: 1 });
    }
  }
  const regions = [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([name, r]) => ({ name, ...r }));

  // An action is found by the id its data track gives it, and by its verb and who or its words (a mark pinned on another film of the case).
  const events = new Map<string, { frame: number; words: string }>([
    ...actions.flatMap((a, i) => [ids[i]!.words, ids[i]!.key, a.event].map((id) => [id, { frame: a.frame, words: a.words }] as const)),
    ...beats.map((b) => [b.event, { frame: b.frame, words: b.name }] as const),
  ]);
  const last = Math.max(0, frames - 1);
  const clamp = (f: number) => Math.min(last, Math.max(0, f));
  const marks = input.marks.map((mk) => {
    const base = { id: mk.id, kind: mk.kind, text: mk.text, target: mk.target };
    const p = mk.pin;
    if (p.type === "frame") return { ...base, on: null, from: at(clamp(p.frame)), to: at(clamp(p.frame)) };
    if (p.type === "range") return { ...base, on: null, from: at(clamp(Math.min(p.from, p.to))), to: at(clamp(Math.max(p.from, p.to))) };
    const e = events.get(p.event);
    return e ? { ...base, on: e.words, from: at(clamp(e.frame - p.before)), to: at(clamp(e.frame + p.after)) } : { ...base, on: p.event, from: null, to: null };
  });

  const clip = isObj(m.clip) ? text(m.clip.name) : null;
  return {
    producer: input.producer,
    shot: input.shot,
    recipe: text(m.recipe),
    take: text(m.take),
    clip,
    copy: clipCopyOf(m),
    fps,
    frames,
    seconds: r3(frames / fps),
    width: num(m.width, 0),
    height: num(m.height, 0),
    actions,
    beats,
    camera,
    regions,
    marks,
  };
}
