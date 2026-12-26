import type { Comment, CompositionDetail, ElementPick, Mention, TimeRange } from "@homestudio/contract/api";
import { placedLeaves, placedScenes, sceneOf } from "@homestudio/contract/scenes";
import { everyClip } from "./scene-level";
import type { PagePicks } from "./studio-state";

/**
 * Mentions in the Claude drawer (HomeStudio#114): what is picked on the page becomes chips, named the way
 * the engine names them (`@twins 40–50 s`, `@words "then we"`, `@A2 clip 1`, `@comment c3`), and `@` in the
 * message box offers the composition's things to mention. Pure: the page's picks and the composition in,
 * mentions out.
 */

/** What mentions are made from: the composition, its voice words (named `<clip>:w<n>`) and its comments. */
export interface MentionSource {
  detail: CompositionDetail;
  words: readonly { word: string; text: string; start: number; end: number }[];
  comments: readonly Pick<Comment, "id" | "words" | "start" | "end">[];
}

/** A time in a label: one decimal at most, none for a whole second. */
const t = (n: number) => `${Math.round(n * 10) / 10}`;

const sceneMention = (src: MentionSource, slot: string): Mention | null => {
  const s = sceneOf(everyClip(src.detail), slot);
  return s ? { kind: "scene", slot, label: `@${slot} ${t(s.start)}–${t(s.start + s.seconds)} s` } : null;
};
const cueMention = (src: MentionSource, kind: "cue" | "camera", slot: string, id: string): Mention | null => (sceneOf(everyClip(src.detail), slot) ? { kind, slot, id, label: `@${id} in ${slot}` } : null);
const clipMention = (src: MentionSource, id: string): Mention | null => {
  const clip = src.detail.audio.clips.find((c) => c.id === id);
  const track = clip && src.detail.audio.tracks.find((x) => x.n === clip.track);
  if (!clip || !track) return null;
  const index = src.detail.audio.clips.filter((c) => c.track === clip.track).findIndex((c) => c.id === id);
  return { kind: "audioClip", id, label: `@${track.label} clip ${index + 1}` };
};
const trackMention = (src: MentionSource, n: number): Mention | null => {
  const track = src.detail.audio.tracks.find((x) => x.n === n);
  return track ? { kind: "track", n, label: `@${track.label}` } : null;
};
const commentMention = (src: MentionSource, id: string): Mention | null => (src.comments.some((c) => c.id === id) ? { kind: "comment", id, label: `@comment ${id}` } : null);

/** A run of words as a label's quote: all of it up to six words, else its first three and last two around an ellipsis. */
const quote = (texts: string[]) => (texts.length <= 6 ? texts.join(" ") : [...texts.slice(0, 3), "…", ...texts.slice(-2)].join(" "));
const wordsMention = (src: MentionSource, ids: string[]): Mention | null => {
  const got = ids.map((id) => src.words.find((w) => w.word === id)).filter((w): w is NonNullable<typeof w> => !!w);
  return got.length ? { kind: "words", words: got.map((w) => w.word), label: `@words "${quote(got.map((w) => w.text))}"` } : null;
};

/** An element picked on the picture, named as the engine names it: `#id`, else `@<scene> <path>`. */
export const elementMention = ({ slot, id, path, time }: ElementPick): Mention => ({ kind: "element", slot, ...(id ? { id } : { path }), time, label: id ? `#${id}` : `@${slot} ${path}` });

/** What a thing dragged onto Claude's drawer carries to be mentioned: the mention, as JSON. */
export const MENTION_DRAG = "application/x-homestudio-mention";

/** The mention a drop on the drawer carried, or null when it carried none (or what it carried isn't one). */
export function droppedMention(data: string): Mention | null {
  try {
    const m = JSON.parse(data) as Mention;
    return m && typeof m === "object" && typeof m.kind === "string" ? m : null;
  } catch {
    return null;
  }
}

/** The mention a timeline item dragged onto the drawer stands for, named as `@` offers it (its label) when the composition has it; a cue may be a camera key. */
export function draggedMention(m: Mention, list: Mention[]): Mention {
  const same = (c: Mention) => sameMention(c, m) || (m.kind === "cue" && c.kind === "camera" && c.slot === m.slot && c.id === m.id);
  return list.find(same) ?? m;
}

/** The range marked on the timeline, as the chip Claude is pointed at it with. */
export const rangeMention = (range: TimeRange): Mention => ({ kind: "range", start: range.start, end: range.end, label: `@range ${t(range.start)}–${t(range.end)} s` });

/** The message's chips with the range's in place of any range chip before it (none when no range is marked): the chip follows the range as it's marked, moved and cut. */
export function withRangeChip(chips: Mention[], range: TimeRange | null): Mention[] {
  const rest = chips.filter((m) => m.kind !== "range");
  return range ? [...rest, rangeMention(range)] : rest;
}

/** One mention for each thing picked (the range marked first, then the lead pick), one for the whole run of picked words; those no longer in the composition are left out. */
export function mentionsOfPicks({ pick, scenePicks, cuePicks, soundPicks, camera, words, range, elements }: PagePicks, src: MentionSource): Mention[] {
  const scenes = [...new Set([...(pick?.kind === "scene" ? [pick.slot] : []), ...scenePicks])];
  const cues = [...new Set([...(pick?.kind === "cue" ? [`${pick.slot}:${pick.id}`] : []), ...cuePicks])];
  const sounds = [...new Set([...(pick?.kind === "audio" ? [pick.id] : []), ...(soundPicks ?? [])])];
  const made = [
    range ? rangeMention(range) : null,
    ...scenes.map((slot) => sceneMention(src, slot)),
    ...cues.map((key) => {
      const [slot, ...id] = key.split(":");
      return cueMention(src, "cue", slot!, id.join(":"));
    }),
    camera ? cueMention(src, "camera", camera.slot, camera.id) : null,
    words.length ? wordsMention(src, words) : null,
    ...sounds.map((id) => clipMention(src, id)),
    pick?.kind === "track" ? trackMention(src, pick.n) : null,
    pick?.kind === "comment" ? commentMention(src, pick.id) : null,
    ...(elements ?? []).map((e) => (sceneOf(everyClip(src.detail), e.slot) ? elementMention(e) : null)),
  ];
  return made.filter((m): m is Mention => m !== null);
}

/** What `@` offers: the composition's scenes at every depth, the cues of the ones that play footage, the audio tracks and clips, and the comments. */
export function candidates(src: MentionSource): Mention[] {
  const { shotsInOrder, audio } = src.detail;
  const made = [
    ...placedScenes(shotsInOrder).map((s) => sceneMention(src, s.slot)),
    ...placedLeaves(shotsInOrder).flatMap((s) => s.elements.map((e) => cueMention(src, e.props.camera !== undefined ? "camera" : "cue", s.slot, e.id))),
    ...audio.tracks.map((x) => trackMention(src, x.n)),
    ...audio.clips.map((c) => clipMention(src, c.id)),
    ...src.comments.map((c) => commentMention(src, c.id)),
  ];
  return made.filter((m): m is Mention => m !== null);
}

/** The candidates whose label holds what was typed after the `@`, in any case. */
export function filterCandidates(list: Mention[], query: string): Mention[] {
  const q = query.trim().toLowerCase();
  return q ? list.filter((m) => m.label?.toLowerCase().includes(q)) : list;
}

/** The `@…` being typed at the caret: where its `@` is and what follows it. The `@` must start a word, and the query stays on its line. */
export function atQuery(text: string, caret: number): { from: number; query: string } | null {
  const before = text.slice(0, caret);
  const from = before.lastIndexOf("@");
  if (from < 0 || (from > 0 && !/\s/.test(before[from - 1]!))) return null;
  const query = before.slice(from + 1);
  return query.includes("\n") || query.length > 40 ? null : { from, query };
}

/** The text with the `@…` being typed replaced by the mention's label and a space (unless one follows), and where the caret goes. */
export function insertMention(text: string, at: { from: number; query?: string }, caret: number, label: string): { text: string; caret: number } {
  const after = text.slice(caret);
  const space = /^\s/.test(after) ? "" : " ";
  const head = `${text.slice(0, at.from)}${label}${space}`;
  return { text: head + after, caret: head.length + (space ? 0 : 1) };
}

const keyOf = ({ label: _, ...m }: Mention) => JSON.stringify(m);
/** Do they name the same thing? The label doesn't count. */
export const sameMention = (a: Mention, b: Mention) => keyOf(a) === keyOf(b);

/** The candidates whose whole label is written in the message (not as the start of a longer one), in the order written: a label typed by hand mentions as a chosen one does. */
export function mentionsInText(text: string, list: Mention[]): Mention[] {
  const taken: [number, number][] = [];
  const found: { at: number; mention: Mention }[] = [];
  for (const m of [...list].sort((a, b) => (b.label?.length ?? 0) - (a.label?.length ?? 0))) {
    const label = m.label;
    if (!label) continue;
    for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + 1)) {
      const end = at + label.length;
      if (/[\w-]/.test(text[end] ?? "") || taken.some(([a, b]) => at < b && end > a)) continue;
      taken.push([at, end]);
      found.push({ at, mention: m });
      break;
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.mention);
}
