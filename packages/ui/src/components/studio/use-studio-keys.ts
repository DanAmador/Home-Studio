import { useEffect, useRef } from "react";
import { isTyping } from "../recipe-editor/controls";

/**
 * One of the studio's keys: whether it takes a key press as things are now, and what it does then. The
 * first binding that takes a press has it; the rest never see it. `keys` and `label` name it for people,
 * in the shortcut sheet and the ⌘K palette.
 */
export type KeyGroup = "Project" | "Playhead" | "Range" | "Scenes" | "Cues" | "Words" | "Audio" | "View";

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

/** Neither ⌘, Ctrl nor ⌥ held: a key on its own, or with ⇧. */
export const plain = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;
/** ⌘ on a Mac, Ctrl elsewhere. */
export const command = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;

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
