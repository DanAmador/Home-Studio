import type { CompositionShot } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";

/**
 * What the Scenes row says about a scene's footage, as one signal: a level for the dot (worst first:
 * bad, then warn, then busy, then ok) and every line of the tooltip in plain words. The issues come
 * first, worst first; the facts (made from a recipe, framed apart) follow. Pure.
 */
export type SceneLevel = "ok" | "busy" | "warn" | "bad";

export interface SceneStatus {
  level: SceneLevel;
  lines: string[];
}

export interface SceneStatusInput {
  /** Its footage isn't there. */
  missing?: boolean;
  /** Its footage is filming now, and how far along in percent when known. */
  filming?: { percent?: number | null } | null;
  /** The shot's marks have changed since they were copied in as text and effects. */
  marksChanged?: boolean;
  /** Seconds it holds its last frame past its footage. */
  hold?: number;
  /** Why its footage is outdated, in words; "" when the footage says so without a reason. */
  outdated?: string | null;
  /** The recipe it was made from. */
  recipe?: string | null;
  /** The label of the format it is framed apart in. */
  framedIn?: string | null;
}

export interface MissingFootage {
  missing: number;
  of: number;
  filmable: number;
  producers: string[];
}

const secs = (n: number) => `${Math.round(n * 10) / 10} s`;

export function sceneStatus(i: SceneStatusInput): SceneStatus {
  const filming = i.filming != null;
  const bad: string[] = [];
  const warn: string[] = [];
  const busy: string[] = [];
  // A footage being filmed isn't missing for long: say that it's filming instead.
  if (i.missing && !filming) bad.push("Footage is missing: record it again");
  if (i.hold !== undefined && i.hold > 1) bad.push(`Footage runs out ${secs(i.hold)} before the next scene's word and its last frame holds: film it longer, or move a scene`);
  if (i.marksChanged) warn.push("Marks changed since they were copied in as text and effects");
  if (i.hold !== undefined && i.hold > 0 && i.hold <= 1) warn.push(`Footage runs out ${secs(i.hold)} before the next scene's word and its last frame holds`);
  if (i.outdated !== undefined && i.outdated !== null) warn.push(i.outdated ? `Footage is outdated: ${i.outdated}` : "Footage is outdated");
  if (i.filming) busy.push(typeof i.filming.percent === "number" ? `Filming ${Math.round(i.filming.percent)}%` : "Filming");
  const facts: string[] = [];
  if (i.recipe) facts.push(`Made from recipe ${i.recipe}`);
  if (i.framedIn) facts.push(`Framed apart in ${i.framedIn}`);
  const level: SceneLevel = bad.length ? "bad" : warn.length ? "warn" : busy.length ? "busy" : "ok";
  return { level, lines: [...bad, ...warn, ...busy, ...facts] };
}

/**
 * How many scenes have no clip on disk (`present: false`), out of `of` scenes (the footage list's own length when
 * unsaid), how many of the missing ones have a case to film them again from, and which producers they belong to;
 * null when every clip is present. Pure.
 */
export function missingFootage(
  footage: readonly { shot: string; producer: string; present: boolean; case: unknown | null }[],
  of = footage.length,
): MissingFootage | null {
  const gone = footage.filter((f) => !f.present);
  if (gone.length === 0) return null;
  return {
    missing: gone.length,
    of: Math.max(of, gone.length),
    filmable: gone.filter((f) => f.case != null).length,
    producers: [...new Set(gone.map((f) => f.producer).filter(Boolean))],
  };
}

/** The leaf scene playing at `time` (seconds of the composition), the last one at its very end; null outside. Pure. */
export function sceneAtTime(scenes: readonly CompositionShot[], time: number): CompositionShot | null {
  const leaves = placedLeaves(scenes);
  const eps = 1e-6;
  const hit = leaves.find((s) => time >= s.start - eps && time < s.start + s.seconds - eps);
  if (hit) return hit;
  const last = leaves[leaves.length - 1];
  return last && Math.abs(time - (last.start + last.seconds)) < eps ? last : null;
}

/** Every leaf scene of `detail` whose footage is missing on disk (`present: false`). Pure. */
export function missingScenes(detail: {
  source?: string | null;
  shotsInOrder: readonly CompositionShot[];
  footage: readonly { shot: string; present: boolean }[];
}): CompositionShot[] {
  const leaves = placedLeaves(detail.shotsInOrder);
  const gone = new Set(detail.footage.filter((f) => !f.present).map((f) => f.shot));
  if (gone.size === 0) return [];
  return leaves.filter((s) => gone.has(detail.source ? s.shot : s.slot));
}

/** The leaf scene at `time` when its footage is missing on disk; null when present or outside any scene. Pure. */
export function missingSceneAt(
  detail: {
    source?: string | null;
    shotsInOrder: readonly CompositionShot[];
    footage: readonly { shot: string; present: boolean }[];
  },
  time: number,
): CompositionShot | null {
  const s = sceneAtTime(detail.shotsInOrder, time);
  if (!s) return null;
  const key = detail.source ? s.shot : s.slot;
  const f = detail.footage.find((x) => x.shot === key);
  return f && !f.present ? s : null;
}
