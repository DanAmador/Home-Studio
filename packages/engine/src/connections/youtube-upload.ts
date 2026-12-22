import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { SentToYouTube, SentVideo } from "@homestudio/contract/api";
import { tagsLength } from "../agent/delivery-meta";
import { CompositionError, type Compositions } from "../compositions/compositions";
import { metadataFor } from "../compositions/delivery";
import type { Store } from "../store";
import { FORMAT_DIR } from "../renders";
import { ConnectionError } from "./youtube-oauth";

/**
 * Putting a composition's renders on the owner's YouTube channel. This is the one step of the connector that lands
 * in public, under the owner's name, and a video that is up cannot be taken back from here. So everything that can
 * be known before the first byte goes is checked first, for every format asked for, and a format that fails a check
 * stops the whole send: the others are not sent in its place. What reaches YouTube goes through `YouTubeApi`, so
 * every test hands `send` a fake and the real one is never exercised by them.
 */

export interface VideoSnippet {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
}

/** Who can see a video: YouTube's three words. A scheduled one is private until its time. */
export type Privacy = "private" | "unlisted" | "public";
export const PRIVACIES: readonly Privacy[] = ["private", "unlisted", "public"];

export interface VideoStatus {
  privacyStatus: Privacy;
  /** When YouTube makes a private video public (ISO); said only for a scheduled one. */
  publishAt?: string;
  selfDeclaredMadeForKids: boolean;
}

/** A sent video's record, with what sent it (gig-stress-test 354): said only where known. ponytail: the contract's `SentVideo`, and the delivery's reader and writer, gain these after 348 lands; until then they are in the send's answer and a run item's outputs, and the delivery file keeps the plain record. */
export interface SentVideoMade extends SentVideo {
  /** What was asked of YouTube, and the schedule; YouTube's own answer is the send's `privacy`. */
  privacy?: Privacy;
  publishAt?: string;
  /** The workflow run and item that sent it, and its node at its version; null for a send the owner or Claude made. */
  run?: string | null;
  item?: string | null;
  node?: string;
  /** The connector at its version: `youtube@1.0.0`. */
  connector?: string;
}

export interface YouTubeApi {
  /** Uploads one file as one video. Rejects with a `YouTubeApiError` when YouTube refuses it. */
  /**
   * `privacyStatus` is what YouTube says the video was made, from its own answer, or null if it did not say. It can differ from what was asked: a project Google has not audited has its uploads locked private.
   */
  insert(args: { token: string; file: string; bytes: number; snippet: VideoSnippet; status: VideoStatus; onProgress(done: number): void; session?: UploadSession }): Promise<{ videoId: string; privacyStatus: string | null }>;
}

/** Where an upload's session address is kept between attempts, so a later one carries on from what YouTube already has instead of starting again. */
export interface UploadSession {
  load(): Promise<string | null>;
  save(url: string | null): Promise<void>;
}

/** YouTube turned the upload down: its HTTP status, its own name for the reason (`quotaExceeded`), and what it said. */
export class YouTubeApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "YouTubeApiError";
  }
}

const TITLE_MAX = 100;
/** YouTube counts a description in bytes, not characters: a description of accented letters or emoji comes to more than it reads. */
const DESCRIPTION_MAX_BYTES = 5000;
const TAGS_MAX = 500;
/** A YouTube video id is eleven characters of the URL-safe alphabet; anything else did not come from YouTube's id scheme. */
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * The address of a video, made here from its id. `SentVideo.url` is read back and shown as a link, so it is never
 * taken from anything YouTube or a caller sent: only an id that matches the scheme is built into the one address
 * it can have, and anything else is refused before it can be written down.
 */
export function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export interface Progress {
  format: string;
  /** Bytes of the file handed to the network so far, which runs a little ahead of what YouTube has taken. */
  done: number;
  bytes: number;
  /** How far along, 0 to 100, whole numbers: the export row's figure. */
  percent: number;
}

export interface SendArgs {
  store: Store;
  /** The composition's own folders: `appendSent` goes through its queue, the one the owner's edits of the delivery are made in. */
  compositions: Pick<Compositions, "read" | "delivery" | "appendSent">;
  api: YouTubeApi;
  name: string;
  /** The formats to send; none named means every format that has a render picked to ship. */
  formats?: string[];
  /** Send a take again that has already been sent. The first copy stays up on YouTube: this is a second video. */
  replace?: boolean;
  /** Post a draft-quality or part-length export anyway (712). Without it such an export is refused, naming what it is. */
  confirm?: boolean;
  /** The renders to send by format, in place of the ones the delivery ships (a workflow sends what its render step made). */
  renders?: { format: string; render: string }[];
  /** Who may see it; public when unsaid (the studio's Send), private when only a schedule is said. */
  privacy?: Privacy;
  /** When YouTube makes it public (ISO, in the future); it goes up private until then. */
  publishAt?: string;
  /** A range's own words (it has no delivery): its title and description go in place of the composition's. The tags stay the delivery's. */
  title?: string;
  description?: string;
  /** What sent it, recorded with each video: a run's item and its node, and the connector at its version. */
  madeBy?: { run: string; item: string; node?: string } | null;
  connector?: string;
  /** An access token, asked for before each upload: a long upload of several formats outlives the hour one lasts. */
  token(): Promise<string>;
  onProgress?(progress: Progress): void;
  /** Where to say what the response could lose; the engine's own logger, in a route. */
  log?(line: string): void;
}

/**
 * Rethrows a refusal that came before any upload was started, marked as one that left nothing on the channel. A
 * `CompositionError` (an unknown composition, an unreadable delivery) is turned into the `ConnectionError` of the
 * same status and words, so the flag has somewhere to be; anything else goes through as it was.
 */
export function beforeUpload(error: unknown): never {
  if (error instanceof ConnectionError || error instanceof CompositionError) throw new ConnectionError(error.status, error.message, true);
  throw error;
}

/** The compositions with a send under way, so a second press of Send cannot start the same videos twice. */
const sending = new Set<string>();

interface Planned {
  format: string;
  render: string;
  file: string;
  bytes: number;
  snippet: VideoSnippet;
  status: VideoStatus;
}

/** What a field of the delivery would have to be for YouTube to take it, or null when it already is. */
function capsOf(format: string, snippet: VideoSnippet): string | null {
  const refuse = (what: string) => `${format} can't be sent: ${what} Change it in the delivery and send again.`;
  if (snippet.title === "") return refuse("it has no title, neither its own, the shared one nor the composition's.");
  if ([...snippet.title].length > TITLE_MAX) return refuse(`its title is ${[...snippet.title].length} characters and YouTube takes at most ${TITLE_MAX}.`);
  if (/[<>]/.test(snippet.title)) return refuse("its title has a < or a >, which YouTube refuses.");
  if (/[<>]/.test(snippet.description)) return refuse("its description has a < or a >, which YouTube refuses.");
  if (Buffer.byteLength(snippet.description) > DESCRIPTION_MAX_BYTES) return refuse(`its description is over YouTube's ${DESCRIPTION_MAX_BYTES} bytes.`);
  if (tagsLength(snippet.tags) > TAGS_MAX) return refuse(`its tags come to more than YouTube's ${TAGS_MAX} characters together.`);
  return null;
}

/** The sentence for a take that is already up, with its link, so the owner can look before deciding to send it again. */
const alreadySent = (format: string, render: string, sent: SentVideo) =>
  `${format}'s render ${render} was already sent to YouTube on ${sent.at}: ${sent.url}. Sending it again puts a second copy up and leaves that one where it is; send with replace to do it anyway.`;

/**
 * What a render is that the owner may not mean to post (712). A draft, or a part of the cut (a range), is refused unless
 * `confirm` is set, naming each; one that the composition has been edited since is posted but said so, in the log. A record
 * that can't be read, or has no edit to compare with, says nothing: the render is not blamed for what isn't known.
 */
async function vet(args: SendArgs, format: string, render: string, recordFile: string, head: string | null): Promise<void> {
  const record = (await readFile(recordFile, "utf8").then((t) => JSON.parse(t) as { quality?: string; range?: unknown; commits?: { edit?: string | null } }).catch(() => null)) ?? {};
  const what = [record.quality === "draft" ? "a draft-quality export" : null, record.range ? "a part of the cut, not all of it" : null].filter(Boolean);
  if (what.length > 0 && !args.confirm) throw new ConnectionError(409, `${format} ships the render ${render}, which is ${what.join(" and ")}. Send it again with confirm to post it anyway, or pick a finished whole-cut render for ${format}.`);
  if (head && record.commits?.edit && record.commits.edit !== head) (args.log ?? ((line: string) => console.error(line)))(`${format} ${render} is out of date: "${args.name}" was edited after this render began. Posting it as it is.`);
}

/**
 * Checks everything that can be checked without sending, for every format. The first thing wrong is thrown, naming
 * the format and the render, and nothing has been uploaded by then.
 */
export async function plan(args: SendArgs): Promise<Planned[]> {
  const { store, compositions, name, replace } = args;
  // The name becomes a path segment below, so it is held to being one before anything else is asked of it.
  if (/[\\/]/.test(name) || name === "." || name === "..") throw new ConnectionError(400, `"${name}" isn't a composition's name.`);
  const status = statusOf(args);
  const [detail, delivery] = await Promise.all([compositions.read(name), compositions.delivery(name)]);
  // Renders named by the caller are sent in place of the ones the delivery ships; each still names a render folder, so it is held to one.
  for (const r of args.renders ?? []) if (!FORMAT_DIR.test(r.format) || !/^[\w.-]+$/.test(r.render) || r.render.startsWith(".")) throw new ConnectionError(400, `"${r.format}/${r.render}" isn't a format and a render of "${name}".`);
  const ships: Record<string, string> = args.renders?.length ? Object.fromEntries(args.renders.map((r) => [r.format, r.render])) : delivery.ships;
  const formats = [...new Set(args.renders?.length ? Object.keys(ships) : args.formats?.length ? args.formats : Object.keys(delivery.ships).sort())];
  if (formats.length === 0) throw new ConnectionError(409, `Nothing ships from "${name}" yet: pick the render that ships in a format in its delivery first.`);

  const planned: Planned[] = [];
  for (const format of formats) {
    const render = ships[format];
    if (render === undefined) throw new ConnectionError(409, `No render is picked to ship in ${format}: pick one in the delivery first.`);
    const sent = delivery.sent.find((v) => v.destination === "youtube" && v.format === format && v.render === render);
    if (sent && !replace) throw new ConnectionError(409, alreadySent(format, render, sent));

    const file = store.path(path.join("renders", name, format, render, "render.mp4"));
    // A render's record is written after its video, once, when the render is done: a video without one is still being made.
    const stat = await lstat(file).catch(() => null);
    const record = await lstat(path.join(path.dirname(file), "render.json")).catch(() => null);
    if (!stat?.isFile() || !record?.isFile()) {
      throw new ConnectionError(409, `${format} ships the render ${render}, but its video isn't there${stat?.isFile() ? " (it is still being rendered)" : " (was it deleted?)"}. Pick another render for ${format}, or render it again.`);
    }
    if (stat.size === 0) throw new ConnectionError(409, `${format} ships the render ${render}, but its video is empty. Pick another render for ${format}, or render it again.`);
    await vet(args, format, render, path.join(path.dirname(file), "render.json"), detail.history?.head ?? null);

    const own = metadataFor(delivery, format, detail.title, detail.about ?? "");
    const said = args.title ? { ...own, title: args.title, description: args.description ?? "" } : own;
    const snippet: VideoSnippet = { title: said.title.trim(), description: said.description.trim(), tags: said.tags, categoryId: delivery.categoryId };
    const wrong = capsOf(format, snippet);
    if (wrong) throw new ConnectionError(400, wrong);
    // What is asked (public for the studio's Send). A project Google has not audited has it locked private whatever is asked, which is the audit flag's business, not this request's.
    planned.push({ format, render, file, bytes: stat.size, snippet, status: { ...status, selfDeclaredMadeForKids: delivery.madeForKids } });
  }
  return planned;
}

/** The privacy and schedule asked for, checked: a schedule is ISO, in the future, and on a private video (YouTube's rule). */
function statusOf(args: Pick<SendArgs, "privacy" | "publishAt">): Pick<VideoStatus, "privacyStatus" | "publishAt"> {
  const privacy = args.privacy ?? (args.publishAt ? "private" : "public");
  if (!PRIVACIES.includes(privacy)) throw new ConnectionError(400, `"${String(privacy)}" isn't a privacy: private, unlisted or public.`);
  if (args.publishAt === undefined) return { privacyStatus: privacy };
  const at = Date.parse(args.publishAt);
  if (!/^\d{4}-\d\d-\d\dT/.test(args.publishAt) || Number.isNaN(at)) throw new ConnectionError(400, `"${args.publishAt}" isn't a time to publish at: give an ISO time, 2026-11-08T18:00:00Z.`);
  if (at <= Date.now()) throw new ConnectionError(400, `${args.publishAt} has passed: a scheduled video needs a time to come.`);
  if (privacy !== "private") throw new ConnectionError(400, `A scheduled video goes up private and YouTube makes it public at ${args.publishAt}, so it can't be asked ${privacy}: leave privacy private.`);
  return { privacyStatus: "private", publishAt: new Date(at).toISOString() };
}

/** YouTube's refusal as the owner's next step. The reasons are YouTube's own names; the ones not named here are passed on in its words. */
function explain(format: string, error: YouTubeApiError): ConnectionError {
  // A 5xx or a 408 is not a refusal: the same error comes from the PUT of the file itself, where the upload may have completed and only the answer been lost. Whatever reason it names, it is worded as an upload that may be up, and never as one that was refused, because nothing is recorded and a second Send would put a second copy on the channel.
  if (error.status >= 500 || error.status === 408) return new ConnectionError(502, `YouTube answered the upload of ${format} with an error (${error.message}), so it may or may not have gone up. It is not resumed and nothing is recorded here; look in YouTube Studio for a half-finished or finished video before sending again.`);
  switch (error.reason) {
    case "quotaExceeded":
    case "dailyLimitExceeded":
      return new ConnectionError(429, `The day's YouTube quota for this project is spent, so ${format} was not sent. It resets at midnight Pacific Time; send it again after that.`);
    case "rateLimitExceeded":
    case "userRateLimitExceeded":
      return new ConnectionError(429, `YouTube asks for fewer requests at once, so ${format} was not sent. Wait a few minutes and send it again.`);
    case "uploadLimitExceeded":
      return new ConnectionError(429, `This channel has uploaded as many videos as YouTube lets it for now, so ${format} was not sent. Try again later.`);
    case "youtubeSignupRequired":
      return new ConnectionError(409, `The connected Google account has no YouTube channel, so ${format} was not sent. Make a channel on that account, or connect another one.`);
    case "invalidTitle":
    case "invalidDescription":
    case "invalidTags":
    case "invalidCategoryId":
      return new ConnectionError(400, `YouTube refused ${format}'s words (${error.reason}): ${error.message} Change them in the delivery and send again.`);
  }
  if (error.status === 401) return new ConnectionError(401, `YouTube did not accept the connection's access, so ${format} was not sent. Connect YouTube again.`);
  return new ConnectionError(502, `YouTube refused ${format}: ${error.message}`);
}

/**
 * Uploads the formats one after another and records each as soon as it is up, not at the end: a later format
 * failing must not leave an earlier video live and unrecorded, because the record is the only way back to it.
 */
export async function send(args: SendArgs): Promise<SentToYouTube> {
  const { compositions, api, name } = args;
  const log = args.log ?? ((line: string) => console.error(line));
  const key = `${args.store.root}\0${name}`;
  // Claimed before anything is read, so a second send waits on no stale idea of what was already sent.
  // This press uploaded nothing, though the send that is under way is uploading: the flag speaks of this press.
  if (sending.has(key)) throw new ConnectionError(409, `"${name}" is already being sent to YouTube. Wait for it to finish.`, true);
  sending.add(key);
  try {
    // A refusal here is the whole send refused: no upload has been started.
    const planned = await plan(args).catch(beforeUpload);
    const sent: SentVideo[] = [];
    const privacy: Record<string, string | null> = {};
    // What was already up when a later format fails, so the owner is never left to guess which videos exist. `leftNothingUp` says the failing format put nothing on the channel; the videos named here are the ones that did.
    const failed = (error: ConnectionError, leftNothingUp = false) => {
      const named = sent.length === 0 ? error.message : `${error.message} Already on YouTube: ${sent.map((v) => `${v.format} ${v.url}`).join(", ")}.`;
      return new ConnectionError(error.status, named, leftNothingUp);
    };

    for (const one of planned) {
      let videoId: string;
      let privacyStatus: string | null;
      // Once the file is being handed over, a failure may have left a video behind that nobody was told the id of.
      let uploading = false;
      try {
        const token = await args.token();
        uploading = true;
        ({ videoId, privacyStatus } = await api.insert({ token, file: one.file, bytes: one.bytes, snippet: one.snippet, status: one.status, onProgress: (done) => args.onProgress?.({ format: one.format, done, bytes: one.bytes, percent: one.bytes > 0 ? Math.min(100, Math.floor((done / one.bytes) * 100)) : 100 }), session: sessionFile(args.store, name, one) }));
      } catch (error) {
        if (error instanceof ConnectionError) throw failed(error, !uploading);
        // A 4xx is YouTube refusing, which is a video it did not make. A 5xx is not that: the same error comes from the PUT of the file itself, where under the resumable protocol the upload may have completed and only the answer been lost. A 408 is a timeout of the same kind.
        if (error instanceof YouTubeApiError) throw failed(explain(one.format, error), error.status >= 400 && error.status < 500 && error.status !== 408);
        const why = error instanceof Error ? error.message : String(error);
        // Before the file is handed over nothing is on the channel, so the owner is not sent looking for a video.
        if (!uploading) throw failed(new ConnectionError(502, `${one.format} was not sent: an access token could not be had (${why}). Try again.`), true);
        // The upload went in pieces and the session is kept: a second Send carries on from what YouTube has. Nothing is recorded until it is whole.
        throw failed(new ConnectionError(502, `The upload of ${one.format} did not finish (${why}). It is not resumed on its own and nothing is recorded here; send again to carry on from where it stopped, or look in YouTube Studio for a half-finished video.`));
      }
      if (typeof videoId !== "string" || !VIDEO_ID.test(videoId)) {
        log(`YouTube accepted the upload of ${name} ${one.format} (render ${one.render}) but answered with an id this engine does not recognise: ${JSON.stringify(videoId)}. Look for the video in YouTube Studio.`);
        throw failed(new ConnectionError(502, `YouTube answered the upload of ${one.format} with an id this engine does not recognise, so no link was made. If the video is on the channel, it was not recorded here; check YouTube Studio.`));
      }
      const video: SentVideoMade = {
        destination: "youtube",
        format: one.format,
        render: one.render,
        videoId,
        url: watchUrl(videoId),
        at: new Date().toISOString(),
        // What sent it, where said: what the studio's plain Send recorded before stays as it was.
        ...(args.privacy !== undefined || args.publishAt !== undefined ? { privacy: one.status.privacyStatus } : {}),
        ...(one.status.publishAt ? { publishAt: one.status.publishAt } : {}),
        ...(args.madeBy !== undefined ? { run: args.madeBy?.run ?? null, item: args.madeBy?.item ?? null, ...(args.madeBy?.node ? { node: args.madeBy.node } : {}) } : {}),
        ...(args.connector ? { connector: args.connector } : {}),
      };
      try {
        await compositions.appendSent(name, [video]);
      } catch (error) {
        // The video is live and the record of it is not. The answer to this request can be lost (a closed tab, a proxy that gave up on a long send), so the link is also put where it outlives the response: the log.
        log(`YouTube accepted the upload of ${name} ${one.format} (render ${one.render}) but it could not be recorded in the delivery (${error instanceof Error ? error.message : String(error)}). videoId=${video.videoId} url=${video.url}`);
        throw failed(new ConnectionError(500, `${one.format} is up on YouTube at ${video.url}, but the engine could not record it (${error instanceof Error ? error.message : String(error)}). Keep that link; the remaining formats were not sent.`), true);
      }
      sent.push(video);
      privacy[one.format] = typeof privacyStatus === "string" ? privacyStatus : null;
    }
    return { sent, privacy };
  } finally {
    sending.delete(key);
  }
}

/** The upload session of one render, kept in the store. It names the file's size and time, so a render that was replaced is not carried on from. */
function sessionFile(store: Store, name: string, one: Planned): UploadSession {
  const where = store.path(path.join("uploads", "youtube", name, one.format, `${one.render}.json`));
  const stamp = async () => (await lstat(one.file).catch(() => null))?.mtimeMs ?? null;
  return {
    async load() {
      const saved = await readFile(where, "utf8").then((t) => JSON.parse(t) as { url?: unknown; bytes?: unknown; mtime?: unknown }).catch(() => null);
      return saved && typeof saved.url === "string" && saved.bytes === one.bytes && saved.mtime === (await stamp()) ? saved.url : null;
    },
    async save(url) {
      if (url === null) return void (await rm(where, { force: true }));
      await mkdir(path.dirname(where), { recursive: true });
      await writeFile(where, JSON.stringify({ url, bytes: one.bytes, mtime: await stamp() }));
    },
  };
}

/** How long an upload request may go without a byte moving or an answer before it is cut off. */
export const STALL_MS = 120_000;

const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";

/** YouTube's refusal of a request, from a body that may not be what it says it is. */
async function refusedBy(res: Response): Promise<YouTubeApiError> {
  const body: unknown = await res.json().catch(() => null);
  const error = (body as { error?: { message?: unknown; errors?: Array<{ reason?: unknown }> } } | null)?.error;
  const reason = typeof error?.errors?.[0]?.reason === "string" ? error.errors[0].reason : "";
  return new YouTubeApiError(res.status, reason, typeof error?.message === "string" ? error.message : `status ${res.status}`);
}

const SESSION_HOSTS = new Set(["upload.googleapis.com", "www.googleapis.com"]);

/**
 * The address the file is sent to, from the `Location` YouTube answered the first call with, or null when it is
 * not one to send the token to: the token goes on to this address, so it goes only over https to one of the two
 * hosts YouTube's resumable sessions are served from. A suffix of `googleapis.com` is too wide: customer-named
 * buckets on `storage.googleapis.com` sit under it.
 */
export function sessionAddress(where: string | null): URL | null {
  let url: URL;
  try {
    url = new URL(where ?? "");
  } catch {
    return null;
  }
  return url.protocol === "https:" && SESSION_HOSTS.has(url.hostname) ? url : null;
}

/**
 * The second call of the resumable upload: the whole file, streamed to the session address. The length is set
 * by hand because a streamed body otherwise goes out chunked, and Google's upload server wants to be told how
 * much is coming; undici sends the header as given and then holds the stream to it. It takes the address as an
 * argument, apart from the host pin in `insert`, so a test can aim it at a server of its own and read what was sent.
 */
export async function putFile(session: URL, token: string, file: string, bytes: number, onProgress: (done: number) => void, signal?: AbortSignal): Promise<Response> {
  let done = 0;
  async function* counted() {
    for await (const chunk of createReadStream(file)) {
      done += (chunk as Buffer).length;
      onProgress(done);
      yield chunk;
    }
  }
  return fetch(session, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "video/mp4", "content-length": String(bytes) },
    body: Readable.toWeb(Readable.from(counted())) as unknown as RequestInit["body"],
    duplex: "half",
    signal,
  } as RequestInit);
}

/** The size of one piece: a multiple of 256 KiB, which YouTube's resumable upload requires of every piece but the last. */
export const CHUNK = 8 * 1024 * 1024;
/** How many times a piece is tried again after the connection fails, each time after asking YouTube what it has. */
export const RETRIES = 5;

/** What an answer to a piece, or to a question about the session, says YouTube has: the next byte to send, or "done" when the video is made. */
type Held = { next: number } | { done: Response } | { gone: true };

function heldBy(res: Response): Held {
  if (res.status === 200 || res.status === 201) return { done: res };
  if (res.status === 404 || res.status === 410) return { gone: true };
  if (res.status !== 308) throw new YouTubeApiError(res.status, "", `status ${res.status}`);
  const match = /^bytes=0-(\d+)$/.exec(res.headers.get("range") ?? "");
  return { next: match ? Number(match[1]) + 1 : 0 };
}

/** Asks YouTube how much of the file the session has. */
async function asked(session: URL, token: string, bytes: number, signal?: AbortSignal): Promise<Held> {
  const res = await fetch(session, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-length": "0", "content-range": `bytes */${bytes}` }, signal });
  // A refusal other than the three answers is YouTube's own, with its reason.
  if (res.status >= 400 && res.status !== 404 && res.status !== 410) throw await refusedBy(res);
  return heldBy(res);
}

/** One piece of the file, from `start` to `end` (exclusive), sent with the range it covers. */
export async function putRange(session: URL, token: string, file: string, start: number, end: number, bytes: number, signal?: AbortSignal): Promise<Response> {
  const body = Readable.toWeb(createReadStream(file, { start, end: end - 1 })) as unknown as RequestInit["body"];
  return fetch(session, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "video/mp4", "content-length": String(end - start), "content-range": `bytes ${start}-${end - 1}/${bytes}` },
    body,
    duplex: "half",
    signal,
  } as RequestInit);
}

/**
 * YouTube's resumable upload, in pieces. The first call says what is coming and gets a session address, which is
 * saved; the file then goes in pieces, each said with its range, and YouTube's own count of what it has is what
 * the next piece starts from. A piece the connection cuts is not started over: YouTube is asked what it has and the
 * upload goes on from there. A session saved by an earlier attempt (an engine restart, a failed Send) is asked the
 * same question first. The session is dropped once the video is made, or when YouTube no longer knows it.
 */
export const realYouTubeApi: YouTubeApi = {
  async insert({ token, file, bytes, snippet, status, onProgress, session: kept }) {
    // A request that goes quiet is cut off, so a stalled upload fails and lets go of the send's lock instead of holding it until the engine restarts. It is a stall, not a total: a long upload that keeps moving is left to finish.
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new Error(`YouTube went quiet for ${STALL_MS / 1000} seconds`)), STALL_MS);
    };
    touch();
    try {
      let session: URL | null = null;
      let offset = 0;
      let finished: Response | null = null;
      // A saved session is asked what it has; one YouTube has forgotten, or one that is not an address to trust, is begun again.
      const saved = sessionAddress((await kept?.load()) ?? null);
      if (saved) {
        const held = await asked(saved, token, bytes, controller.signal).catch((error) => {
          if (error instanceof YouTubeApiError && error.status < 500) return { gone: true } as Held;
          throw error;
        });
        touch();
        if ("done" in held) finished = held.done;
        else if ("next" in held) [session, offset] = [saved, held.next];
      }
      if (!session && !finished) {
        const started = await fetch(UPLOAD, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8", "x-upload-content-length": String(bytes), "x-upload-content-type": "video/mp4" },
          body: JSON.stringify({ snippet, status }),
          signal: controller.signal,
        });
        touch();
        if (!started.ok) throw await refusedBy(started);
        const where = started.headers.get("location");
        session = sessionAddress(where);
        if (!session) throw new Error("YouTube did not give an address to upload to");
        await kept?.save(session.toString());
        offset = 0;
      }
      onProgress(offset);
      let failures = 0;
      while (!finished) {
        const end = Math.min(offset + CHUNK, bytes);
        let held: Held;
        try {
          const res = await putRange(session!, token, file, offset, end, bytes, controller.signal);
          touch();
          if (res.status >= 400 && res.status !== 404 && res.status !== 410) {
            const refused = await refusedBy(res);
            // A 5xx is tried again like a cut connection; a 4xx is YouTube's refusal.
            if (refused.status < 500) throw refused;
            throw Object.assign(refused, { retry: true });
          }
          held = heldBy(res);
        } catch (error) {
          const retry = (error as { retry?: boolean }).retry === true || !(error instanceof YouTubeApiError);
          // Our own stall timer is a failure to report, not one to retry through; the saved session lets the next Send go on.
          if (!retry || controller.signal.aborted || ++failures > RETRIES) throw error;
          await new Promise((resolve) => setTimeout(resolve, Math.min(2 ** failures * 250, 5000)));
          const now = await asked(session!, token, bytes, controller.signal).catch((again) => {
            if (again instanceof YouTubeApiError && again.status < 500) throw again;
            return null;
          });
          touch();
          if (now === null) continue;
          held = now;
        }
        if ("gone" in held) {
          await kept?.save(null);
          throw new YouTubeApiError(404, "", "YouTube no longer has the upload session; send again to start it afresh");
        }
        if ("done" in held) finished = held.done;
        else {
          failures = 0;
          offset = held.next;
          onProgress(offset);
        }
      }
      const answer = (await finished.json().catch(() => null)) as { id?: unknown; status?: { privacyStatus?: unknown } } | null;
      if (typeof answer?.id !== "string") throw new Error("YouTube's answer to the upload had no video id");
      onProgress(bytes);
      await kept?.save(null);
      return { videoId: answer.id, privacyStatus: typeof answer.status?.privacyStatus === "string" ? answer.status.privacyStatus : null };
    } finally {
      clearTimeout(timer);
    }
  },
};
