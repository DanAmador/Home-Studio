import { useSyncExternalStore } from "react";

/**
 * How the editor is laid out: what is folded, shown or soloed, the density, the panel. Kept outside
 * React so picking another shot (which remounts the stage) doesn't undo it.
 */

export type Density = "simple" | "detailed";

export interface View {
  /** Simple: the marks, each lane's header and its keys. Detailed: and what the shot did under them, with the parameters' names. */
  density: Density;
  /** The groups the toolbar shows or hides. */
  show: { keys: boolean; results: boolean; marks: boolean; ghosts: boolean };
  /** An open lane shows its keys and results; a folded one only its header, with its keys on one line. Missing means open. */
  laneOpen: Record<string, boolean>;
  /** A lane's data: shut is its one-line strip, open is a row per column. Missing means shut. */
  dataOpen: Record<string, boolean>;
  /** Only this lane is shown (and the marks). */
  solo: string | null;
  /** The lane the properties panel is about, and the one `[`, `]` and S act on. */
  lane: string;
  /** The properties panel. */
  panel: boolean;
  /** Sections of a lane's properties, by `lane:Title`. Missing means the lane's own default. */
  sections: Record<string, boolean>;
  /** The shortcut sheet. */
  help: boolean;
  /** "Edit" was pressed: the editing tools show though no value has changed yet. Changing a value shows them anyway. */
  editing: boolean;
  /** The data tracks under the lanes, in the simple view. They're folded away until asked for. */
  data: boolean;
}

let view: View = {
  density: "detailed",
  show: { keys: true, results: true, marks: true, ghosts: true },
  laneOpen: {},
  dataOpen: {},
  solo: null,
  lane: "",
  panel: true,
  sections: {},
  help: false,
  editing: false,
  data: false,
};
const listeners = new Set<() => void>();

export function setView(patch: Partial<View> | ((v: View) => Partial<View>)): void {
  view = { ...view, ...(typeof patch === "function" ? patch(view) : patch) };
  listeners.forEach((l) => l());
}

export const getView = (): View => view;

export function useView(): View {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => view,
  );
}

/** A new recipe starts on its first lane, with nothing folded or soloed; the density and toggles carry over. */
export const resetViewForRecipe = (firstLane: string): void => setView({ solo: null, lane: firstLane, laneOpen: {}, dataOpen: {}, sections: {}, editing: false });

export const isLaneOpen = (v: View, lane: string): boolean => v.laneOpen[lane] ?? true;
export const isDataOpen = (v: View, lane: string): boolean => v.dataOpen[lane] ?? false;

const every = (lanes: string[], open: boolean) => Object.fromEntries(lanes.map((l) => [l, open]));
export const collapseAll = (lanes: string[]): void => setView({ laneOpen: every(lanes, false), dataOpen: every(lanes, false) });
export const expandAll = (lanes: string[]): void => setView({ laneOpen: every(lanes, true), dataOpen: every(lanes, true) });
export const setLaneOpen = (lane: string, open: boolean): void =>
  setView((v) => ({ laneOpen: { ...v.laneOpen, [lane]: open }, ...(open ? {} : { dataOpen: { ...v.dataOpen, [lane]: false } }) }));
export const setDataOpen = (lane: string, open: boolean): void => setView((v) => ({ dataOpen: { ...v.dataOpen, [lane]: open } }));
export const toggleShow = (group: keyof View["show"]): void => setView((v) => ({ show: { ...v.show, [group]: !v.show[group] } }));

/** What the page draws once the density and the toggles have each had their say. */
export function shown(v: View): { keys: boolean; results: boolean; marks: boolean; ghosts: boolean; names: boolean } {
  const detailed = v.density === "detailed";
  return { keys: v.show.keys, results: detailed && v.show.results, marks: v.show.marks, ghosts: v.show.ghosts, names: detailed };
}
