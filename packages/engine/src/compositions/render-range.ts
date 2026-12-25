import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrandKit, CaptionGroup, CaptionStyle, RenderRange } from "@homestudio/contract/api";
import { captionStyleFor, endCardHtml, withRootFonts, wordsOf } from "../looks";
import { CAPTION_STYLE, captionsHtml, overridesOf, type CaptionWord } from "./captions";
import { MADE } from "../store";
import { r3 } from "./record";
import { isSceneHost, startsOf } from "./root";

/**
 * Rendering part of a composition (a range, `from` to `to` in its seconds). HyperFrames renders a root
 * from its 0 and has no start of its own to give it, so a render of a range plays a **range root**: the
 * root it would have rendered (`index.html`, or a format's), its clips moved earlier so the range's
 * first scene starts at 0, and its length the range's.
 *
 * - **It starts on a scene.** A scene's host can't start before 0 (HyperFrames plays it from its own 0
 *   then), so the range root starts where the first scene still playing at `from` starts. What comes
 *   before `from` (`head`, at most that scene's length) is cut off the render afterwards; a range from a
 *   scene's start has none. HyperFrames draws and decodes every frame up to `from` all the same, so a
 *   scene that began more than `HEAD_MAX` s before `from` (a stack's one camera scene is as long as the
 *   set) is wound instead, as a track that crosses the start is: the range root starts at `from` and the
 *   scene plays a copy of its file whose timeline and footage start later (`windMedia`).
 * - **Sound keeps its own times.** An audio or video clip that began earlier starts at 0 with its
 *   `data-media-start` on by what it skipped (`windMedia`): HyperFrames plays a clip that starts before
 *   0 from the clip's own start.
 * - **A track that crosses the start plays from its moment.** The caption track (any host that isn't a
 *   scene's) starts at 0 and plays a copy of its file whose timeline is wound on by what was cut; the
 *   root's own timeline is wound on the same way.
 * - **Nothing else plays.** A clip that ends by `from` or starts at `to` goes; HyperFrames ends the
 *   render at the root's length, so what plays on past `to` is cut there.
 * - **A look dresses it** (514), when the range has one: its captions are written again in the brand's caption
 *   style (`restyleCaptions`), the root loads the brand's fonts, and with `endSeconds` the brand's end card (its own,
 *   else the stock one) plays after `to` for that long: every clip that would play on past `to` ends there (the
 *   voice and the captions among them), so nothing is heard or shown under the card.
 */

/** A clip of the root: an element timed on its timeline, and its closing tag when it holds nothing. */
const CLIP = /<([a-zA-Z][\w-]*)\b[^<>]*>(?:<\/\1>)?/g;
const ATTR = /\s([a-zA-Z_:][-\w:.]*)="([^"]*)"/g;
const attrsOf = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(ATTR)].map((m) => [m[1]!, m[2]!]));
const setAttr = (tag: string, name: string, value: string): string =>
  new RegExp(`\\s${name}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`(\\s${name}=)"[^"]*"`), `$1"${value}"`) : tag.replace(/^<([a-zA-Z][\w-]*)/, `<$1 ${name}="${value}"`);

/** The most a range may start after the scene playing at its `from` starts, before that scene's file is wound instead of played from its start. */
const HEAD_MAX = 10;

const MEDIA = /<(?:video|audio)(?=[\s>])[^<>]*>/g;
const numbered = (value: string | undefined): boolean => value === undefined || Number.isFinite(Number(value));
const num = (value: string | undefined, or: number): number => (value !== undefined && Number.isFinite(Number(value)) ? Number(value) : or);

/**
 * A scene's file can be wound if it holds footage and sound on plain numbers and no scene of its own,
 * which `windMedia` can't move, and no framed path (Auto's, `homestudioCues.frame`) or cue elements outside the cue
 * runtime: those read their times from the footage's frames, which the wound footage and a wound timeline would both
 * shift (ticket 325). A scene the cue runtime plays (`homestudioCues.timeline`) is rebased instead (`windCues`, ticket 432).
 * ponytail: a scene holding scenes (a group) still starts at its own start; wind its holders' files too to lift that.
 */
export function windable(text: string): boolean {
  if (/data-composition-src=|\bdata-hs-frame=|\bdata-hs-fit=|homestudioCues\.(?:frame|fit)\(/.test(text)) return false;
  if (/\bdata-cue=/.test(text) && !cueRuntime(text)) return false;
  return [...text.matchAll(MEDIA)].every((m) => numbered(attrsOf(m[0])["data-start"]));
}

/** Whether a scene's timeline is the cue runtime's, which places its footage frames from the footage's `data-media-start`. */
const cueRuntime = (text: string): boolean => /homestudioCues\.timeline\(/.test(text);

const CUE = /<[a-zA-Z][\w-]*\b[^<>]*\bdata-cue="[^"]*"[^<>]*>/g;

/**
 * Moves a scene file's cue elements (camera keys among them) `by` seconds earlier, for a scene whose footage `windMedia`
 * wound on by as much: the cue runtime reads the footage's new media start, so its scene second 0 is the range's first
 * frame and its cues must say their seconds from there. A key before the range keeps its place before 0, so it still
 * sets the view the range starts on; the range opens on that view (`openFramed`).
 */
export function windCues(text: string, by: number): string {
  return openFramed(
    text.replace(CUE, (tag) => {
      const start = attrsOf(tag)["data-start"];
      return numbered(start) && start !== undefined ? setAttr(tag, "data-start", String(r3(Number(start) - by))) : tag;
    }),
  );
}

/** A camera key that starts this soon after a range's first frame is the one it opens on. */
const OPENING = 0.5;

/**
 * A range opens on its framing (two-new-shows 433): the camera key on at its first frame (a key's second `at`, 0 for a wound
 * scene, the cut-off head for one played from its start, 436) shows its view there, its blend from the key before snapped to its
 * end, and a key starting within `OPENING` s after it is that key, from `at` and without a blend, so a render doesn't zoom in
 * over its first frames.
 */
export function openFramed(text: string, at = 0): string {
  const keys = [...text.matchAll(CUE)]
    .map((m) => ({ tag: m[0], a: attrsOf(m[0]) }))
    .filter(({ a }) => (a["data-camera"] !== undefined || (a["data-cue"] === "zoom" && a["data-blend"] !== undefined)) && a["data-hidden"] === undefined && numbered(a["data-start"]))
    .map((k) => ({ ...k, start: num(k.a["data-start"], 0) }))
    .sort((x, y) => x.start - y.start);
  const open = keys.find((k) => k.start > at + 1e-6 && k.start <= at + OPENING) ?? keys.filter((k) => k.start <= at + 1e-6).at(-1);
  if (!open) return text;
  let tag = setAttr(open.tag, "data-blend", "0");
  if (open.start > at) {
    tag = setAttr(tag, "data-start", String(r3(at)));
    if (open.a["data-duration"] !== undefined) tag = setAttr(tag, "data-duration", String(r3(num(open.a["data-duration"], 0) + open.start - at)));
  }
  return text.replace(open.tag, tag);
}

/**
 * Winds a scene file's footage and sound on by `by` seconds: a clip that began earlier starts at 0, `data-media-start`
 * on by what it would have played (a scene second plays `data-playback-rate` footage seconds), so HyperFrames
 * decodes only the range's frames, and one that ended plays a moment.
 */
export function windMedia(text: string, by: number): string {
  return text.replace(MEDIA, (tag) => {
    const a = attrsOf(tag);
    if (!numbered(a["data-start"])) return tag;
    const start = num(a["data-start"], 0) - by;
    if (start >= 0) return setAttr(tag, "data-start", String(r3(start)));
    const skipped = -start;
    const left = a["data-duration"] === undefined ? Infinity : num(a["data-duration"], Infinity) - skipped;
    // Over before the range: it plays nothing, a moment long at the start.
    if (left <= 0) return setAttr(setAttr(tag, "data-start", "0"), "data-duration", "0.001");
    let out = setAttr(setAttr(tag, "data-start", "0"), "data-media-start", String(r3(num(a["data-media-start"], 0) + skipped * num(a["data-playback-rate"], 1))));
    if (left !== Infinity) out = setAttr(out, "data-duration", String(r3(left)));
    // ponytail: a fade-in that was under way at the range's start is dropped, not shortened.
    return a["data-fade-in"] === undefined ? out : setAttr(out, "data-fade-in", "0");
  });
}

/** The library recording a footage or sound tag plays: its `data-hs-recording`, else its `refs/library/` path. */
const recordingOf = (a: Record<string, string>): string | undefined => a["data-hs-recording"] ?? a.src?.match(/(?:^|\/)refs\/library\/(.+)$/)?.[1];

/**
 * Moves each footage and sound tag of a recording in `shifts` on by its seconds in its file (`data-media-start`), never
 * before the file's start: a stack's clips put in sync at a range's middle (two-new-shows 437). A cue runtime's scene reads
 * its head from its footage's media start, so its data track stays on the picture.
 */
export function shiftMedia(text: string, shifts: Record<string, number> | undefined): string {
  if (!shifts || !Object.keys(shifts).length) return text;
  return text.replace(MEDIA, (tag) => {
    const a = attrsOf(tag);
    const d = shifts[recordingOf(a) ?? ""];
    if (!d || !numbered(a["data-media-start"])) return tag;
    return setAttr(tag, "data-media-start", String(r3(Math.max(0, num(a["data-media-start"], 0) + d))));
  });
}

/** Winds a composition's timeline on by `by` seconds: whatever asks for its time t gets its time t + by. Put after the script that makes it. */
export function windOn(id: string, by: number): string {
  return `<script>
      // A render of part of the composition (HomeStudio's range root): this timeline plays from ${r3(by)} s on.
      (function () {
        var id = ${JSON.stringify(id)}, by = ${r3(by)}, t = window.__timelines && window.__timelines[id];
        if (!t) return;
        var w = window.gsap.timeline({ paused: true });
        if (t.duration() > by) w.add(t.tweenFromTo(by, t.duration(), { ease: "none" }), 0);
        else t.progress(1);
        window.__timelines[id] = w;
      })();
    </script>`;
}

export interface RangeRoot {
  html: string;
  /** Where the range root starts, in the composition's seconds: `from`, or the start of the scene playing at `from`. */
  start: number;
  /** Each host that crossed the start, which plays a copy of its file wound on by `by` (`windOn`). */
  wound: { src: string; id: string; by: number }[];
  /** Each scene playing at `from` that isn't wound, and its second there: the cut-off head it opens framed on (`openFramed`, 436). */
  opens: { src: string; at: number }[];
}

/** Each sound tag of the root playing a file in `sounds` plays the file it names instead (510: a cut's cleaned sound); the root's own scenes are left as they are. */
export function playSounds(text: string, sounds: Record<string, string> | undefined): string {
  if (!sounds || !Object.keys(sounds).length) return text;
  return text.replace(/<audio(?=[\s>])[^<>]*>/g, (tag) => {
    const src = attrsOf(tag).src;
    return src !== undefined && sounds[src] ? setAttr(tag, "src", sounds[src]) : tag;
  });
}

/** Each footage tag of a recording in `pictures` plays the file it names instead (511: a cut's cleaned picture). Put after `shiftMedia`, which knows the recording by the tag's own src. */
export function playPictures(text: string, pictures: Record<string, string> | undefined): string {
  if (!pictures || !Object.keys(pictures).length) return text;
  return text.replace(/<video(?=[\s>])[^<>]*>/g, (tag) => {
    const file = pictures[recordingOf(attrsOf(tag)) ?? ""];
    return file ? setAttr(tag, "src", file) : tag;
  });
}

const unescapeAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function parseCaptions(text: string, host: Record<string, string>) {
  const transcript = /^\s*const TRANSCRIPT = (.*);$/m.exec(text)?.[1];
  const root = /<div id="captions-root"[^<>]*>/.exec(text)?.[0];
  if (!transcript || !root) return null;
  const a = attrsOf(root);
  const words = JSON.parse(transcript) as CaptionWord[];
  const groups: CaptionGroup[] = [...text.matchAll(/<div class="caption-group" id="captions-([^"]*)" data-in="([^"]*)" data-out="([^"]*)">(.*)<\/div>$/gm)].map((m) => ({
    id: m[1]!,
    start: Number(m[2]),
    end: Number(m[3]),
    words: [...m[4]!.matchAll(/\sdata-word="([^"]*)"/g)].map((w) => unescapeAttr(w[1]!)),
    text: "",
  }));
  const { words: _each, ...o } = overridesOf(Object.fromEntries(Object.entries(host).map(([k, v]) => [k, unescapeAttr(v)])));
  const each = /\sdata-said="0"/.test(text);
  return {
    words,
    groups,
    overrides: { ...o, ...(each ? { words: true } : {}) },
    size: { width: num(a["data-width"], 1920), height: num(a["data-height"], 1080) },
    duration: num(a["data-duration"], 0),
  };
}

/**
 * Drops words in `out` stretches from a captions file (`captionsHtml`'s): a `TRANSCRIPT` word or group word whose
 * middle, minus the host's `data-start`, falls inside an `out` stretch goes, and emptied groups go.
 */
export function dropCaptionWords(text: string, host: Record<string, string>, out: readonly { from: number; to: number }[]): string {
  if (!out.length) return text;
  const parsed = parseCaptions(text, host);
  if (!parsed) return text;
  const hostStart = num(host["data-start"], 0);
  const dropped = (w: CaptionWord) => {
    const mid = (w.start + w.end) / 2 - hostStart;
    return out.some((o) => mid >= o.from && mid <= o.to);
  };
  const words = parsed.words.filter((w) => !dropped(w));
  const kept = new Set(words.map((w) => w.id));
  if (kept.size === parsed.words.length && parsed.groups.every((g) => g.words.every((id) => kept.has(id)))) return text;
  const groups = parsed.groups
    .map((g) => ({ ...g, words: g.words.filter((id) => kept.has(id)) }))
    .filter((g) => g.words.length > 0);
  return captionsHtml(groups, words, parsed.overrides, parsed.size, parsed.duration);
}

/**
 * A captions file (`captionsHtml`'s) written again in `style` (514: a range's look), from what it holds: its words (`TRANSCRIPT`),
 * its groups and their words, its size and length; the host's overrides (`host`, its attributes as written) as they are, and
 * word by word when it was. The source's own file is never written: the range plays this copy.
 */
export function restyleCaptions(text: string, host: Record<string, string>, style: CaptionStyle): string {
  const parsed = parseCaptions(text, host);
  if (!parsed) return text;
  return captionsHtml(parsed.groups, parsed.words, { ...parsed.overrides, style }, parsed.size, parsed.duration);
}

/** The range root of a root's text (see above); `tail` seconds after `to` (a look's end card, 514), when every clip playing on past `to` ends there. */
export function rangeRoot(html: string, range: RenderRange, canWind: (src: string) => boolean = () => false, tail = 0): RangeRoot {
  const { from, to } = range;
  const tags = [...html.matchAll(CLIP)].map((m) => ({ match: m[0], name: m[1]!, attrs: attrsOf(m[0]) }));
  const root = tags.find((t) => t.attrs["data-composition-id"] !== undefined);
  const clips = tags.filter((t) => t !== root && t.attrs["data-start"] !== undefined);
  const startOf = startsOf(clips.map((c) => c.attrs));
  const timed = new Map(
    clips.map((c) => {
      const raw = Number(c.attrs["data-start"]);
      const start = Number.isFinite(raw) ? raw : c.attrs.id ? startOf(c.attrs.id) : 0;
      const length = Number(c.attrs["data-duration"]);
      return [c.match, { start, end: Number.isFinite(length) ? start + length : Infinity }] as const;
    }),
  );
  const isScene = (a: Record<string, string>) => isSceneHost(a);
  // A scene begun long before from, whose file can be wound, doesn't pull the start back to it.
  const winds = (c: (typeof clips)[number]) => from - timed.get(c.match)!.start > HEAD_MAX && canWind(c.attrs["data-composition-src"] ?? "");
  const start = r3(Math.min(from, ...clips.filter((c) => isScene(c.attrs) && timed.get(c.match)!.start < from && timed.get(c.match)!.end > from && !winds(c)).map((c) => timed.get(c.match)!.start)));
  const end = r3(to - start);
  const wound: RangeRoot["wound"] = [];
  const opens = clips
    .filter((c) => isScene(c.attrs) && c.attrs["data-composition-src"] && timed.get(c.match)!.start <= from && timed.get(c.match)!.end > from && !winds(c))
    .map((c) => ({ src: c.attrs["data-composition-src"]!, at: r3(from - timed.get(c.match)!.start) }));
  // With a tail, a clip still playing at `to` ends there: nothing of the range plays under what comes after it.
  const held = (tag: string): string => {
    if (tail <= 0) return tag;
    const a = attrsOf(tag);
    const at = num(a["data-start"], 0);
    const length = a["data-duration"] === undefined ? Infinity : num(a["data-duration"], Infinity);
    return at + length > end + 1e-6 ? setAttr(tag, "data-duration", String(r3(Math.max(0.001, end - at)))) : tag;
  };
  let out = html.replace(CLIP, (match: string, name: string) => {
    if (root && match === root.match) return setAttr(match, "data-duration", String(r3(end + tail)));
    const at = timed.get(match);
    if (!at) return match;
    if (at.end <= from || at.start >= to) {
      // A clip holding nothing goes; one holding something stays, after the range root ends.
      return match.endsWith(`</${name}>`) ? "" : setAttr(match, "data-start", String(r3(end + tail + 1)));
    }
    return held(placed(match, name, at));
  });
  function placed(match: string, name: string, at: { start: number; end: number }): string {
    const attrs = attrsOf(match);
    const media = name === "audio" || name === "video";
    if (at.start >= start) return setAttr(match, "data-start", String(r3(at.start - start)));
    // HyperFrames (0.8.106) plays a clip that starts before 0 from its own start, so it is wound here.
    if (media) return windMedia(setAttr(match, "data-start", String(at.start)), start);
    // Crossing the start: at 0, for what's left of it.
    let tag = setAttr(match, "data-start", "0");
    if (at.end !== Infinity) tag = setAttr(tag, "data-duration", String(r3(at.end - start)));
    const src = attrs["data-composition-src"];
    if (src) {
      const copy = `${MADE}/range/${src}`;
      wound.push({ src, id: attrs["data-composition-id"] ?? attrs.id ?? "", by: r3(start - at.start) });
      tag = setAttr(tag, "data-composition-src", copy);
    }
    return tag;
  }
  const id = root?.attrs["data-composition-id"];
  if (id && start > 0) out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `    ${windOn(id, start)}\n  </body>`) : `${out}\n${windOn(id, start)}\n`;
  return { html: out, start, wound, opens };
}

/** The brand a range's look names, as the render needs it (514): the kit, its own end card's text (null: the stock one) and its picture's file. */
export interface RangeDress {
  brand: BrandKit;
  card: string | null;
  picture: string | null;
}

/** Where the end card a range's look puts on goes in its root, and its file. */
const LOOK_END = "hs-range-look-end";

/** `child` put last inside the root (the element that says the composition's id and plays no file), so it paints over the rest. */
function intoRoot(html: string, child: string): string {
  const open = /<div\b(?=[^<>]*\bdata-composition-id=)(?![^<>]*\bdata-composition-src=)[^<>]*>/.exec(html);
  if (!open) throw new Error("The root to dress has no composition element.");
  let depth = 0;
  for (const m of html.slice(open.index).matchAll(/<div\b[^<>]*>|<\/div>/g)) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (depth === 0) {
      const at = open.index + m.index!;
      return html.slice(0, at) + child + html.slice(at);
    }
  }
  throw new Error("The root to dress isn't closed.");
}

/**
 * Writes the range root of the root `entry` in a composition's folder beside it, as `<entry>.range.html`
 * (git-ignored, like a format's), with each wound copy under `homestudio-made/range/`. Answers the root to render,
 * what to cut off its start, and the files to remove once the render ends. A range with a look is dressed in `dress` (514).
 */
export async function writeRangeRoot(folder: string, entry: string, range: RenderRange, dress?: RangeDress): Promise<{ entry: string; head: number; files: string[] }> {
  if (range.look && !dress) throw new Error(`The range is dressed in "${range.look.brand}", which this render wasn't given.`);
  const look = range.look && dress ? dress : null;
  const tail = look ? (range.look?.endSeconds ?? 0) : 0;
  const html = await readFile(path.join(folder, entry), "utf8");
  // The caption host's file, written again in the brand's caption style for a look.
  const captionHost = [...html.matchAll(CLIP)].map((m) => attrsOf(m[0])).find((a) => a["data-track-kind"] === "captions" && a["data-composition-src"]);
  const style = look ? captionStyleFor(look.brand) : null;
  const dressed = (src: string, text: string) => {
    if (!captionHost || src !== captionHost["data-composition-src"]) return text;
    const trimmed = range.out?.length ? dropCaptionWords(text, captionHost, range.out) : text;
    return style ? restyleCaptions(trimmed, captionHost, style) : trimmed;
  };
  // The scene files that can be wound, read once: the root decides from them where it starts.
  const texts = new Map<string, string>();
  for (const [, src] of html.matchAll(/data-composition-src="([^"]+)"/g)) {
    const file = path.join(folder, src!);
    if (!texts.has(src!) && existsSync(file)) texts.set(src!, await readFile(file, "utf8"));
  }
  const made = rangeRoot(html, range, (src) => texts.has(src) && windable(texts.get(src)!), tail);
  made.html = playPictures(playSounds(shiftMedia(made.html, range.shifts), range.sounds), range.pictures);
  if (look && captionHost) made.html = made.html.replace(/<[a-zA-Z][\w-]*\b[^<>]*\bdata-track-kind="captions"[^<>]*>/, (tag) => setAttr(tag, CAPTION_STYLE, JSON.stringify(style).replace(/&/g, "&amp;").replace(/"/g, "&quot;")));
  if (look) made.html = withRootFonts(made.html, look.brand);
  for (const file of Object.values(range.sounds ?? {})) if (!existsSync(path.join(folder, file))) throw new Error(`The cleaned sound ${file} isn't there now: run Clean sound on the cut again.`);
  const files: string[] = [];
  // A scene that isn't wound but plays a shifted recording plays a shifted copy of its file; the one playing at `from` opens framed there (436).
  // ponytail: a scene's own scenes (a group's) aren't shifted, opened framed or given their cleaned picture.
  for (const [src, text] of texts) {
    if (made.wound.some((w) => w.src === src) || !made.html.includes(`data-composition-src="${src}"`)) continue;
    const opens = made.opens.find((o) => o.src === src);
    const moved = dressed(src, playPictures(shiftMedia(opens ? openFramed(text, opens.at) : text, range.shifts), range.pictures));
    if (moved === text) continue;
    // A name in the root's HTML: forward slashes on every system (764).
    const copy = path.posix.join(MADE, "range", src);
    await mkdir(path.dirname(path.join(folder, copy)), { recursive: true });
    await writeFile(path.join(folder, copy), moved);
    files.push(copy);
    made.html = made.html.split(`data-composition-src="${src}"`).join(`data-composition-src="${copy}"`);
  }
  for (const { src, id, by } of made.wound) {
    const file = path.join(folder, src);
    if (!existsSync(file)) continue;
    const text = dressed(src, playPictures(shiftMedia(windMedia(texts.get(src) ?? (await readFile(file, "utf8")), by), range.shifts), range.pictures));
    // The cue runtime's scene is rebased: its footage and cues start the range at its second 0, and its timeline isn't wound.
    // Every other scene's timeline is wound, inside the scene's own element, after its scripts: its timeline is made by then.
    const wound = cueRuntime(text)
      ? windCues(text, by)
      : /<\/div>\s*<\/template>\s*$/.test(text)
        ? text.replace(/<\/div>(\s*<\/template>\s*)$/, `  ${windOn(id, by)}\n  </div>$1`)
        : text.replace(/<\/template>/, `${windOn(id, by)}\n</template>`);
    const copy = path.join(folder, MADE, "range", src);
    await mkdir(path.dirname(copy), { recursive: true });
    await writeFile(copy, wound);
    files.push(path.posix.join(MADE, "range", src));
  }
  // The brand's end card after the range's end (its own, else the stock one), its picture copied beside it as a look's is.
  if (look && tail > 0) {
    const end = r3(range.to - made.start);
    const rootAttrs = attrsOf(/<div\b(?=[^<>]*\bdata-composition-id=)(?![^<>]*\bdata-composition-src=)[^<>]*>/.exec(made.html)?.[0] ?? "");
    const size = { width: num(rootAttrs["data-width"], 1920), height: num(rootAttrs["data-height"], 1080) };
    let picture: string | null = null;
    if (look.picture) {
      picture = path.posix.join(MADE, "range", "look", path.basename(look.picture));
      await mkdir(path.join(folder, path.dirname(picture)), { recursive: true });
      await copyFile(look.picture, path.join(folder, picture));
      files.push(picture);
    }
    const card = path.posix.join(MADE, "range", `${LOOK_END}.html`);
    await mkdir(path.join(folder, path.dirname(card)), { recursive: true });
    await writeFile(path.join(folder, card), endCardHtml(LOOK_END, size, tail, look.brand, wordsOf(look.brand, { brand: look.brand.id }), picture, look.card));
    files.push(card);
    made.html = intoRoot(made.html, `<div id="${LOOK_END}" data-composition-id="${LOOK_END}" data-composition-src="${card}" data-track-kind="graphics" data-track-index="0" data-start="${end}" data-duration="${r3(tail)}"></div>`);
  }
  const root = entry.replace(/\.html$/, ".range.html");
  await writeFile(path.join(folder, root), made.html);
  files.push(root);
  return { entry: root, head: r3(range.from - made.start), files };
}
