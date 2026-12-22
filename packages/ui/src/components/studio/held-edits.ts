import { useCallback, useSyncExternalStore } from "react";
import type { Values } from "../recipe-editor/model";

/**
 * Edits to footage inside an authored scene (or any scene of a brought-in project), held until it's filmed again (spec Goal 16): kept in this
 * browser by scene and case, so a reload keeps them. A scene's own footage keeps its edits in the
 * composition instead, as its variables. Storage that can't be read or written (a private window)
 * leaves them in memory for the page's life.
 */

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
const PREFIX = "homestudio.held-edits:";

export interface HeldEdits {
  get(key: string): Values | undefined;
  set(key: string, values: Values | undefined): void;
  subscribe(listener: () => void): () => void;
}

export function heldEdits(storage: Storage | null): HeldEdits {
  // What was read or set, by key, so a read answers the same object until it changes.
  const cache = new Map<string, Values | undefined>();
  const listeners = new Set<() => void>();
  const read = (key: string): Values | undefined => {
    try {
      const text = storage?.getItem(PREFIX + key) ?? null;
      if (text === null) return undefined;
      const parsed = JSON.parse(text) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Values) : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    get(key) {
      if (!cache.has(key)) cache.set(key, read(key));
      return cache.get(key);
    },
    set(key, values) {
      cache.set(key, values);
      try {
        if (values === undefined) storage?.removeItem(PREFIX + key);
        else storage?.setItem(PREFIX + key, JSON.stringify(values));
      } catch {
        /* kept in memory for the page's life */
      }
      listeners.forEach((l) => l());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const local = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const page = heldEdits(typeof window === "undefined" ? null : local());

/** One footage's held edits, by its key, and the setter (undefined puts them back). */
export function useHeldEdits(key: string | null): [Values | undefined, (v: Values | undefined) => void] {
  const value = useSyncExternalStore(page.subscribe, () => (key ? page.get(key) : undefined));
  const set = useCallback(
    (v: Values | undefined) => {
      if (key) page.set(key, v);
    },
    [key],
  );
  return [value, set];
}
