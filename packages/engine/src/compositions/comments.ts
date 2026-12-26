import { readFile, writeFile } from "node:fs/promises";
import { writeAtomic } from "./atomic";
import path from "node:path";
import type { Comment, CommentAnsweredBy, CommentBox, CommentEdit, CommentsAnswer, CommentWho, NewComment } from "@homestudio/contract/api";
import { commentsAfter, type PlayedClip } from "@homestudio/contract/hand-edits";
import { leavesOf, spansOf } from "@homestudio/contract/scenes";
import { CompositionError, type CompositionFolders, type CompositionRecord, r3 } from "./record";
import { playOfHtml } from "./retime";
import { holderFile } from "./root";

/**
 * Comments (HomeStudio#113): what needs changing, pinned to a span of a composition, and to a box on the
 * picture or one cue element if it says so. They live in the composition's folder (`comments.json`), so
 * every one added, answered, resolved or changed is an edit Undo takes back, like any other.
 *
 * An edit made for a comment names it (`answers`, on the edit routes and tools): its line in the edit log
 * says so (`edits.ts`), and a comment's `answeredBy` is read from the log, live while it's open, skipping an
 * edit Undo took back. Resolving keeps what answered it as it was then.
 */

const FILE = "comments.json";

/** A comment as kept: `answeredBy` only once it's resolved. */
type Kept = Omit<Comment, "answeredBy"> & { answeredBy?: CommentAnsweredBy[] };

interface CommentsFile {
  version: 1;
  comments: Kept[];
}

async function keptOf(io: CompositionFolders, name: string): Promise<CommentsFile> {
  return (await io.store.readJson<CommentsFile>(io.rel(name, FILE))) ?? { version: 1, comments: [] };
}

/** The edits made for each comment, oldest first: the edit log's edits that answer it, less those undone and not redone since. */
async function answeredIn(io: CompositionFolders, name: string): Promise<Map<string, CommentAnsweredBy[]>> {
  const entries = await io.edits.log(name);
  // Whether each edit stands now: an undo takes it back, a later redo brings it back.
  const stands = new Map<string, boolean>();
  for (const e of entries) if (e.of && (e.kind === "undo" || e.kind === "redo")) stands.set(e.of, e.kind === "redo");
  const out = new Map<string, CommentAnsweredBy[]>();
  for (const e of entries) {
    if (!e.answers || e.kind === "undo" || e.kind === "redo" || stands.get(e.id) === false) continue;
    out.set(e.answers, [...(out.get(e.answers) ?? []), { id: e.id, what: e.label }]);
  }
  return out;
}

/**
 * Every comment's span moved later by `by` seconds, in a composition's folder while a change is being made there (a
 * look's title card put first moves the whole cut later): a comment stays on the moment it was pinned to. Part of
 * that change, so its Undo takes it back. Nothing is written for a folder without comments.
 */
export async function shiftInFolder(folder: string, by: number): Promise<void> {
  const file = path.join(folder, FILE);
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null || !by) return;
  const kept = JSON.parse(text) as CommentsFile;
  if (!Array.isArray(kept.comments) || kept.comments.length === 0) return;
  for (const c of kept.comments) {
    c.start = r3(c.start + by);
    c.end = r3(c.end + by);
  }
  await writeAtomic(file, `${JSON.stringify(kept, null, 2)}\n`);
}

/** The clips a composition plays, as its files say them, for where its comments go. None for a brought-in one: its clips stay where they are. */
async function playedClips(read: (file: string) => Promise<string | null>): Promise<PlayedClip[]> {
  const text = await read("composition.json");
  const record = text === null ? null : (JSON.parse(text) as CompositionRecord);
  if (!record || record.source) return [];
  const spans = spansOf(record.shots);
  return Promise.all(
    leavesOf(record.shots).map(async ({ scene: s }) => {
      const plays = s.shot ? `${s.producer}/${s.shot}` : s.recording;
      return { slot: s.slot, ...spans.get(s.slot)!, ...playOfHtml((await read(holderFile(s.slot))) ?? "", s.slot), ...(plays ? { plays } : {}) };
    }),
  );
}

/**
 * The comments put where the edit being made takes the footage they are on (editor-by-hand 829), before it is kept: part
 * of that change, so its Undo takes them back too. An edit that moved them itself (a look's title card) is left as it is.
 */
export async function followEdit(io: CompositionFolders, name: string): Promise<void> {
  const read = (file: string) => io.store.readText(io.rel(name, file));
  const text = await read(FILE);
  if (text === null || text !== (await io.edits.before(name, FILE))) return;
  const kept = JSON.parse(text) as CommentsFile;
  if (!Array.isArray(kept.comments) || kept.comments.length === 0) return;
  const comments = commentsAfter(kept.comments, await playedClips((file) => io.edits.before(name, file)), await playedClips(read));
  if (comments.some((c, i) => c !== kept.comments[i])) await io.store.writeJson(io.rel(name, FILE), { ...kept, comments });
}

/** Every comment of a composition, in the order they were pinned, each with what answered it. */
export async function all(io: CompositionFolders, name: string): Promise<Comment[]> {
  await io.record(name);
  const kept = (await keptOf(io, name)).comments;
  const live = kept.some((c) => c.state === "open") ? await answeredIn(io, name) : new Map<string, CommentAnsweredBy[]>();
  // One resolved before the edit log names the git commit that answered it (`sha`): the same, as an id.
  const resolved = (by: CommentAnsweredBy[] = []) => by.map((a) => ({ id: a.id ?? (a as unknown as { sha: string }).sha, what: a.what }));
  return kept.map((c) => ({ ...c, answeredBy: c.state === "resolved" ? resolved(c.answeredBy) : (live.get(c.id) ?? []) }));
}

/** Every comment, or just the open or the resolved ones. */
export async function list(io: CompositionFolders, name: string, state: "open" | "resolved" | "all" = "all"): Promise<CommentsAnswer> {
  const comments = await all(io, name);
  return { comment: null, comments: state === "all" ? comments : comments.filter((c) => c.state === state) };
}

/** One comment of a composition; a 404 where there is none. Also what an edit made `answers` one is checked against. */
export async function one(io: CompositionFolders, name: string, id: string): Promise<Comment> {
  const found = (await all(io, name)).find((c) => c.id === id);
  if (!found) throw new CompositionError(404, `"${name}" has no comment "${id}".`);
  return found;
}

const bad = (message: string) => new CompositionError(400, message);

function checkBox(box: CommentBox | undefined): CommentBox | undefined {
  if (!box) return undefined;
  const { x, y, w, h } = box;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.0001 || y + h > 1.0001) throw bad("A comment's box is shares of the picture: x and y from 0, w and h above 0, inside the picture.");
  return { x: r3(x), y: r3(y), w: r3(w), h: r3(h) };
}

function checkSpan(start: number, end: number): void {
  if (!(start >= 0) || !(end >= start)) throw bad("A comment's span runs from a start of 0 s or more to an end no earlier than it.");
}

const wordsOf = (words: string): string => {
  const said = words.trim();
  if (!said) throw bad("A comment says what needs changing: its words can't be empty.");
  return said;
};

/** What a change did: the comment it is about, and its line in the edit log (`label`, when it is about more than that one). */
type Done = { id: string; message: string; label?: string };

/** Changes the comments in the composition's queue, records them as one change, and answers with the comment acted on and all of them. */
function change(io: CompositionFolders, name: string, id: string | null, what: (file: CommentsFile) => Promise<Done | null> | Done | null): Promise<CommentsAnswer> {
  return io.one(name, async () => {
    await io.record(name);
    const file = await keptOf(io, name);
    const done = await what(file);
    if (done) {
      await io.store.writeJson(io.rel(name, FILE), file);
      await io.edits.record(name, done.label ?? `comment ${done.id} ${done.message}`);
    }
    const comments = await all(io, name);
    return { comment: id === null ? (comments.find((c) => c.id === done?.id) ?? null) : (comments.find((c) => c.id === id) ?? null), comments };
  });
}

const find = (file: CommentsFile, name: string, id: string): Kept => {
  const found = file.comments.find((c) => c.id === id);
  if (!found) throw new CompositionError(404, `"${name}" has no comment "${id}".`);
  return found;
};

/** Pins a comment: the owner's unless Claude is saying. */
export function add(io: CompositionFolders, name: string, input: NewComment): Promise<CommentsAnswer> {
  const words = wordsOf(input.words);
  const start = r3(input.start);
  const end = r3(input.end ?? input.start);
  checkSpan(start, end);
  const box = checkBox(input.box);
  return change(io, name, null, (file) => {
    const next = file.comments.reduce((n, c) => Math.max(n, Number(c.id.slice(1)) || 0), 0) + 1;
    const id = `c${next}`;
    file.comments.push({
      id,
      start,
      end,
      ...(box ? { box } : {}),
      ...(input.element ? { element: input.element } : {}),
      words,
      who: input.who ?? "owner",
      state: "open",
      at: new Date().toISOString(),
      thread: [],
    });
    return { id, message: `pinned at ${start} s` };
  });
}

/** The owner changes a comment's words, span, box or element; a null box or element takes it away. Noted in `editedAt`: a comment Claude answered no longer waits on the owner. */
export function edit(io: CompositionFolders, name: string, id: string, edits: CommentEdit): Promise<CommentsAnswer> {
  return change(io, name, id, (file) => {
    const c = find(file, name, id);
    const start = r3(edits.start ?? c.start);
    const end = r3(edits.end ?? c.end);
    checkSpan(start, end);
    if (edits.words !== undefined) c.words = wordsOf(edits.words);
    c.start = start;
    c.end = end;
    if (edits.box === null) delete c.box;
    else if (edits.box) c.box = checkBox(edits.box)!;
    if (edits.element === null) delete c.element;
    else if (edits.element) c.element = edits.element;
    c.editedAt = new Date().toISOString();
    return { id, message: "changed" };
  });
}

/** Adds to a comment's thread. */
export function answer(io: CompositionFolders, name: string, id: string, words: string, who: CommentWho = "owner"): Promise<CommentsAnswer> {
  const said = wordsOf(words);
  return change(io, name, id, (file) => {
    find(file, name, id).thread.push({ who, words: said, at: new Date().toISOString() });
    return { id, message: "answered" };
  });
}

/** Resolves a comment, keeping what answered it as it is now; with `words`, a last answer on its thread. */
export function resolve(io: CompositionFolders, name: string, id: string, words?: string, who: CommentWho = "owner"): Promise<CommentsAnswer> {
  return change(io, name, id, async (file) => {
    const c = find(file, name, id);
    if (c.state === "resolved") return null;
    if (words?.trim()) c.thread.push({ who, words: words.trim(), at: new Date().toISOString() });
    c.state = "resolved";
    c.resolvedAt = new Date().toISOString();
    c.answeredBy = (await answeredIn(io, name)).get(id) ?? [];
    return { id, message: "resolved" };
  });
}

/** Opens a resolved comment again. */
export function reopen(io: CompositionFolders, name: string, id: string): Promise<CommentsAnswer> {
  return change(io, name, id, (file) => {
    const c = find(file, name, id);
    if (c.state === "open") return null;
    c.state = "open";
    delete c.resolvedAt;
    delete c.answeredBy;
    return { id, message: "reopened" };
  });
}

/** Claude spoke last on it, and the owner hasn't changed it since: it waits on the owner. The studio tints it red (`attention` in the UI's `comments.ts`). */
export function waitingOnOwner(c: Pick<Comment, "thread" | "editedAt">): boolean {
  const last = c.thread[c.thread.length - 1];
  return last?.who === "claude" && !(c.editedAt && c.editedAt > last.at);
}

/** Takes a comment away. */
export function remove(io: CompositionFolders, name: string, id: string): Promise<CommentsAnswer> {
  return change(io, name, null, (file) => {
    find(file, name, id);
    file.comments = file.comments.filter((c) => c.id !== id);
    return { id, message: "taken away" };
  });
}

/** Takes away every open comment waiting on the owner (the red ones) as one change: one Undo brings them all back. */
export function removeWaiting(io: CompositionFolders, name: string): Promise<CommentsAnswer> {
  return change(io, name, null, (file) => {
    const gone = file.comments.filter((c) => c.state === "open" && waitingOnOwner(c));
    if (gone.length === 0) return null;
    file.comments = file.comments.filter((c) => !gone.includes(c));
    return { id: gone[0]!.id, message: "taken away", label: `${gone.length} ${gone.length === 1 ? "comment" : "comments"} Claude answered taken away` };
  });
}
