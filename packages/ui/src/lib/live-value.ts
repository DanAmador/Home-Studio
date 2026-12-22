import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * A value that changes often (a playhead, many times a second) kept outside React's state: what reads
 * it as it's needed (a handler, a key) asks `get()`, and only what shows it subscribes, so a change
 * renders those few components and not the page holding it.
 */
export interface LiveValue<T> {
  get: () => T;
  subscribe: (listener: () => void) => () => void;
}

export interface SettableValue<T> extends LiveValue<T> {
  set: (value: T) => void;
}

export function liveValue<T>(initial: T): SettableValue<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of listeners) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * What `select` makes of the value, the component rendered again only when that changes. `select` must
 * answer a number, a string or something it doesn't make anew (an object found in a list), as
 * useSyncExternalStore compares answers by identity.
 */
export function useLiveSelect<T, S>(value: LiveValue<T>, select: (v: T) => S): S {
  return useSyncExternalStore(value.subscribe, () => select(value.get()));
}

/**
 * The value as it was when it last came to rest (`quiet` ms without a change), the component rendered
 * again only then: a playing playhead renders it never, a click or a seek once. It's taken at once too on
 * any press or key anywhere (before what it presses acts on it, so a button reading it gets it as it is),
 * and whenever `changes` makes something else of it (a cue now under the playhead), which must answer a
 * number, a string or a boolean.
 */
export function useLiveAtRest<T>(value: LiveValue<T>, changes?: (v: T) => unknown, quiet = 150): T {
  const [now, setNow] = useState(value.get);
  const changesOf = useRef(changes);
  useLayoutEffect(() => {
    changesOf.current = changes;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let was = changesOf.current?.(value.get());
    const take = () => {
      clearTimeout(timer);
      const v = value.get();
      was = changesOf.current?.(v);
      setNow(() => v);
    };
    const moved = () => {
      if (changesOf.current && !Object.is(changesOf.current(value.get()), was)) return take();
      clearTimeout(timer);
      timer = setTimeout(take, quiet);
    };
    take();
    const off = value.subscribe(moved);
    document.addEventListener("pointerdown", take, true);
    document.addEventListener("keydown", take, true);
    return () => {
      clearTimeout(timer);
      off();
      document.removeEventListener("pointerdown", take, true);
      document.removeEventListener("keydown", take, true);
    };
  }, [value, quiet]);
  return now;
}
