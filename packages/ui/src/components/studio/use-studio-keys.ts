import { useEffect, useRef } from "react";
import { isTyping } from "../recipe-editor/controls";
import { type Held, KEYS, type KeyGroup, type PageKeyId, pressed, type StudioKey } from "./keys";

/**
 * One of the studio's keys (keys.ts) bound: whether it takes a key press as things are now, and what it does then.
 * `keys` and `label` name it for people in the ⌘K palette.
 */
export interface KeyBinding {
  id: string;
  /** How it's written for people: "⌘Z", "I", "⇧I". */
  keys?: string;
  /** What it does, said the way the toolbar says it: "Undo", "Mark the range's in". */
  label?: string;
  /** What it acts on, which groups it in the palette (View when not said). */
  group?: KeyGroup;
  /** Whether it applies as things are now (a range marked, words picked); the palette lists it only then. Not said: always. */
  can?: () => boolean;
  /** A binding for several keys that the palette lists one by one: each says its own keys, label and the press that `run` reads. */
  variants?: { keys: string; label: string; event: KeyboardEventInit; can?: () => boolean }[];
  takes: (e: KeyboardEvent) => boolean;
  run: (e: KeyboardEvent) => void;
  /** Leaves the browser's own handling of the key alone (Escape, F). */
  keepDefault?: boolean;
}

/** What one of the page's keys does. */
export interface KeyAct {
  run: (e: KeyboardEvent) => void;
  /** Whether it would do anything as things are now: the palette lists it only then. Its key is taken all the same, and `run` says why not. */
  can?: () => boolean;
  /** Whether it takes the press at all; one it leaves alone is the browser's, or the focused thing's. */
  takes?: (e: KeyboardEvent) => boolean;
  /** What it does, when that depends on what's there. */
  label?: string;
  /** Whether each of its variants applies, in their order. */
  each?: (undefined | (() => boolean))[];
}

/** The page's keys with what each does, given what is held. A key that acts on something held is taken only then. */
export function bindKeys(held: Held, acts: Record<PageKeyId, KeyAct>): KeyBinding[] {
  return KEYS.flatMap((key: StudioKey) => {
    const act = acts[key.id as PageKeyId] as KeyAct | undefined;
    if (key.by || !act) return [];
    const now = key.when?.(held) ?? true;
    return {
      id: key.id,
      keys: key.keys,
      label: key.noPalette ? undefined : (act.label ?? key.words),
      group: key.group,
      can: () => now && act.can?.() !== false,
      variants: key.variants?.map((v, i) => ({ keys: v.keys, label: v.words, event: v.event, can: () => now && act.can?.() !== false && act.each?.[i]?.() !== false })),
      takes: (e: KeyboardEvent) => now && pressed(key.id as PageKeyId, e) && act.takes?.(e) !== false,
      run: act.run,
      keepDefault: key.keepDefault,
    };
  });
}

/**
 * The page's keys, bound once: the table is read as it is at each press, so a playhead moving or a pick
 * changing doesn't bind them again. Nothing is taken while someone types in a field, or while `enabled`
 * is false (the composition not read yet).
 */
export function useStudioKeys(bindings: KeyBinding[], enabled: boolean) {
  const table = useRef(bindings);
  table.current = bindings;
  const on = useRef(enabled);
  on.current = enabled;
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (!on.current || isTyping(e)) return;
      const binding = table.current.find((b) => b.takes(e));
      if (!binding) return;
      if (!binding.keepDefault) e.preventDefault();
      binding.run(e);
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
}
