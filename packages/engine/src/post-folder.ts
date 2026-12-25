import { randomUUID } from "node:crypto";
import { copyFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CompositionDelivery, Export, PostFolderView, SavedExportFile, SaveToFolderResult } from "@homestudio/contract/api";
import { EMPTY, metadataFor } from "./compositions/delivery";
import { exportVideoPath } from "./exports";
import { replaceFile } from "./replace-file";
import type { Store } from "./store";

/**
 * Post folder (posting-queue 816): copies approved exports into a folder the owner chose once in Settings
 * (such as iCloud Drive or Google Drive), each video under its title beside a matching `.txt` caption file
 * ready to paste on a phone.
 *
 * The chosen folder and the record of pairs HomeStudio wrote live in `<store>/post-folder.json`, keeping the
 * destination folder clean (only `.mp4` and `.txt` pairs). Saving a newer export of the same clip replaces
 * its pair; a file HomeStudio did not write is never overwritten. Several renders of one clip saved at once
 * each keep a pair of their own.
 */

export const FILE = "post-folder.json";

/** One video and caption pair HomeStudio wrote. */
export interface PostFolderPair {
  folder: string;
  /** Which clip it is (`clipKeyOf`), and which export of it. */
  clip: string;
  exportId: string;
  stem: string;
  titleKey: string;
  video: string;
  caption: string;
  savedAt: string;
}

interface PostFolderFile {
  version: 1;
  folder: string | null;
  written: PostFolderPair[];
}

export class PostFolderError extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) {
    super(message);
    this.name = "PostFolderError";
    this.status = status;
  }
}

const isDir = (p: string): Promise<boolean> => stat(p).then((s) => s.isDirectory(), () => false);
const isFile = (p: string): Promise<boolean> => stat(p).then((s) => s.isFile(), () => false);
const existsOnDisk = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

async function readState(store: Store): Promise<PostFolderFile> {
  const kept = await store.readJson<Partial<PostFolderFile>>(FILE);
  const folder = typeof kept?.folder === "string" && kept.folder.trim() ? kept.folder : null;
  const written = Array.isArray(kept?.written) ? kept.written : [];
  return { version: 1, folder, written };
}

/** Each store's saves and folder changes run one at a time, so none writes over another's record. */
const queues = new WeakMap<Store, Promise<unknown>>();
function inTurn<T>(store: Store, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(store) ?? Promise.resolve()).then(work, work);
  queues.set(store, run.catch(() => undefined));
  return run;
}

/** The chosen post folder and whether it currently exists on disk. */
export async function getPostFolder(store: Store): Promise<PostFolderView> {
  const { folder } = await readState(store);
  return { folder, exists: folder ? await isDir(folder) : false };
}

/** Sets (or clears with null/empty) the chosen post folder. Refuses a relative or missing path. */
export function setPostFolder(store: Store, folder: string | null): Promise<PostFolderView> {
  return inTurn(store, () => keepPostFolder(store, folder));
}

async function keepPostFolder(store: Store, folder: string | null): Promise<PostFolderView> {
  const state = await readState(store);
  if (folder === null || folder.trim() === "") {
    await store.writeJson(FILE, { ...state, folder: null } satisfies PostFolderFile);
    return { folder: null, exists: false };
  }
  const trimmed = folder.trim();
  if (!path.isAbsolute(trimmed)) throw new PostFolderError(400, "Choose a full folder path.");
  const resolved = path.resolve(trimmed);
  if (!(await isDir(resolved))) throw new PostFolderError(400, `That folder does not exist (${resolved}).`);
  await store.writeJson(FILE, { ...state, folder: resolved } satisfies PostFolderFile);
  return { folder: resolved, exists: true };
}

const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Turns a clip title into a readable filename stem that works on macOS, Windows, iOS and cloud drives. */
export function sanitizeFileStem(raw: string, fallback: string): string {
  const clean = (s: string) =>
    s
      .normalize("NFC")
      .replace(/[/\\:*?"<>|\x00-\x1f]+/g, "-")
      .replace(/\s+/g, " ")
      .replace(/^[.\s-]+|[.\s-]+$/g, "")
      .slice(0, 100)
      .replace(/[.\s-]+$/g, "");
  let stem = clean(raw) || clean(fallback) || "export";
  if (RESERVED_WIN.test(stem)) stem = `${stem}_`;
  return stem;
}

/** Formats a tag as a `#hashtag`, stripping whitespace inside multi-word tags. */
function hashtagOf(tag: string): string | null {
  const body = tag.trim().replace(/^#+/, "").replace(/\s+/g, "");
  return body ? `#${body}` : null;
}

/** Formats title, description and tags into a plain-text caption ready to paste on a phone. */
export function formatCaption(input: { title: string; description: string; tags: readonly string[] }): string {
  const title = input.title.trim();
  const description = input.description.trim();
  const seen = new Set<string>();
  const hashtags: string[] = [];
  for (const raw of input.tags) {
    const tag = hashtagOf(raw);
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase());
      hashtags.push(tag);
    }
  }
  const parts: string[] = [];
  if (title && (!description || !description.startsWith(title))) parts.push(title);
  if (description) parts.push(description);
  if (hashtags.length > 0) parts.push(hashtags.join(" "));
  return parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
}

/** Clip identity for replacing a newer export of the same clip in place. */
export const clipKeyOf = (e: Pick<Export, "composition" | "format" | "cut">): string => `${e.composition}::${e.format ?? ""}::${e.cut ?? ""}`;

export interface SaveToPostFolderOptions {
  store: Store;
  rendersRoot: string;
  exports: readonly Export[];
  deliveryOf: (composition: string) => Promise<CompositionDelivery | null>;
  platform?: NodeJS.Platform;
}

/**
 * Copies each finished export into the chosen post folder under its title, with a matching `.txt` caption file beside it.
 * When saving several exports at once, numbers them in the order given (`01 - ...`, `02 - ...`).
 * Saving a newer export of the same clip replaces its pair; a file HomeStudio did not write is never overwritten.
 */
export function saveExportsToFolder(options: SaveToPostFolderOptions): Promise<SaveToFolderResult> {
  return inTurn(options.store, () => copyPairs(options));
}

async function copyPairs(options: SaveToPostFolderOptions): Promise<SaveToFolderResult> {
  const { store, rendersRoot, exports: list, deliveryOf, platform } = options;
  const state = await readState(store);
  if (!state.folder) {
    throw new PostFolderError(400, "No post folder is chosen yet. Choose one in Settings first.");
  }
  const targetDir = path.resolve(state.folder);
  if (!(await isDir(targetDir))) {
    throw new PostFolderError(400, `The post folder is no longer there (${targetDir}). Choose another in Settings or bring it back.`);
  }
  if (list.length === 0) {
    throw new PostFolderError(400, "Choose at least one finished export to save.");
  }

  // Validate every export's source video before copying anything so a bad request leaves the folder untouched.
  const sources: { item: Export; videoPath: string }[] = [];
  for (const item of list) {
    const videoPath = exportVideoPath(rendersRoot, item);
    if (!videoPath || !(await isFile(videoPath))) {
      throw new PostFolderError(400, `Export "${item.name || item.id}" has no finished video file to copy.`);
    }
    sources.push({ item, videoPath });
  }

  // Read each composition's delivery once.
  const deliveries = new Map<string, CompositionDelivery>();
  await Promise.all(
    [...new Set(list.map((e) => e.composition))].map(async (comp) => {
      const d = await deliveryOf(comp).catch(() => null);
      deliveries.set(comp, d ?? EMPTY);
    }),
  );

  // The pairs this save replaces: those of the very exports saved again, or, when one of a clip's exports is new, all that clip has there.
  const here = state.written.filter((p) => path.resolve(p.folder) === targetDir);
  const clips = new Map<string, Set<string>>();
  for (const e of list) clips.set(clipKeyOf(e), (clips.get(clipKeyOf(e)) ?? new Set()).add(e.id));
  const retired = [...clips].flatMap(([clip, ids]) => {
    const old = here.filter((p) => p.clip === clip);
    const onlyAgain = [...ids].every((id) => old.some((p) => p.exportId === id));
    return onlyAgain ? old.filter((p) => ids.has(p.exportId)) : old;
  });
  // Only these may be written over: any other file in the folder stays as it is.
  const replaceable = new Set(retired.flatMap((p) => [p.video, p.caption]));

  let written = state.written;
  const keep = () => store.writeJson(FILE, { version: 1, folder: targetDir, written } satisfies PostFolderFile);
  const claimedInBatch = new Set<string>();
  const saved: SavedExportFile[] = [];
  const numbered = sources.length > 1;
  const pad = Math.max(2, String(sources.length).length);

  for (let i = 0; i < sources.length; i++) {
    const { item, videoPath } = sources[i]!;
    const del = deliveries.get(item.composition) ?? EMPTY;
    const fallbackTitle = item.title ?? item.composition;
    const dMeta = metadataFor(del, item.format ?? "", fallbackTitle, "");
    // A cut is called by its own title; the composition's delivery gives the rest.
    const title = item.cut ? item.name.trim() || dMeta.title : dMeta.title;
    const captionText = formatCaption({ title, description: dMeta.description, tags: dMeta.tags });

    const cleanTitle = sanitizeFileStem(title, item.composition);
    const clip = clipKeyOf(item);
    const prev = retired.filter((p) => p.clip === clip).at(-1);
    const desiredStem = numbered
      ? `${String(i + 1).padStart(pad, "0")} - ${cleanTitle}`
      : prev && prev.titleKey === cleanTitle
        ? prev.stem
        : cleanTitle;

    const ext = path.extname(videoPath) || ".mp4";
    const busy = async (name: string) => claimedInBatch.has(name) || (!replaceable.has(name) && (await existsOnDisk(path.join(targetDir, name))));
    let stem = desiredStem;
    for (let suffix = 2; (await busy(`${stem}${ext}`)) || (await busy(`${stem}.txt`)); suffix++) stem = `${desiredStem}-${suffix}`;
    const videoName = `${stem}${ext}`;
    const captionName = `${stem}.txt`;
    claimedInBatch.add(videoName);
    claimedInBatch.add(captionName);

    const stagedVideo = path.join(targetDir, `.homestudio-tmp-${randomUUID()}${ext}`);
    const stagedCaption = path.join(targetDir, `.homestudio-tmp-${randomUUID()}.txt`);
    try {
      await copyFile(videoPath, stagedVideo);
      await writeFile(stagedCaption, captionText, "utf8");
      await replaceFile(stagedVideo, path.join(targetDir, videoName), platform);
      await replaceFile(stagedCaption, path.join(targetDir, captionName), platform);
    } catch (error) {
      await rm(stagedVideo, { force: true }).catch(() => undefined);
      await rm(stagedCaption, { force: true }).catch(() => undefined);
      throw error;
    }

    // Recorded pair by pair, so a save that fails halfway still knows what it wrote. An older record of these names is void.
    written = written.filter((p) => !(path.resolve(p.folder) === targetDir && (p.video === videoName || p.caption === captionName)));
    written = [...written, { folder: targetDir, clip, exportId: item.id, stem, titleKey: cleanTitle, video: videoName, caption: captionName, savedAt: new Date().toISOString() }];
    await keep();
    saved.push({ id: item.id, video: videoName, caption: captionName, replaced: prev !== undefined });
  }

  // What was replaced under another name goes.
  for (const old of retired) {
    for (const name of [old.video, old.caption]) {
      if (!claimedInBatch.has(name)) await rm(path.join(targetDir, name), { force: true }).catch(() => undefined);
    }
  }
  // A pair this save wrote over is already a new object, so only the ones left unused are dropped here.
  written = written.filter((p) => !retired.includes(p));
  await keep();
  return { folder: targetDir, saved };
}
