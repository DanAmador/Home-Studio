import { createContext, useContext, type ReactNode } from "react";
import type { LiveValue } from "@/lib/live-value";
import type { AudioClip, CompositionDetail, CompositionShot, CueElement } from "@homestudio/contract/api";
import type { HandEdit } from "@homestudio/contract/hand-edits";
import type { Run } from "../composition-helpers";
import type { PlayerElement } from "../project-panels";
import type { VoiceWord } from "../words";
import type { CutsLane } from "../cuts-lane";
import type { Pick } from "../selection";
import type { MenuItem } from "../studio-toolbar";
import type { TrackClip } from "../tracks";
import type { SceneLevel } from "../scene-level";
import type { Level } from "../inside";
import type { useBringIn } from "../recordings-tab";

/** The first frame of a clip (`head`) or its last. */
export interface ClipEnd {
  slot: string;
  end: "head" | "tail";
}

/**
 * What the studio page owns and individual lanes read: selections, menus,
 * shared lane instances (cuts, comments), playback elements, and callbacks.
 */
export interface LaneHost {
  pick: Pick;
  setPick: (p: Pick) => void;
  scenePicks: ReadonlySet<string>;
  cuePicks: ReadonlySet<string>;
  soundPicks: ReadonlySet<string>;
  /** A ⇧ or ⌘ click: it joins what's picked, whatever its kind, or leaves it. */
  pickMore: (p: Pick) => void;
  cutsLane: CutsLane;
  commentLane: ReactNode;
  words: VoiceWord[];
  player: PlayerElement | null;
  picked: CompositionShot | undefined;
  path: string[];
  setPath: (path: string[]) => void;
  sceneMenu: (c: TrackClip, frame: number) => MenuItem[];
  cueMenu: (key: string) => MenuItem[] | null;
  soundMenu: (c: AudioClip) => MenuItem[];
  clips?: TrackClip[];
  /** The clips of the rows above the main one. */
  upper?: TrackClip[];
  level?: SceneLevel;
  levels?: Level[];
  enterScene?: (slot: string) => void;
  bringIn?: ReturnType<typeof useBringIn>;
  /** The edit that drops this clip, and the picked ones with it, at place `to` of its row; null when that moves nothing. */
  moveEdit?: (slot: string, to: number) => HandEdit | null;
  copyCue?: (slot: string, e: CueElement, start: number) => void;
  regionsOf?: (slot: string) => string[];
  pickCue?: (key: string, from: number, more: boolean) => void;
  /** The edit that starts this clip where frame `from` of it is now; null when the clip is gone. */
  headTrim?: (c: TrackClip, from: number) => HandEdit | null;
  /**
   * Draws the timeline as this edit would leave it, nothing sent, and shows the picture at the end of the clip it is about.
   * No edit, and it's drawn as it is; no end, and the picture goes back to the playhead. False: the edit is refused, and
   * what was drawn stays.
   */
  tryTrim?: (edit: HandEdit | null, at: ClipEnd | null) => boolean;
  /** The composition as this edit would leave it, nothing sent; null when it's refused. */
  drawEdit?: (edit: HandEdit) => CompositionDetail | null;
  /** Draws the timeline as `drawEdit` answered, the picture left alone; null draws it as it is. */
  showTrial?: (detail: CompositionDetail | null) => void;
  /** Shows another frame with the playhead left where it is; null goes back to it. */
  peek?: (frame: number | null) => void;
  say?: (msg: string) => void;
  playhead?: LiveValue<number>;
  run?: Run;
}

const LaneHostContext = createContext<LaneHost | null>(null);

export function LaneHostProvider({ value, children }: { value: LaneHost; children: ReactNode }) {
  return <LaneHostContext.Provider value={value}>{children}</LaneHostContext.Provider>;
}

export function useLaneHost(): LaneHost {
  const host = useContext(LaneHostContext);
  if (!host) {
    throw new Error("useLaneHost must be used within a LaneHostProvider");
  }
  return host;
}

export function useOptionalLaneHost(): LaneHost | null {
  return useContext(LaneHostContext);
}
