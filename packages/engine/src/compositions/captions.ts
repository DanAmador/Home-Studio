import type { CaptionGroup, CaptionStyle, CaptionTrack } from "@homestudio/contract/api";
import { readFileSync } from "node:fs";
import { fontCss } from "../offline";
import { programFile } from "../program-root";
import { r3 } from "./record";

/**
 * A composition's captions (HomeStudio#106): what it shows of its voice clips' words, on the rail, as
 * the `embedded-captions` skill lays a rail out (`references/rail.md`, `caption-grouping.md`).
 *
 * - **Derived, every time.** Groups are made from the words whenever they change: a group breaks at a
 *   pause of 0.5 s, a sentence's end, a comma and 0.25 s, six words or 2.5 s; a word left alone joins
 *   its neighbour; a group comes in with its first word and goes 0.6 s after its last (or 50 ms
 *   before the next), envelops its words and is on screen 0.5 s or more (unless only a pause is either side
 *   of it to join across). Words keep their own times.
 * - **Never a word before it is said** (gig-stress-test 320), in a comedian's composition (327): a group's words come on one by one, each
 *   at its own start, and stay until the group goes. No join crosses a pause, so a line after a laugh, the
 *   punchline, starts a group of its own. A word not said yet takes no room (323): each line's box fits the
 *   words said on it so far, the first line's place fixed, a line full before the next begins (never balanced
 *   again, so no word shown moves to another line; one coming in moves its own line by half its width, as it is centred).
 *   Every other composition keeps the rail as it was (327): a group whole, in 80 ms before its first word, its lines balanced.
 *   Which a composition is: its host's `data-reveal` ("words" or "groups"), else words where a voice is of a recording prepped
 *   with the stand-up recipe (`anchors.ts`).
 * - **Names as the bill spells them** (323): a capitalised word that is a near spelling of a name on the run's
 *   cast ("Junie" for Juni, "Bean" for Ben) is shown as the cast spells it.
 * - **Only overrides are kept**, on the root's caption host: words hidden (`data-caption-hide`, still
 *   heard), words shown as other text (`data-caption-text`, JSON by word id), and breaks
 *   (`data-caption-breaks`, the words a group starts at).
 * - **Every language** (speaks-languages 404, ADR 0008): a group's words in another language sit on the host as
 *   `data-caption-lines-<language>` (JSON by the group's first word id), and on its line in `captions.html` as
 *   `data-text-<language>`, which the language pass puts in place of its words: shown whole for the group's own time, never
 *   word by word, as a translation has no word times. A group with none plays its own words there. A group broken again
 *   starts at another word, so it has no words in that language until they're written again.
 * - **One caption track.** The host (`data-track-kind="captions"`) plays `compositions/captions.html`
 *   over the whole cut, so a group may cross a scene's cut; its inline `TRANSCRIPT` and `.caption-group`
 *   / `.word` markup are what HyperFrames Studio's caption editor reads. The rail places itself by the
 *   frame's shape (a container query), so every format's copy lays it out for its own: the lower third
 *   in a wide frame, about a third of the way up in a tall one, inside title-safe in both.
 */

/** A word as captions read it: `<clip>:w<n>`, as heard, in seconds of the composition. */
export interface CaptionWord {
  id: string;
  text: string;
  start: number;
  end: number;
}

export interface CaptionOverrides {
  hide?: readonly string[];
  text?: Readonly<Record<string, string>>;
  breaks?: readonly string[];
  /** How the rail is dressed (`data-caption-style`, prep-recipes#178); the rail's own look when absent. */
  style?: CaptionStyle;
  /** Each word comes on at its own start (320), for a comedian's composition (327); a group comes in whole when absent. */
  words?: boolean;
  /** Each group's words in another language, by language and the group's first word id (404). */
  lines?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export const CAPTIONS_ID = "captions";
export const CAPTIONS_SRC = "compositions/captions.html";
/** The host attribute that says how a group's words come on (327): "words" one by one, "groups" whole; absent, as `overridesOf` is told. */
export const CAPTION_REVEAL = "data-reveal";

const LEAD = 0.08;
const LINGER = 0.6;
const BEFORE_NEXT = 0.05;
const MIN_ON = 0.5;
const PAUSE = 0.5;
/**
 * A word heard longer than this is taken to end here when the pause after it is measured: a transcriber stretches the
 * word before a laugh over the laugh ("mother." 1.26 s, "enough." 2.43 s on a real set), which would hide the pause.
 * ponytail: the voice's own silence is the laugh; the recording's sounds track (Laughter) isn't read here, the ceiling
 * is a laugh the comedian talks over.
 */
const HELD = 1;
const COMMA_PAUSE = 0.25;
const MAX_WORDS = 6;
const MAX_SPAN = 2.5;
const EPS = 1e-9;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
const COMMA = /[,;:]["'”’)\]]*$/;

/** Where a word's speech ends, as far as a pause after it goes. */
const said = (w: CaptionWord) => Math.min(w.end, w.start + HELD);

/**
 * The names on a run's cast (313: "host: Nathan; comedians: Juni, Kira, Rocco, Ben"), each as the cast spells it; a name of
 * two words is each of its words (427: "host: Omar Calder" spells Omar and Calder), as they are heard apart.
 */
export function castNames(cast: string): string[] {
  const names = cast.split(/[;\n]/).flatMap((part) => part.replace(/^[^:,]*:/, "").split(/,|&|\band\b|\s+/));
  return [...new Set(names.map((n) => n.trim()).filter((n) => /^\p{L}[\p{L}'’-]{2,}$/u.test(n)))];
}

/** A word as it sounds, near enough (427): "th" said as "t", a doubled letter said once ("Nagan" and "Natthan" sound near Nathan). */
const sounded = (word: string) => word.replace(/th/g, "t").replace(/(\p{L})\1+/gu, "$1");

/** Edits from one word to the other: letters added, dropped or changed. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/**
 * A word as the cast spells it (323), only when it is clearly one of its names: capitalised, the same first letter, and
 * for a name of four letters or fewer one letter added or dropped ("Junie" for Juni, "Bean" for Ben, never "Dad" or
 * "Mark"), for a longer one at most one edit below seven letters and two from seven ("Natthan" for Nathan, never "Dad" for
 * David nor "Racer" for Rocco, gig-stress-test 325). The same holds of how the two sound (427: "Nagan" for Nathan, as
 * "Nagan" and "Natan" are one letter apart). Its possessive and the punctuation round it are kept.
 */
export function spelledAsCast(text: string, names: readonly string[]): string {
  const m = /^(\P{L}*)(\p{L}[\p{L}'’-]*?)((?:['’]s)?)(\P{L}*)$/u.exec(text);
  const word = m?.[2] ?? "";
  if (!m || names.length === 0 || word.length < 3 || word[0] === word[0]!.toLowerCase()) return text;
  const near = (a: string, b: string) => {
    const d = editDistance(a, b);
    return b.length <= 4 ? d === 1 && a.length !== b.length : d <= (Math.max(a.length, b.length) < 7 ? 1 : 2);
  };
  const a = word.toLowerCase();
  // A name on the cast is that name, never another one near it.
  const name = names.find((n) => n.toLowerCase() === a) ?? names.find((n) => {
    const b = n.toLowerCase();
    return a[0] === b[0] && (near(a, b) || near(sounded(a), sounded(b)));
  });
  if (name === word) return text;
  return name ? `${m[1]}${name}${m[3]}${m[4]}` : text;
}

/**
 * The words a caption must never show (427): slurs a transcriber may hear in something else (Parakeet heard a name as one),
 * kept as data, a word a line in `never-captioned.txt`; a word with an s or es after it is the word too.
 */
export const NEVER_CAPTIONED: readonly string[] = readFileSync(programFile("neverCaptioned"), "utf8")
  .split("\n")
  .map((line) => line.trim().toLowerCase())
  .filter((line) => line && !line.startsWith("#"));

const lettersOf = (text: string) => text.toLowerCase().replace(/[^\p{L}]+/gu, "");

/**
 * The words a composition's `captions.html` shows (its `TRANSCRIPT`: what is shown, hidden words left out, the owner's text in place)
 * that are on `never`, each with when it's said in the composition; only those said from `range.from` to `range.to` when given.
 */
export function neverCaptioned(html: string, never: readonly string[] = NEVER_CAPTIONED, range?: { from: number; to: number } | null): { text: string; start: number }[] {
  let shown: { text: string; start: number }[] = [];
  try {
    shown = JSON.parse(/const TRANSCRIPT = (.*);$/m.exec(html)?.[1] ?? "[]") as typeof shown;
  } catch {
    // Captions that don't read show nothing to check.
  }
  const words = new Set(never);
  return shown
    .filter((w) => !range || (w.start >= range.from && w.start < range.to))
    .filter((w) => {
      const said = lettersOf(String(w.text));
      return said !== "" && (words.has(said) || words.has(said.replace(/e?s$/, "")));
    })
    .map((w) => ({ text: String(w.text), start: w.start }));
}

/** What a render says of such words (427), in plain words for whoever posts it, or null when there are none. The word is shown by its first letter. */
export function neverCaptionedWarning(found: readonly { text: string; start: number }[]): string | null {
  if (found.length === 0) return null;
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const masked = (text: string) => {
    const said = text.replace(/[^\p{L}]+/gu, "");
    return said.slice(0, 1) + "*".repeat(Math.max(0, said.length - 1));
  };
  const listed = found.slice(0, 3).map((w) => `"${masked(w.text)}" at ${clock(w.start)}`).join(", ") + (found.length > 3 ? `, and ${found.length - 3} more` : "");
  const one = found.length === 1;
  return `Its captions show ${one ? "a word" : `${found.length} words`} that must never be posted: ${listed}. The words step may have heard ${one ? "it" : "them"} wrong: correct or hide ${one ? "it" : "them"} in the captions before this goes out.`;
}

interface Run {
  words: CaptionWord[];
  /** It starts at a break the owner made: never joined to the run before it. */
  forced: boolean;
}

/** The words grouped as the rail shows them, hidden words left out (but still counted as heard). */
export function groupCaptions(words: readonly CaptionWord[], overrides: CaptionOverrides): CaptionGroup[] {
  const hide = new Set(overrides.hide ?? []);
  const breaks = new Set(overrides.breaks ?? []);
  const heard = [...words].sort((a, b) => a.start - b.start);
  const visible = (run: Run) => run.words.filter((w) => !hide.has(w.id));
  // Where a word ends as a pause after it goes: a stretched word taken to end 1 s in only where words come on one by one (320, 327).
  const said_ = overrides.words ? said : (w: CaptionWord) => w.end;

  // Runs over every word heard: a hidden word is still a breath of the speech.
  let runs: Run[] = [];
  heard.forEach((w, i) => {
    const run = runs.at(-1);
    const prev = heard[i - 1];
    const gap = prev ? w.start - said_(prev) : Infinity;
    const shown = run ? visible(run).length : 0;
    const breaks_ =
      !run ||
      !prev ||
      breaks.has(w.id) ||
      gap >= PAUSE - EPS ||
      SENTENCE_END.test(prev.text) ||
      (COMMA.test(prev.text) && gap >= COMMA_PAUSE - EPS) ||
      (!hide.has(w.id) && shown >= MAX_WORDS) ||
      w.end - run.words[0]!.start > MAX_SPAN + EPS;
    if (breaks_) runs.push({ words: [w], forced: !!run && breaks.has(w.id) });
    else run.words.push(w);
  });

  // A word left alone joins the run before it, else the one after it, unless a pause or a sentence's end parts them.
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    if (visible(run).length !== 1) continue;
    const prev = runs[i - 1];
    const next = runs[i + 1];
    const last = (r: Run) => r.words.at(-1)!;
    if (prev && !run.forced && run.words[0]!.start - said_(last(prev)) < PAUSE - EPS && !SENTENCE_END.test(last(prev).text)) {
      prev.words.push(...run.words);
      runs.splice(i--, 1);
    } else if (next && !next.forced && next.words[0]!.start - said_(last(run)) < PAUSE - EPS && !SENTENCE_END.test(last(run).text)) {
      next.words.unshift(...run.words);
      next.forced = run.forced;
      runs.splice(i--, 1);
    }
  }
  runs = runs.filter((r) => visible(r).length > 0);

  // Timed, and a group too short on screen joined to its neighbour until none is; word by word never across a pause (a laugh): one that can't join stays short.
  const joins = (a: number, b: number) => !overrides.words || runs[b]!.words[0]!.start - said(runs[a]!.words.at(-1)!) < PAUSE - EPS;
  for (;;) {
    const timed = overrides.words ? timesOf(runs.map(visible), 0, said) : timesOf(runs.map(visible), LEAD);
    let into = -1;
    const short = timed.findIndex((t, i) => {
      if (t.end - t.start >= MIN_ON - EPS) return false;
      into = i + 1 < runs.length && joins(i, i + 1) ? i + 1 : i > 0 && joins(i - 1, i) ? i - 1 : -1;
      return into >= 0;
    });
    if (short < 0) {
      return timed.map((t, i) => {
        const shown = visible(runs[i]!);
        return { id: `cg-${i}`, start: t.start, end: t.end, words: shown.map((w) => w.id), text: shown.map((w) => overrides.text?.[w.id] ?? w.text).join(" ") };
      });
    }
    const [a, b] = [Math.min(short, into), Math.max(short, into)];
    runs.splice(a, 2, { words: [...runs[a]!.words, ...runs[b]!.words], forced: runs[a]!.forced });
  }
}

/**
 * Each group's window: in `lead` before its first word (never before the last went; word by word none, never before it, 320), out
 * 0.6 s after its last or 50 ms before the next comes in, never before its last word ends (by `ends`: word by word, a word stretched
 * over a laugh ends 1 s in, so its group never hangs through the silence after it); with a lead, one too short with room before it
 * comes in earlier.
 */
function timesOf(groups: CaptionWord[][], lead: number, ends: (w: CaptionWord) => number = (w) => w.end): { start: number; end: number }[] {
  let gone = 0;
  return groups.map((g, i) => {
    const first = g[0]!;
    const last = g.at(-1)!;
    const next = groups[i + 1]?.[0];
    const start = Math.min(first.start, Math.max(gone, first.start - lead, 0));
    let end = ends(last) + LINGER;
    if (next) end = Math.max(ends(last), Math.min(end, next.start - lead - BEFORE_NEXT));
    const early = lead > 0 && end - start < MIN_ON ? Math.max(gone, 0, Math.min(start, end - MIN_ON)) : start;
    gone = end;
    return { start: r3(early), end: r3(end) };
  });
}

/** The owner's overrides, as the caption host keeps them. */
export interface Overrides {
  hide: string[];
  text: Record<string, string>;
  breaks: string[];
  style?: CaptionStyle;
  words?: boolean;
  lines?: Record<string, Record<string, string>>;
}

/** The host attribute a caption style is kept in, as JSON. */
export const CAPTION_STYLE = "data-caption-style";

const HEX = /^#[0-9a-f]{3,8}$/i;
/** A font family the stylesheet can name: letters, digits and spaces, nothing that ends a declaration. */
export const FONT_FAMILY = /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/;

/**
 * A caption style as it is kept, every field checked, and anything that could not be written into a stylesheet
 * (a colour that isn't hex, a family with a quote in it) left out, so a hand-edited host never breaks the rail.
 * Undefined for none.
 */
export function captionStyleOf(raw: unknown): CaptionStyle | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const hex = (v: unknown) => (typeof v === "string" && HEX.test(v) ? v : undefined);
  const style: CaptionStyle = {};
  if (typeof r.font === "string" && FONT_FAMILY.test(r.font)) style.font = r.font;
  if (hex(r.colour)) style.colour = hex(r.colour);
  if (hex(r.lit)) style.lit = hex(r.lit);
  if (hex(r.shadow)) style.shadow = hex(r.shadow);
  if (r.box === false) style.box = false;
  else if (hex(r.box)) style.box = hex(r.box);
  if (r.upper === true) style.upper = true;
  if (r.now === true) style.now = true;
  if (typeof r.scale === "number" && r.scale >= 0.5 && r.scale <= 2) style.scale = r.scale;
  return Object.keys(style).length ? style : undefined;
}

/** The host attributes a language's group words are kept in: `data-caption-lines-<language>`, JSON by first word id (404). */
export const CAPTION_LINES = "data-caption-lines-";

/** Each language's group words on the host (404), by language; a value that isn't a JSON object of strings is none. */
export const captionLinesOf = (host: Readonly<Record<string, string>> | undefined) => captionMapsOf(host, CAPTION_LINES);

/**
 * What a group's own words were when its translation was written (405): `data-caption-from-<language>`, JSON by the same first
 * word id. A group whose words differ now has a translation that may no longer fit; one with none here reads as not stale.
 */
export const CAPTION_FROM = "data-caption-from-";

/** The attributes of the translations, `lines` and `from`, with each group key renamed by `word`: only those a key changed in (405: a recut's id renames). */
export function renamedCaptionLines(host: Readonly<Record<string, string>>, word: (id: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const prefix of [CAPTION_LINES, CAPTION_FROM])
    for (const [language, by] of Object.entries(captionMapsOf(host, prefix))) {
      if (Object.keys(by).every((k) => word(k) === k)) continue;
      out[prefix + language] = JSON.stringify(Object.fromEntries(Object.entries(by).map(([k, v]) => [word(k), v] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
    }
  return out;
}

/** A prefixed family of host attributes as maps by language, each a JSON object of strings by first word id; a value that isn't one is none. */
export function captionMapsOf(host: Readonly<Record<string, string>> | undefined, prefix: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [key, value] of Object.entries(host ?? {})) {
    if (!key.startsWith(prefix)) continue;
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const kept = Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== "");
      if (kept.length) out[key.slice(prefix.length)] = Object.fromEntries(kept);
    } catch {
      continue;
    }
  }
  return out;
}

/** The host's overrides; its words come on one by one as its `data-reveal` says, else as `words` (a comedian's composition, 327). */
export function overridesOf(host: Readonly<Record<string, string>> | undefined, words = false): Overrides {
  const list = (v: string | undefined) => (v ?? "").split(/\s+/).filter(Boolean);
  let text: Record<string, string> = {};
  try {
    const parsed = JSON.parse(host?.["data-caption-text"] ?? "{}") as unknown;
    if (parsed && typeof parsed === "object") text = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  } catch {
    text = {};
  }
  let style: CaptionStyle | undefined;
  try {
    style = captionStyleOf(JSON.parse(host?.[CAPTION_STYLE] ?? "null"));
  } catch {
    style = undefined;
  }
  const reveal = host?.[CAPTION_REVEAL];
  const lines = captionLinesOf(host);
  return {
    hide: list(host?.["data-caption-hide"]),
    text,
    breaks: list(host?.["data-caption-breaks"]),
    ...(style ? { style } : {}),
    ...((reveal === "words" || reveal === "groups" ? reveal === "words" : words) ? { words: true } : {}),
    ...(Object.keys(lines).length ? { lines } : {}),
  };
}

/** The overrides as the host's attributes, each null (taken away) when empty. */
export function overrideAttributes(o: Overrides): Record<string, string | null> {
  return {
    "data-caption-hide": o.hide.length ? [...o.hide].sort().join(" ") : null,
    "data-caption-text": Object.keys(o.text).length ? JSON.stringify(Object.fromEntries(Object.entries(o.text).sort())) : null,
    "data-caption-breaks": o.breaks.length ? [...o.breaks].sort().join(" ") : null,
  };
}

/** The captions as the page shows them. */
export function captionTrack(host: Readonly<Record<string, string>>, words: readonly CaptionWord[], standup = false): CaptionTrack {
  const o = overridesOf(host, standup);
  return { src: host["data-composition-src"] ?? CAPTIONS_SRC, hidden: host["data-hidden"] !== undefined, groups: groupCaptions(words, o), hide: o.hide, text: o.text, breaks: o.breaks };
}

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

/** The caption host's sub-composition: every group in order, each word its own entry with its own times. */
export function captionsHtml(groups: readonly CaptionGroup[], words: readonly CaptionWord[], o: CaptionOverrides, size: { width: number; height: number }, seconds: number): string {
  const byId = new Map(words.map((w) => [w.id, w]));
  const shown = (id: string) => o.text?.[id] ?? byId.get(id)!.text;
  const lit = !!o.style?.lit;
  const now = lit && !!o.style?.now;
  const each = !!o.words;
  const transcript = groups.flatMap((g) => g.words.map((id) => ({ id, text: shown(id), start: r3(byId.get(id)!.start), end: r3(byId.get(id)!.end) })));
  const markup = groups
    .map((g) => {
      // A word's times are its own (`data-word-start`/`-end`): `data-start` would make it a clip of its own, shown only while it's said.
      // Word by word, `data-said="0"` until the word is said (320): it takes no room in the line until then (323).
      const inner = g.words.map((id) => `<span class="word" data-word="${escapeAttr(id)}" data-word-start="${r3(byId.get(id)!.start)}" data-word-end="${r3(byId.get(id)!.end)}"${each ? ' data-said="0"' : ""}${lit ? ' data-lit="0"' : ""}>${escapeText(shown(id))}</span>`).join(" ");
      // Its words in other languages (404): the language pass shows them whole in place of these.
      const said = Object.keys(o.lines ?? {})
        .sort()
        .flatMap((l) => (o.lines![l]![g.words[0]!] ? [` data-text-${l}="${escapeAttr(o.lines![l]![g.words[0]!]!)}"`] : []))
        .join("");
      return `    <div class="caption-group" id="${CAPTIONS_ID}-${g.id}" data-in="${g.start}" data-out="${g.end}"><span class="caption-line"${said}>${inner}</span></div>`;
    })
    .join("\n");
  const at = groups.map((g) => ({ id: `${CAPTIONS_ID}-${g.id}`, in: g.start, out: g.end }));
  return `<template id="${CAPTIONS_ID}">
  <div id="${CAPTIONS_ID}-root" data-composition-id="${CAPTIONS_ID}" data-start="0" data-duration="${r3(seconds)}" data-width="${size.width}" data-height="${size.height}">
${o.style?.font ? `    <style>${fontImport(o.style.font)}</style>\n` : ""}    <style>
${each ? WORDS_RAIL : GROUPS_RAIL}${o.style ? styleRules(o.style, each) : ""}    </style>
${markup}
    <script>
      // Written by HomeStudio from the voice's words (HomeStudio#106): edit the words or the overrides, not this file.
      const TRANSCRIPT = ${JSON.stringify(transcript)};
      (function () {
        const groups = ${JSON.stringify(at)};
        const tl = window.gsap.timeline({ paused: true });
        for (const g of groups) {
          const el = document.getElementById(g.id);
          if (!el) continue;
          const fade = Math.min(0.2, (g.out - g.in) / 4);
          tl.set(el, { visibility: "visible" }, g.in);
          tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: fade, ease: "power1.out", immediateRender: false }, g.in);
          tl.to(el, { opacity: 0, duration: fade, ease: "power1.in" }, g.out - fade);
          tl.set(el, { visibility: "hidden" }, g.out);${
            each
              ? `
          // Each word on as it is said, and on until its group goes (320)${lit ? (now ? ", lit while it is the word being said" : ", lit as it comes (prep-recipes#178)") : ""}.
          for (const w of el.querySelectorAll(".word")) tl.set(w, { attr: { "data-said": "1"${lit ? ', "data-lit": "1"' : ""} } }, Math.max(g.in, Number(w.getAttribute("data-word-start")) || 0));${now ? UNLIT : ""}`
              : lit
                ? `
          // Each word lit as it is said, and lit ${now ? "until the next is said" : "until its group goes (prep-recipes#178)"}.
          for (const w of el.querySelectorAll(".word")) tl.set(w, { attr: { "data-lit": "1" } }, Math.max(g.in, Number(w.getAttribute("data-word-start")) || 0));${now ? UNLIT : ""}`
                : ""
          }
        }
        window.__timelines["${CAPTIONS_ID}"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

/** Only the word being said lit (`now`): each goes back as the next is said; the group's last stays lit until it goes. */
const UNLIT = `
          const ws = el.querySelectorAll(".word");
          for (let i = 0; i + 1 < ws.length; i++) tl.set(ws[i], { attr: { "data-lit": "0" } }, Math.max(g.in, Number(ws[i + 1].getAttribute("data-word-start")) || 0));`;

const AT = `#${CAPTIONS_ID}-root`;
/** The rail as it was before 320, for every composition but a comedian's (327): a group whole, its lines balanced, sat on its bottom. */
const GROUPS_RAIL = `      /* The rail (embedded-captions' rail.md): one group at a time, centred in the lower third, inside title-safe; two lines balanced, never one word left dangling. */
      ${AT} { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; pointer-events: none; container-type: size; }
      ${AT} .caption-group { position: absolute; left: 10%; right: 10%; bottom: 11%; display: flex; justify-content: center; visibility: hidden; opacity: 0; }
      ${AT} .caption-line { max-width: 100%; padding: 0.16em 0.5em 0.2em; border-radius: 0.3em; background: rgba(0, 0, 0, 0.42); color: #fff; font: 600 4.5cqh/1.25 sans-serif; text-align: center; text-wrap: balance; text-shadow: 0 0.04em 0.18em rgba(0, 0, 0, 0.6); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
      /* A square frame: a little higher. */
      @container (max-aspect-ratio: 5/4) { ${AT} .caption-group { bottom: 16%; } ${AT} .caption-line { font-size: min(4.5cqh, 5.5cqw); } }
      /* A tall frame (9:16): about 600–700 px of 1920 up, clear of a platform's own buttons. */
      @container (max-aspect-ratio: 3/4) { ${AT} .caption-group { bottom: 34%; } ${AT} .caption-line { font-size: min(4.5cqh, 6.4cqw); } }
`;
/** The rail word by word (320, 323), a comedian's. */
const WORDS_RAIL = `      /* The rail (embedded-captions' rail.md): one group at a time, centred in the lower third, inside title-safe. The group hangs from its top, so its first line never moves as more come (323), and each line is its own box round the words on it (an inline line, cloned at each break): never wider than what is said. */
      ${AT} { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; pointer-events: none; container-type: size; }
      ${AT} .caption-group { position: absolute; left: 10%; right: 10%; top: 75%; text-align: center; visibility: hidden; opacity: 0; }
      ${AT} .caption-line { padding: 0.16em 0.5em 0.2em; border-radius: 0.3em; background: rgba(0, 0, 0, 0.42); color: #fff; font: 600 4.5cqh/1.55 sans-serif; text-shadow: 0 0.04em 0.18em rgba(0, 0, 0, 0.6); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
      /* A square frame: a little higher. */
      @container (max-aspect-ratio: 5/4) { ${AT} .caption-group { top: 70%; } ${AT} .caption-line { font-size: min(4.5cqh, 5.5cqw); } }
      /* A tall frame (9:16): its first line where one line always sat, about 1300 px of 1920 down (the lower third), the next below it, above a platform's own buttons at the bottom. */
      @container (max-aspect-ratio: 3/4) { ${AT} .caption-group { top: 68%; } ${AT} .caption-line { font-size: min(4.5cqh, 6.4cqw); } }
      /* A word not said yet isn't there at all: neither it nor the room it would take shows what comes next (320, 323). */
      ${AT} .word[data-said="0"] { display: none; }
`;

/**
 * The rules a caption style adds after the rail's own (prep-recipes#178): the rail's place and its sizes per frame shape
 * are kept, scaled, and only how the letters look changes; a said word takes the lit colour. A family is loaded from
 * Google Fonts for the studio's player, and the renderer fetches it by its name either way.
 */
function styleRules(style: CaptionStyle, each: boolean): string {
  const at = `#${CAPTIONS_ID}-root`;
  const k = style.scale ?? 1;
  const size = (n: number) => r3(n * k);
  const line: string[] = [];
  // A box on each line, word by word, needs the room of its padding between lines (323); bare letters, and one box round balanced lines, sit closer.
  if (style.font) line.push(`font-family: "${style.font}", sans-serif; font-weight: 400; letter-spacing: 0.01em; line-height: ${style.box === false || !each ? 1.12 : 1.45}`);
  if (style.colour) line.push(`color: ${style.colour}`);
  if (style.box === false) line.push("background: none; padding: 0 0.1em");
  else if (style.box) line.push(`background: ${style.box}`);
  if (style.upper) line.push("text-transform: uppercase");
  if (style.shadow) line.push(`text-shadow: 0.06em 0.07em 0 ${style.shadow}, 0 0 0.35em rgba(0, 0, 0, 0.35)`);
  else if (style.box === false) line.push("text-shadow: 0 0.04em 0.25em rgba(0, 0, 0, 0.85)");
  const rules = [
    `      ${at} .caption-line { ${[...line, `font-size: ${size(4.5)}cqh`].join("; ")}; }`,
    `      @container (max-aspect-ratio: 5/4) { ${at} .caption-line { font-size: min(${size(4.5)}cqh, ${size(5.5)}cqw); } }`,
    `      @container (max-aspect-ratio: 3/4) { ${at} .caption-line { font-size: min(${size(4.5)}cqh, ${size(6.4)}cqw); } }`,
    ...(style.lit ? [`      ${at} .word[data-lit="1"] { color: ${style.lit}; }`] : []),
  ];
  return `${rules.join("\n")}\n`;
}

/** Some families loaded for the studio's player and the renderer: the ones the app ships as faces of their own, any other by name from Google Fonts (`offline.ts`, 699). */
export const fontImport = (...families: string[]): string => fontCss(families);
