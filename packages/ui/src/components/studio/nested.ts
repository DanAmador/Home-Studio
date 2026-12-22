import type { CompositionDetail } from "@homestudio/contract/api";
import { isHolding, sceneOf } from "@homestudio/contract/scenes";

/**
 * Going inside a scene that plays another composition (HomeStudio#115): the path of scenes gone into
 * (`in=`) walks down through each scene that plays a composition, and the last composition reached is
 * the one edited (its edits, Undo, inspector, rows, comments and Claude), while the open one keeps
 * playing in the player. What's left of the path goes inside the edited one's scenes as before.
 */
export interface Nest {
  /** The compositions on the way down, the open one first: each with the scene of the one before that plays it. */
  chain: { name: string; slot: string | null }[];
  /** The composition edited: the last of the chain. */
  target: string;
  /** The path's steps the chain took (scenes that play compositions), and the rest, inside the target. */
  prefix: string[];
  rest: string[];
  /** Where the target starts on the open composition's axis and how long it plays there, in seconds. */
  offset: number;
  seconds: number;
  /** A composition on the way down isn't read yet: the chain may go further once it is. */
  pending: boolean;
}

export function nestOf(open: string, path: readonly string[], detailOf: (name: string) => CompositionDetail | undefined): Nest {
  const chain: Nest["chain"] = [{ name: open, slot: null }];
  let offset = 0;
  let seconds = detailOf(open)?.seconds ?? 0;
  // The path's steps up to the last scene that plays a composition: holding scenes on the way (a scene
  // inside a group may play one) are steps of the same composition and go with them, but a path that
  // only goes into holders stays inside the composition it is in.
  let taken = 0;
  let pending = false;
  for (let i = 0; i < path.length; i++) {
    const d = detailOf(chain[chain.length - 1]!.name);
    if (!d) {
      pending = true;
      break;
    }
    const s = sceneOf(d.shotsInOrder, path[i]!);
    if (!s) break;
    if (!s.composition) {
      if (isHolding(s)) continue;
      break;
    }
    // Held within what the level above plays there (a scene at depth has its start from the composition's).
    const end = offset + seconds;
    offset += s.start;
    seconds = Math.max(0, Math.min(s.seconds, end - offset));
    chain.push({ name: s.composition, slot: s.slot });
    taken = i + 1;
  }
  return { chain, target: chain[chain.length - 1]!.name, prefix: path.slice(0, taken), rest: path.slice(taken), offset, seconds, pending };
}

/** What `studio_state` is told of where the edited composition is: the open one, then each scene down to it; none while it is the open one. */
export const studioPath = (nest: Nest): string[] | undefined => (nest.chain.length > 1 ? [nest.chain[0]!.name, ...nest.prefix] : undefined);
