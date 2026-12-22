import type { Mark } from "@homestudio/contract/api";

/**
 * Which action a mark is pinned to (HomeStudio#90). A web shot's action events are named by their verb
 * and who (`action:click:testid:details#1`, the data track's `action_key`), not their words,
 * so a mark keeps to an action whose words change: a refilm that names a button as the app does, or an
 * app that renames it. Shots filmed before, and marks pinned before, name actions by their words
 * (`action:Click Play#1`); those are still read.
 */

/** A web shot's actions in frame order, and whether its data track names them by verb and who (`action_key`) or, filmed before, by words. */
export interface ShotActions {
  keyed: boolean;
  actions: { do: string; who: string; words: string }[];
}

interface ActionIds {
  /** By its verb and who, the nth of those. */
  key: string;
  /** By its words, the nth of those. */
  words: string;
  /** The one its shot's data track gives it, which a mark on that shot pins to. */
  own: string;
}

/** Each action's event ids, counted the way the data track's events count them. */
export function actionIds(shot: ShotActions): ActionIds[] {
  const counted = (count: Map<string, number>, id: string) => {
    const n = (count.get(id) ?? 0) + 1;
    count.set(id, n);
    return `${id}#${n}`;
  };
  const byKey = new Map<string, number>();
  const byWords = new Map<string, number>();
  return shot.actions.map((a) => {
    const key = counted(byKey, `action:${a.do}:${a.who}`);
    const words = counted(byWords, `action:${a.words}`);
    return { key, words, own: shot.keyed ? key : words };
  });
}

/** A web shot's actions as its manifest and data track say them, or null for a shot with no actions to read. */
export function shotActionsOf(manifest: unknown, rows: unknown[]): ShotActions | null {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(manifest) || !Array.isArray(manifest.actions)) return null;
  const actions = manifest.actions
    .filter((a): a is Record<string, unknown> => isObj(a) && typeof a.words === "string")
    .sort((a, b) => Number(a.frame ?? 0) - Number(b.frame ?? 0))
    .map((a) => ({ do: String(a.do ?? ""), who: String(a.who ?? ""), words: a.words as string }));
  return { keyed: rows.some((r) => isObj(r) && typeof r.action_key === "string"), actions };
}

const onAction = (m: Mark) => m.pin.type === "event" && m.pin.event.startsWith("action:");

/**
 * The marks with each pin on an action named as this shot's data track names it. A pin this shot has by
 * its verb and who or by its words is that action; one it has by neither (words the app no longer
 * says) is looked up in the case's other films, read only then, and lands on this shot's action of the
 * same verb and who. A pin found nowhere stays as it is, and the shot shows it lost. The shots are
 * read only when a mark is pinned to an action.
 */
export async function pinnedHere(marks: Mark[], shot: () => Promise<ShotActions | null>, films: () => Promise<(ShotActions | null)[]>): Promise<Mark[]> {
  if (!marks.some(onAction)) return marks;
  const here = await shot();
  if (!here) return marks;
  const ids = actionIds(here);
  const own = new Set(ids.map((i) => i.own));
  const mine = new Map<string, string>();
  for (const i of ids) for (const id of [i.own, i.key, i.words]) if (!mine.has(id)) mine.set(id, i.own);
  let elsewhere: Map<string, string> | null = null;
  const out: Mark[] = [];
  for (const m of marks) {
    const pin = m.pin;
    if (pin.type !== "event" || !onAction(m) || own.has(pin.event)) {
      out.push(m);
      continue;
    }
    let to = mine.get(pin.event);
    if (!to) {
      if (!elsewhere) {
        elsewhere = new Map();
        for (const film of await films()) for (const i of film ? actionIds(film) : []) for (const id of [i.key, i.words]) if (!elsewhere.has(id)) elsewhere.set(id, i.key);
      }
      const key = elsewhere.get(pin.event);
      to = key ? mine.get(key) : undefined;
    }
    out.push(to ? { ...m, pin: { ...pin, event: to } } : m);
  }
  return out;
}
