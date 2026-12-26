import { createContext, useContext } from "react";
import type { Cue, CueElement, ScriptMoment, TimeRange } from "@homestudio/contract/api";
import type { ScriptScope } from "../script-lines";
import type { Pick } from "../selection";

/**
 * What the composition studio's side panels read beyond `useStudio()`: the page's own state (what is
 * picked, the Script's moments, the language shown) and the few things a panel does to it. The page
 * provides it once; each panel reads it with `usePanelState()`, so the page passes no panel content.
 * Absent where no composition is open (the take studio): a panel's `visible` says whether it shows.
 */
export interface PanelState {
  moments: ScriptMoment[] | undefined;
  scriptFailed: boolean;
  /** Comment mode is on: comments show as ✎ lines in the Script. */
  comments: boolean;
  scriptScope: ScriptScope | null;
  pick: Pick;
  setMarked: (r: TimeRange | null) => void;
  cutSpan: (span: TimeRange) => void;
  reorder: (slot: string, to: number) => void;
  askAbout: (m: ScriptMoment) => void;
  pickComment: (id: string) => void;
  /** Puts a native cue of `kind` on the cut; the composition holds a source (a cut of one recording) → no cues of its own. */
  addNative: (kind: Cue["kind"], at?: number, slot?: string) => void;
  copyCue: (slot: string, e: CueElement, start: number) => void;
  /** Frames the camera at the playhead; absent where the composition has no camera of its own (a comedian's show, an imported video). */
  frameCamera?: () => void;
  /** The composition's footage is a source's: no cues of its own, no other languages. */
  fromSource: boolean;
  language: string;
  setLanguage: (id: string | null) => void;
  /** The composition was edited out of band: read it again. */
  reload: () => void;
  /** Films missing scenes again from their cases. */
  refilm: () => void;
  /** The scene picked, for what applies to a scene. */
  picked: { slot: string; authored: boolean } | null;
  /** A comedian's show (`Studio.simpleShow`): the rail has only what a show uses. */
  simpleShow?: boolean;
  /** The composition has a second language already. */
  translated?: boolean;
}

const PanelStateContext = createContext<PanelState | null>(null);

export const PanelStateProvider = PanelStateContext.Provider;

/** The panel state, or null outside the composition studio. */
export function useOptionalPanelState(): PanelState | null {
  return useContext(PanelStateContext);
}

export function usePanelState(): PanelState {
  const state = useContext(PanelStateContext);
  if (!state) throw new Error("usePanelState is read inside the composition studio only");
  return state;
}
