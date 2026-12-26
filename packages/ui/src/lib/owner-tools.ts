import { useSyncExternalStore } from "react";
import { useConfiguration } from "./configuration";

/**
 * The 'owner tools' switch (759): off by default, kept in this browser. In a configuration that says `ownerTools: false`
 * (the editor, the comedian; 854) the page shows only what its user needs until it is on.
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

const EDIT = ["edit", "edits"] as const;
const COMPOSITION = ["composition", "compositions"] as const;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * `offered`: the configuration hides the owner's parts, so the switch is there. `simple`: they are hidden, which is also so
 * while the engine hasn't said which configuration it runs, so nothing shows that is then taken back. `work`: what a video
 * being made is called, one and many.
 */
export function useOwnerTools(): { offered: boolean; on: boolean; simple: boolean; work: readonly [one: string, many: string] } {
  const { id, ownerTools, work } = useConfiguration();
  const on = useSyncExternalStore(subscribe, read, read);
  const offered = ownerTools === false;
  const simple = !on && (offered || id === "");
  return { offered, on, simple, work: simple ? (work ?? EDIT) : COMPOSITION };
}
