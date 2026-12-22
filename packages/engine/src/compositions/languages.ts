import type { CompositionDetail, CompositionLine, CompositionLines, LineEdit } from "@homestudio/contract/api";
import { isStyled, keepStyling } from "@homestudio/contract/styled";
import { aboutOf, withAbout } from "./about";
import { CAPTION_FROM, CAPTION_LINES, CAPTIONS_SRC, captionLinesOf, captionMapsOf } from "./captions";
import { CompositionError, type CompositionFolders, type CompositionRecord, type ShotRecord } from "./record";

/**
 * A composition's languages (ADR 0008): one composition keeps its words in each, as it keeps its formats. Its own
 * language's words are its elements' text; another's sit on the same element as `data-text-<language>`, and any other
 * attribute's value in it as `data-<name>-<language>`. An element of one language only says `data-language`. Rendering
 * a language runs `languageScene` over each scene before the format pass (`formats.ts`). The caption track's groups are
 * lines too (404): their words in another language sit on the caption host (`captions.ts`).
 */

/** A language tag as a composition keeps it: a BCP 47 tag, lowercased, so it can end an attribute's name. */
export const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/;

/** Its languages, its own first: `composition.json`'s, else the page's own (`<html lang>`, `en` until said). */
export function languagesOf(record: CompositionRecord, html: string): string[] {
  return record.languages?.length ? record.languages : [aboutOf(html, "").language.toLowerCase()];
}

const STOPWORDS: Record<string, string> = {
  en: "the and is are was to of in that it you for with this have not but on they we",
  de: "der die das und ist nicht ich ein eine zu mit den dem auf für sie wir es auch aber von",
  es: "el la los las y es que de en un una por con no para lo se su pero como más",
  fr: "le la les et est que de des un une pour pas vous je nous dans qui sur avec ce mais",
};

/** The language a run of spoken words is in, by counting each language's common words; null unless one leads by `lead` times the next (clearly, unless said). Parakeet's transcript doesn't record it. ponytail: de/en/es/fr only. */
export function detectLanguage(words: string[], lead = 1.5): string | null {
  const heard = words.map((w) => w.toLowerCase().replace(/[^\p{L}]/gu, ""));
  const scores = Object.entries(STOPWORDS).map(([tag, list]) => {
    const set = new Set(list.split(" "));
    return [tag, heard.filter((w) => set.has(w)).length] as const;
  }).sort((a, b) => b[1] - a[1]);
  const [best, next] = scores;
  return best![1] >= 2 && best![1] > next![1] && best![1] >= lead * next![1] ? best![0] : null;
}

/** A composition that says no language yet speaks the one these words are in; one a person set stays. Writes only index.html, in the change the caller makes. */
export async function speakWords(io: CompositionFolders, name: string, words: string[]): Promise<void> {
  const spoken = detectLanguage(words);
  if (!spoken) return;
  const html = (await io.store.readText(io.rel(name, "index.html"))) ?? "";
  if (!/<html\b[^>]*\blang="[^"]+"/i.test(html)) await io.store.writeText(io.rel(name, "index.html"), withAbout(html, { ...aboutOf(html, name), language: spoken }));
}

const indexOf = async (io: CompositionFolders, name: string) => (await io.store.readText(io.rel(name, "index.html"))) ?? "";

/** Adds a language it keeps words in; only `composition.json` changes. One change Undo takes back. */
export function addLanguage(io: CompositionFolders, name: string, language: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const tag = String(language ?? "").trim().toLowerCase();
    if (!LANGUAGE_TAG.test(tag)) throw new CompositionError(400, `"${language}" isn't a language tag, such as es, de or pt-br.`);
    const now = languagesOf(record, await indexOf(io, name));
    if (now.includes(tag)) throw new CompositionError(409, `"${name}" speaks ${tag} already.`);
    record.languages = [...now, tag];
    await io.writeRecord(name, record);
    await io.ignoreCopies();
    return io.editRead(name, `Composition: ${name}, speaks ${tag} too`);
  });
}

/**
 * Takes a language away; its own can't be. Only `composition.json` changes: the words kept in it stay on their elements,
 * playing nowhere, and come back with the language. Back to one language, it renders under today's names again.
 */
export function removeLanguage(io: CompositionFolders, name: string, language: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const tag = String(language ?? "").toLowerCase();
    const now = languagesOf(record, await indexOf(io, name));
    if (tag === now[0]) throw new CompositionError(409, `${tag} is "${name}"'s own language, the one its words are written in.`);
    if (!now.includes(tag)) throw new CompositionError(404, `"${name}" doesn't speak ${tag}.`);
    const left = now.filter((l) => l !== tag);
    if (left.length > 1) record.languages = left;
    else delete record.languages;
    await io.writeRecord(name, record);
    return io.editRead(name, `Composition: ${name}, no longer speaks ${tag}`);
  });
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");

/** An element holding only text: its tag, its attributes as written and its text. */
// Its text may carry inline markup (<br>, <span>, <b>…): it still reads as one line, `<br>` a new line in it.
const INLINE = "br|span|b|i|em|strong|small|u|mark|a|sub|sup";
const TEXT_ONLY = new RegExp(`<([a-zA-Z][\\w-]*)((?:\\s[^<>]*)?)>((?:[^<]|<\\/?(?:${INLINE})\\b[^<>]*>)*)<\\/\\1\\s*>`, "g");
/** Tags that are part of a line's text, never a line of their own. */
const INLINE_TAGS = new Set(INLINE.split("|"));
/** What a person reads in an element's inner HTML: its tags gone, `<br>` a line break. */
const wordsOf = (inner: string) => decode(inner.replace(/<br\b[^<>]*>/gi, "\n").replace(/<[^<>]*>/g, "")).replace(/[ \t]*\n[ \t]*/g, "\n").trim();
/** Words as an element holds them: escaped, a line break a `<br>`. */
const htmlOf = (words: string) => words.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").split("\n").join("<br>");
const WORDS_FOR_TAG: Record<string, string> = { h1: "Title", h2: "Subtitle", h3: "Heading", h4: "Heading", p: "Text", li: "Item", figcaption: "Caption", button: "Button", a: "Link", label: "Label", blockquote: "Quote" };
/** A line's label for the UI: its role from its id's last word (`title-kicker`) or its class, else its tag, else "Text". */
function labelOf(tag: string, attrs: Record<string, string>, caption: boolean): string {
  const word = (w: string | undefined) => (w && /^[a-z][a-z-]*$/i.test(w) && !/^(hf|el|node|div|txt|text|root|card|safe|center|stage)$/i.test(w) ? w.replace(/-/g, " ") : undefined);
  const role = word(attrs.id?.split("-").pop()) ?? word(attrs.class?.split(/\s+/).find((c) => word(c))) ?? (caption ? "caption" : WORDS_FOR_TAG[tag.toLowerCase()] ?? "Text");
  return role.charAt(0).toUpperCase() + role.slice(1);
}
/** Elements whose text is never words on the picture. */
const NOT_WORDS = new Set(["script", "style", "title", "template", "textarea", "option"]);

function attributesOf(written: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of written.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*"([^"]*)")?/g)) out[m[1]!.toLowerCase()] = decode(m[2] ?? "");
  return out;
}

/** The scene files a file hosts, its own scenes' (`compositions/…`) only: a composition put inside this one keeps its own lines. */
const scenesOf = (html: string) => [...new Set([...html.matchAll(/\bdata-composition-src="(compositions\/[^"]+)"/g)].map((m) => m[1]!))].filter((s) => !s.includes(".."));

/** The root's caption host's attributes as written, if it has one. */
const captionHost = (index: string) => {
  const tag = /<[a-zA-Z][^<>]*\sdata-track-kind="captions"[^<>]*>/.exec(index)?.[0];
  return tag ? attributesOf(tag.replace(/^<[a-zA-Z][\w-]*/, "").replace(/\/?>$/, "")) : undefined;
};

/** A caption group in `captions.html` as `captionsHtml` writes it: where it comes on, and its words with their ids. */
const GROUP = /<div class="caption-group"[^<>]*\sdata-in="([\d.]+)"[^<>]*>([\s\S]*?)<\/div>/g;
const WORD = /<span class="word" data-word="([^"]*)"[^<>]*>([^<]*)<\/span>/g;
/** Seconds as a clock: `0:04`, `1:02`. */
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * The caption track's groups as lines (404), each known by its first word's id: its own words what's shown of the voice's,
 * another language's from the host's `data-caption-lines-<language>`. Read from the track's file, written from the words.
 */
function voiceLines(captions: string, src: string, host: Record<string, string>, own: string, others: string[]): CompositionLine[] {
  const said = captionLinesOf(host);
  const from = captionMapsOf(host, CAPTION_FROM);
  return [...captions.matchAll(GROUP)].flatMap(([, at, inner]) => {
    const words = [...inner!.matchAll(WORD)];
    if (!words.length) return [];
    const id = decode(words[0]![1]!);
    const text: Record<string, string> = { [own]: words.map((w) => decode(w[2]!)).join(" ") };
    for (const l of others) if (said[l]?.[id]) text[l] = said[l][id]!;
    // Changed (405): its own words are not what the translation was written from. A translation with no record of it reads as current.
    const stale = others.filter((l) => text[l] !== undefined && from[l]?.[id] !== undefined && from[l][id] !== text[own]);
    return [{ src, id, element: null, label: `Voice ${clock(Number(at))}`, kind: "voice" as const, at: Number(at), text, missing: others.filter((l) => text[l] === undefined), stale }];
  });
}

/** The files of its authored scenes, at any depth: their text elements are lines, beside every scene's captions. */
function authoredFiles(shots: ShotRecord[], out = new Set<string>()): Set<string> {
  for (const s of shots) {
    if (s.authored) out.add(`compositions/${s.slot}.html`);
    if (s.scenes) authoredFiles(s.scenes, out);
  }
  return out;
}

/**
 * Its lines, scene by scene in the order `index.html` hosts them: every cue caption, and in an authored scene every
 * element holding only text (no cue's). A line is found by its `data-hf-id`, which the SDK writes on every element
 * of a file it writes; an element without one isn't listed. And each group of the caption track, where it has one.
 */
// ponytail: card text is found only as text-only elements of authored scenes; 382 widens it (a look's bound text, mixed markup).
async function linesOf(io: CompositionFolders, name: string, record: CompositionRecord, index: string, languages: string[]): Promise<CompositionLine[]> {
  const [own, ...others] = languages as [string, ...string[]];
  const authored = authoredFiles(record.shots);
  const lines: CompositionLine[] = [];
  const seen = new Set<string>();
  const host = captionHost(index);
  const captions = host ? (host["data-composition-src"] ?? CAPTIONS_SRC) : undefined;
  const visit = async (src: string, depth: number) => {
    if (seen.has(src) || depth > 20) return;
    seen.add(src);
    const html = await io.store.readText(io.rel(name, src));
    if (html === null) return;
    if (src === captions) return void lines.push(...voiceLines(html, src, host!, own, others));
    for (const [, tag, written, inner] of html.matchAll(TEXT_ONLY)) {
      if (NOT_WORDS.has(tag!.toLowerCase()) || INLINE_TAGS.has(tag!.toLowerCase())) continue;
      const attrs = attributesOf(written!);
      const id = attrs["data-hf-id"] ?? (attrs.id ? `#${attrs.id}` : undefined);
      const words = wordsOf(inner!);
      if (!id || !words) continue;
      const kind = attrs["data-cue"] === "caption" ? "caption" : attrs["data-cue"] === undefined && (authored.has(src) || attrs["data-var-text"] !== undefined) ? "text" : null;
      if (!kind) continue;
      const text: Record<string, string> = { [own]: words };
      for (const l of others) if (attrs[`data-text-${l}`]?.trim()) text[l] = attrs[`data-text-${l}`]!;
      lines.push({ src, id, element: attrs.id ?? null, label: labelOf(tag!, attrs, kind === "caption"), kind, text, missing: others.filter((l) => text[l] === undefined), stale: [], ...(isStyled(inner!) ? { styled: true, markup: inner! } : {}) });
    }
    for (const inner of scenesOf(html)) await visit(inner, depth + 1);
  };
  for (const src of scenesOf(index)) await visit(src, 0);
  return lines;
}

/** Its languages and its lines with each language's words, and how many lines each language has no words for. */
export async function lines(io: CompositionFolders, name: string): Promise<CompositionLines> {
  const record = await io.record(name);
  const index = await indexOf(io, name);
  const languages = languagesOf(record, index);
  const found = await linesOf(io, name, record, index, languages);
  return { languages, lines: found, missing: Object.fromEntries(languages.slice(1).map((l) => [l, found.filter((line) => line.missing.includes(l)).length])) };
}

/**
 * Sets one line's words in one language: its own language's are its text, another's its `data-text-<language>`; ""
 * takes another language's words away, so it plays its own's there again. One change Undo takes back.
 */
export function setLine(io: CompositionFolders, name: string, edit: LineEdit): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const index = await indexOf(io, name);
    const languages = languagesOf(record, index);
    const language = String(edit.language ?? "").toLowerCase();
    if (!languages.includes(language)) throw new CompositionError(404, `"${name}" doesn't speak ${edit.language}: it speaks ${languages.join(", ")}. Add the language first.`);
    if (typeof edit.text !== "string" || edit.text.length > 2000) throw new CompositionError(400, "A line's words are text of at most 2000 characters.");
    const line = (await linesOf(io, name, record, index, languages)).find((l) => l.src === edit.src && l.id === edit.id);
    if (!line) throw new CompositionError(404, `"${name}" has no line ${edit.id} in ${edit.src}.`);
    const words = edit.text.trim();
    const own = language === languages[0];
    if (own && line.kind === "voice") throw new CompositionError(409, `A caption group's words in ${language} are what the voice says: change them in the captions (edit_captions) or the transcript.`);
    if (own && !words) throw new CompositionError(400, `A line's words in its own language (${language}) can't be empty: take the element out instead.`);
    if ((line.text[language] ?? "") === words) return io.read(name);
    if (line.kind === "voice") {
      // On the caption host, by the group's first word: the captions are written again from it as the edit settles.
      const doc = await io.openIndex(name);
      const host = doc.getElements().find((e) => e.attributes["data-track-kind"] === "captions" && e.attributes["data-composition-src"]);
      if (!host) throw new CompositionError(404, `"${name}" has no captions.`);
      const said = captionLinesOf(host.attributes)[language] ?? {};
      if (words) said[line.id] = words;
      else delete said[line.id];
      const from = captionMapsOf(host.attributes, CAPTION_FROM)[language] ?? {};
      if (words) from[line.id] = line.text[languages[0]!] ?? "";
      else delete from[line.id];
      const json = (m: Record<string, string>) => (Object.keys(m).length ? JSON.stringify(Object.fromEntries(Object.entries(m).sort())) : null);
      doc.setAttribute(host.id, `${CAPTION_LINES}${language}`, json(said));
      doc.setAttribute(host.id, `${CAPTION_FROM}${language}`, json(from));
      await io.store.writeText(io.rel(name, "index.html"), doc.serialize());
      return io.editRead(name, `Composition: ${name}, captions at ${line.label.toLowerCase().replace(/^voice /, "")} in ${language}`);
    }
    const rel = io.rel(name, edit.src);
    // Rewritten in place, not through the SDK: a card's text may hold <br> or <span>, and an element may have no data-hf-id.
    const file = (await io.store.readText(rel)) ?? "";
    let done = false;
    const next = file.replace(TEXT_ONLY, (whole, tag: string, written: string, inner: string) => {
      const attrs = attributesOf(written);
      if (done || INLINE_TAGS.has(tag.toLowerCase()) || (attrs["data-hf-id"] ?? (attrs.id ? `#${attrs.id}` : "")) !== edit.id) return whole;
      done = true;
      if (own) return `<${tag}${written}>${keepStyling(inner, words) ?? htmlOf(words)}</${tag}>`;
      const key = `data-text-${language}`;
      const bare = written.replace(new RegExp(`\\s${key}="[^"]*"`), "");
      return `<${tag}${words ? `${bare} ${key}="${words.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"` : bare}>${inner}</${tag}>`;
    });
    if (!done) throw new CompositionError(404, `"${name}" has no line ${edit.id} in ${edit.src}.`);
    await io.store.writeText(rel, next);
    return io.editRead(name, `Composition: ${name}, ${line.element ?? line.id} in ${language}`);
  });
}

/** Where an element that opens at `from` (just past its opening tag) closes: just past its closing tag, counting the same tag nested in it. */
function closeOf(html: string, from: number, tag: string, opening: string): number {
  if (opening.endsWith("/>") || /^(img|source|track|br|hr|input|meta|link|wbr)$/i.test(tag)) return from;
  const re = new RegExp(`<(/?)${tag}(?=[\\s/>])[^<>]*>`, "gi");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[1]) {
      if (--depth === 0) return m.index + m[0].length;
    } else if (!m[0].endsWith("/>")) depth++;
  }
  return from;
}

/** The file without the elements of a language other than `language` (`data-language`), whatever they hold. */
function withoutOtherLanguages(html: string, language: string): string {
  const open = /<([a-zA-Z][\w-]*)\b[^<>]*\sdata-language="([^"]*)"[^<>]*>/g;
  let out = html;
  for (;;) {
    const found = [...out.matchAll(open)].find((m) => m[2]!.toLowerCase() !== language);
    if (!found) return out;
    out = out.slice(0, found.index) + out.slice(closeOf(out, found.index! + found[0].length, found[1]!, found[0]));
  }
}

/**
 * A scene's file (or a root) in `language` (ADR 0008): its elements of other languages dropped, and in a language that
 * isn't its own (`own`), each line's `data-text-<language>` in place of its text and each other `data-<name>-<language>`
 * in place of `data-<name>`, as a format's values replace the shared ones (`formatScene`). A line with no words in it keeps
 * its own language's. Pure.
 */
// ponytail: an attribute that merely ends in `-<language>` (`data-fade-in` for a language "in") reads as an override; no tag in use collides today.
export function languageScene(html: string, language: string, own: string): string {
  const out = withoutOtherLanguages(html, language);
  if (language === own) return out;
  const suffix = `-${language}`;
  const said = new RegExp(`\\sdata-text${suffix}="([^"]*)"`);
  // A line inside an element holding only text, as a caption group holds its line (404), is found in it.
  const swap = (whole: string, tag: string, written: string, inner: string): string => {
    if (NOT_WORDS.has(tag.toLowerCase())) return whole;
    const words = said.exec(written)?.[1];
    if (words?.trim()) return `<${tag}${written}>${words.split("\n").join("<br>")}</${tag}>`;
    return inner.includes(`data-text${suffix}="`) ? `<${tag}${written}>${inner.replace(TEXT_ONLY, swap)}</${tag}>` : whole;
  };
  const worded = out.replace(TEXT_ONLY, swap);
  return worded.replace(/<[a-zA-Z][^<>]*>/g, (tag) => {
    if (!tag.includes(`${suffix}="`)) return tag;
    let t = tag;
    for (const [whole, name, value] of tag.matchAll(new RegExp(`\\s(data-[a-z0-9-]+?)${suffix}="([^"]*)"`, "g"))) {
      if (name === "data-text" || name === "data-caption-lines" || name === "data-caption-from") continue;
      t = t.replace(whole, "");
      const shared = new RegExp(`(\\s${name}=)"[^"]*"`);
      t = shared.test(t) ? t.replace(shared, `$1"${value}"`) : t.replace(/^<([a-zA-Z][\w-]*)/, `<$1 ${name}="${value}"`);
    }
    return t;
  });
}

/** A root saying its language on `<html lang>`. */
export function withLanguage(html: string, language: string): string {
  return /<html\b[^>]*\blang="[^"]*"/i.test(html) ? html.replace(/(<html\b[^>]*\blang=")[^"]*"/i, `$1${language}"`) : html.replace(/<html\b/i, `<html lang="${language}"`);
}

/** A format's or a language's key, as its root's file and its renders' folder are named: `16x9`, or `16x9.es`. */
export function splitKey(key: string): { format: string | undefined; language: string | undefined } {
  const dot = key.indexOf(".");
  return dot < 0 ? { format: key || undefined, language: undefined } : { format: key.slice(0, dot) || undefined, language: key.slice(dot + 1) || undefined };
}
