import type { GroupAction } from "./toolbar";
import { type KeyGroup, keysOf } from "./keys";
import type { KeyBinding } from "./use-studio-keys";

/** What the ⌘K palette lists, in this order. */
export const GROUPS: KeyGroup[] = ["Project", "Playhead", "Edit", "Range", "Scenes", "Cues", "Words", "Audio", "View"];

/** The job each group of keys does, as the palette and the ? sheet head it. */
export const GROUP_NAMES: Record<KeyGroup, string> = {
  Project: "Project and undo",
  Playhead: "Play and move",
  Edit: "Edit clips",
  Range: "Mark a range",
  Scenes: "Scenes",
  Cues: "Add text and effects",
  Words: "Fix words",
  Audio: "Sound",
  View: "Look and comment",
};

/** One thing the palette can run: a key of the page's keymap, or an action that has no key. */
export interface PaletteEntry {
  id: string;
  group: KeyGroup;
  label: string;
  /** How its key is written for people ("⌘Z", "I"); none for an action with no key. */
  keys?: string;
  /** Whether it applies right now; an entry that doesn't isn't listed. */
  can?: () => boolean;
  run: () => void;
}

/**
 * The keymap's labelled bindings as palette entries. A binding with `variants` (I / O, step back or on)
 * is one entry for each; the rest run with a bare key press, as their `run` ignores the event.
 */
export function entriesOf(bindings: KeyBinding[]): PaletteEntry[] {
  return bindings.flatMap((b) => {
    if (!b.label) return [];
    const base = { group: b.group ?? "View", can: b.can };
    if (b.variants) return b.variants.map((v, i) => ({ ...base, id: `${b.id}:${i}`, label: v.label, keys: v.keys, can: v.can ?? b.can, run: () => b.run(new KeyboardEvent("keydown", v.event)) }));
    return [{ ...base, id: b.id, label: b.label, keys: b.keys, run: () => b.run(new KeyboardEvent("keydown")) }];
  });
}

/** Group and Ungroup as the palette's, under Scenes: what's picked says which apply (`groupActions`). */
export function groupEntries(actions: readonly GroupAction[], run: (action: GroupAction) => void): PaletteEntry[] {
  return actions.map((a) => ({ id: a.kind, group: "Scenes", label: a.label, keys: keysOf(a.kind), run: () => run(a) }));
}

/** The entries that apply now, grouped in the palette's order; a group with none is left out. */
export function available(entries: PaletteEntry[]): { group: KeyGroup; entries: PaletteEntry[] }[] {
  const now = entries.filter((e) => e.can?.() !== false);
  return GROUPS.map((group) => ({ group, entries: now.filter((e) => e.group === group) })).filter((g) => g.entries.length > 0);
}

const MODIFIERS = new Set(["⌘", "⇧", "⌥", "⌃"]);
/** What a Mac's signs are called on other computers' keyboards. */
const ELSEWHERE: Record<string, string> = { "⌘": "Ctrl", "⌃": "Ctrl", "⇧": "Shift", "⌥": "Alt", "⌫": "Delete" };

/**
 * A key written for people as the caps to draw: alternatives ("I / O", "← →", ", .") are separate runs,
 * each of its modifiers and its key one cap ("⌘Z" is ⌘ then Z). Off a Mac, ⌘ reads Ctrl, and so on.
 */
export function keycaps(keys: string, mac = true): string[][] {
  return keys
    .split(/ \/ | /)
    .filter(Boolean)
    .map((alt) => {
      const caps: string[] = [];
      let rest = alt;
      while (rest.length > 1 && MODIFIERS.has(rest[0]!)) {
        caps.push(rest[0]!);
        rest = rest.slice(1);
      }
      caps.push(rest);
      return mac ? caps : caps.map((c) => ELSEWHERE[c] ?? c);
    });
}

/** Whether this is a Mac, for how ⌘ is written. */
export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
