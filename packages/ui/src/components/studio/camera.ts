import type { CameraAction } from "@homestudio/contract";

/**
 * A composition's Camera lane (HomeStudio#98): every scene's camera track applied after, end to end,
 * as one list the timeline edits like a schedule, and back to each scene's own. Each scene keeps its
 * track as `data-camera` zoom cues; an action dragged past a cut lands in the next scene. Pure.
 */

/** An action on the lane: `t` in seconds of the composition, and a `who` always there (empty for wide), as a schedule's actions have. */
export type LaneAction = CameraAction & { who: string };

/** What the lane reads of a scene. */
export interface CameraScene {
  slot: string;
  start: number;
  seconds: number;
  camera: CameraAction[];
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Every scene's camera track end to end, in seconds of the composition. */
export function trackOfScenes(scenes: readonly CameraScene[]): LaneAction[] {
  return scenes.flatMap((s) => s.camera.map((a) => ({ ...a, t: r3(s.start + a.t), who: a.who ?? "" }))).sort((a, b) => a.t - b.t);
}

/** The scene a second of the composition is in: the last that starts at or before it, else the first. */
export function sceneAt<S extends CameraScene>(scenes: readonly S[], t: number): S | undefined {
  return [...scenes].sort((a, b) => a.start - b.start).reverse().find((s) => t >= s.start - 1e-6) ?? scenes[0];
}

/** A lane action as its scene keeps it: `t` in seconds of the scene, inside it, and no empty who. */
function ownOf(a: LaneAction, scene: CameraScene): CameraAction {
  const { who, ...rest } = a;
  return { ...rest, t: r3(Math.min(scene.seconds, Math.max(0, a.t - scene.start))), ...(who ? { who } : {}) };
}

/** The same actions, whatever order their keys are in. */
const same = (a: readonly CameraAction[], b: readonly CameraAction[]) => {
  const key = (xs: readonly CameraAction[]) => JSON.stringify(xs.map((x) => Object.fromEntries(Object.entries(x).sort(([p], [q]) => p.localeCompare(q)))));
  return key(a) === key(b);
};

/** The lane's track as each scene's own, for the scenes it changes: each action in the scene it's in. */
export function scenesOfTrack(scenes: readonly CameraScene[], track: readonly LaneAction[]): { slot: string; actions: CameraAction[] }[] {
  const by = new Map<string, CameraAction[]>(scenes.map((s) => [s.slot, []]));
  for (const a of [...track].sort((x, y) => x.t - y.t)) {
    const scene = sceneAt(scenes, a.t);
    if (scene) by.get(scene.slot)!.push(ownOf(a, scene));
  }
  return scenes.flatMap((s) => {
    const actions = by.get(s.slot)!;
    return same(actions, s.camera) ? [] : [{ slot: s.slot, actions }];
  });
}

/** The owner's names for a scene's regions (P1 and on, a library recording's people), by region id: what its footage's `regionLabels` say, where one is named. */
export function regionNames(scenes: readonly { slot: string; elements: readonly { regionLabels?: readonly { id: string; name: string | null }[] }[] }[] | undefined, slot: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const scene of scenes ?? []) {
    if (scene.slot !== slot) continue;
    for (const element of scene.elements) for (const l of element.regionLabels ?? []) if (l.name && !(l.id in out)) out[l.id] = l.name;
  }
  return out;
}

/** A region as the Who picker says it: `P1 · Ben` where it has a name, else its id. */
export const regionWords = (id: string, names: Readonly<Record<string, string>>): string => (names[id] ? `${id} · ${names[id]}` : id);
