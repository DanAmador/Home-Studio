import { createContext, useContext, type ReactNode } from "react";
import type { CompositionDetail, ProjectKind, ProjectSummary } from "@homestudio/contract/api";
import { useLiveSelect } from "@/lib/live-value";
import type { Run } from "./composition-helpers";
import type { EditByHand } from "./use-hand-edits";
import type { Playhead } from "./use-playhead";
import type { PutIn } from "./use-put-in";

/**
 * What nearly every part of the composition studio reads: the composition edited, how to change it, and
 * the playhead. The page provides it; a panel or a lane reads it with `useStudio()` instead of having it
 * handed down through every component between. The playhead in it is a live value, the same one always:
 * the page keeps the context's value as it is while the playhead moves, so only what shows the playhead
 * (`usePlayheadTime`, `usePlayheadSelect`, `AtPlayhead`) renders again as it plays.
 */
export interface Studio {
  /** The composition edited (inside a composition another holds, that one, not the open one). */
  name: string;
  /** As the page draws it: every edit made, answered or not. */
  detail: CompositionDetail;
  /** An edit by hand: drawn at once, sent in its turn (use-hand-edits.ts). */
  edit: EditByHand;
  /** Any other change, sent in its turn. */
  run: Run;
  /** Changes have been saving for more than a second. */
  busy: boolean;
  fps: number;
  /** The playhead, in seconds of the composition edited: `playhead.get()` where it's read when acting. */
  playhead: Playhead;
  seek: (frame: number) => void;
  /** A passing line in the top bar ("Cut 1.00 s"), gone after a few seconds. */
  say: (words: string) => void;
  /** Why an edit can't be made, in one line by the timeline until the next one. */
  refuse: (why: string) => void;
  /** An imported finished video: says by the timeline that its clips stay as they are, with the way on. Null for one made here. */
  locked: (() => void) | null;
  /** Recordings and files put on the timeline (use-put-in.ts). Unsaid, none can be. */
  putIn?: PutIn;
  /** A show with the owner's parts hidden (`isSimpleShow`): the studio has only its words, clips, captions, audio, Export and Claude. Unsaid, everything shows. */
  simpleShow?: boolean;
}

/**
 * A show with the owner's parts hidden. Where shows are all a person can make (the comedian configuration), a composition in
 * no project counts as one, and so does a project nobody chose a kind for: until its first cut the engine guesses it blank.
 * A trailer, a project chosen blank or a plug-in's kind has the whole studio.
 */
export const isSimpleShow = (simple: boolean, project: Pick<ProjectSummary, "kind" | "kindGuessed"> | undefined, offered: readonly ProjectKind[] = []): boolean => {
  const kind = project?.kind;
  const onlyShows = !offered.some((k) => k !== "show");
  return simple && (kind === "show" || (onlyShows && (kind === undefined || (kind === "blank" && !!project?.kindGuessed))));
};

const StudioContext = createContext<Studio | null>(null);

export const StudioProvider = StudioContext.Provider;

export function useStudio(): Studio {
  const studio = useContext(StudioContext);
  if (!studio) throw new Error("useStudio is read inside the composition studio only");
  return studio;
}

/** Whether a comedian's show is open; false outside the studio, where these parts are drawn too. */
export function useSimpleShow(): boolean {
  return useContext(StudioContext)?.simpleShow ?? false;
}

/** The playhead, in seconds, the component rendered again whenever it moves: only for what shows it exactly. */
export function usePlayheadTime(): number {
  return useLiveSelect(useStudio().playhead, (t) => t);
}

/** What `select` makes of the playhead (the line lit, the scene under it), the component rendered again only when that changes. */
export function usePlayheadSelect<S>(select: (time: number) => S): S {
  return useLiveSelect(useStudio().playhead, select);
}

/** `children` given the playhead, rendered again as it moves while the rest of the page holding it isn't. */
export function AtPlayhead({ children }: { children: (time: number) => ReactNode }) {
  return children(usePlayheadTime());
}
