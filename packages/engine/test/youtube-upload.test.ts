import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDelivery } from "@homestudio/contract/api";
import { CompositionError, Compositions } from "../src/compositions/compositions";
import { registerConnections } from "../src/connections/routes";
import { ConnectionError } from "../src/connections/youtube-oauth";
import { writeConnection } from "../src/connections/youtube-store";
import { STALL_MS, YouTubeApiError, putFile, realYouTubeApi, send, sessionAddress, watchUrl, type Progress, type SendArgs, type VideoSnippet, type VideoStatus, type YouTubeApi } from "../src/connections/youtube-upload";
import { resolveConfig } from "../src/config";
import { ProducerFiles } from "../src/producer-files";
import { createEngine, type Engine } from "../src/server";
import { Store } from "../src/store";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The upload. It is the one step of the connector that lands in public under the owner's name and cannot be
 * taken back, so these tests care most about what must NOT go up: a format whose render is gone, a title YouTube
 * would refuse, a take already sent, a second press of Send; and about what must not be lost once something has:
 * the record of it. Nothing here reaches YouTube. Every test hands `send` a fake `YouTubeApi`; the real one,
 * which does the resumable upload, is never run by them.
 */

const connection = { account: "studio@example.com", connectedAt: "2026-10-21T09:00:00.000Z", audited: false, refreshToken: "1//refresh" };
const env = { HOMESTUDIO_YOUTUBE_CLIENT_ID: "client-id", HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "client-secret" };
const TAKE = "20261018-200041-v5";
const OTHER = "20261019-090000-v6";

interface Call {
  token: string;
  file: string;
  bytes: number;
  snippet: VideoSnippet;
  status: VideoStatus;
}

/** A YouTube that answers each upload with the next id (or error) and remembers what it was asked. */
function fakeApi(...answers: Array<string | Error>) {
  const calls: Call[] = [];
  const made = { privacyStatus: "public" as string | null };
  let hold: Promise<void> | null = null;
  const api: YouTubeApi = {
    async insert({ onProgress, ...call }) {
      calls.push(call);
      onProgress(call.bytes);
      if (hold) await hold;
      const answer = answers.shift() ?? `vid${String(calls.length).padStart(8, "0")}`;
      if (answer instanceof Error) throw answer;
      return { videoId: answer, privacyStatus: made.privacyStatus };
    },
  };
  return {
    api,
    calls,
    /** What this YouTube says every video was made. */
    made,
    /** Makes every upload wait until the returned function is called. */
    hold: () => {
      let release!: () => void;
      hold = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
  };
}

let engine: Engine;
let root: string;
let store: Store;
let compositions: Compositions;

beforeEach(async () => {
  const made = await makeProducer();
  root = await makeStore();
  const config = resolveConfig({ port: 80, store: root, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  const created = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "cut", shots: [{ producer: "t", shot: "alpha" }] } });
  expect(created.statusCode, created.body).toBe(201);
  store = new Store(root);
  compositions = new Compositions(store, () => null, new ProducerFiles(store));
});

afterEach(async () => {
  await engine.close();
});

/** A finished render on disk: its video, and the record that is written once the video is whole. */
async function render(format: string, id: string, { record = true, video = "bytes of a video", said = {} as object } = {}) {
  const folder = store.path(`renders/cut/${format}/${id}`);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "render.mp4"), video);
  if (record) await writeFile(path.join(folder, "render.json"), JSON.stringify(said));
}

/** What the owner has written and picked: the edit is the delivery's own, so the fixtures go in the way the owner's do. */
const deliver = (edit: object) => compositions.setDelivery("cut", edit);
const delivery = (): Promise<CompositionDelivery> => compositions.delivery("cut");

const token = async () => "ya29.access";

const args = (api: YouTubeApi, over: Partial<SendArgs> = {}): SendArgs => ({ store, compositions, api, name: "cut", token, ...over });

/** The usual send: a title, and the one render in 16:9 that ships. */
async function ready() {
  await render("16x9", TAKE);
  await deliver({ title: "The teaser", description: "What it is.", tags: ["launch"], ships: { "16x9": TAKE } });
}

describe("sending a format", () => {
  it("uploads its render once and records one sent video, with an address made from the id", async () => {
    await ready();
    const youtube = fakeApi("dQw4w9WgXcQ");
    const { sent } = await send(args(youtube.api));

    expect(youtube.calls).toHaveLength(1);
    expect(youtube.calls[0]).toMatchObject({ token: "ya29.access", file: store.path(`renders/cut/16x9/${TAKE}/render.mp4`), bytes: "bytes of a video".length });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ destination: "youtube", format: "16x9", render: TAKE, videoId: "dQw4w9WgXcQ", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
    expect((await delivery()).sent).toEqual(sent);
  });

  it("goes out public, and says whether it is made for kids as the delivery does", async () => {
    await ready();
    const first = fakeApi();
    await send(args(first.api));
    expect(first.calls[0]?.status).toEqual({ privacyStatus: "public", selfDeclaredMadeForKids: false });

    await deliver({ madeForKids: true });
    const second = fakeApi();
    await send(args(second.api, { replace: true }));
    expect(second.calls[0]?.status).toEqual({ privacyStatus: "public", selfDeclaredMadeForKids: true });
  });

  it("goes out with the format's own words, else the shared ones, and the delivery's category", async () => {
    await render("9x16", OTHER);
    await ready();
    await deliver({ ships: { "9x16": OTHER }, formats: { "9x16": { title: "The teaser, short", tags: ["shorts"] } }, categoryId: "22" });
    const youtube = fakeApi();
    await send(args(youtube.api));
    // 16x9 first, the formats being sent in order of their names.
    expect(youtube.calls.map((c) => c.snippet)).toEqual([
      { title: "The teaser", description: "What it is.", tags: ["launch"], categoryId: "22" },
      { title: "The teaser, short", description: "What it is.", tags: ["shorts"], categoryId: "22" },
    ]);
  });

  it("makes the address from the id and from nothing else", async () => {
    expect(watchUrl("dQw4w9WgXcQ")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await ready();
    // An id that is not YouTube's: it is never built into an address, and nothing is recorded as if it were a link.
    const youtube = fakeApi("javascript:alert(1)");
    await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 502, message: expect.stringContaining("id this engine does not recognise") });
    expect((await delivery()).sent).toEqual([]);
  });

  it("tells the progress of each format as it goes", async () => {
    await ready();
    const seen: Progress[] = [];
    await send(args(fakeApi().api, { onProgress: (p) => seen.push(p) }));
    expect(seen).toEqual([{ format: "16x9", done: "bytes of a video".length, bytes: "bytes of a video".length, percent: 100 }]);
  });

  it("sends only the formats named", async () => {
    await render("9x16", OTHER);
    await ready();
    await deliver({ ships: { "9x16": OTHER } });
    const youtube = fakeApi();
    const { sent } = await send(args(youtube.api, { formats: ["9x16"] }));
    expect(sent.map((v) => v.format)).toEqual(["9x16"]);
    expect(youtube.calls).toHaveLength(1);
  });
});

describe("what is refused before anything goes up", () => {
  it("is a format whose render is not on disk, named with its render, and no other format is sent in its place", async () => {
    await render("16x9", TAKE);
    await deliver({ title: "The teaser", ships: { "16x9": TAKE, "9x16": OTHER } });
    const youtube = fakeApi();
    // 16x9 is whole and comes first; it must not go up because 9x16 behind it cannot.
    await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(new RegExp(`9x16 ships the render ${OTHER}.*isn't there`)) });
    expect(youtube.calls).toEqual([]);
    expect((await delivery()).sent).toEqual([]);
  });

  it("is a render still being made, which has its video but not yet its record", async () => {
    await render("16x9", TAKE, { record: false });
    await deliver({ title: "The teaser", ships: { "16x9": TAKE } });
    const youtube = fakeApi();
    await expect(send(args(youtube.api))).rejects.toMatchObject({ message: expect.stringContaining("still being rendered") });
    expect(youtube.calls).toEqual([]);
  });

  it("is a draft or a part of the cut, unless confirm says to post it anyway (712)", async () => {
    await render("16x9", TAKE, { said: { quality: "draft" } });
    await render("16x9", OTHER, { said: { quality: "looks", range: { from: 1, to: 5 } } });
    for (const take of [TAKE, OTHER]) {
      await deliver({ title: "The teaser", ships: { "16x9": take } });
      const youtube = fakeApi();
      await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("with confirm") });
      expect(youtube.calls).toEqual([]);
    }
    const youtube = fakeApi();
    expect((await send(args(youtube.api, { confirm: true }))).sent).toHaveLength(1);
  });

  it("posts an export the composition was edited after, and says so in the log (712)", async () => {
    await render("16x9", TAKE, { said: { quality: "looks", commits: { edit: "not-the-head" } } });
    await deliver({ title: "The teaser", ships: { "16x9": TAKE } });
    const log: string[] = [];
    const youtube = fakeApi();
    await send(args(youtube.api, { log: (line) => log.push(line) }));
    expect(youtube.calls).toHaveLength(1);
    expect(log.join("\n")).toContain("out of date");
  });

  it("is an empty video", async () => {
    await render("16x9", TAKE, { video: "" });
    await deliver({ title: "The teaser", ships: { "16x9": TAKE } });
    await expect(send(args(fakeApi().api))).rejects.toMatchObject({ message: expect.stringContaining("is empty") });
  });

  it("is a format with no render picked, and nothing at all when none is", async () => {
    await ready();
    await expect(send(args(fakeApi().api, { formats: ["9x16"] }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("No render is picked to ship in 9x16") });
    await deliver({ ships: { "16x9": null } });
    await expect(send(args(fakeApi().api))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Nothing ships") });
  });

  it("is a title over a hundred characters", async () => {
    await ready();
    const youtube = fakeApi();
    await deliver({ title: "x".repeat(101) });
    await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/16x9 can't be sent: its title is 101 characters and YouTube takes at most 100/) });
    expect(youtube.calls).toEqual([]);
  });

  it("is a title or a description with angle brackets, and tags past YouTube's total", async () => {
    await ready();
    await deliver({ title: "a < b" });
    await expect(send(args(fakeApi().api))).rejects.toMatchObject({ message: expect.stringContaining("< or a >") });
    await deliver({ title: "fine", description: "<script>" });
    await expect(send(args(fakeApi().api))).rejects.toMatchObject({ message: expect.stringContaining("its description has a < or a >") });
    await deliver({ description: "ok", tags: Array.from({ length: 30 }, (_, i) => `${String(i).padStart(2, "0")}${"t".repeat(18)}`) });
    await expect(send(args(fakeApi().api))).rejects.toMatchObject({ message: expect.stringContaining("tags come to more than YouTube's 500") });
  });

  it("is a take already sent, unless replace says to send it again", async () => {
    await ready();
    const first = fakeApi("aaaaaaaaaaa");
    await send(args(first.api));

    const again = fakeApi("bbbbbbbbbbb");
    await expect(send(args(again.api))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("https://www.youtube.com/watch?v=aaaaaaaaaaa") });
    expect(again.calls).toEqual([]);

    await send(args(again.api, { replace: true }));
    // The second is a second video; the first is still on the record, and is the link back to it.
    expect((await delivery()).sent.map((v) => v.videoId)).toEqual(["aaaaaaaaaaa", "bbbbbbbbbbb"]);
  });

  it("is not a different take in the same format: it sends without replace", async () => {
    await ready();
    await send(args(fakeApi("aaaaaaaaaaa").api));
    await render("16x9", OTHER);
    await deliver({ ships: { "16x9": OTHER } });
    const next = fakeApi("bbbbbbbbbbb");
    const { sent } = await send(args(next.api));
    expect(sent.map((v) => [v.render, v.videoId])).toEqual([[OTHER, "bbbbbbbbbbb"]]);
  });

  it("is a composition that isn't there", async () => {
    await expect(send(args(fakeApi().api, { name: "nope" }))).rejects.toMatchObject({ status: 404 });
    await expect(send(args(fakeApi().api, { name: "../cut" }))).rejects.toMatchObject({ status: 400 });
  });

  it("is a second send of the same composition while one is under way, and the first is not disturbed", async () => {
    await ready();
    const youtube = fakeApi("aaaaaaaaaaa");
    const release = youtube.hold();
    const first = send(args(youtube.api));
    // Let the first reach its upload.
    while (youtube.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("already being sent") });
    release();
    expect((await first).sent.map((v) => v.videoId)).toEqual(["aaaaaaaaaaa"]);
    // And once it has finished the claim is gone: the take is refused for being sent, not for being under way.
    await expect(send(args(youtube.api))).rejects.toMatchObject({ message: expect.stringContaining("was already sent") });
  });
});

describe("when YouTube or the connection says no", () => {
  it("says the day's quota is spent and when it resets, and records nothing", async () => {
    await ready();
    const youtube = fakeApi(new YouTubeApiError(403, "quotaExceeded", "The request cannot be completed because you have exceeded your quota."));
    await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/quota for this project is spent.*resets at midnight Pacific Time/) });
    expect((await delivery()).sent).toEqual([]);
  });

  it("tells the owner the grant ran out and to connect again, and records nothing", async () => {
    await ready();
    const youtube = fakeApi();
    const ran = () => Promise.reject(new ConnectionError(401, "The grant ran out: Google no longer honours this connection. Connect YouTube again."));
    await expect(send(args(youtube.api, { token: ran }))).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/grant ran out.*Connect YouTube again/) });
    expect(youtube.calls).toEqual([]);
    expect((await delivery()).sent).toEqual([]);
  });

  it("keeps the first format's record when the second is refused, and says which video is up", async () => {
    await render("9x16", OTHER);
    await ready();
    await deliver({ ships: { "9x16": OTHER } });
    const youtube = fakeApi("aaaaaaaaaaa", new YouTubeApiError(403, "quotaExceeded", "quota"));
    await expect(send(args(youtube.api))).rejects.toMatchObject({ status: 429, message: expect.stringContaining("Already on YouTube: 16x9 https://www.youtube.com/watch?v=aaaaaaaaaaa") });
    expect((await delivery()).sent.map((v) => [v.format, v.videoId])).toEqual([["16x9", "aaaaaaaaaaa"]]);
  });

  it("says an upload cut off is not resumed, records nothing and points at YouTube Studio", async () => {
    await ready();
    await expect(send(args(fakeApi(new TypeError("fetch failed")).api))).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/did not finish \(fetch failed\).*not resumed.*YouTube Studio/) });
    expect((await delivery()).sent).toEqual([]);
  });

  it("passes on YouTube's own words for a refusal it has no advice for", async () => {
    await ready();
    await expect(send(args(fakeApi(new YouTubeApiError(400, "", "The video is a bad one.")).api))).rejects.toMatchObject({ status: 502, message: "YouTube refused 16x9: The video is a bad one." });
  });

  it("gives the link when the video is up and the engine cannot write it down, and logs it where a lost response cannot take it", async () => {
    await ready();
    const broken = { read: compositions.read.bind(compositions), delivery: compositions.delivery.bind(compositions), appendSent: () => Promise.reject(new Error("EROFS")) };
    const logged: string[] = [];
    await expect(send(args(fakeApi("aaaaaaaaaaa").api, { compositions: broken, log: (line) => logged.push(line) }))).rejects.toMatchObject({ status: 500, message: expect.stringMatching(/up on YouTube at https:\/\/www\.youtube\.com\/watch\?v=aaaaaaaaaaa.*EROFS/) });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("videoId=aaaaaaaaaaa");
    expect(logged[0]).toContain("url=https://www.youtube.com/watch?v=aaaaaaaaaaa");
    expect(logged[0]).toContain("EROFS");
  });

  it("logs an id it does not recognise too, quoted, since the video may be live", async () => {
    await ready();
    const logged: string[] = [];
    await expect(send(args(fakeApi("javascript:alert(1)").api, { log: (line) => logged.push(line) }))).rejects.toMatchObject({ status: 502 });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('"javascript:alert(1)"');
  });
});

/**
 * `leftNothingUp` is what lets the studio tell the owner that nothing went up. It is a claim about their channel, so
 * it is set where the engine knows it and is absent everywhere it does not: a failure that may have left a
 * half-made video must never carry it, however likely it is that nothing did.
 */
describe("which failures say they left nothing on the channel", () => {
  const left = (promise: Promise<unknown>) => promise.then(() => "sent", (e: unknown) => (e as ConnectionError).leftNothingUp);

  it("says so of a refusal before any upload: the plan, and a token that could not be had", async () => {
    await ready();
    expect(await left(send(args(fakeApi().api, { formats: ["9x16"] })))).toBe(true);
    const ran = () => Promise.reject(new ConnectionError(401, "The grant ran out."));
    expect(await left(send(args(fakeApi().api, { token: ran })))).toBe(true);
  });

  it("says so of YouTube refusing an upload, for any reason it gives", async () => {
    await ready();
    expect(await left(send(args(fakeApi(new YouTubeApiError(403, "quotaExceeded", "quota")).api)))).toBe(true);
    expect(await left(send(args(fakeApi(new YouTubeApiError(400, "", "bad")).api)))).toBe(true);
  });

  it("does not say so of a YouTube error that is a 5xx or a timeout, since the upload may have completed and only the answer been lost", async () => {
    await ready();
    for (const status of [500, 502, 503, 504, 408]) expect(await left(send(args(fakeApi(new YouTubeApiError(status, "", "x")).api))), String(status)).toBe(false);
    // Its named reasons are a 4xx's too, but a 5xx that names one is still not a refusal.
    expect(await left(send(args(fakeApi(new YouTubeApiError(503, "quotaExceeded", "x")).api)))).toBe(false);
  });

  it("words a 5xx or a timeout as an upload that may be up, never as a refusal, so Send is not pressed again on the strength of 'refused'", async () => {
    await ready();
    for (const [status, reason] of [[500, ""], [503, "quotaExceeded"], [408, ""], [502, "backendError"]] as const) {
      const failure = (await send(args(fakeApi(new YouTubeApiError(status, reason, "Backend Error")).api)).catch((e: unknown) => e)) as ConnectionError;
      expect(failure.message, String(status)).toMatch(/YouTube Studio/);
      expect(failure.message, String(status)).toMatch(/before sending again/);
      expect(failure.message, String(status)).toMatch(/nothing is recorded here/);
      expect(failure.message, String(status)).not.toMatch(/refused|was not sent/);
    }
  });

  it("still words a 4xx as a refusal, with no hunt for a video", async () => {
    await ready();
    const failure = (await send(args(fakeApi(new YouTubeApiError(403, "forbidden", "Nope.")).api)).catch((e: unknown) => e)) as ConnectionError;
    expect(failure.message).toContain("YouTube refused");
    expect(failure.message).not.toContain("YouTube Studio");
  });

  it("says so of a later format failing, because the earlier one is named in the message", async () => {
    await render("9x16", OTHER);
    await ready();
    await deliver({ ships: { "9x16": OTHER } });
    const failure = await send(args(fakeApi("aaaaaaaaaaa", new YouTubeApiError(403, "quotaExceeded", "quota")).api)).catch((e: ConnectionError) => e);
    expect(failure).toMatchObject({ leftNothingUp: true, message: expect.stringContaining("Already on YouTube") });
  });

  it("says so of a video that is up but could not be recorded, since its message carries the link", async () => {
    await ready();
    const broken = { read: compositions.read.bind(compositions), delivery: compositions.delivery.bind(compositions), appendSent: () => Promise.reject(new Error("EROFS")) };
    expect(await left(send(args(fakeApi("aaaaaaaaaaa").api, { compositions: broken, log: () => {} })))).toBe(true);
  });

  it("does not say so of an upload cut off, which may have left a half-made video", async () => {
    await ready();
    expect(await left(send(args(fakeApi(new TypeError("fetch failed")).api)))).toBe(false);
  });

  it("does not say so of an id it does not recognise, since the video may be on the channel with no link", async () => {
    await ready();
    expect(await left(send(args(fakeApi("javascript:alert(1)").api, { log: () => {} })))).toBe(false);
  });

  it("says so of a send turned away because another is uploading now, since this press uploaded nothing", async () => {
    await ready();
    const youtube = fakeApi("aaaaaaaaaaa");
    const release = youtube.hold();
    const first = send(args(youtube.api));
    while (youtube.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await left(send(args(youtube.api)))).toBe(true);
    release();
    await first;
  });

  it("says so of a composition that isn't there, and of a delivery that can't be read, which are refused before any upload", async () => {
    await ready();
    expect(await left(send(args(fakeApi().api, { name: "nope" })))).toBe(true);
    const unreadable = { read: compositions.read.bind(compositions), delivery: () => Promise.reject(new CompositionError(409, "delivery.json can't be read.")), appendSent: compositions.appendSent.bind(compositions) };
    const failure = await send(args(fakeApi().api, { compositions: unreadable })).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ConnectionError);
    expect(failure).toMatchObject({ status: 409, leftNothingUp: true });
  });

  it("says so of an access token that could not be had for a reason that is not a ConnectionError, and does not send the owner looking for a video", async () => {
    await ready();
    const failure = (await send(args(fakeApi().api, { token: () => Promise.reject(new TypeError("fetch failed")) })).catch((e: unknown) => e)) as ConnectionError;
    expect(failure).toMatchObject({ leftNothingUp: true });
    expect(failure.message).not.toContain("YouTube Studio");
  });

  it("does not say so of a cut-off upload after an earlier format went up, though the earlier one is named", async () => {
    await render("9x16", OTHER);
    await ready();
    await deliver({ ships: { "9x16": OTHER } });
    const failure = await send(args(fakeApi("aaaaaaaaaaa", new TypeError("fetch failed")).api)).catch((e: ConnectionError) => e);
    expect(failure).toMatchObject({ leftNothingUp: false, message: expect.stringContaining("Already on YouTube") });
  });
});

describe("what YouTube made of the privacy", () => {
  it("is returned as YouTube answered it, by format, whatever was asked", async () => {
    await ready();
    const youtube = fakeApi();
    youtube.made.privacyStatus = "private";
    const { sent, privacy } = await send(args(youtube.api));
    // Public was asked (see above); private is what YouTube says it made, and that is what is reported.
    expect(youtube.calls[0]?.status.privacyStatus).toBe("public");
    expect(sent).toHaveLength(1);
    expect(privacy).toEqual({ "16x9": "private" });
  });

  it("is null when YouTube did not say, and is not guessed from the audit flag", async () => {
    await ready();
    const youtube = fakeApi();
    youtube.made.privacyStatus = null;
    expect((await send(args(youtube.api))).privacy).toEqual({ "16x9": null });
  });
});

describe("the real upload's requests, aimed at nothing of YouTube's", () => {
  it("sends the session only to https on one of the two hosts YouTube serves it from, and to no other host under googleapis.com", () => {
    expect(sessionAddress("https://www.googleapis.com/upload/youtube/v3/videos?upload_id=x")?.hostname).toBe("www.googleapis.com");
    expect(sessionAddress("https://upload.googleapis.com/resumable?upload_id=x")?.hostname).toBe("upload.googleapis.com");
    for (const bad of [null, "", "not a url", "http://www.googleapis.com/x", "https://evil.example/x", "https://googleapis.com.evil.example/x", "https://evilgoogleapis.com/x", "javascript:alert(1)", "https://storage.googleapis.com/a-customers-bucket/x", "https://googleapis.com/x", "https://oauth2.googleapis.com/x", "https://x.upload.googleapis.com/x", "https://upload.googleapis.com.evil.example/x"]) expect(sessionAddress(bad), String(bad)).toBeNull();
  });

  it("puts the file with its length stated and not chunked, reports its progress, and carries the token", async () => {
    await ready();
    const file = store.path(`renders/cut/16x9/${TAKE}/render.mp4`);
    let seen: { headers: IncomingHttpHeaders; body: string } | null = null;
    const server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("end", () => {
        seen = { headers: req.headers, body: Buffer.concat(parts).toString() };
        res.end(JSON.stringify({ id: "x" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const progress: number[] = [];
      const res = await putFile(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/session`), "ya29.access", file, "bytes of a video".length, (done) => progress.push(done));
      expect(res.ok).toBe(true);
      expect(seen!.body).toBe("bytes of a video");
      expect(seen!.headers["content-length"]).toBe(String("bytes of a video".length));
      expect(seen!.headers["transfer-encoding"]).toBeUndefined();
      expect(seen!.headers["content-type"]).toBe("video/mp4");
      expect(seen!.headers.authorization).toBe("Bearer ya29.access");
      expect(progress.at(-1)).toBe("bytes of a video".length);
    } finally {
      server.close();
    }
  });
});

describe("an upload that stalls", () => {
  it("is cut off by the signal putFile is given, and the lock is let go, so the next send can start", async () => {
    await ready();
    const file = store.path(`renders/cut/16x9/${TAKE}/render.mp4`);
    // A server that takes the request and never answers.
    const server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const controller = new AbortController();
      const stalled = putFile(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/session`), "ya29.access", file, "bytes of a video".length, () => {}, controller.signal);
      setTimeout(() => controller.abort(new Error("went quiet")), 50);
      await expect(stalled).rejects.toThrow("went quiet");
    } finally {
      server.closeAllConnections();
      server.close();
    }
    // A send whose upload failed that way is told so, and the next one is not told "already being sent".
    const cutOff = fakeApi(new Error("YouTube went quiet for 120 seconds"), "aaaaaaaaaaa");
    await expect(send(args(cutOff.api))).rejects.toMatchObject({ status: 502, message: expect.stringContaining("YouTube Studio") });
    await expect(send(args(cutOff.api))).resolves.toMatchObject({ sent: [expect.objectContaining({ videoId: "aaaaaaaaaaa" })] });
  });

  it("makes the real insert give up after STALL_MS of nothing, with a reason", async () => {
    await ready();
    const file = store.path(`renders/cut/16x9/${TAKE}/render.mp4`);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // A fetch that never answers and honours only its signal.
    vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))));
    try {
      const insert = realYouTubeApi.insert({ token: "t", file, bytes: 16, snippet: { title: "t", description: "", tags: [], categoryId: "28" }, status: { privacyStatus: "public", selfDeclaredMadeForKids: false }, onProgress: () => {} });
      const outcome = expect(insert).rejects.toThrow(/went quiet/);
      await vi.advanceTimersByTimeAsync(STALL_MS + 1);
      await outcome;
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("the send route", () => {
  let app: FastifyInstance;

  /** Google's token endpoint as the route reaches it: the answers it is given, in order. */
  const google = (...answers: Response[]) => (async () => answers.shift() ?? new Response("{}", { status: 500 })) as unknown as typeof fetch;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  async function start(youtube: YouTubeApi, fetch_: typeof fetch, environment: NodeJS.ProcessEnv = env) {
    app = Fastify();
    registerConnections(app, { store, port: 4710, env: environment, fetch_, compositions, api: youtube });
    await app.ready();
  }
  const post = (payload: unknown, name = "cut") => app.inject({ method: "POST", url: `/api/compositions/${name}/send/youtube`, payload: payload as never });

  afterEach(async () => {
    await app.close();
  });

  it("sends what ships with a fresh access token, and answers what went up", async () => {
    await ready();
    await writeConnection(store, connection);
    const youtube = fakeApi("dQw4w9WgXcQ");
    await start(youtube.api, google(json(200, { access_token: "ya29.fresh" })));
    const res = await post({});
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { sent: Array<{ url: string }> }).sent.map((v) => v.url)).toEqual(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"]);
    // What YouTube made of it, from its answer: the studio says so when it is not what was asked.
    expect((res.json() as { privacy: unknown }).privacy).toEqual({ "16x9": "public" });
    expect(youtube.calls[0]?.token).toBe("ya29.fresh");
  });

  it("answers an expired grant as 401 with the owner's next step, and appends nothing to sent", async () => {
    await ready();
    await writeConnection(store, connection);
    const youtube = fakeApi();
    // What Google answers a refresh token past its seven days in Testing.
    await start(youtube.api, google(json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." })));
    const res = await post({});
    expect(res.statusCode).toBe(401);
    expect((res.json() as { message: string }).message).toMatch(/grant ran out.*Connect YouTube again/);
    expect((res.json() as { leftNothingUp?: boolean }).leftNothingUp).toBe(true);
    expect(youtube.calls).toEqual([]);
    expect((await delivery()).sent).toEqual([]);
  });

  it("asks for a connection first, and for the client", async () => {
    await ready();
    await start(fakeApi().api, google());
    const unconnected = await post({});
    expect(unconnected.statusCode).toBe(409);
    expect((unconnected.json() as { leftNothingUp?: boolean }).leftNothingUp).toBe(true);
    await app.close();
    await writeConnection(store, connection);
    await start(fakeApi().api, google(), {});
    const res = await post({});
    expect(res.statusCode).toBe(409);
    expect((res.json() as { message: string }).message).toContain("HOMESTUDIO_YOUTUBE_CLIENT_ID");
    expect((res.json() as { leftNothingUp?: boolean }).leftNothingUp).toBe(true);
  });

  // It takes a permission away with chmod, which Windows ignores (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("does not take a token file it cannot read for no connection", async () => {
    await ready();
    await writeConnection(store, connection);
    await start(fakeApi().api, google());
    await chmod(store.path("connections/youtube.json"), 0o000);
    try {
      const res = await post({});
      expect(res.statusCode).toBe(500);
      expect((res.json() as { message: string }).message).toContain("can't be read");
      expect((res.json() as { leftNothingUp?: boolean }).leftNothingUp).toBe(true);
    } finally {
      await chmod(store.path("connections/youtube.json"), 0o600);
    }
  });

  it("carries the claim on the 409 for a send already under way, since this press uploaded nothing", async () => {
    await ready();
    await writeConnection(store, connection);
    const youtube = fakeApi("dQw4w9WgXcQ");
    const release = youtube.hold();
    await start(youtube.api, google(json(200, { access_token: "ya29.fresh" }), json(200, { access_token: "ya29.fresh" })));
    const first = post({});
    while (youtube.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await post({});
    expect(second.statusCode).toBe(409);
    expect((second.json() as { message: string }).message).toContain("already being sent");
    expect((second.json() as { leftNothingUp?: boolean }).leftNothingUp).toBe(true);
    release();
    expect((await first).statusCode).toBe(200);
  });

  it("carries the claim on a composition that isn't there", async () => {
    await writeConnection(store, connection);
    await start(fakeApi().api, google(json(200, { access_token: "ya29.fresh" })));
    const res = await post({}, "nope");
    expect(res.statusCode).toBe(404);
    expect((res.json() as { leftNothingUp?: boolean }).leftNothingUp).toBe(true);
  });

  it("leaves the claim out of an answer for a failure that may have left a video behind", async () => {
    await ready();
    await writeConnection(store, connection);
    await start(fakeApi(new TypeError("fetch failed")).api, google(json(200, { access_token: "ya29.fresh" })));
    const res = await post({});
    expect(res.statusCode).toBe(502);
    expect(res.json()).not.toHaveProperty("leftNothingUp");
  });

  it("answers a composition that isn't there as 404, and a flag that isn't yes or no as 400", async () => {
    await writeConnection(store, connection);
    await start(fakeApi().api, google(json(200, { access_token: "ya29.fresh" })));
    expect((await post({}, "nope")).statusCode).toBe(404);
    expect((await post({ replace: "maybe" })).statusCode).toBe(400);
  });
});

describe("an upload that picks up where it stopped (713)", () => {
  const SESSION = "https://upload.googleapis.com/upload/youtube/v3/videos?upload_id=abc";
  const SIZE = 20 * 1024 * 1024;
  const snippet = { title: "t", description: "", tags: [], categoryId: "28" };
  const status: VideoStatus = { privacyStatus: "public", selfDeclaredMadeForKids: false };

  /** YouTube's resumable endpoint, in-process: it keeps what it was given, and `cut` makes a piece fail after taking half of it. */
  function fakeYouTube(behave: { cutAt?: number; refuseAt?: number } = {}) {
    const held: Buffer[] = [];
    const heldBytes = () => held.reduce((n, b) => n + b.length, 0);
    const log = { starts: 0, ranges: [] as string[] };
    const fetch_ = (async (url: string | URL, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      if (String(url).startsWith("https://www.googleapis.com/upload")) {
        log.starts++;
        return new Response(null, { status: 200, headers: { location: SESSION } });
      }
      const range = headers["content-range"]!;
      log.ranges.push(range);
      const total = Number(range.split("/")[1]);
      const asks = range.startsWith("bytes */");
      if (!asks) {
        const start = Number(/^bytes (\d+)-/.exec(range)![1]);
        const body = Buffer.from(await new Response(init.body as ReadableStream).arrayBuffer());
        if (behave.refuseAt === start) return new Response(JSON.stringify({ error: { message: "no" } }), { status: 400 });
        if (behave.cutAt === start) {
          held.push(body.subarray(0, 4 * 1024 * 1024));
          behave.cutAt = undefined;
          throw new TypeError("fetch failed");
        }
        expect(start).toBe(heldBytes());
        held.push(body);
      }
      if (heldBytes() >= total) return new Response(JSON.stringify({ id: "aaaaaaaaaaa", status: { privacyStatus: "public" } }), { status: 200 });
      return new Response(null, { status: 308, headers: heldBytes() > 0 ? { range: `bytes=0-${heldBytes() - 1}` } : {} });
    }) as unknown as typeof fetch;
    return { fetch_, log, bytes: () => Buffer.concat(held) };
  }

  async function bigFile() {
    const file = path.join(root, "big.mp4");
    const data = Buffer.alloc(SIZE);
    for (let i = 0; i < SIZE; i += 997) data[i] = i % 251;
    await writeFile(file, data);
    return { file, data };
  }

  afterEach(() => vi.unstubAllGlobals());

  it("goes on from what YouTube has when the connection is cut midway, and shows the percentage as it goes", async () => {
    const { file, data } = await bigFile();
    const yt = fakeYouTube({ cutAt: 8 * 1024 * 1024 });
    vi.stubGlobal("fetch", yt.fetch_);
    const seen: number[] = [];
    const out = await realYouTubeApi.insert({ token: "t", file, bytes: SIZE, snippet, status, onProgress: (done) => seen.push(done) });
    expect(out.videoId).toBe("aaaaaaaaaaa");
    expect(yt.bytes().equals(data)).toBe(true);
    // One session, and the piece after the cut starts at the 12 MiB YouTube has, not at 0 and not at 8 MiB.
    expect(yt.log.starts).toBe(1);
    expect(yt.log.ranges).toContain(`bytes ${12 * 1024 * 1024}-${SIZE - 1}/${SIZE}`);
    expect(yt.log.ranges.filter((r) => r.startsWith("bytes 0-"))).toHaveLength(1);
    expect(seen.at(-1)).toBe(SIZE);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it("carries on from the saved session after the engine restarts, and forgets it once the video is made", async () => {
    const { file, data } = await bigFile();
    let kept: string | null = null;
    const session = { load: async () => kept, save: async (url: string | null) => void (kept = url) };
    const behave = { refuseAt: 8 * 1024 * 1024 as number | undefined };
    const yt = fakeYouTube(behave);
    vi.stubGlobal("fetch", yt.fetch_);
    await expect(realYouTubeApi.insert({ token: "t", file, bytes: SIZE, snippet, status, onProgress: () => {}, session })).rejects.toBeInstanceOf(YouTubeApiError);
    expect(kept).toBe(SESSION);
    // A new process: the session is read back and YouTube, still holding the first 8 MiB, is asked what it has.
    behave.refuseAt = undefined;
    const seen: number[] = [];
    await expect(realYouTubeApi.insert({ token: "t", file, bytes: SIZE, snippet, status, onProgress: (done) => seen.push(done), session })).resolves.toMatchObject({ videoId: "aaaaaaaaaaa" });
    expect(seen[0]).toBe(8 * 1024 * 1024);
    expect(yt.log.starts).toBe(1);
    expect(yt.bytes().equals(data)).toBe(true);
    expect(kept).toBeNull();
  });

  it("starts a fresh session when YouTube no longer knows the saved one", async () => {
    const { file } = await bigFile();
    let kept: string | null = SESSION;
    const session = { load: async () => kept, save: async (url: string | null) => void (kept = url) };
    const yt = fakeYouTube();
    vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) => ((init.headers as Record<string, string>)["content-range"]?.startsWith("bytes */") && yt.log.starts === 0 ? Promise.resolve(new Response(null, { status: 404 })) : yt.fetch_(url, init)));
    await expect(realYouTubeApi.insert({ token: "t", file, bytes: SIZE, snippet, status, onProgress: () => {}, session })).resolves.toMatchObject({ videoId: "aaaaaaaaaaa" });
    expect(yt.log.starts).toBe(1);
  });

  it("says each format's percentage in its progress, through send", async () => {
    await ready();
    const seen: Progress[] = [];
    await send(args(fakeApi().api, { onProgress: (p) => seen.push(p) }));
    expect(seen.at(-1)).toMatchObject({ format: "16x9", percent: 100 });
  });
});
