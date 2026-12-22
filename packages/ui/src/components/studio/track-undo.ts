import { useSyncExternalStore } from "react";

/**
 * Undo for the owner's edits on a recording's tracks (prep-recipes#180). The engine keeps the stacks (`POST …/tracks/edits/undo`);
 * this is the page's mirror of them, so the studio's ⌘Z and its Undo button know a track edit is the last change:
 * the edits made in this page since the composition last changed, and the ones taken back. A change to the composition
 * itself (`clear`) lets them go, and Undo is the composition's again.
 */

export interface TrackUndoState {
  recording: string | null;
  /** What Undo would take back, newest last. */
  done: string[];
  /** What Redo would bring back, newest last. */
  undone: string[];
}

const NONE: TrackUndoState = { recording: null, done: [], undone: [] };

export function trackUndo() {
  let state = NONE;
  const listeners = new Set<() => void>();
  const set = (next: TrackUndoState) => {
    state = next;
    listeners.forEach((l) => l());
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** An edit of `recording` made and kept: Undo takes it back next, and Redo has nothing. A different recording starts over. */
    made(recording: string, label: string) {
      set({ recording, done: [...(state.recording === recording ? state.done : []), label], undone: [] });
    },
    /** The engine took the newest one back (or Redo brought one back). */
    undid() {
      const label = state.done.at(-1);
      if (label !== undefined) set({ ...state, done: state.done.slice(0, -1), undone: [...state.undone, label] });
    },
    redid() {
      const label = state.undone.at(-1);
      if (label !== undefined) set({ ...state, done: [...state.done, label], undone: state.undone.slice(0, -1) });
    },
    clear() {
      if (state !== NONE) set(NONE);
    },
  };
}

/** The page's one: the Track bands report their edits to it, the studio's Undo reads it. */
export const trackUndos = trackUndo();

export const useTrackUndo = (): TrackUndoState => useSyncExternalStore(trackUndos.subscribe, trackUndos.get);
