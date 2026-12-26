import type { AnchorState, AudioClip, CaptionEdit, CompositionAudio, CompositionDetail, CompositionShot, SetAnchor, Transcript } from "@homestudio/contract/api";
import { GONE_WORD, isHolding, placedLeaves, slotsOf, spansWithAbove } from "@homestudio/contract/scenes";
import { openComposition } from "@hyperframes/sdk";
import { keptText } from "../kept-files";
import { type AnchorRef, anchorRef, parseAnchor } from "./anchor-ref";
import type { Look } from "./look";
import { audioOf, filesOf, followClipsIn, recordSpans } from "./audio";
import type { PrepRecord } from "@homestudio/contract/prep";
import { soundPlay } from "@homestudio/contract/sound";
import { CAPTION_FROM, CAPTION_LINES, CAPTION_REVEAL, CAPTIONS_ID, CAPTIONS_SRC, type CaptionWord, captionsHtml, captionTrack, castNames, groupCaptions, overrideAttributes, overridesOf, captionMapsOf, renamedCaptionLines, spelledAsCast } from "./captions";
import { cueElement } from "./elements";
import { CompositionError, type CompositionFolders, type CompositionRecord, r3, type ShotRecord } from "./record";
import { playOfHtml } from "./retime";
import { projectScenes } from "./brought-in";
import { divOf, holderFile, isSceneHost, sceneFile, sceneRel, sceneSecondsOf, startsOf, syncHosts } from "./root";
import { everyLeaf, leafUnder, resum } from "./tree";
import { Moments, type SceneTime } from "./script";
import { readTranscript } from "./transcript";

/**
 * Anchors (HomeStudio#106): what holds a scene's start, a cue's start or end, or a camera keyframe to a
 * word of a voice clip, or to a moment of the Script (T3.3, `data-anchor="moment:<id>/…"`). It's written on the element in the HyperFrames file as
 * `data-anchor="<clip>:w<n>/<start|end>±<frames>"` (a cue's end as `data-anchor-end`), and HomeStudio
 * places the element again, as plain `data-start`/`data-duration`, whenever the words or the voice
 * clips change: `settle` runs before every change to a composition is committed, so it's part of it.
 *
 * - A word is found through the clip it names, or any piece of it a cut made (`data-hs-words-of`), and
 *   lands where the piece that plays it plays it. A word no piece plays (cut, or trimmed off) holds its
 *   anchors where the cut closed up, flagged; undo brings the clip and so the word back.
 * - **The voice leads.** An anchored scene's start sets the cut: the scene before it runs until there,
 *   holding its last frame past its footage if it must (flagged), and nothing is filmed again by itself.
 *   The first scene always starts at 0. A scene's start before the one before it is a conflict, left be.
 * - A cue lands in seconds of its scene, held inside the scene; a camera keyframe's track is laid again,
 *   each keyframe lasting until the next.
 * - Captions are placed again from the words with them (`captions.ts`).
 * - A moment is found in its scene's footage, or another scene playing the same shot (`Moments` in
 *   `script.ts`), and lands where it plays now, so what holds to it follows a retime or a trim. Cut away,
 *   it holds at the join, flagged as a cut word is. A scene's start holds only to a moment of a scene before it.
 */

/** Frames an anchor's offset counts, a second: HomeStudio's compositions are 30 fps. */
export const FPS = 30;
const MIN = 1 / FPS;
const SAME = 0.0015;
/** How far apart, in seconds, two mics' words may be heard and still be one word said (a lapel and the room recorder, synced). */
const SAME_WORD = 0.15;
/** The same word said (the same letters, whatever its case and marks) heard this far apart is still one word: a lapel's "My" and the room's, their middles 0.36 s apart (gig-stress-test 332, 337). */
const SAME_TEXT = 0.5;
const spoken = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const WORD = /^([A-Za-z][\w-]*):(w\d+)$/;

export { anchorRef, parseAnchor } from "./anchor-ref";

/** Where an anchor lands: seconds of the composition, the word as heard, and `cut` or `missing` when it isn't where it says. */
export interface Landing {
  at: number | null;
  text: string | null;
  flag: "cut" | "missing" | null;
  /** When its word is said, in seconds of its file, or its moment happens, in seconds of its footage. */
  heard?: { start: number; end: number };
}

/** The voice clips' words, read once for a change or a reading: what anchors land on and captions show. */
export class Voices {
  private constructor(
    readonly audio: CompositionAudio,
    private readonly transcripts: Map<string, Transcript>,
    /** The names on the cast of the recordings its clips are of: what captions spell them by (323). */
    private readonly names: string[] = [],
    /** A clip is of a recording prepped as a stand-up set: a comedian's composition, its captions word by word (327). */
    readonly standup = false,
  ) {}

  static async load(io: CompositionFolders, name: string, audio: CompositionAudio): Promise<Voices> {
    const transcripts = new Map<string, Transcript>();
    // Every file a clip plays that has words beside it, a transcript just written too (its job not said done yet).
    for (const f of audio.files) {
      if (!audio.clips.some((c) => c.file === f.file)) continue;
      const t = await readTranscript(io, name, f.file, audio);
      if (t) transcripts.set(f.file, t);
    }
    const { names, standup } = transcripts.size > 0 ? await castOf(io, audio) : { names: [], standup: false };
    return new Voices(audio, transcripts, names, standup);
  }

  /** The clip named and the pieces cut from it, all playing its file. */
  family(clip: string): AudioClip[] {
    const named = this.audio.clips.find((c) => c.id === clip) ?? this.audio.clips.find((c) => c.wordsOf === clip);
    if (!named) return [];
    return this.audio.clips.filter((c) => c.file === named.file && (c.id === clip || c.wordsOf === clip || c.wordsOf === named.wordsOf)).sort((a, b) => a.mediaStart - b.mediaStart);
  }

  /** A word of a clip's file, by `<clip>:w<n>`. */
  word(word: string): { text: string; start: number; end: number; file: string } | null {
    const m = WORD.exec(word);
    const family = m ? this.family(m[1]!) : [];
    if (!m || family.length === 0) return null;
    const w = this.transcripts.get(family[0]!.file)?.words.find((x) => x.id === m[2]);
    return w ? { text: w.text, start: w.start, end: w.end, file: family[0]!.file } : null;
  }

  /** A word as its recording hears it: the recording, the word's middle in the recording's seconds and its text; null when no clip of a recording says it. */
  heardAs(word: string): { recording: string; at: number; text: string } | null {
    const w = this.word(word);
    const clip = this.family(WORD.exec(word)?.[1] ?? "")[0];
    return w && clip?.recording ? { recording: clip.recording, at: (w.start + w.end) / 2 + (clip.fileFrom ?? 0), text: w.text } : null;
  }

  /** The word of a clip of `recording` said at `at` (the recording's seconds, within 0.1 s) as `text`, by its `<clip>:w<n>`; the nearest one. */
  wordAt(recording: string, at: number, text: string): string | null {
    let best: { id: string; d: number } | null = null;
    for (const c of this.audio.clips) {
      if (c.recording !== recording) continue;
      for (const w of this.transcripts.get(c.file)?.words ?? []) {
        const d = Math.abs((w.start + w.end) / 2 + (c.fileFrom ?? 0) - at);
        if (d <= 0.1 && spoken(w.text) === spoken(text) && (!best || d < best.d)) best = { id: `${c.wordsOf}:${w.id}`, d };
      }
    }
    return best?.id ?? null;
  }

  /** Where an anchor lands in the composition. */
  land(anchor: AnchorRef): Landing {
    const family = this.family(anchor.clip);
    const w = this.word(anchor.word);
    if (!w || family.length === 0) return { at: null, text: w?.text ?? null, flag: "missing" };
    const edge = anchor.edge === "start" ? w.start : w.end;
    const mid = (w.start + w.end) / 2;
    const heard = { start: w.start, end: w.end };
    const plays = family.find((c) => mid >= c.mediaStart - 1e-9 && mid < soundPlay(c).to);
    const offset = anchor.frames / FPS;
    if (plays) return { at: r3(soundPlay(plays).at(edge) + offset), text: w.text, flag: null, heard };
    // Cut, or trimmed off: where the piece before it in the file ends, the join.
    const before = family.filter((c) => soundPlay(c).to <= mid).sort((a, b) => soundPlay(b).to - soundPlay(a).to)[0];
    const at = before ? before.start + before.duration : Math.min(...family.map((c) => c.start));
    return { at: r3(at + offset), text: w.text, flag: "cut", heard };
  }

  /** Where the last voice clip ends, in seconds of the composition; null with none. */
  end(): number | null {
    const voices = new Set(this.audio.tracks.filter((t) => t.voice).map((t) => t.n));
    const ends = this.audio.clips.filter((c) => voices.has(c.track)).map((c) => c.start + c.duration);
    return ends.length ? Math.max(...ends) : null;
  }

  /**
   * Every word the voice tracks play, in seconds of the composition, named `<clip>:w<n>` by the clip its words are named by, a
   * name on the cast spelled as the cast does (323). Only what is heard (323, as 318 hears nothing of a muted clip): a clip at no
   * gain, or on a track out of the mix, gives none. One voice heard twice is captioned once: an earlier track's word is dropped where
   * a heard later voice track has a word at the same time (within `SAME_WORD`), or the same word within `SAME_TEXT` (337). A stack's cut puts the room recorder on A1 and each
   * lapel, the voice heard closest, after it, so captions read the lapel where one plays and the room elsewhere; two mics of two
   * speakers (an interview) both caption (gig-stress-test 325).
   * ponytail: the later track wins a word both heard, whoever it is; the ceiling is two speakers talking over each other.
   */
  heard(): CaptionWord[] {
    const voices = new Map(this.audio.tracks.filter((t) => t.voice).map((t) => [t.n, t]));
    const clips = this.audio.clips.filter((x) => voices.has(x.track));
    const aloud = clips.filter((c) => c.volume > 0 && !voices.get(c.track)!.hidden && voices.get(c.track)!.volume > 0 && this.transcripts.has(c.file));
    // Each heard clip's words where it plays them, in seconds of the composition.
    const placed = aloud.map((c) => {
      const { from, to, ...play } = soundPlay(c);
      const at = (s: number) => r3(play.at(s));
      const words = (this.transcripts.get(c.file)?.words ?? []).filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to);
      return { track: c.track, words: words.map((w) => ({ id: `${c.wordsOf}:${w.id}`, text: spelledAsCast(w.text, this.names), start: at(w.start), end: at(w.end) })) };
    });
    const out: CaptionWord[] = [];
    for (const c of placed) {
      const over = placed.filter((o) => o.track > c.track).flatMap((o) => o.words);
      for (const w of c.words) {
        const mid = (w.start + w.end) / 2;
        const said = spoken(w.text);
        if (!over.some((o) => (mid >= o.start - SAME_WORD && mid <= o.end + SAME_WORD) || (said !== "" && spoken(o.text) === said && Math.abs((o.start + o.end) / 2 - mid) <= SAME_TEXT))) out.push(w);
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }
}

/**
 * The shipped recipes that reveal words one by one (their presets say `captions.reveal`), for a store copy saved before
 * they did, or none saved: a recipe's own `captions` setting wins. ponytail: names, until copies are all updated.
 */
const REVEALS_WORDS = new Set(["standup-set", "improv-scenes", "advice-panel"]);

/**
 * The names on the cast of each library recording a clip is of, as its prep was given them (313: a run's cast reaches the
 * step named bits as `params.bits.cast`, kept in the prep record): one record read per recording, none for a recording
 * never prepped (a lapel, a camera). The run's cast needs nothing more to reach a short's captions. And whether one was
 * prepped with the stand-up recipe (327): what makes a composition a comedian's, its shorts and stacks alike, those cut
 * before 327 too. ponytail: the recipe's id, not a copy of it under another name.
 */
async function castOf(io: CompositionFolders, audio: CompositionAudio): Promise<{ names: string[]; standup: boolean }> {
  const names = new Set<string>();
  let standup = false;
  for (const rec of new Set(audio.clips.flatMap((c) => (c.recording ? [c.recording] : [])))) {
    const [folder, file, ...rest] = rec.split("/");
    if (!folder || !file || rest.length > 0 || folder.startsWith(".") || file.startsWith(".")) continue;
    try {
      const record = JSON.parse((await io.store.readText(`library/${folder}/.meta/${file}.prep.json`)) ?? "null") as PrepRecord | null;
      for (const p of Object.values(record?.params ?? {})) if (typeof p.cast === "string") for (const n of castNames(p.cast)) names.add(n);
      if (record?.recipe && (await revealsWords(io, record.recipe))) standup = true;
    } catch {
      // A record that doesn't read spells nothing.
    }
  }
  return { names: [...names], standup };
}

/** Whether a prep recipe asks for word-by-word captions: its saved copy's setting, else the shipped list. */
async function revealsWords(io: CompositionFolders, recipe: string): Promise<boolean> {
  try {
    const copy = JSON.parse((await io.store.readText(`preps/${recipe}.json`)) ?? "null") as { captions?: { reveal?: string } } | null;
    if (copy?.captions?.reveal) return copy.captions.reveal === "words";
  } catch {
    // A copy that doesn't read is as none.
  }
  return REVEALS_WORDS.has(recipe);
}

/** An anchor as the page shows it: where it lands, and why not where it says if it isn't. `actual` is where its element is now, in the composition's seconds. */
export function stateOf(anchor: AnchorRef, landing: Landing, actual: number | null, off: "conflict" | "outside"): AnchorState {
  let flag: AnchorState["flag"] = landing.flag;
  if (!flag && landing.at !== null && actual !== null && Math.abs(actual - landing.at) > SAME) flag = off;
  return { ref: anchor.ref, word: anchor.word, ...(anchor.moment ? { moment: anchor.moment } : {}), edge: anchor.edge, frames: anchor.frames, text: landing.text, at: landing.at, ...(landing.heard ? { heard: landing.heard } : {}), flag };
}

/** Where anchors land: a word where the voice plays it, a moment where its scene, timed as `scenes` say, plays it. */
function lander(voices: Voices, moments: Moments | null, scenes: SceneTime[]): (anchor: AnchorRef) => Landing {
  return (anchor) => {
    if (!anchor.moment) return voices.land(anchor);
    const l = moments?.land(anchor.moment, anchor.edge, anchor.frames, scenes);
    if (!l) return { at: null, text: null, flag: "missing" };
    const scene = scenes.find((s) => s.slot === l.slot);
    return { at: scene && l.offset !== null ? r3(scene.start + l.offset) : null, text: l.text, flag: l.flag, ...(l.heard ? { heard: l.heard } : {}) };
  };
}

const MOMENT_ANCHOR = /data-anchor(?:-end)?="moment:/;

type Doc = Awaited<ReturnType<typeof openComposition>>;
type DocElement = ReturnType<Doc["getElements"]>[number];

/** The scene hosts in the order they play, with where each starts and how long it runs. */
function scenesOf(doc: Look): { el: DocElement; slot: string; start: number; seconds: number }[] {
  const startOf = startsOf(doc.getElements().map((e) => e.attributes));
  return doc
    .getElements()
    .filter((e) => isSceneHost(e.attributes))
    .map((el) => ({ el, slot: el.attributes["data-composition-id"] ?? el.attributes.id ?? "", start: startOf(el.attributes.id ?? ""), seconds: sceneSecondsOf(el.attributes, 0) || 0 }))
    .sort((a, b) => a.start - b.start);
}

/**
 * A scene that plays footage, a leaf at any depth: its file, where it starts in the composition, the
 * top-level scene it's in (`top`, an index of `scenesOf`) and how far into that one it starts (`into`).
 * A top-level scene that holds none is its own; a brought-in project's are its root's hosts.
 */
interface Leaf {
  slot: string;
  rel: string;
  start: number;
  seconds: number;
  top: number;
  into: number;
  /** The last leaf of its top-level scene: the one that takes up a change of that scene's length. */
  last: boolean;
}

/** The leaves under the top-level scenes as `scenesOf` reads them, through the holders' files. */
async function leavesUnder(io: CompositionFolders, name: string, record: CompositionRecord, tops: ReturnType<typeof scenesOf>): Promise<Leaf[]> {
  const bySlot = new Map(record.source ? [] : record.shots.map((s) => [s.slot, s]));
  const out: Leaf[] = [];
  for (const [k, t] of tops.entries()) {
    const shot = bySlot.get(t.slot);
    if (!shot || !isHolding(shot)) {
      out.push({ slot: t.slot, rel: io.rel(name, sceneFile(t.slot, t.el.attributes)), start: t.start, seconds: t.seconds, top: k, into: 0, last: true });
      continue;
    }
    const first = out.length;
    const walk = async (holder: ShotRecord & { scenes: ShotRecord[] }, from: number): Promise<void> => {
      const doc = await openComposition((await io.store.readText(io.rel(name, holderFile(holder.slot)))) ?? "");
      const hosts = new Map(doc.getElements().filter((e) => isSceneHost(e.attributes)).map((e) => [e.attributes["data-composition-id"], e.attributes]));
      let at = from;
      for (const s of holder.scenes) {
        if (isHolding(s)) await walk(s, at);
        else out.push({ slot: s.slot, rel: io.rel(name, sceneFile(s.slot, hosts.get(s.slot))), start: r3(at), seconds: s.seconds, top: k, into: r3(at - t.start), last: false });
        at += s.seconds;
      }
    };
    await walk(shot, t.start);
    if (out.length > first) out[out.length - 1]!.last = true;
  }
  return out;
}

/** Every file a root reaches through the scenes it hosts (holders' files and the leaves in them), by the path it's named by. */
async function filesReached(io: CompositionFolders, name: string, html: string, depth = 0): Promise<string[] | null> {
  const srcs = [...html.matchAll(/\bdata-composition-src=["']([^"']*)["']/g)].map((m) => m[1]!);
  // A host that names no file of the project is played from `compositions/<slot>.html`, found by parsing.
  if (srcs.some((s) => s === "" || /^[a-z]+:|^\/|\.\./.test(s))) return null;
  const texts: string[] = [];
  for (const text of await Promise.all(srcs.map((s) => io.store.readText(io.rel(name, s))))) {
    if (text === null) continue;
    texts.push(text);
    if (depth < 20 && text.includes('data-composition-src="compositions/')) {
      const inner = await filesReached(io, name, text, depth + 1);
      if (inner === null) return null;
      texts.push(...inner);
    }
  }
  return texts;
}

/** Seconds of a scene's footage it has to play, at its head and speed: its data track's rows; Infinity when it has none. */
async function footageSeconds(io: CompositionFolders, name: string, record: CompositionRecord, slot: string, html: string): Promise<number> {
  const shot = record.shots.find((s) => s.slot === slot)?.shot ?? /\.hyper\/shots\/([a-z0-9-]+)\.js/.exec(html)?.[1] ?? slot;
  const file = io.store.path(io.rel(name, record.source ? `.hyper/shots/${shot}.js` : `shots/${slot}/data.js`));
  const text = await keptText(file).catch(() => null);
  if (!text) return Infinity;
  try {
    const data = JSON.parse(text.slice(text.lastIndexOf("] = ") + 4).trim().replace(/;$/, "")) as { rows?: unknown[]; fps?: number; manifest?: { fps?: number } };
    const rows = data.rows?.length ?? 0;
    const fps = Number(data.fps ?? data.manifest?.fps) || 30;
    if (rows === 0) return Infinity;
    const play = playOfHtml(html, record.source ? shot : slot);
    return (rows / fps - play.head) / play.rate;
  } catch {
    return Infinity;
  }
}

/**
 * The scenes' lengths with each anchored start on its word: the scene before it (and those before that,
 * down to a frame) takes up the change. Once a scene is anchored the voice sets the cut's length too:
 * the last scene ends where the voice ends, holding its last frame if its footage runs out first.
 */
function cutLengths(scenes: (SceneTime & { el: DocElement })[], leaves: (SceneTime & Leaf)[], voices: Voices, moments: Moments | null): number[] {
  const lengths = scenes.map((s) => s.seconds);
  let from = 0;
  let voiced = false;
  for (let i = 1; i < scenes.length; i++) {
    const anchor = parseAnchor(scenes[i]!.el.attributes["data-anchor"]);
    let at: number | null = null;
    if (anchor?.moment) {
      // On the leaves as the cut so far has them (a holder's last one taking up its change); only a moment of a scene before this one sets where it starts.
      const starts = lengths.map((_, k) => lengths.slice(0, k).reduce((a, b) => a + b, 0));
      const timed = leaves.map((l) => ({ ...l, start: starts[l.top]! + l.into, seconds: l.last ? lengths[l.top]! - l.into : l.seconds }));
      const l = moments?.land(anchor.moment, anchor.edge, anchor.frames, timed);
      const leaf = l?.slot ? timed.find((s) => s.slot === l.slot) : undefined;
      if (l && l.offset !== null && leaf && leaf.top < i) at = leaf.start + l.offset;
    } else if (anchor) {
      at = voices.land(anchor).at;
      if (at !== null) voiced = true;
    }
    if (at === null) continue;
    const start = lengths.slice(0, from).reduce((a, b) => a + b, 0);
    const need = at - start;
    if (need < (i - from) * MIN - 1e-6) continue;
    lengths[i - 1]! += need - lengths.slice(from, i).reduce((a, b) => a + b, 0);
    for (let k = i - 1; k > from; k--) {
      if (lengths[k]! >= MIN) break;
      lengths[k - 1]! -= MIN - lengths[k]!;
      lengths[k] = MIN;
    }
    from = i;
  }
  // The last scene ends with the voice, longer or shorter as the voice is (HomeStudio#73); one that starts after it keeps its own length.
  const voiceEnd = voices.end();
  if (from > 0 && voiced && voiceEnd !== null) {
    const last = lengths.length - 1;
    const start = lengths.slice(0, last).reduce((a, b) => a + b, 0);
    if (voiceEnd - start >= MIN - 1e-6) lengths[last] = voiceEnd - start;
  }
  return lengths.map(r3);
}

/** The sounds a word's sound was cut into, itself too; none when it is gone. */
function familyIn(clips: readonly AudioClip[], id: string): AudioClip[] {
  const named = clips.find((c) => c.id === id) ?? clips.find((c) => c.wordsOf === id);
  return named ? clips.filter((c) => c.file === named.file && (c.id === id || c.wordsOf === id || c.wordsOf === named.wordsOf)) : [];
}

/**
 * Drops any top-level scene's pin (`data-anchor`) to a word of its own linked sound,
 * so `settle` does not overwrite the scene's position or length after a hand or agent edit.
 * Pins to narration, unlinked sound, other clips' sound, or moments stay.
 */
export async function dropOwnWordPins(io: CompositionFolders, name: string): Promise<void> {
  const indexHtml = await io.store.readText(io.rel(name, "index.html"));
  if (!indexHtml || !indexHtml.includes("data-anchor")) return;
  const record = await io.record(name).catch(() => null);
  const doc = await openComposition(indexHtml);
  const audio = audioOf(doc.getElements(), []);
  let changed = false;
  for (const s of scenesOf(doc)) {
    const anchor = parseAnchor(s.el.attributes["data-anchor"]);
    if (!anchor || anchor.moment) continue;
    const family = familyIn(audio.clips, anchor.clip);
    const shot = record && !record.source ? record.shots.find((x) => x.slot === s.slot) : undefined;
    const ownSlots = new Set(shot ? slotsOf([shot]) : [s.slot]);
    if (family.some((c) => c.clip && ownSlots.has(c.clip))) {
      doc.setAttribute(s.el.id, "data-anchor", null);
      changed = true;
    }
  }
  if (changed) await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
}

/**
 * Places everything anchored, and the captions, on the words as they are now: writes the files that
 * change and answers whether any did. Run inside the composition's queue, before its change is committed.
 */
export async function settle(io: CompositionFolders, name: string): Promise<boolean> {
  const record = await io.record(name).catch(() => null);
  if (!record) return false;
  const indexHtml = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
  // Nothing held to a word or a moment, no voice and no captions: settled without parsing the root or any scene (most edits).
  if (!indexHtml.includes("data-anchor") && !indexHtml.includes('data-track-kind="captions"') && !indexHtml.includes("data-hs-voice")) {
    // Every file the root reaches, through the holders' files too.
    const texts = await filesReached(io, name, indexHtml);
    if (texts && !texts.some((t) => t.includes("data-anchor"))) return false;
  }
  let doc = await openComposition(indexHtml);
  // Each leaf's file, by its slot: what plays footage, and holds the cues.
  const files = new Map<string, string>();
  let leaves = await leavesUnder(io, name, record, scenesOf(doc));
  for (const l of leaves) files.set(l.slot, (await io.store.readText(l.rel)) ?? "");
  for (const a of record.above ?? []) files.set(a.slot, (await io.store.readText(io.rel(name, sceneFile(a.slot, undefined)))) ?? "");
  const anchored = indexHtml.includes("data-anchor") || [...files.values()].some((t) => t.includes("data-anchor"));
  if (!anchored && !indexHtml.includes('data-track-kind="captions"') && !indexHtml.includes("data-hs-voice")) return false;
  let voices = await Voices.load(io, name, audioOf(doc.getElements(), await filesOf(io, name)));
  let changed = false;
  // The Script's moments, read only when something holds to one (T3.3), of the scenes that play footage; each one's head and speed, which nothing here changes.
  const listed = record.source ? await projectScenes(io, name, record, new Map(doc.getElements().filter((e) => isSceneHost(e.attributes)).map((e) => [e.attributes["data-composition-id"], e]))) : everyLeaf(record);
  const moments = MOMENT_ANCHOR.test(indexHtml) || [...files.values()].some((t) => MOMENT_ANCHOR.test(t)) ? await Moments.load(io, name, { shotsInOrder: listed, source: record.source }) : null;
  const shotOf = (slot: string) => (record.source ? (listed.find((x) => x.slot === slot)?.shot ?? slot) : slot);
  const timed = (list: Leaf[]) => list.map((l) => ({ ...l, ...playOfHtml(files.get(l.slot) ?? "", shotOf(l.slot)) }));

  // The cut: each anchored top-level scene's start on its word or moment.
  const scenes = scenesOf(doc).map((s) => ({ ...s, head: 0, rate: 1 }));
  const lengths = cutLengths(scenes, timed(leaves), voices, moments);
  if (lengths.some((l, i) => Math.abs(l - scenes[i]!.seconds) > 0.0005)) {
    changed = true;
    if (record.source) {
      scenes.forEach((s, i) => doc.setAttribute(s.el.id, "data-duration", String(lengths[i])));
      const root = doc.getRootElements()[0];
      if (root) doc.setAttribute(root.id, "data-duration", String(r3(lengths.reduce((a, b) => a + b, 0))));
      await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
    } else {
      const before = recordSpans(record);
      for (const [i, s] of scenes.entries()) {
        const shot = record.shots.find((x) => x.slot === s.slot);
        if (!shot || Math.abs(shot.seconds - lengths[i]!) < 0.0005) continue;
        // A scene that holds scenes ends where its last one does: that one takes up the change.
        const leaf = isHolding(shot) ? leafUnder(shot, shot.seconds).leaf : shot;
        leaf.seconds = r3(Math.max(MIN, leaf.seconds + lengths[i]! - shot.seconds));
        const at = leaves.find((l) => l.slot === leaf.slot);
        const scene = await openComposition(files.get(leaf.slot) ?? "");
        const root = scene.getRootElements()[0];
        if (root) scene.setAttribute(root.id, "data-duration", String(leaf.seconds));
        files.set(leaf.slot, scene.serialize());
        await io.store.writeText(at?.rel ?? (await sceneRel(io, name, leaf.slot)), files.get(leaf.slot)!);
      }
      resum(record);
      await io.writeRecord(name, record);
      await syncHosts(io, name, record);
      // The sound of a clip above goes with it, but for one that a scene is held to: each would push the other on.
      const sounds = audioOf(doc.getElements(), []).clips;
      const held = new Set(scenes.flatMap((s) => {
        const anchor = parseAnchor(s.el.attributes["data-anchor"]);
        return anchor && !anchor.moment ? familyIn(sounds, anchor.clip).map((c) => c.clip) : [];
      }));
      const rows = new Map([...before].filter(([slot, s]) => s.row !== undefined && !held.has(slot)));
      if (rows.size) {
        await followClipsIn(io, name, rows, recordSpans(record));
        voices = await Voices.load(io, name, audioOf((await io.lookIndex(name)).getElements(), await filesOf(io, name)));
      }
    }
    doc = await io.openIndex(name);
    leaves = await leavesUnder(io, name, record, scenesOf(doc));
  }

  // Cues and camera keyframes on their words and moments, in seconds of their scenes: each leaf by where it starts in the composition.
  const rows = spansWithAbove(record.shots, record.above);
  const above: Leaf[] = (record.above ?? []).map((a) => ({ slot: a.slot, rel: io.rel(name, sceneFile(a.slot, undefined)), start: rows.get(a.slot)!.start, seconds: a.seconds, top: -1, into: 0, last: false }));
  const land = lander(voices, moments, timed([...leaves, ...above]));
  for (const l of [...leaves, ...above]) {
    const html = files.get(l.slot) ?? "";
    if (!html.includes("data-anchor")) continue;
    const scene = await openComposition(html);
    if (placeCues(scene, land, l.start, l.seconds)) {
      changed = true;
      await io.store.writeText(l.rel, scene.serialize());
    }
  }

  // The captions, from the words.
  if (await placeCaptions(io, name, doc, voices)) changed = true;
  return changed;
}

/** A scene's anchored cues on their words or moments, and its camera track laid again round an anchored keyframe. Answers whether anything moved. */
function placeCues(scene: Doc, land: (anchor: AnchorRef) => Landing, sceneStart: number, seconds: number): boolean {
  let moved = false;
  let camera = false;
  for (const el of scene.getElements()) {
    const a = el.attributes;
    if (!a["data-cue"]) continue;
    const head = parseAnchor(a["data-anchor"]);
    const tail = parseAnchor(a["data-anchor-end"]);
    if (!head && !tail) continue;
    let start = Number(a["data-start"] ?? 0) || 0;
    let duration = Number(a["data-duration"] ?? 0) || 0;
    const startAt = head ? land(head).at : null;
    if (startAt !== null) start = r3(Math.min(Math.max(0, seconds - MIN), Math.max(0, startAt - sceneStart)));
    const endAt = tail ? land(tail).at : null;
    if (endAt !== null) duration = r3(Math.max(MIN, Math.min(seconds, endAt - sceneStart) - start));
    if (head && a["data-camera"] !== undefined) camera = true;
    const trimmed = a["data-trimmed-from"] !== undefined;
    if (Math.abs(start - Number(a["data-start"])) > 0.0005 || Math.abs(duration - Number(a["data-duration"])) > 0.0005 || (trimmed && startAt !== null)) {
      scene.setTiming(el.id, { start, duration });
      // Anchored, it plays where its word is, whatever a trim of the head said.
      if (startAt !== null) {
        scene.setAttribute(el.id, "data-trimmed-from", null);
        if (a["data-hidden"] === "trimmed") scene.setAttribute(el.id, "data-hidden", null);
      }
      moved = true;
    }
  }
  if (camera) {
    const keys = scene
      .getElements()
      .filter((e) => e.attributes["data-cue"] === "zoom" && e.attributes["data-camera"] !== undefined && e.attributes["data-hidden"] === undefined)
      .sort((p, q) => Number(p.attributes["data-start"]) - Number(q.attributes["data-start"]));
    keys.forEach((k, i) => {
      const start = Number(k.attributes["data-start"] ?? 0);
      const until = i + 1 < keys.length ? Number(keys[i + 1]!.attributes["data-start"]) : Math.max(seconds, start);
      const duration = r3(Math.max(MIN, until - start));
      if (Math.abs(duration - Number(k.attributes["data-duration"])) > 0.0005) {
        scene.setTiming(k.id, { duration });
        moved = true;
      }
    });
  }
  return moved;
}

/**
 * A file transcribed again (HomeStudio#194): the anchors and caption overrides that name its words by their old ids named by their
 * new, `ids` being old to new. A word with no new id is left as it is, to be flagged as a missing one is. Run before `settle`.
 */
export async function remapWords(io: CompositionFolders, name: string, file: string, ids: ReadonlyMap<string, string | null>): Promise<void> {
  if (![...ids].some(([from, to]) => from !== to)) return;
  const record = await io.record(name).catch(() => null);
  if (!record) return;
  const doc = await io.openIndex(name);
  const clips = audioOf(doc.getElements(), await filesOf(io, name)).clips;
  // A word that came back moves to its new id; one that didn't (null) to an id no transcript holds, so an anchor on it is flagged missing and an override on it is dropped.
  const word = (w: string): string | null => {
    const m = WORD.exec(w);
    const clip = m ? (clips.find((c) => c.id === m[1]) ?? clips.find((c) => c.wordsOf === m[1])) : undefined;
    if (!m || clip?.file !== file || !ids.has(m[2]!)) return w;
    const to = ids.get(m[2]!);
    return to ? `${m[1]}:${to}` : null;
  };
  const moved = (raw: string | undefined) => {
    const a = parseAnchor(raw);
    const w = a && !a.moment ? (word(a.word) ?? `${a.clip}:${GONE_WORD}`) : null;
    return a && w && w !== a.word ? anchorRef(w, a.edge, a.frames) : null;
  };
  const retarget = (d: Doc, attrs: ReturnType<Doc["getElements"]>): boolean => {
    let any = false;
    for (const el of attrs) {
      for (const key of ["data-anchor", "data-anchor-end"]) {
        const ref = moved(el.attributes[key]);
        if (ref) d.setAttribute(el.id, key, ref), (any = true);
      }
    }
    return any;
  };
  const tops = scenesOf(doc);
  let changed = retarget(doc, tops.map((t) => t.el));
  const host = captionHostOf(doc);
  if (host) {
    const o = overridesOf(host.attributes);
    const kept = (list: string[]) => list.map(word).filter((x): x is string => x !== null);
    const next = { ...o, hide: kept(o.hide), breaks: kept(o.breaks), text: Object.fromEntries(Object.entries(o.text).flatMap(([k, v]) => (word(k) === null ? [] : [[word(k), v]]))) };
    if (JSON.stringify(overrideAttributes(next)) !== JSON.stringify(overrideAttributes(o))) {
      for (const [k, v] of Object.entries(overrideAttributes(next))) doc.setAttribute(host.id, k, v);
      changed = true;
    }
  }
  if (changed) await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
  for (const l of await leavesUnder(io, name, record, tops)) {
    const html = (await io.store.readText(l.rel)) ?? "";
    if (!html.includes("data-anchor")) continue;
    const scene = await openComposition(html);
    if (retarget(scene, scene.getElements())) await io.store.writeText(l.rel, scene.serialize());
  }
}

const voicesOf = async (io: CompositionFolders, name: string): Promise<Voices> => Voices.load(io, name, audioOf((await io.lookIndex(name)).getElements(), await filesOf(io, name)));

/** Every word a caption override names, as its recording hears it (see `Voices.heardAs`): read before a recut takes the cut's voices off, for `carryOverrides`. */
export async function overriddenWords(io: CompositionFolders, name: string): Promise<Map<string, { recording: string; at: number; text: string }>> {
  const host = captionHostOf(await io.lookIndex(name));
  const was = new Map<string, { recording: string; at: number; text: string }>();
  if (!host) return was;
  const o = overridesOf(host.attributes);
  const voices = await voicesOf(io, name);
  const said = [CAPTION_LINES, CAPTION_FROM].flatMap((p) => Object.values(captionMapsOf(host.attributes, p)).flatMap((by) => Object.keys(by)));
  for (const id of new Set([...o.hide, ...o.breaks, ...Object.keys(o.text), ...said])) {
    const heard = voices.heardAs(id);
    if (heard) was.set(id, heard);
  }
  return was;
}

/**
 * Caption overrides that name words of voice clips a recut put again on new ones (`recut`: a new clip has a new id, and may be a
 * window of its recording with its own word numbers) follow their words, found by the recording, the time and the text
 * (gig-stress-test 337). A word the new span no longer holds keeps its old name, as an override on a word cut away does. One
 * change, and the captions made again.
 */
export async function carryOverrides(io: CompositionFolders, name: string, was: ReadonlyMap<string, { recording: string; at: number; text: string }>): Promise<void> {
  if (was.size === 0) return;
  const moved = await io.one(name, async () => {
    const doc = await io.openIndex(name);
    const host = captionHostOf(doc);
    if (!host) return false;
    const voices = await voicesOf(io, name);
    const word = (id: string): string => {
      const w = was.get(id);
      return (w && voices.word(id) === null && voices.wordAt(w.recording, w.at, w.text)) || id;
    };
    const o = overridesOf(host.attributes);
    const next = { ...o, hide: o.hide.map(word), breaks: o.breaks.map(word), text: Object.fromEntries(Object.entries(o.text).map(([k, v]) => [word(k), v])) };
    // Translations (405) follow their group's first word too; a group whose first word is cut away keeps its old name, so no group has it.
    const said = renamedCaptionLines(host.attributes, word);
    if (JSON.stringify(overrideAttributes(next)) === JSON.stringify(overrideAttributes(o)) && Object.keys(said).length === 0) return false;
    for (const [k, v] of Object.entries({ ...overrideAttributes(next), ...said })) doc.setAttribute(host.id, k, v);
    await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
    await io.edit(name, `Composition: ${name}, its caption overrides kept on the clips cut again`);
    return true;
  });
  if (moved) await settleCaptions(io, name);
}

/** The root's caption host, if it has one. */
export function captionHostOf(doc: Look): DocElement | undefined {
  return doc.getElements().find((e) => e.attributes["data-track-kind"] === "captions" && e.attributes["data-composition-src"]);
}

/**
 * The captions written again from the words, in the composition's queue, and one follow when they changed: a change to how
 * captions are made (320: never a word before it is said) reaches a composition made before it the first time it plays or
 * renders, not only at its next edit. Nothing at all when they are as made: a composition that isn't a comedian's, its
 * captions as the rail made them before 320, is left as it is (327).
 */
export function settleCaptions(io: CompositionFolders, name: string): Promise<void> {
  return io.one(name, async () => {
    const indexHtml = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
    if (!indexHtml.includes('data-track-kind="captions"')) return;
    const doc = await openComposition(indexHtml);
    const voices = await Voices.load(io, name, audioOf(doc.getElements(), await filesOf(io, name)));
    if (await placeCaptions(io, name, doc, voices)) await io.edit(name, `Composition: ${name}, its captions made again from the words`, { follow: true });
  });
}

/** What in a root plays no picture: what may come after the caption host. */
const SOUND_TAGS = new Set(["audio", "hf-audio-group"]);

/** The captions written again from the words, the host made once a voice has words and kept as long as the cut. Answers whether anything changed. */
async function placeCaptions(io: CompositionFolders, name: string, doc: Doc, voices: Voices): Promise<boolean> {
  const words = voices.heard();
  let host = captionHostOf(doc);
  if (!host && words.length === 0) return false;
  const root = doc.getRootElements()[0];
  const seconds = Number(root?.attributes["data-duration"] ?? 0) || 0;
  const width = Number(root?.attributes["data-width"] ?? 1920);
  const height = Number(root?.attributes["data-height"] ?? 1080);
  let changed = false;
  if (!host) {
    const taken = new Set(doc.getElements().map((e) => e.attributes.id));
    const id = taken.has(CAPTIONS_ID) ? `hs-${CAPTIONS_ID}` : CAPTIONS_ID;
    doc.addElement(root?.id ?? null, 999, `<div id="${id}" data-composition-id="${CAPTIONS_ID}" data-composition-src="${CAPTIONS_SRC}" data-track-kind="captions" data-start="0" data-duration="${r3(seconds)}" data-track-index="5" data-width="${width}" data-height="${height}"${voices.standup ? ` ${CAPTION_REVEAL}="words"` : ""}></div>`);
    host = captionHostOf(doc)!;
    changed = true;
  } else if (Math.abs((Number(host.attributes["data-duration"]) || 0) - seconds) > 0.0005) {
    doc.setTiming(host.id, { duration: r3(seconds) });
    changed = true;
  }
  // Over every scene: the host paints in the root's order (no z-index), so it is moved after any scene or overlay put after it,
  // as cut-bits puts a stack's camera after the voice that made the captions (gig-stress-test 320, seen on 307's walk).
  // Read again: the host as it says now (its length just set), and a host just made among the root's children.
  host = captionHostOf(doc)!;
  const kids = doc.getRootElements()[0]?.children ?? [];
  if (root && kids.slice(kids.findIndex((k) => k.id === host!.id) + 1).some((k) => !SOUND_TAGS.has(k.tag))) {
    doc.removeElement(host.id);
    doc.addElement(root.id, 999, divOf(host.attributes));
    host = captionHostOf(doc)!;
    changed = true;
  }
  if (changed) await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
  // HyperFrames' runtime asks for per-word style overrides wherever there are caption groups; none yet.
  if ((await io.store.readText(io.rel(name, "caption-overrides.json"))) === null) {
    await io.store.writeText(io.rel(name, "caption-overrides.json"), "[]\n");
    changed = true;
  }
  const overrides = overridesOf(host.attributes, voices.standup);
  const rel = io.rel(name, host.attributes["data-composition-src"] ?? CAPTIONS_SRC);
  const html = captionsHtml(groupCaptions(words, overrides), words, overrides, { width, height }, seconds);
  if ((await io.store.readText(rel)) !== html) {
    await io.store.writeText(rel, html);
    changed = true;
  }
  return changed;
}

/** What holds on to each word, by `<clip>:w<n>`: `scene:<slot>`, `cue:<slot>/<id>`, `cue-end:<slot>/<id>`, `camera:<slot>/<id>`. */
export async function anchoredWords(io: CompositionFolders, name: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const add = (anchor: AnchorRef | null, what: string) => anchor && !anchor.moment && out.set(anchor.word, [...(out.get(anchor.word) ?? []), what]);
  const doc = await io.openIndex(name);
  const tops = scenesOf(doc);
  for (const s of tops) add(parseAnchor(s.el.attributes["data-anchor"]), `scene:${s.slot}`);
  // The cues of every scene that plays footage, at any depth.
  for (const l of await leavesUnder(io, name, await io.record(name), tops)) {
    const html = (await io.store.readText(l.rel)) ?? "";
    if (!html.includes("data-anchor")) continue;
    for (const el of (await openComposition(html)).getElements()) {
      const a = el.attributes;
      if (!a["data-cue"] || !a.id) continue;
      add(parseAnchor(a["data-anchor"]), `${a["data-camera"] !== undefined ? "camera" : "cue"}:${l.slot}/${a.id}`);
      add(parseAnchor(a["data-anchor-end"]), `cue-end:${l.slot}/${a.id}`);
    }
  }
  return out;
}

/** The detail with each anchor's state, each scene's hold, and the captions: what the page shows of anchors. */
export async function withAnchors(io: CompositionFolders, name: string, detail: CompositionDetail, record: CompositionRecord, doc: Look): Promise<CompositionDetail> {
  const host = captionHostOf(doc);
  const hosts = new Map(scenesOf(doc).map((s) => [s.slot, s.el.attributes]));
  // The scenes that play footage, at any depth and in the rows above, where they start in the composition: what holds cues, and what a moment is found in.
  const leaves = [...placedLeaves(detail.shotsInOrder), ...(detail.above ?? [])];
  const anchors = [...hosts.values()].some((a) => a["data-anchor"]) || leaves.some((s) => s.elements.some((e) => e.anchor || e.anchorEnd));
  if (!host && !anchors) return { ...detail, captions: null };
  const voices = await Voices.load(io, name, detail.audio);
  const moments = [...hosts.values()].some((a) => parseAnchor(a["data-anchor"])?.moment) || leaves.some((s) => s.elements.some((e) => e.anchor?.moment || e.anchorEnd?.moment)) ? await Moments.load(io, name, { shotsInOrder: leaves, source: detail.source }) : null;
  const land = lander(voices, moments, leaves);
  /** A scene's anchored elements' states, by where it starts in the composition; a holder's scenes, each by its own. */
  const placed = <T extends CompositionShot>(s: T, start: number): T => {
    if (s.scenes) return { ...s, scenes: s.scenes.map((k) => placed(k, start + k.start)) };
    if (!s.elements.some((e) => e.anchor || e.anchorEnd)) return s;
    return {
      ...s,
      elements: s.elements.map((e) => {
        if (!e.anchor && !e.anchorEnd) return e;
        const el = { ...e };
        const head = e.anchor ? parseAnchor(e.anchor.ref) : null;
        const tail = e.anchorEnd ? parseAnchor(e.anchorEnd.ref) : null;
        if (head) el.anchor = stateOf(head, land(head), r3(start + e.start), "outside");
        if (tail) el.anchorEnd = stateOf(tail, land(tail), r3(start + e.start + e.duration), "outside");
        return el;
      }),
    };
  };
  const narrated = detail.shotsInOrder.some((x) => parseAnchor(hosts.get(x.slot)?.["data-anchor"]));
  const shots = await Promise.all(
    detail.shotsInOrder.map(async (s, i) => {
      const out = placed(s, s.start);
      const head = parseAnchor(hosts.get(s.slot)?.["data-anchor"]);
      if (head) {
        const state = stateOf(head, land(head), s.start, "conflict");
        out.anchor = i === 0 ? { ...state, flag: "first" } : state;
      }
      const next = detail.shotsInOrder[i + 1];
      if (next ? parseAnchor(hosts.get(next.slot)?.["data-anchor"]) : narrated) {
        // A scene that holds scenes holds its last one's last frame.
        const last = s.scenes ? (leaves.filter((l) => l.path?.[0] === s.slot).at(-1) ?? s) : s;
        const html = (await io.store.readText(last === s ? io.rel(name, sceneFile(s.slot, hosts.get(s.slot))) : await sceneRel(io, name, last.slot))) ?? "";
        const hold = r3(last.seconds - (await footageSeconds(io, name, record, last.slot, html)));
        if (hold > 0.0005) out.hold = hold;
      }
      return out;
    }),
  );
  return { ...detail, shotsInOrder: shots, ...(detail.above ? { above: detail.above.map((a) => placed(a, a.start)) } : {}), captions: host ? captionTrack(host.attributes, voices.heard(), voices.standup) : null };
}

/**
 * Holds a scene's start, a cue's start or end, or a camera keyframe to a word, or to a moment of the Script
 * (T3.3, a sentence's as its first word), or lets it go (`word` or `moment` null). One change.
 */
export function setAnchor(io: CompositionFolders, name: string, request: SetAnchor): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await io.extendable(name);
    const edge = request.edge ?? "start";
    const frames = request.frames ?? 0;
    if (edge !== "start" && edge !== "end") throw new CompositionError(400, "An anchor holds to a word's start or its end.");
    if (!Number.isInteger(frames) || Math.abs(frames) > 900) throw new CompositionError(400, "An anchor's offset is a whole number of frames, at most 900 either way.");
    if (typeof request.word === "string" && typeof request.moment === "string") throw new CompositionError(400, "An anchor holds to a word or to a moment, not both.");
    if (request.word === undefined && request.moment === undefined) throw new CompositionError(400, "Say the `word` or the `moment` to hold to, or `word` null to let go.");
    // A sentence's id is its first word's: held as that word.
    const word = request.word ?? (request.moment && WORD.test(request.moment) ? request.moment : null);
    const moment = word ? null : (request.moment ?? null);
    const doc = await io.openIndex(name);
    let text: string | null = null;
    let momentSlot: string | null = null;
    if (word !== null) {
      if (!WORD.test(word)) throw new CompositionError(400, `"${word}" isn't a word: <clip>:w<n>, as narration_brief names them.`);
      const voices = await Voices.load(io, name, audioOf(doc.getElements(), await filesOf(io, name)));
      const w = voices.word(word);
      if (!w) throw new CompositionError(400, `"${name}" has no word "${word}": its clip isn't there, or its file has no such word.`);
      text = w.text;
    } else if (moment !== null) {
      const detail = await io.read(name);
      const leaves = placedLeaves(detail.shotsInOrder);
      const l = (await Moments.load(io, name, { shotsInOrder: leaves, source: detail.source })).land(moment, edge, frames, leaves);
      if (l.flag === "missing") throw new CompositionError(400, `"${name}" has no moment "${moment}": \`script\` lists them by id.`);
      text = l.text;
      // The top-level scene it plays in: a scene's start holds only to a moment before it.
      momentSlot = l.slot === null ? null : (leaves.find((x) => x.slot === l.slot)?.path?.[0] ?? l.slot);
    }
    const ref = word !== null ? anchorRef(word, edge, frames) : moment !== null ? anchorRef(`moment:${moment}`, edge, frames) : null;
    let what: string;
    if (request.id === undefined) {
      if (request.end) throw new CompositionError(400, "A scene's end isn't anchored: the next scene's start is.");
      const scenes = scenesOf(doc);
      const at = scenes.findIndex((s) => s.slot === request.slot);
      if (at < 0) throw new CompositionError(404, `"${name}" has no scene "${request.slot}".`);
      if (at === 0 && ref) throw new CompositionError(400, `${request.slot} is the first scene: it always starts at 0.`);
      if (momentSlot !== null && !(scenes.findIndex((s) => s.slot === momentSlot) < at)) throw new CompositionError(400, `A scene's start holds only to a moment of a scene before it: "${moment}" plays in ${momentSlot}.`);
      doc.setAttribute(scenes[at]!.el.id, "data-anchor", ref);
      await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
      what = `${request.slot}'s start`;
    } else {
      const { doc: scene, rel, el } = await cueElement(io, name, request.slot, request.id);
      if (request.end && el.attributes["data-camera"] !== undefined) throw new CompositionError(400, "A camera keyframe lasts until the next one: only its start is anchored.");
      scene.setAttribute(el.id, request.end ? "data-anchor-end" : "data-anchor", ref);
      await io.store.writeText(rel, scene.serialize());
      what = `${request.id}'s ${request.end ? "end" : "start"}`;
    }
    return io.editRead(name, `Composition: ${name}, ${what} ${ref ? `held to ${ref} ("${text}")` : `let go of its ${request.moment === null ? "moment" : "word"}`}`);
  });
}

/** The owner's caption overrides changed (HomeStudio#106): words hidden or shown again, a word's own text, breaks. One change. */
export function editCaptions(io: CompositionFolders, name: string, edit: CaptionEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    await io.extendable(name);
    const doc = await io.openIndex(name);
    const host = captionHostOf(doc);
    if (!host) throw new CompositionError(409, `"${name}" has no captions yet: they come with a voice's words.`);
    const o = overridesOf(host.attributes);
    const ids = [...Object.keys(edit.hide ?? {}), ...Object.keys(edit.text ?? {}), ...Object.keys(edit.breaks ?? {})];
    const bad = ids.find((id) => !WORD.test(id));
    if (bad) throw new CompositionError(400, `"${bad}" isn't a word: <clip>:w<n>.`);
    const toggle = (list: string[], changes: Record<string, boolean> | undefined) => {
      const set = new Set(list);
      for (const [id, on] of Object.entries(changes ?? {})) if (on) set.add(id);
      else set.delete(id);
      return [...set];
    };
    o.hide = toggle(o.hide, edit.hide);
    o.breaks = toggle(o.breaks, edit.breaks);
    for (const [id, text] of Object.entries(edit.text ?? {})) {
      if (text === null || text.trim() === "") delete o.text[id];
      else if (text.length > 200) throw new CompositionError(400, "A word's own text is at most 200 characters.");
      else o.text[id] = text.trim();
    }
    for (const [k, v] of Object.entries(overrideAttributes(o))) doc.setAttribute(host.id, k, v);
    await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
    return io.editRead(name, `Composition: ${name}, captions: ${ids.join(", ")}`);
  });
}
