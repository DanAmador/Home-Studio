import type { CompositionAboutEdit, CompositionDetail, CutProvenance } from "@homestudio/contract/api";
import { CompositionError, type CompositionFolders } from "./record";

/**
 * What a composition is for, kept in its own HyperFrames file where HTML has room for it (HomeStudio#83):
 * its title in `<title>`, what it's for in `<meta name="description">`, the language its words are in
 * on `<html lang>` (the language its captions and cards are written in), and free facts for whoever
 * composes it as `<meta name="meta:<key>">`. HyperFrames Studio, a compose session and a person reading
 * `index.html` all find them there. Pure string work on the head; the SDK keeps the head as it is.
 */

export interface CompositionAbout {
  title: string;
  about: string;
  language: string;
  meta: Record<string, string>;
}

/** A BCP 47 language tag, loosely: `en`, `de`, `es-MX`, `zh-Hant-TW`. */
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;
/** A meta key: what a `<meta name>` after `meta:` can be. */
const META_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const MAX_META = 30;
const MAX_TEXT = 2000;

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

/** A `<meta name="…">` tag's content, by name. */
function metaTags(html: string): Map<string, { tag: string; content: string }> {
  const out = new Map<string, { tag: string; content: string }>();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const name = /\bname="([^"]*)"/i.exec(tag)?.[1];
    if (name === undefined) continue;
    out.set(decode(name), { tag, content: decode(/\bcontent="([^"]*)"/i.exec(tag)?.[1] ?? "") });
  }
  return out;
}

/** What `index.html` says the composition is for; `name` is its title until it has one. */
export function aboutOf(html: string, name: string): CompositionAbout {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? html;
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  const metas = metaTags(head);
  const meta: Record<string, string> = {};
  for (const [key, { content }] of metas) if (key.startsWith("meta:")) meta[key.slice("meta:".length)] = content;
  return {
    title: title !== undefined && title.trim() !== "" ? decode(title.trim()) : name,
    about: metas.get("description")?.content ?? "",
    language: /<html\b[^>]*\blang="([^"]*)"/i.exec(html)?.[1] || "en",
    meta,
  };
}

/** `index.html` saying `about`: its title, description, language and meta tags set, the rest of the file as it was. */
export function withAbout(html: string, about: CompositionAbout, saidLanguage = true): string {
  let out = html;
  // <html lang>
  // A language nobody said stays unsaid (`en` is only the fallback), so a recording's words can still say it (411).
  const unsaid = !saidLanguage && !/<html\b[^>]*\blang="/i.test(out) && about.language === "en";
  out = unsaid ? out : /<html\b[^>]*\blang="[^"]*"/i.test(out) ? out.replace(/(<html\b[^>]*\blang=")[^"]*"/i, `$1${escapeAttr(about.language)}"`) : out.replace(/<html\b/i, `<html lang="${escapeAttr(about.language)}"`);
  // <title>
  const title = `<title>${escapeText(about.title)}</title>`;
  out = /<title\b[^>]*>[\s\S]*?<\/title>/i.test(out) ? out.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, title) : out.replace(/<\/head>/i, `  ${title}\n  </head>`);
  // The description and the meta: the old tags out, the new ones after the title.
  for (const [name, { tag }] of metaTags(out)) if (name === "description" || name.startsWith("meta:")) out = out.replace(new RegExp(`[ \\t]*${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?`), "");
  const indent = /\n([ \t]*)<title\b/i.exec(out)?.[1] ?? "    ";
  const tags = [
    ...(about.about ? [`<meta name="description" content="${escapeAttr(about.about)}">`] : []),
    ...Object.entries(about.meta).map(([k, v]) => `<meta name="meta:${k}" content="${escapeAttr(v)}">`),
  ];
  if (tags.length) out = out.replace(/(<title\b[^>]*>[\s\S]*?<\/title>)/i, `$1${tags.map((t) => `\n${indent}${t}`).join("")}`);
  return out;
}

/** A JSON meta fact, or undefined when it isn't one. */
const json = (text: string | undefined): unknown => {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Where a cut came from and what it holds (gig-stress-test 330 R2), from its `meta:source` and `meta:unit`, each JSON; undefined for a composition that isn't a cut. */
export function cutOf(meta: Record<string, string>): CutProvenance | undefined {
  const source = json(meta.source) as CutProvenance["source"] | undefined;
  if (!source || typeof source.source !== "string" || typeof source.from !== "number" || typeof source.to !== "number") return undefined;
  const unit = json(meta.unit) as CutProvenance["unit"] | undefined;
  return { source, unit: unit && Array.isArray(unit.marks) ? unit : null };
}

/** Why `edit` can't be kept, or null. */
export function whyNotAbout(edit: CompositionAboutEdit): string | null {
  if (edit.title !== undefined && (typeof edit.title !== "string" || edit.title.length > 200)) return "A title is at most 200 characters.";
  if (edit.about !== undefined && (typeof edit.about !== "string" || edit.about.length > MAX_TEXT)) return `What it's for is at most ${MAX_TEXT} characters.`;
  if (edit.language !== undefined && !LANGUAGE.test(edit.language)) return `"${edit.language}" isn't a language tag, such as en, de or es-MX.`;
  if (edit.meta !== undefined) {
    const entries = Object.entries(edit.meta);
    if (entries.length > MAX_META) return `A composition keeps at most ${MAX_META} meta facts.`;
    for (const [k, v] of entries) {
      if (!META_KEY.test(k)) return `"${k}" can't name a meta fact: lowercase letters, digits, _, . and -.`;
      if (typeof v !== "string" || v.length > MAX_TEXT) return `The meta fact ${k} is text of at most ${MAX_TEXT} characters.`;
    }
  }
  return null;
}

/** Changes what a composition HomeStudio made is for; a brought-in one's file is its producer's. */
export function setAbout(io: CompositionFolders, name: string, edit: CompositionAboutEdit): Promise<CompositionDetail> {
  return io.one(name, () => writeAbout(io, name, edit));
}

/** A project's name as a composition keeps it, "" for none; refused when it is too long. */
export function projectNamed(project: string | null | undefined): string {
  const name = project?.trim() ?? "";
  if (name.length > 100) throw new CompositionError(400, "A project's name is at most 100 characters.");
  return name;
}

/**
 * Moves a composition into a project (gig-stress-test 347): its `meta:project` set, its other meta kept; null or "" takes it off,
 * and it is in its footage's project again (its library folder's, else its producer's), else Loose. One change Undo takes back,
 * labelled as any meta edit, so a render of it isn't made stale by it.
 */
export function setProject(io: CompositionFolders, name: string, project: string | null): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const { project: was, ...meta } = aboutOf((await io.store.readText(io.rel(name, "index.html"))) ?? "", name).meta;
    const to = projectNamed(project);
    // Already there: no change to undo.
    if ((was?.trim() ?? "") === to) return io.read(name);
    return writeAbout(io, name, { meta: to ? { ...meta, project: to } : meta });
  });
}

async function writeAbout(io: CompositionFolders, name: string, edit: CompositionAboutEdit): Promise<CompositionDetail> {
  await io.writable(name);
  const why = whyNotAbout(edit);
  if (why) throw new CompositionError(400, why);
  const rel = io.rel(name, "index.html");
  const html = (await io.store.readText(rel)) ?? "";
  const now = aboutOf(html, name);
  const next: CompositionAbout = {
    title: edit.title !== undefined ? edit.title.trim() || name : now.title,
    about: edit.about !== undefined ? edit.about.trim() : now.about,
    language: edit.language ?? now.language,
    meta: edit.meta ?? now.meta,
  };
  await io.store.writeText(rel, withAbout(html, next, edit.language !== undefined));
  const said = [edit.title !== undefined && "title", edit.about !== undefined && "what it's for", edit.language !== undefined && "language", edit.meta !== undefined && "meta"].filter(Boolean).join(", ");
  return io.editRead(name, `Composition: ${name}, its ${said || "about"}`);
}
