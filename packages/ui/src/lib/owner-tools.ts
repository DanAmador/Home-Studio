import { useSyncExternalStore } from "react";
import { useConfiguration } from "./configuration";

/**
 * The 'owner tools' switch (759): off by default, kept in this browser. In the comedian configuration the top bar and
 * Settings show only what a comedian uses until it is on.
 */
export const OWNER_TOOLS_KEY = "homestudio.ownerTools";

const listeners = new Set<() => void>();
/** The choice for this visit when the browser keeps nothing (private mode). */
let unsaved: boolean | null = null;

function read(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(OWNER_TOOLS_KEY) === "on";
  } catch {
    return false;
  }
}

export function setOwnerTools(on: boolean): void {
  try {
    localStorage.setItem(OWNER_TOOLS_KEY, on ? "on" : "off");
    unsaved = null;
  } catch {
    unsaved = on;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * `comedian`: the switch is offered. `simple`: the owner's and developer's parts are hidden, which is also so while the
 * engine hasn't said which configuration it runs, so nothing shows that is then taken back.
 */
export function useOwnerTools(): { comedian: boolean; on: boolean; simple: boolean } {
  const { id } = useConfiguration();
  const on = useSyncExternalStore(subscribe, read, read);
  const comedian = id === "comedian";
  return { comedian, on, simple: !on && (comedian || id === "") };
}
