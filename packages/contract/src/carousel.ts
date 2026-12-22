/**
 * A stills format (workflows 250, 254): a composition's shape that renders to a folder of slides instead of a video.
 * Its `CompositionFormat` says `kind: "stills"` and carries these settings; rendering it is the `render` tool as for any format.
 */

/** The carousel's one picture shape: 4:5, the tallest Instagram takes. Its id is `formatId`'s for it, so every route that names a format by shape takes it. */
export const CAROUSEL_SIZE = { width: 1080, height: 1350 } as const;
/** Instagram's limits on a carousel: slides in it, and a slide's bytes. */
export const CAROUSEL_MAX_SLIDES = 20;
export const CAROUSEL_MAX_BYTES = 8 * 1024 * 1024;

/** What the owner chose for one panel; the key is the caption group's first word id, which a word remap keeps. */
export interface PanelOverride {
  /** The frame to use, in seconds of the recording ("swap a frame"). */
  time?: number;
  /** The slide to put this panel on, 1-based ("move a line"). */
  slide?: number;
  /** Leave this panel out of the carousel only; the captions stay. */
  hide?: true;
}

export interface StillsSettings {
  /** Panels on a slide, the punchline's alone aside. 3 when unsaid. */
  perSlide: number;
  panels?: Record<string, PanelOverride>;
  /** A caption group's first word id, when the owner picks another punchline than the group before the biggest laugh. */
  punchline?: string;
}
