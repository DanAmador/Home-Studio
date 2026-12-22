import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Comment, CommentBrief, CommentBriefScene, CommentThread, ResolvedMention } from "@homestudio/contract/api";
import { sceneOf } from "@homestudio/contract/scenes";
import { waitingOnOwner } from "./comments";
import { CompositionError, type Compositions } from "./compositions";
import { resolve as resolveMentions } from "./mention-routes";
import type { ToolDeclaration } from "../operations";

/**
 * Comments as a queue an agent works in one pass (the owner's comment flow, 2026-10-13): `threads` lists
 * what's open across every composition, and `comment_brief` hands one comment over in a couple of
 * thousand tokens at most, instead of the scenes' files: the scenes its span covers and the part of each it touches, only the timeline lines placed in
 * that part with the markup of what they move, the Script's moments there, what each scene plays and
 * the producer's recipe behind it, and a guess at where the change lives. Its `key` changes with any of
 * that, so a pass that already holds a brief asks with `since` and gets `unchanged` back.
 */

const MAX_LINES = 40;
const MAX_MOMENTS = 30;
const MARGIN = 0.3;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The words a thread is about now: the owner's last answer when there is one, else the comment's own; its own when the owner changed them since. */
function latestWords(c: Comment): string {
  const owner = [...c.thread].reverse().find((t) => t.who === "owner");
  return owner && !(c.editedAt && c.editedAt > owner.at) ? owner.words : c.words;
}

/** The open comments of one composition as threads, those waiting on the owner left out unless asked for. */
export function threadsOf(composition: string, comments: Comment[], withWaiting = false): CommentThread[] {
  return comments
    .filter((c) => c.state === "open" && (withWaiting || !waitingOnOwner(c)))
    .map((c) => ({ composition, id: c.id, start: c.start, end: c.end, words: cut(latestWords(c), 300), waiting: waitingOnOwner(c), answeredBy: c.answeredBy.length }));
}

/** A scene file's own description: its first HTML comment, its whitespace collapsed. */
export function aboutOf(html: string): string | undefined {
  const m = /<!--([\s\S]*?)-->/.exec(html);
  const text = m?.[1]?.replace(/\s+/g, " ").trim();
  return text ? cut(text, 700) : undefined;
}

/** The media a scene plays: each video's or picture's src, once. */
export function mediaOf(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<(?:video|img|audio)\b[^>]*\bsrc="([^"]+)"/g)) out.add(m[1]!);
  return [...out];
}

/**
 * The timeline's lines placed in a part of the scene (scene seconds): a call ending in a position, `…, 1.92);`,
 * inside it or a little before, and the markup lines of the elements those lines name by id.
 */
export function linesIn(html: string, from: number, to: number): { lines: string[]; elements: string[]; more?: number } {
  const all = html.split("\n");
  const picked: string[] = [];
  const ids = new Set<string>();
  let more = 0;
  all.forEach((line, i) => {
    const m = /,\s*(-?\d+(?:\.\d+)?)\s*\);\s*$/.exec(line);
    if (!m || !/\btl\./.test(line)) return;
    const at = Number(m[1]);
    if (at < from - MARGIN || at > to + 0.05) return;
    if (picked.length >= MAX_LINES) return void more++;
    picked.push(`L${i + 1}: ${cut(line.trim(), 260)}`);
    for (const id of line.matchAll(/#([A-Za-z][\w-]*)/g)) ids.add(id[1]!.replace(/-v$/, ""));
  });
  const elements: string[] = [];
  all.forEach((line, i) => {
    // Its own id, not a data-*-id (HyperFrames gives each element a data-hf-id).
    const id = /(?:^|\s)id="([^"]+)"/.exec(line)?.[1];
    if (id && (ids.has(id) || ids.has(id.replace(/-v$/, ""))) && /^\s*</.test(line)) elements.push(`L${i + 1}: ${cut(line.trim(), 260)}`);
  });
  return { lines: picked, elements, ...(more ? { more } : {}) };
}

const PRODUCER_WORDS = /\b(film(?:ed|ing)?|refilm|footage|take|camera angle|in[- ]game|unity|tmpro|textmeshpro|tmp|prefab|asset|3d object|object in the scene|in the scene|recipe|spawn|physics object|rig)\b/i;

/** Where the change most likely lives, from the comment's words: a guess the agent checks. */
export function fixOf(words: string): CommentBrief["fix"] {
  const m = PRODUCER_WORDS.exec(words);
  return m ? { likely: "producer", why: `it asks for "${m[0]}": new footage or something in the game, a recipe's work` } : { likely: "composition", why: "nothing in it needs new footage: the scenes' HTML, timing and cues" };
}

/** A brief's key: its content hashed, so it changes whenever anything in it does. */
export const keyOf = (brief: Omit<CommentBrief, "key">): string => createHash("sha1").update(JSON.stringify(brief)).digest("hex").slice(0, 12);

/** What the producer filmed for a shot a composition copied in: its `.hyper/shots/<shot>.js` manifest, the recipe's name and parameters. */
async function copiedShot(folder: string, shot: string): Promise<{ recipe?: string; parameters?: Record<string, unknown> }> {
  const js = await readFile(path.join(folder, ".hyper", "shots", `${shot}.js`), "utf8").catch(() => null);
  const json = js && /=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(js)?.[1];
  if (!json) return {};
  try {
    const manifest = (JSON.parse(json) as { manifest?: { recipe?: string; parameters?: Record<string, unknown> } }).manifest;
    return { recipe: manifest?.recipe ? path.basename(manifest.recipe).replace(/\.\w+$/, "") : undefined, parameters: manifest?.parameters };
  } catch {
    return {};
  }
}

/** A producer's shot named by reference (`refs/shots/<producer>/<shot>/<file>`): its manifest's recipe and parameters. */
async function referencedShot(compositions: Compositions, src: string): Promise<{ producer: string; shot: string; recipe?: string; parameters?: Record<string, unknown> } | null> {
  const parts = src.split("/").map(decodeURIComponent);
  if (parts[0] !== "refs" || parts[1] !== "shots" || parts.length < 5) return null;
  const producer = parts[2]!;
  const shot = parts.slice(3, -1).join("/");
  const manifestFile = await compositions.resolveRef(["refs", "shots", producer, ...shot.split("/"), "manifest.json"].join("/"));
  const manifest = manifestFile ? (JSON.parse(await readFile(manifestFile, "utf8").catch(() => "{}")) as { recipe?: string; parameters?: Record<string, unknown> }) : {};
  return { producer, shot, recipe: manifest.recipe ? path.basename(manifest.recipe).replace(/\.\w+$/, "") : undefined, parameters: manifest.parameters };
}

/** One comment's brief, as the composition is now. */
export async function briefOf(compositions: Compositions, name: string, id: string): Promise<CommentBrief> {
  const comment = await compositions.comments.one(name, id);
  const detail = await compositions.read(name);
  const folder = compositions.folder(name);
  const [range] = await resolveMentions(compositions, name, [{ kind: "range", start: comment.start, end: Math.max(comment.end, comment.start + 1 / 30) }]);
  const covered = ((range as ResolvedMention & { scenes?: { slot: string; start: number; end: number; inScene: { start: number; end: number } }[] }).scenes ?? []).slice(0, 6);
  const scenes: CommentBriefScene[] = [];
  for (const part of covered) {
    const shot = sceneOf(detail.shotsInOrder, part.slot);
    const read = await compositions.sceneHtml(name, part.slot).catch(() => null);
    const html = read?.html ?? "";
    const kind: CommentBriefScene["kind"] = shot?.authored ? "authored" : shot?.scene ? "scene" : shot?.composition ? "composition" : "footage";
    const media: CommentBriefScene["media"] = [];
    for (const src of mediaOf(html)) {
      const ref = await referencedShot(compositions, src);
      if (ref) media.push({ src, ...ref });
      else {
        const copied = /^shots\/([^/]+)\//.exec(src)?.[1];
        media.push(copied ? { src, shot: copied, ...(await copiedShot(folder, copied)) } : { src });
      }
    }
    // A footage scene's own shot, when its file plays it through the cue runtime rather than a src of its own.
    // The film that plays: a footage choice the scene was given (`playing`), else the shot it was made from.
    const film = shot?.alternatives?.[shot.playing ?? 0];
    if (kind === "footage" && shot && !media.some((m) => m.shot === (film?.shot ?? shot.shot))) media.push({ src: `shots/${shot.slot}/clip.mp4`, producer: film?.producer ?? shot.producer, shot: film?.shot ?? shot.shot, ...(shot.recipe ? { recipe: shot.recipe } : {}) });
    const { lines, elements, more } = linesIn(html, part.inScene.start, part.inScene.end);
    scenes.push({
      slot: part.slot,
      kind,
      file: read?.file ?? `compositions/${part.slot}.html`,
      start: r3(part.start),
      end: r3(part.end),
      inScene: { start: r3(part.inScene.start), end: r3(part.inScene.end) },
      ...(aboutOf(html) ? { about: aboutOf(html) } : {}),
      media: media.map((m) => (m.parameters ? { ...m, parameters: trimParameters(m.parameters) } : m)),
      lines,
      elements,
      ...(more ? { more } : {}),
    });
  }
  const moments = (await compositions.script(name)).moments
    .filter((m) => m.kind !== "comment" && m.at >= comment.start - MARGIN && m.at <= comment.end + MARGIN)
    .slice(0, MAX_MOMENTS)
    .map((m) => ({ at: r3(m.at), slot: m.slot, kind: m.kind, text: cut(m.text, 120) }));
  const body: Omit<CommentBrief, "key"> = {
    composition: name,
    comment: { id: comment.id, start: comment.start, end: comment.end, words: comment.words, ...(comment.box ? { box: comment.box } : {}), ...(comment.element ? { element: comment.element } : {}), thread: comment.thread.slice(-4).map((t) => ({ ...t, words: cut(t.words, 400) })), answeredBy: comment.answeredBy.length },
    waiting: waitingOnOwner(comment),
    scenes,
    moments,
    fix: fixOf(latestWords(comment)),
  };
  return { key: keyOf(body), ...body };
}

/** A recipe's parameters, its empty ones left out, so a brief carries only what was set. */
function trimParameters(p: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => !(v === "" || v === null || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0))));
}

const TOOLS = {
  threads: {
    name: "threads", set: "comments",
    title: "Open comment threads",
    description:
      "Every composition's open comments that still need work: the owner spoke last. Each is short (composition, id, span, the words it's about now, how many edits answered it so far). " +
      "Plan a pass on these, then ask `comment_brief` for each: edit with `answers: <id>`, `answer_comment` with what you did or a question, and leave resolving to the owner. `waiting: true` adds the ones waiting on the owner.",
    effect: "read",
    idempotent: true,
    args: { composition: "Only this composition's.", waiting: "Also the ones Claude answered last, waiting on the owner." },
  },
  brief: {
    name: "comment_brief", set: "comments",
    title: "A comment's brief",
    description:
      "One comment, short (a couple of thousand tokens at most, instead of reading its scenes' files), as the composition is now: its words and the last of its thread; each scene its span covers (kind, file, the part of it inside the span in the scene's own seconds, the scene's own description); " +
      "only the timeline lines placed in that part, `L<line>: …`, with the markup of what they move (find strings for `edit_scene_html`); what each scene plays and the producer's recipe and parameters behind it; the Script's moments in the span; and `fix`, a guess at whether the change lives in the composition or the producer (new footage, an object or asset in the game). " +
      "Pass the `key` you hold as `since`: an unchanged brief answers `{ key, unchanged: true }`.",
    effect: "read",
    idempotent: true,
    args: { id: "The comment's id, from `threads` or `comments`.", since: "A key from an earlier brief of it." },
  },
} satisfies Record<string, ToolDeclaration>;

export function registerCommentBriefs(app: FastifyInstance, compositions: Compositions): void {
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : "bad_request", message: error.message });
      throw error;
    }
  };
  app.get<{ Querystring: { composition?: string; waiting?: boolean } }>(
    "/api/threads",
    { schema: { querystring: { type: "object", additionalProperties: false, properties: { composition: { type: "string" }, waiting: { type: "boolean" } } } }, config: { tool: TOOLS.threads } },
    async (req, reply) =>
      run(reply, async () => {
        const names = req.query.composition ? [req.query.composition] : (await compositions.list()).map((c) => c.name);
        const threads: CommentThread[] = [];
        for (const name of names) threads.push(...threadsOf(name, (await compositions.comments.list(name, "open")).comments, !!req.query.waiting));
        return { threads };
      }),
  );
  app.get<{ Params: { name: string; id: string }; Querystring: { since?: string } }>(
    "/api/compositions/:name/comments/:id/brief",
    { schema: { querystring: { type: "object", additionalProperties: false, properties: { since: { type: "string" } } } }, config: { tool: TOOLS.brief } },
    async (req, reply) =>
      run(reply, async () => {
        const brief = await briefOf(compositions, req.params.name, req.params.id);
        return req.query.since && req.query.since === brief.key ? { key: brief.key, unchanged: true } : brief;
      }),
  );
}
