/**
 * Every key of the studio, once: what is pressed, what it's called and what it does, in words. The page binds them
 * (`bindKeys`), the ? sheet and the ⌘K palette list them, the toolbar and the menus show them, and keys-listed.test.ts
 * holds them to never clash. Plain data and plain functions, no React: what a key does is the page's.
 */

/** What a key acts on, which groups it in the ? sheet and the palette. */
export type KeyGroup = "Project" | "Playhead" | "Edit" | "Range" | "Scenes" | "Cues" | "Words" | "Audio" | "View";

/** What is held as things are now: the same key acts on the first of these that there is. */
export interface Held {
  /** An element picked on the picture or a motion row, which can go. */
  element: boolean;
  /** Moments picked on a scene's own row. */
  moments: boolean;
  /** A range marked on the ruler (not a comment's own). */
  range: boolean;
  /** Words of the voice picked. */
  words: boolean;
  /** Clips, sounds or texts picked. */
  picked: boolean;
  /** The last thing copied is moments of a scene's row, which ⌘V then puts in. */
  copiedMoments: boolean;
}

/** One press a key answers. `command` is ⌘ or Ctrl; what isn't said must not be held, but ⇧, which then doesn't matter. */
export interface Press {
  /** What it types ("k", "Escape"), whatever its case; or `code`, the key's place on the keyboard. */
  key?: string;
  code?: string;
  command?: true;
  shift?: boolean;
  /** `true`: ⌥ is held; `"any"`: it may be, for a character typed with it on some keyboards. */
  alt?: true | "any";
}

export interface StudioKey {
  id: string;
  /** How it's written for people on a Mac: "⌘Z", "I / O" for one or the other. `keycaps` writes it for this computer. */
  keys: string;
  words: string;
  group: KeyGroup;
  press: readonly Press[];
  /** What must be held, or not, for it to act. Not said: it always may. */
  when?: (held: Held) => boolean;
  /** Several keys in one, which the palette lists one by one; `event` is the press each stands for. */
  variants?: readonly { keys: string; words: string; event: KeyboardEventInit }[];
  /** Leaves the browser's own handling of the key alone. */
  keepDefault?: true;
  /** The palette doesn't list it: it opens the palette, or is there under another name. */
  noPalette?: true;
  /** Who listens for it, when it isn't the page itself. */
  by?: "comments" | "snapping" | "moments";
}

const DELETE = [{ key: "Delete" }, { key: "Backspace" }] as const;
/** Nothing smaller picked inside them (an element, moments, words), which copy and cut would be about. */
const clipsHeld = (h: Held) => !h.element && !h.moments && !h.words;
/** Nothing that goes before the clips, sounds and texts picked. */
const nothingFirst = (h: Held) => clipsHeld(h) && !h.range;

export const KEYS = [
  { id: "palette", keys: "⌘K", words: "Every action, to search and run", group: "Project", press: [{ key: "k", command: true, shift: false }], noPalette: true },
  { id: "shortcuts", keys: "?", words: "Open or close this list", group: "Project", press: [{ key: "?" }], noPalette: true },
  { id: "undo", keys: "⌘Z", words: "Undo", group: "Project", press: [{ key: "z", command: true, shift: false }] },
  { id: "redo", keys: "⇧⌘Z", words: "Redo", group: "Project", press: [{ key: "z", command: true, shift: true }] },

  { id: "play", keys: "Space", words: "Play or pause", group: "Playhead", press: [{ key: " " }] },
  { id: "play-back", keys: "J", words: "Play back, faster on each press", group: "Playhead", press: [{ key: "j", shift: false }] },
  { id: "play-stop", keys: "K", words: "Stop", group: "Playhead", press: [{ key: "k", shift: false }] },
  { id: "play-on", keys: "L", words: "Play forward, faster on each press", group: "Playhead", press: [{ key: "l", shift: false }] },
  { id: "go-start", keys: "Home", words: "Go to the start", group: "Playhead", press: [{ key: "Home" }] },
  { id: "go-end", keys: "End", words: "Go to the end", group: "Playhead", press: [{ key: "End" }] },
  { id: "cut-before", keys: "↑", words: "Go to the previous clip edge", group: "Playhead", press: [{ key: "ArrowUp" }] },
  { id: "cut-after", keys: "↓", words: "Go to the next clip edge", group: "Playhead", press: [{ key: "ArrowDown" }] },
  {
    id: "step",
    keys: ", .",
    words: "Step a frame back or on (⇧ ten)",
    group: "Playhead",
    // By the key's place, so ⇧ works on any layout.
    press: [{ code: "Comma" }, { code: "Period" }],
    variants: [
      { keys: ",", words: "Step a frame back", event: { code: "Comma", key: "," } },
      { keys: ".", words: "Step a frame on", event: { code: "Period", key: "." } },
      { keys: "⇧,", words: "Step ten frames back", event: { code: "Comma", key: "<", shiftKey: true } },
      { keys: "⇧.", words: "Step ten frames on", event: { code: "Period", key: ">", shiftKey: true } },
    ],
  },
  { id: "step-arrows", keys: "← →", words: "Step a frame back or on (⇧ ten)", group: "Playhead", press: [{ key: "ArrowLeft" }, { key: "ArrowRight" }], when: (h) => !h.words, noPalette: true },
  {
    id: "moment-step",
    keys: "[ ]",
    words: "Go to the previous or the next highlight",
    group: "Playhead",
    // A German Mac types [ and ] with ⌥5 and ⌥6.
    press: [
      { key: "[", alt: "any" },
      { key: "]", alt: "any" },
    ],
    variants: [
      { keys: "]", words: "Go to the next highlight", event: { key: "]", code: "BracketRight" } },
      { keys: "[", words: "Go to the previous highlight", event: { key: "[", code: "BracketLeft" } },
    ],
  },

  { id: "delete", keys: "⌫", words: "Delete everything picked", group: "Edit", press: DELETE, when: (h) => h.picked && nothingFirst(h) },
  { id: "copy", keys: "⌘C", words: "Copy everything picked", group: "Edit", press: [{ key: "c", command: true, shift: false }], when: (h) => h.picked && clipsHeld(h) },
  { id: "cut", keys: "⌘X", words: "Cut everything picked, to paste it", group: "Edit", press: [{ key: "x", command: true, shift: false }], when: (h) => h.picked && clipsHeld(h) },
  { id: "paste", keys: "⌘V", words: "Paste at the playhead", group: "Edit", press: [{ key: "v", command: true, shift: false }], when: (h) => !h.copiedMoments },
  { id: "duplicate", keys: "⌘D", words: "Duplicate everything picked at the playhead", group: "Edit", press: [{ key: "d", command: true, shift: false }], when: (h) => h.picked && clipsHeld(h) },
  { id: "split", keys: "S / ⌘B", words: "Split at the playhead: what's picked there, or the main clip", group: "Edit", press: [{ key: "s" }, { key: "b", command: true }] },
  { id: "trim-start", keys: "Q", words: "Trim the clip's start to the playhead", group: "Edit", press: [{ key: "q", shift: false }] },
  { id: "trim-end", keys: "W", words: "Trim the clip's end to the playhead", group: "Edit", press: [{ key: "w", shift: false }] },
  { id: "transition", keys: "X", words: "Transition between the picked clips, or at the clip edge nearest the playhead", group: "Edit", press: [{ key: "x", shift: false }] },
  { id: "pick-all", keys: "⌘A", words: "Pick all the clips", group: "Edit", press: [{ key: "a", command: true, shift: false }] },
  { id: "escape", keys: "Esc", words: "Let go of the range or what's picked, or go back out", group: "Edit", press: [{ key: "Escape" }], when: (h) => !h.moments, keepDefault: true },
  { id: "snapping", keys: "N", words: "Turn snapping on or off", group: "Edit", press: [{ key: "n" }], by: "snapping" },

  {
    id: "mark",
    keys: "I / O",
    words: "Mark the range's in or out at the playhead (⇧ goes to it)",
    group: "Range",
    press: [{ key: "i" }, { key: "o" }],
    variants: [
      { keys: "I", words: "Mark the range's in at the playhead", event: { key: "i" } },
      { keys: "O", words: "Mark the range's out at the playhead", event: { key: "o" } },
      { keys: "⇧I", words: "Go to the range's in", event: { key: "I", shiftKey: true } },
      { keys: "⇧O", words: "Go to the range's out", event: { key: "O", shiftKey: true } },
    ],
  },
  { id: "cut-range", keys: "⌫", words: "Cut the range", group: "Range", press: DELETE, when: (h) => h.range && !h.element && !h.moments },

  { id: "enter-scene", keys: "Enter", words: "Open the picked scene, or add the recording looked at", group: "Scenes", press: [{ key: "Enter", shift: false }], when: (h) => h.picked && !h.words },
  { id: "group", keys: "⌘G", words: "Group the scenes picked", group: "Scenes", press: [{ key: "g", command: true, shift: false }], noPalette: true },
  { id: "ungroup", keys: "⇧⌘G", words: "Ungroup the scene picked", group: "Scenes", press: [{ key: "g", command: true, shift: true }], noPalette: true },
  { id: "element-remove", keys: "⌫", words: "Delete the element picked", group: "Scenes", press: DELETE, when: (h) => h.element && !h.moments },
  { id: "moments-remove", keys: "⌫", words: "Take out the highlights picked", group: "Scenes", press: DELETE, when: (h) => h.moments, by: "moments" },
  { id: "moments-copy", keys: "⌘C", words: "Copy the highlights picked", group: "Scenes", press: [{ key: "c", command: true }], when: (h) => h.moments, by: "moments" },
  { id: "moments-cut", keys: "⌘X", words: "Cut the highlights picked", group: "Scenes", press: [{ key: "x", command: true }], when: (h) => h.moments, by: "moments" },
  { id: "moments-paste", keys: "⌘V", words: "Paste the highlights copied at the playhead", group: "Scenes", press: [{ key: "v", command: true }], when: (h) => h.copiedMoments, by: "moments" },
  { id: "moments-duplicate", keys: "⌘D", words: "Duplicate the highlights picked at the playhead", group: "Scenes", press: [{ key: "d", command: true }], when: (h) => h.moments, by: "moments" },
  {
    id: "moments-move",
    keys: "⌥← / ⌥→",
    words: "Move the highlights picked a frame (⇧ ten)",
    group: "Scenes",
    press: [
      { key: "ArrowLeft", alt: true },
      { key: "ArrowRight", alt: true },
    ],
    when: (h) => h.moments,
    by: "moments",
  },
  { id: "moments-let-go", keys: "Esc", words: "Let go of the highlights picked", group: "Scenes", press: [{ key: "Escape" }], when: (h) => h.moments, by: "moments" },

  { id: "add-caption", keys: "T", words: "Add text and a caption at the playhead", group: "Cues", press: [{ key: "t", shift: false }] },
  { id: "add-zoom", keys: "Z", words: "Add a zoom at the playhead", group: "Cues", press: [{ key: "z", shift: false }] },
  { id: "add-highlight", keys: "H", words: "Add a highlight at the playhead", group: "Cues", press: [{ key: "h", shift: false }], when: (h) => !h.words },

  { id: "words-cut", keys: "⌫", words: "Cut the words picked", group: "Words", press: DELETE, when: (h) => h.words && !h.range && !h.element && !h.moments },
  { id: "words-hide", keys: "H", words: "Hide the words picked from the captions", group: "Words", press: [{ key: "h" }], when: (h) => h.words },
  { id: "words-break", keys: "B", words: "Break the caption at the words picked", group: "Words", press: [{ key: "b" }], when: (h) => h.words },
  { id: "words-correct", keys: "Enter", words: "Correct the words picked", group: "Words", press: [{ key: "Enter" }], when: (h) => h.words },
  {
    id: "words-move",
    keys: "← →",
    words: "Pick the word before or after",
    group: "Words",
    press: [{ key: "ArrowLeft" }, { key: "ArrowRight" }],
    when: (h) => h.words,
    variants: [
      { keys: "←", words: "Pick the word before", event: { key: "ArrowLeft" } },
      { keys: "→", words: "Pick the word after", event: { key: "ArrowRight" } },
    ],
  },

  { id: "zoom-fit", keys: "⇧Z", words: "Show the whole edit", group: "View", press: [{ key: "z", shift: true }] },
  { id: "zoom-in", keys: "=", words: "Zoom the timeline in", group: "View", press: [{ key: "=" }, { key: "+" }] },
  { id: "zoom-out", keys: "-", words: "Zoom the timeline out", group: "View", press: [{ key: "-" }] },
  { id: "fullscreen", keys: "F", words: "Picture full screen, or back", group: "View", press: [{ key: "f", shift: false }] },
  { id: "format", keys: "⇧F", words: "Next format", group: "View", press: [{ key: "f", shift: true }], keepDefault: true },
  { id: "comment", keys: "C", words: "Comment here", group: "View", press: [{ key: "c", shift: false }], by: "comments" },
  { id: "comment-mode", keys: "⇧C", words: "Show or hide the comments", group: "View", press: [{ key: "c", shift: true }], by: "comments" },
] as const satisfies readonly StudioKey[];

export type KeyId = (typeof KEYS)[number]["id"];
/** The keys the page itself acts on: it must say what each does (`bindKeys`). */
export type PageKeyId = Exclude<KeyId, Extract<(typeof KEYS)[number], { by: string }>["id"]>;

const byId = new Map<string, StudioKey>(KEYS.map((k) => [k.id, k]));
export const keyOf = (id: KeyId): StudioKey => byId.get(id)!;
/** How a key is written, for a button, a menu or a tooltip. */
export const keysOf = (id: KeyId): string => keyOf(id).keys;

type Pressed = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** Whether this press is one of the key's, whatever is held. ⌘ on a Mac is Ctrl elsewhere. */
export function pressed(id: KeyId, e: Pressed): boolean {
  return keyOf(id).press.some(
    (p) =>
      (p.code === undefined ? p.key!.toLowerCase() === e.key.toLowerCase() : p.code === e.code) &&
      !!p.command === (e.metaKey || e.ctrlKey) &&
      (p.shift === undefined || p.shift === e.shiftKey) &&
      (p.alt === "any" || !!p.alt === e.altKey),
  );
}
