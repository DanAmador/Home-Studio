import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Comment, CompositionDetail } from "@homestudio/contract/api";
import { applyEdit, commentsAfter, type HandEdit, type LibraryFacts, playedIn, type Pin, type Timeline, timelineOf, type TimelineClip, type TimelineText } from "@homestudio/contract/hand-edits";
import { leavesOf } from "@homestudio/contract/scenes";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * What the studio shows the moment an edit is made by hand is what the engine then makes of it (editor-by-hand 824): every
 * edit goes both ways, through the engine on a real composition of recordings and through `applyEdit`, and the two timelines
 * agree within a frame. The engine is right: a difference is mended in `packages/contract/src/hand-edits.ts`.
 *
 * The edit has a clip and a text held to words of the music, a block from before splits made two clips
 * (`old-split-block.json`), a clip at 2x, one from the middle of a long recording, and sounds from before they were linked to clips where a test says so.
 */

const LIMIT = 300_000;
const FRAME = 1 / 30;
const EDIT = "/api/compositions/edit";
const WORDS = [["One", 0.4, 0.7], ["two", 1.2, 1.5], ["three", 2.6, 2.9]].map(([text, start, end], i) => ({ id: `w${i}`, text: text as string, start: start as number, end: end as number }));
const MUSIC_WORDS = Array.from({ length: 30 }, (_, i) => ({ id: `w${i}`, text: `beat${i}`, start: i + 0.1, end: i + 0.4 }));
let engine: Engine;
let store: string;
let project: string;
const media = new Map<string, Buffer>();

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "homestudio-hand-edits-"));
  for (const [file, seconds] of [["first.mp4", 3], ["second.mp4", 4], ["long.mp4", 24]] as const) {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=green:size=160x90:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, file)]);
  }
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=110:duration=30", "-ac", "1", path.join(dir, "music.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:size=90x160", "-frames:v", "1", path.join(dir, "photo.jpg")]);
  for (const file of ["first.mp4", "second.mp4", "long.mp4", "music.wav", "photo.jpg"]) media.set(file, await readFile(path.join(dir, file)));
  await rm(dir, { recursive: true });
}, LIMIT);

const caption = (id: string, start: number, duration: number) => ({ id, kind: "caption", start, duration, text: id, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });

beforeEach(async () => {
  const made = await makeProducer();
  project = made.project;
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "none", words: WORDS }) });
  await ok("POST", "/api/compositions", { name: "edit", shots: [], width: 160, height: 90 });
  for (const file of ["first.mp4", "second.mp4", "long.mp4"]) await ok("POST", `/api/library/recordings?folder=clips&name=${file}`, media.get(file), { "content-type": "video/mp4" });
  for (const file of ["first.mp4", "second.mp4"]) await ok("POST", `${EDIT}/recordings`, { recording: `clips/${file}` });
  // The same two recordings as an engine from before kept them once the second was split: a block of two.
  const old = JSON.parse(await readFile(path.join(import.meta.dirname, "old-split-block.json"), "utf8")) as Record<string, string>;
  for (const [name, text] of Object.entries(old)) {
    await mkdir(path.dirname(file(name)), { recursive: true });
    await writeFile(file(name), text);
  }
  // Of the long one only 9 s from its middle: a trim let out past the sound kept with them has it cut again.
  for (const [recording, span] of [["long.mp4", { from: 8, to: 17 }], ["second.mp4"], ["first.mp4"]] as const) await ok("POST", `${EDIT}/recordings`, { recording: `clips/${recording}`, ...(span ? { span } : {}) });
  let d = await ok("POST", `${EDIT}/audio/files?name=music.wav&track=2&start=0`, media.get("music.wav"), { "content-type": "audio/wav" });
  await writeFile(file("audio/music.wav.transcript.json"), JSON.stringify({ file: "music.wav", model: "none", seconds: 30, words: MUSIC_WORDS, silences: [], quiets: [] }));
  const music = d.audio.clips.find((c) => c.file === "music.wav")!.id;
  const [, , long, fast, held] = d.shotsInOrder.map((s) => s.slot) as [string, string, string, string, string];
  await ok("PUT", `${EDIT}/scenes/${fast}/speed`, { rate: 2 });
  await ok("PUT", `${EDIT}/cues`, { slot: long, cue: caption("say", 1, 2) });
  await ok("PUT", `${EDIT}/cues`, { slot: "first", cue: caption("hello", 0.5, 1) });
  await ok("PUT", `${EDIT}/cues`, { slot: fast, cue: caption("quick", 0.2, 1) });
  await ok("PUT", `${EDIT}/cues`, { slot: "second-b", cue: caption("deep", 0.3, 0.9) });
  await ok("PUT", `${EDIT}/anchors`, { slot: long, id: "say", word: `${music}:w8`, edge: "start" });
  d = await ok("PUT", `${EDIT}/anchors`, { slot: held, word: `${music}:w17`, edge: "start" });
  expect(d.shotsInOrder.at(-1)!.anchor).toMatchObject({ flag: null });
  expect(d.shotsInOrder.at(-1)!.start).toBeCloseTo(17.1, 2);
}, LIMIT);

afterEach(() => engine.close(), LIMIT);

const send = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
const ok = async <T = CompositionDetail>(...call: Parameters<typeof send>) => {
  const res = await send(...call);
  expect(res.statusCode, `${call[0]} ${call[1]}: ${res.body}`).toBeLessThan(300);
  return res.json() as T;
};
const file = (name: string) => path.join(store, "compositions/edit", name);

/** An edit as the page asks the engine for it. */
function ask(edit: HandEdit): Parameters<typeof send> {
  switch (edit.do) {
    case "move":
      return ["PUT", `${EDIT}/order`, { slots: edit.order, ...(edit.within ? { in: edit.within } : {}) }];
    case "trimStart":
      return ["PUT", `${EDIT}/scenes/${edit.slot}/head`, { head: edit.head }];
    case "trimEnd":
      return ["PUT", `${EDIT}/scenes/${edit.slot}/length`, { seconds: edit.seconds }];
    case "speed":
      return ["PUT", `${EDIT}/scenes/${edit.slot}/speed`, { rate: edit.rate }];
    case "delete": {
      const { do: _, ...items } = edit;
      return ["POST", `${EDIT}/delete`, items];
    }
    case "lift":
    case "lower": {
      const { do: _, ...clips } = edit;
      return ["POST", `${EDIT}/${edit.do}`, clips];
    }
    case "moveAbove": {
      const { do: _, ...clips } = edit;
      return ["POST", `${EDIT}/above/move`, clips];
    }
    case "split": {
      const { do: _, slot, ...how } = edit;
      return ["POST", `${EDIT}/scenes/${slot}/split`, how];
    }
    case "splitSound": {
      const { do: _, id, ...how } = edit;
      return ["POST", `${EDIT}/audio/clips/${id}/split`, how];
    }
    case "moveSound":
    case "trimSound": {
      const { do: _, id, ...to } = edit;
      return ["PATCH", `${EDIT}/audio/clips/${id}`, to];
    }
    case "link":
      return ["PUT", `${EDIT}/audio/clips/${edit.id}/link`, { clip: edit.clip }];
    case "unlink":
      return ["DELETE", `${EDIT}/audio/clips/${edit.id}/link`];
    case "textTimes":
      return ["PATCH", `${EDIT}/elements/times`, { edits: edit.edits }];
    case "cutRange":
      return ["POST", `${EDIT}/range/cut`, { start: edit.start, end: edit.end }];
    case "paste": {
      const { do: _, source: __, ...items } = edit;
      return ["POST", `${EDIT}/paste`, items];
    }
    case "add": {
      const { do: _, library: __, ...add } = edit;
      return ["POST", `${EDIT}/recordings`, add];
    }
  }
}

/** What the library says of its recordings, as the page has it. */
const libraryNow = async () => {
  const of = (await ok<{ folders: { recordings: LibraryFacts[] }[] }>("GET", "/api/library")).folders;
  return of.flatMap((f) => f.recordings);
};
/** Every file of the composition with what it holds, but the words and captions, which are written whenever a recording has been heard. */
const filesNow = async () => {
  const dir = path.join(store, "compositions/edit");
  const held = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).filter((f) => !/captions\.html|\.transcript\.json|\.tmp$/.test(f)).sort();
  return Promise.all(held.map(async (f) => [path.relative(dir, f), (await readFile(f)).toString("base64")]));
};
const now = async () => timelineOf(await ok("GET", EDIT));

/** Where two timelines differ by more than a frame, or in what they hold; empty when they agree. */
function differences(mine: Timeline, engines: Timeline): string[] {
  const out: string[] = [];
  const near = (at: string, a: number | undefined, b: number | undefined, within = FRAME) => {
    if (a === b || (a !== undefined && b !== undefined && Math.abs(a - b) <= within)) return;
    out.push(`${at}: ${a}, the engine ${b}`);
  };
  const same = (at: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${at}: ${JSON.stringify(a)}, the engine ${JSON.stringify(b)}`);
  };
  const pin = (p?: Pin) => p && [p.ref, p.edge, p.frames];
  const text = (at: string, a: TimelineText, b: TimelineText) => {
    near(`${at} start`, a.start, b.start);
    near(`${at} length`, a.duration, b.duration);
    near(`${at} trimmed from`, a.trimmedFrom, b.trimmedFrom);
    same(`${at} hidden`, a.hidden, b.hidden);
    same(`${at} piece of`, a.pieceOf, b.pieceOf);
    same(`${at} pins`, [pin(a.pin), pin(a.pinEnd)], [pin(b.pin), pin(b.pinEnd)]);
  };
  const level = (at: string, a: readonly TimelineClip[], b: readonly TimelineClip[]) => {
    same(`${at} clips`, a.map((c) => c.slot), b.map((c) => c.slot));
    for (const c of a) {
      const e = b.find((x) => x.slot === c.slot);
      if (!e) continue;
      near(`${c.slot} start`, c.start, e.start);
      near(`${c.slot} length`, c.seconds, e.seconds);
      near(`${c.slot} head`, c.head, e.head);
      near(`${c.slot} rate`, c.rate, e.rate, 0.001);
      near(`${c.slot} footage`, c.footageSeconds, e.footageSeconds);
      same(`${c.slot} pin`, pin(c.pin), pin(e.pin));
      same(`${c.slot} texts`, c.texts.map((x) => x.id).sort(), e.texts.map((x) => x.id).sort());
      for (const x of c.texts) {
        const y = e.texts.find((z) => z.id === x.id);
        if (y) text(`${c.slot}/${x.id}`, x, y);
      }
      if (c.scenes || e.scenes) level(c.slot, c.scenes ?? [], e.scenes ?? []);
    }
  };
  level("main row", mine.clips, engines.clips);
  level("above", mine.above ?? [], engines.above ?? []);
  for (const a of mine.above ?? []) {
    const e = engines.above?.find((x) => x.slot === a.slot);
    if (!e) continue;
    same(`${a.slot} lies`, [a.row, a.over], [e.row, e.over]);
    near(`${a.slot} at`, a.at, e.at);
  }
  same("sounds", mine.sounds.map((s) => s.id).sort(), engines.sounds.map((s) => s.id).sort());
  for (const s of mine.sounds) {
    const e = engines.sounds.find((x) => x.id === s.id);
    if (!e) continue;
    near(`${s.id} start`, s.start, e.start);
    near(`${s.id} length`, s.duration, e.duration);
    near(`${s.id} from`, s.from, e.from);
    near(`${s.id} rate`, s.rate, e.rate, 0.001);
    near(`${s.id} holds from`, s.holds.from, e.holds.from);
    near(`${s.id} holds to`, s.holds.to, e.holds.to);
    near(`${s.id} footage`, s.footageSeconds, e.footageSeconds);
    same(`${s.id} on`, [s.track, s.clip, s.wordsOf], [e.track, e.clip, e.wordsOf]);
  }
  return out;
}

/** The edit made both ways, from the engine's own answer before it: they agree, and refuse the same. Gives the engine's answer. */
async function agree(edit: HandEdit, before?: Timeline): Promise<{ after: Timeline; mine: Timeline }> {
  const was = before ?? (await now());
  const mine = applyEdit(was, edit);
  const res = await send(...ask(edit));
  expect(res.statusCode, res.body).toBeLessThan(500);
  const says = `${JSON.stringify(edit)} (${res.statusCode}${res.statusCode >= 400 ? ` ${res.body}` : ""})`;
  expect(mine === was, `refused: ${says}`).toBe(res.statusCode >= 400);
  const after = res.statusCode >= 400 ? was : timelineOf(res.json() as CompositionDetail);
  expect(differences(mine, after), says).toEqual([]);
  return { after, mine };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const slots = (t: Timeline) => t.clips.map((c) => c.slot);
/** What each text says it is a piece of, "" for nothing. */
const piecesOf = (t: Timeline) => new Map([...leavesOf(t.clips).map((l) => l.scene), ...(t.above ?? [])].flatMap((c) => c.texts.map((x) => [`${c.slot}/${x.id}`, x.pieceOf ?? ""] as const)));
const leaves = (t: Timeline) => leavesOf(t.clips).map((l) => l.scene);
const own = (t: Timeline, slot: string) => t.sounds.find((s) => s.clip === slot)!;

describe("the page's timeline after an edit by hand is the engine's", () => {
  it("for a move, of a clip and of one inside a block", async () => {
    const t = await now();
    const [a, block, long, fast, held] = slots(t) as [string, string, string, string, string];
    await agree({ do: "move", order: [long, a, block, fast, held] });
    await agree({ do: "move", order: ["second-b", "second-a"], within: block });
    await agree({ do: "move", order: [held, block, a, long, fast] });
    await agree({ do: "move", order: [a, block] });
  }, LIMIT);
  it("for a trim of either end, in and out, past the file and past the sound kept", async () => {
    const [a, block, long, fast] = slots(await now()) as [string, string, string, string];
    for (const slot of [a, long, fast, block, "second-b"]) {
      await agree({ do: "trimStart", slot, head: 0.8 });
      await agree({ do: "trimEnd", slot, seconds: 0.9 });
      await agree({ do: "trimStart", slot, head: 0.2 });
      await agree({ do: "trimEnd", slot, seconds: 60 });
      await agree({ do: "trimStart", slot, head: 60 });
      await agree({ do: "trimStart", slot, head: 0 });
    }
  }, LIMIT);

  it("for a clip let out past the sound kept with it, from its recording and once that is gone", async () => {
    const long = slots(await now())[2]!;
    const kept = own(await now(), long).holds;
    await agree({ do: "trimStart", slot: long, head: 4 });
    const { after } = await agree({ do: "trimEnd", slot: long, seconds: 16 });
    expect(own(after, long).holds.from).toBeLessThan(kept.from - 1);
    expect(own(after, long).holds.to).toBeGreaterThan(kept.to + 1);
    await agree({ do: "trimStart", slot: long, head: 9 });
    await rm(path.join(store, "library/clips/long.mp4"));
    await agree({ do: "trimStart", slot: long, head: 5 });
    const was = await now();
    expect((await agree({ do: "trimStart", slot: long, head: 0 }, was)).mine).toBe(was);
  }, LIMIT);

  it("for a delete, of clips, sounds and texts at once", async () => {
    const t = await now();
    const [a, , long, fast] = slots(t) as [string, string, string, string];
    await agree({ do: "delete", texts: [{ slot: long, id: "say" }], sounds: [own(t, a).id] });
    await agree({ do: "delete", slots: ["second-a", fast], texts: [{ slot: fast, id: "quick" }] });
    await agree({ do: "delete", slots: ["second-b"] });
    await agree({ do: "delete", slots: ["nothing-there"] });
    await agree({ do: "delete", slots: slots(await now()) });
  }, LIMIT);

  it("for clips lifted to a row above, brought down and deleted there, and for the main row changed under them", async () => {
    const [a, block, long, fast, held] = slots(await now()) as [string, string, string, string, string];
    await agree({ do: "lift", slots: [a, fast] });
    await agree({ do: "lift", slots: ["second-a"], row: 1 });
    await agree({ do: "lift", slots: ["second-a"], row: 3, at: 2.5 });
    await agree({ do: "lift", slots: [block] });
    await agree({ do: "lift", slots: [long, held, "second-b"] });
    await agree({ do: "trimStart", slot: long, head: 1.5 });
    await agree({ do: "move", order: slots(await now()).reverse() });
    await agree({ do: "trimEnd", slot: long, seconds: 5 });
    await agree({ do: "speed", slot: long, rate: 2 });
    await agree({ do: "cutRange", start: 1, end: 2.2 });
    await agree({ do: "trimEnd", slot: a, seconds: 1 });
    await agree({ do: "delete", slots: [held] });
    await agree({ do: "lower", slots: ["second-a", a], before: long });
    await agree({ do: "lower", slots: ["nothing-there"] });
    await agree({ do: "delete", slots: [fast, long] });
  }, LIMIT);

  it("for every edit of clips above: moved, trimmed, split, sped up and pasted", async () => {
    const [a, block, long, fast] = slots(await now()) as [string, string, string, string];
    // The long one plays 9 s from the middle of its recording: let out, its sound is cut again.
    await agree({ do: "lift", slots: [long], at: 3 });
    await agree({ do: "lift", slots: [fast], at: 0 });
    await agree({ do: "moveAbove", slots: [long, fast], at: 1 });
    await agree({ do: "moveAbove", slots: [long, fast], row: 2 });
    await agree({ do: "moveAbove", slots: [fast], row: 3, at: 900 });
    await agree({ do: "moveAbove", slots: [long, fast], row: 3 });
    await agree({ do: "moveAbove", slots: [long, a] });
    await agree({ do: "moveAbove", slots: [fast], row: 2, at: 4.5 });
    for (const head of [3, 0, 1.234, 60]) await agree({ do: "trimStart", slot: long, head });
    for (const head of [0.8, 0.2, 60, 0]) await agree({ do: "trimStart", slot: fast, head });
    for (const seconds of [0.9, 60, 1.7]) for (const slot of [long, fast]) await agree({ do: "trimEnd", slot, seconds });
    await agree({ do: "moveAbove", slots: [fast], row: 1, at: 2 });
    await agree({ do: "moveAbove", slots: [long], row: 2, at: 0.7 });
    for (const rate of [2, 0.5, 1]) for (const slot of [long, fast]) await agree({ do: "speed", slot, rate });
    await agree({ do: "split", slot: long, at: 0.6, next: "above-later", nextSounds: { [own(await now(), long).id]: "above-later-voice" } });
    await agree({ do: "split", slot: long, at: 0.6 });
    await agree({ do: "split", slot: fast, at: 0.5 });
    await agree({ do: "trimEnd", slot: long, seconds: 3 });
    await agree({ do: "trimStart", slot: "above-later", head: 0 });
    await agree({ do: "paste", clips: [{ slot: long, start: 5 }, { slot: a, as: "over", start: 5 }, { slot: "above-later", start: 5, row: 1 }] });
    await agree({ do: "paste", clips: [{ slot: a, as: "first-over", start: 0, row: 3 }, { slot: long, as: "in-main" }, { slot: "above-later", start: 900 }], after: a, sounds: [{ id: own(await now(), fast).id, start: 40 }] });
    await agree({ do: "paste", clips: [{ slot: a, start: 0, row: 3 }] });
    await agree({ do: "paste", clips: [{ slot: block, start: 0 }] });
    await agree({ do: "paste", clips: [{ slot: a, row: 3 }] });
    await agree({ do: "lower", slots: ["above-later", "first-over"], before: block });
  }, LIMIT);

  it("for a clip above over one that is held to a word: put back on it, the clip and its sound go along", async () => {
    const [a, , long, , held] = slots(await now()) as [string, string, string, string, string];
    await agree({ do: "lift", slots: [a] });
    await agree({ do: "moveAbove", slots: [a], at: 17.5 });
    expect((await now()).above).toMatchObject([{ slot: a, over: held }]);
    for (const seconds of [6, 8]) {
      const { after } = await agree({ do: "trimEnd", slot: long, seconds });
      const [up] = after.above!;
      expect(up).toMatchObject({ over: held });
      expect(up!.start).toBeCloseTo(17.1, 2);
      expect(own(after, a).start).toBeCloseTo(up!.start, 2);
    }
  }, LIMIT);

  it("for clips above that meet: the later goes a row up, and with three rows full the edit is refused", async () => {
    const [a, , long, fast] = slots(await now()) as [string, string, string, string];
    // Over the long one from 1 s of it, and in the same row over its end.
    await agree({ do: "lift", slots: [fast], at: 8 });
    await agree({ do: "lift", slots: [a], at: 9.5, row: 1 });
    const { after } = await agree({ do: "cutRange", start: 5, end: 9 });
    expect(after.above!.map((c) => [c.slot, c.row])).toEqual([[fast, 1], [a, 2]]);
    for (const as of ["third", "fourth"]) await agree({ do: "paste", clips: [{ slot: fast, as, start: as === "third" ? 5.2 : 9 }] });
    expect((await now()).above!.map((c) => c.row)).toEqual([1, 1, 2, 3]);
    const was = await now();
    for (const edit of [{ do: "moveAbove", slots: ["fourth"], at: 5.6 }, { do: "cutRange", start: 5.55, end: 8.9 }] satisfies HandEdit[]) expect((await agree(edit, was)).after).toBe(was);
    await agree({ do: "trimEnd", slot: long, seconds: 5 });
  }, LIMIT);

  it("for a split of a clip, under names given and without, in a block and at 2x", async () => {
    const t = await now();
    const [a, block, long, fast] = slots(t) as [string, string, string, string];
    await agree({ do: "split", slot: a, at: 1, next: "a-later", nextSounds: { [own(t, a).id]: "a-later-voice" } });
    await agree({ do: "split", slot: long, at: 2.5 });
    await agree({ do: "split", slot: fast, at: 0.7, next: "fast-later" });
    await agree({ do: "split", slot: block, at: 0.5, next: "in-block" });
    await agree({ do: "split", slot: a, at: 0.01 });
    await agree({ do: "split", slot: a, at: 0.5, next: long });
    await agree({ do: "trimEnd", slot: "a-later", seconds: 0.5 });
  }, LIMIT);

  it("for a sound split, moved, trimmed, unlinked and linked", async () => {
    const t = await now();
    const [a, block, long] = slots(t) as [string, string, string];
    const music = t.sounds.find((s) => s.track === 2)!.id;
    const voice = own(t, long).id;
    await agree({ do: "splitSound", id: music, at: 4, next: "music-later" });
    await agree({ do: "splitSound", id: voice, at: own(t, long).start + 2 });
    await agree({ do: "moveSound", id: "music-later", start: 40 });
    await agree({ do: "moveSound", id: voice, start: 0 });
    await agree({ do: "moveSound", id: voice, start: 0.5, track: 3 });
    await agree({ do: "trimSound", id: music, start: 1, duration: 2, mediaStart: 1 });
    await agree({ do: "trimSound", id: music, duration: 90 });
    await agree({ do: "unlink", id: voice });
    await agree({ do: "trimEnd", slot: long, seconds: 3 });
    await agree({ do: "link", id: voice, clip: a });
    await agree({ do: "link", id: voice, clip: block });
    await agree({ do: "trimStart", slot: a, head: 1 });
  }, LIMIT);

  it("for a speed", async () => {
    const [a, block, long, fast] = slots(await now()) as [string, string, string, string];
    await agree({ do: "speed", slot: long, rate: 1.5 });
    await agree({ do: "speed", slot: fast, rate: 1 });
    await agree({ do: "speed", slot: "second-a", rate: 0.5 });
    await agree({ do: "speed", slot: a, rate: 12 });
    await agree({ do: "speed", slot: block, rate: 2 });
    await agree({ do: "trimEnd", slot: long, seconds: 2 });
  }, LIMIT);

  it("for a speed of a clip that starts past its film's end: refused before anything is written, in the main row and above", async () => {
    // The last clip is longer than its film, holding its last frame: cut there, the second half starts past the film's end.
    const held = (await now()).clips.at(-1)!;
    expect(held.seconds).toBeGreaterThan(held.footageSeconds! + 0.5);
    const { after } = await agree({ do: "split", slot: held.slot, at: held.footageSeconds! + 0.4 });
    const past = after.clips.at(-1)!;
    expect(past.slot).not.toBe(held.slot);
    expect(past.head).toBeGreaterThanOrEqual(past.footageSeconds!);
    const refused = async () => {
      const [was, before] = [await filesNow(), await now()];
      const res = await send("PUT", `${EDIT}/scenes/${past.slot}/speed`, { rate: 1.5 });
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { message: string }).message).toBe(`${past.slot} has no footage left to play at another speed.`);
      expect(await filesNow()).toEqual(was);
      expect((await agree({ do: "speed", slot: past.slot, rate: 1.5 })).after).toEqual(before);
    };
    await refused();
    await agree({ do: "lift", slots: [past.slot] });
    await refused();
  }, LIMIT);

  it("for the times of texts, held to a word and not", async () => {
    const [a, , long] = slots(await now()) as [string, string, string];
    await agree({ do: "textTimes", edits: [{ slot: a, id: "hello", start: 0.2 }, { slot: long, id: "say", duration: 1 }] });
    await agree({ do: "textTimes", edits: [{ slot: long, id: "say", start: 0.4 }] });
    await agree({ do: "textTimes", edits: [{ slot: long, id: "nothing-there", start: 0.4 }] });
    await agree({ do: "trimStart", slot: long, head: 1 });
  }, LIMIT);

  it("for texts moved and trimmed over cuts, and what is done to them there", async () => {
    const [a, block, long, fast, held] = slots(await now()) as [string, string, string, string, string];
    const at = (t: Timeline, slot: string) => leaves(t).find((c) => c.slot === slot)!;
    /** Every piece of texts over a cut, as `slot/id=what it is of`. */
    const pieces = (t: Timeline) => [...leaves(t), ...(t.above ?? [])].flatMap((c) => c.texts.flatMap((x) => (x.pieceOf ? [`${c.slot}/${x.id}=${x.pieceOf}`] : [])));
    const times = (t: Timeline, x: { slot: string; id: string; start?: number; duration?: number }) => agree({ do: "textTimes", edits: [x] }).then(({ after }) => (expect(after, JSON.stringify(x)).not.toEqual(t), after));

    // To another clip, then over two cuts, then by its last piece back and shorter.
    let t = await times(await now(), { slot: a, id: "hello", start: at(await now(), long).start + 0.2 });
    expect(at(t, a).texts).toEqual([]);
    const moved = at(t, long).texts.find((x) => x.id.includes("hello"))!;
    t = await times(t, { slot: long, id: moved.id, start: at(t, long).seconds - 0.5, duration: at(t, fast).seconds + 1 });
    expect(pieces(t).map((x) => x.split("/")[0])).toEqual([long, fast, held]);
    const last = pieces(t).at(-1)!.split("/")[1]!.split("=")[0]!;
    t = await times(t, { slot: held, id: last, start: -0.6, duration: 1 });
    expect(pieces(t).map((x) => x.split("/")[0])).toEqual([fast, held]);
    // Past the end of the video, and before its start.
    await agree({ do: "textTimes", edits: [{ slot: held, id: last, start: 500 }] });
    await agree({ do: "textTimes", edits: [{ slot: held, id: at(await now(), held).texts.at(-1)!.id, start: -500 }] });

    // One held to a word on both sides of a cut: moved, split, cut through, and several at once.
    t = await times(await now(), { slot: long, id: "say", start: 0.5, duration: at(await now(), long).seconds });
    expect(pieces(t)).toHaveLength(2);
    t = (await agree({ do: "split", slot: fast, at: 0.4 })).after;
    expect(pieces(t).length).toBeGreaterThan(2);
    await agree({ do: "speed", slot: long, rate: 1.25 });
    await agree({ do: "trimEnd", slot: long, seconds: at(await now(), long).seconds - 0.4 });
    await agree({ do: "textTimes", edits: [{ slot: long, id: "say", start: 0.6 }, { slot: fast, id: "quick", start: -1, duration: 2 }] });
    t = (await agree({ do: "paste", texts: [{ slot: long, id: "say", start: at(await now(), long).start - 0.5, as: "said" }] })).after;
    expect(pieces(t).some((x) => x.includes("/said"))).toBe(true);
    const over = at(t, long).start + at(t, long).seconds;
    await agree({ do: "cutRange", start: over - 0.2, end: over + 0.2 });
    // A clip put between leaves two; one deleted by any piece goes whole.
    t = await now();
    const row = t.clips.map((c) => c.slot);
    await agree({ do: "move", order: [...row.filter((x) => x !== long), long] });
    t = await now();
    const [slot, id] = pieces(t)[0]!.split("=")[0]!.split("/") as [string, string];
    await agree({ do: "delete", texts: [{ slot, id }] });
    await agree({ do: "lift", slots: [block], at: 0.5 });
    const up = (await now()).above?.[0];
    if (up) await agree({ do: "textTimes", edits: [{ slot: long, id: at(await now(), long).texts[0]!.id, start: -2, duration: 3 }] });
  }, LIMIT);

  it("for a text on a clip above, over the cut to the next one of its row and down to the main row", async () => {
    const [, , , fast, held] = slots(await now()) as [string, string, string, string, string];
    await agree({ do: "lift", slots: [fast, held], at: 0.5 });
    const { above } = await now();
    const up = above!.find((c) => c.slot === fast)!;
    const { after } = await agree({ do: "textTimes", edits: [{ slot: fast, id: up.texts[0]!.id, start: 0.2, duration: up.seconds + 2 }] });
    expect([...leaves(after), ...after.above!].flatMap((c) => c.texts.filter((x) => x.pieceOf)).length).toBeGreaterThan(1);
    await agree({ do: "moveAbove", slots: [fast], at: 3, row: 2 });
    await agree({ do: "delete", slots: [fast] });
  }, LIMIT);

  it("for a range cut out, through clips, a block and one clip's middle", async () => {
    await agree({ do: "cutRange", start: 8, end: 9.5 });
    await agree({ do: "cutRange", start: 2, end: 5.2 });
    await agree({ do: "cutRange", start: 0, end: 1 });
    await agree({ do: "cutRange", start: 1, end: 1 });
    await agree({ do: "cutRange", start: 0, end: 500 });
  }, LIMIT);

  it("for a paste, of clips, sounds and texts, under names given and without", async () => {
    const t = await now();
    const [a, block, long, fast, held] = slots(t) as [string, string, string, string, string];
    const music = t.sounds.find((s) => s.clip === null)!.id;
    // A clip's text held to the music lets go; one held to its own voice stays held to the copy's.
    await ok("PUT", `${EDIT}/anchors`, { slot: a, id: "hello", word: `${own(t, a).id}:w0`, edge: "start" });
    const { after } = await agree({ do: "paste", before: long, clips: [{ slot: long, as: "again", names: { [own(t, long).id]: "again-voice" } }, { slot: a }], texts: [{ slot: fast, id: "quick", as: "put", start: 0.5 }] });
    const other = slots(after)[3]!;
    expect(slots(after)).toEqual([a, block, "again", other, long, fast, held]);
    expect(leaves(after).find((c) => c.slot === other)!.texts[0]!.pin!.ref).toBe(`${own(after, other).wordsOf}:w0/start+0`);
    expect(leaves(after)[0]!.texts.map((x) => x.id)).toContain("put");
    expect(leaves(after).find((c) => c.slot === "again")!.texts[0]!.pin).toBeUndefined();
    await agree({ do: "paste", after: a, clips: [{ slot: block }, { slot: "second-b", as: "lone" }, { slot: held }], sounds: [{ id: music, start: 60, as: "music-again" }, { id: own(t, fast).id, start: 2, track: 5 }] });
    await agree({ do: "paste", texts: [{ slot: fast, id: "quick", start: 1 }, { slot: fast, id: "quick", start: 1.2 }] });
    await agree({ do: "split", slot: "again", at: 2 });
    // The second piece of a split voice, whose words are the first's, and both together.
    await agree({ do: "paste", clips: [{ slot: "again-2" }] });
    await agree({ do: "splitSound", id: "again-voice", at: r3(leaves(await now()).find((c) => c.slot === "again")!.start + 1) });
    await agree({ do: "paste", clips: [{ slot: "again" }] });
    await agree({ do: "paste", sounds: [{ id: music, start: 3 }] });
    await agree({ do: "paste", clips: [{ slot: a, as: long }] });
    await agree({ do: "paste", clips: [{ slot: a, as: "one" }, { slot: a, as: "one" }] });
    await agree({ do: "paste", clips: [{ slot: a, names: { [music]: "not-its-own" } }] });
    await agree({ do: "paste", clips: [{ slot: a }], before: "second-b" });
    await agree({ do: "paste", clips: [{ slot: "nothing-there" }] });
    await agree({ do: "paste", texts: [{ slot: fast, id: "quick", start: 900 }] });
    await agree({ do: "paste" });
  }, LIMIT);

  it("for recordings put in, whole and a part, on the main row, in a row above and on a sound row", async () => {
    await ok("POST", "/api/library/recordings?folder=clips&name=music.wav", media.get("music.wav"), { "content-type": "audio/wav" });
    const library = await libraryNow();
    const [a, block, long, fast, held] = slots(await now()) as [string, string, string, string, string];
    const [first, second, longer, music] = ["first.mp4", "second.mp4", "long.mp4", "music.wav"].map((f) => `clips/${f}`) as [string, string, string, string];
    const add = (recordings: [string, string, [number, number]?][], place: { before?: string; after?: string; start?: number; row?: number; track?: number } = {}): HandEdit => ({ do: "add", library, ...place, recordings: recordings.map(([recording, as, span]) => ({ recording, as, sound: `${as}-voice`, ...(span ? { span: { from: span[0], to: span[1] } } : {}) })) });

    const { after } = await agree(add([[first, "one"], [longer, "two", [9, 12]]], { before: long }));
    expect(slots(after)).toEqual([a, block, "one", "two", long, fast, held]);
    expect(own(after, "two")).toMatchObject({ id: "two-voice", from: 9, duration: 3 });
    // A part whose sound isn't kept has one cut for it, and a later part in that plays it too.
    await agree(add([[longer, "early", [1, 3]]], { after: a }));
    await agree(add([[longer, "early-too", [0.5, 2]], [longer, "late", [20, 24]]]));
    await agree(add([[second, "up"], [longer, "up-part", [9, 10.5]]], { start: 3.2 }));
    await agree(add([[first, "up-over"]], { start: 4 }));
    await agree(add([[first, "up-top"]], { start: 4, row: 3 }));
    await agree(add([[first, "no-room"]], { start: 4 }));
    await agree(add([[first, "past-the-end"]], { start: 900 }));
    await agree(add([[music, "bed"], [longer, "said", [2, 4]]], { start: 50, track: 2 }));
    await agree(add([[first, "new-row"]], { start: 0.5, track: 7 }));
    await agree(add([[first, "in-the-way"]], { start: 51, track: 2 }));
    await agree({ do: "trimStart", slot: "two", head: 8 });
    // Nothing goes in when a name is taken, a place or a part isn't there, or one of the list can't be put on.
    await agree(add([[first, "fine"], [second, a]]));
    await agree(add([[first, "twice"], [first, "twice"]]));
    await agree(add([[first, "one-voice"]]));
    await agree(add([[first, "nowhere"]], { before: "nothing-there" }));
    await agree(add([[first, "in-a-block"]], { after: "second-b" }));
    await agree(add([[first, "too-long", [1, 9]]]));
    await agree(add([[music, "not-a-clip"]]));
    await agree(add([[first, "fine"], ["clips/gone.mp4", "gone"]]));
    await agree(add([[first, "both"]], { after: a, start: 1 }));
    await agree(add([]));
    // With nothing on the main row one can go there, and none above it.
    await agree({ do: "delete", slots: [...slots(await now()), ...((await now()).above ?? []).map((c) => c.slot)] });
    await agree(add([[first, "over-nothing"]], { start: 0 }));
    await agree(add([[first, "anew"]]));
  }, LIMIT);

  it("for a photo: put in beside, above and not in a sound row, and every edit of it, with no end to it", async () => {
    await ok("POST", "/api/library/recordings?folder=clips&name=photo.jpg", media.get("photo.jpg"), { "content-type": "image/jpeg" });
    const library = await libraryNow();
    const add = (as: string, more: Partial<Extract<HandEdit, { do: "add" }>> = {}, span?: { from: number; to: number }): HandEdit => ({ do: "add", library, recordings: [{ recording: "clips/photo.jpg", as, sound: "", ...(span ? { span } : {}) }], ...more });
    const [a, , long, , held] = slots(await now()) as [string, string, string, string, string];
    // The clip held to a word of the music, which keeps the ones before it from growing past it.
    await agree({ do: "delete", slots: [held] });
    const clip = async (slot: string) => {
      const t = await now();
      return [...leaves(t), ...(t.above ?? [])].find((c) => c.slot === slot);
    };
    await agree(add("photo", { after: a }));
    expect(await clip("photo")).toMatchObject({ seconds: 5, head: 0, rate: 1 });
    await agree({ do: "trimEnd", slot: "photo", seconds: 20 });
    expect(await clip("photo")).toMatchObject({ seconds: 20 });
    await agree({ do: "split", slot: "photo", at: 8, next: "rest" });
    await agree({ do: "trimStart", slot: "rest", head: 6 });
    await agree({ do: "trimEnd", slot: "rest", seconds: 90 });
    expect(await clip("rest")).toMatchObject({ seconds: 90, head: 6 });
    await agree({ do: "speed", slot: "photo", rate: 2 });
    await agree({ do: "trimEnd", slot: "photo", seconds: 30 });
    expect(await clip("photo")).toMatchObject({ seconds: 30 });
    await agree({ do: "move", order: [...slots(await now()).filter((s) => s !== "photo"), "photo"] });
    await agree({ do: "paste", clips: [{ slot: "rest", as: "again" }], before: long });
    await agree({ do: "lift", slots: ["again"], at: 1 });
    await agree(add("over", { start: 95 }));
    await agree({ do: "trimEnd", slot: "over", seconds: 9 });
    await agree({ do: "split", slot: "over", at: 3, next: "over-too" });
    await agree({ do: "moveAbove", slots: ["over-too"], at: 2 });
    await agree({ do: "lower", slots: ["over"], before: long });
    await agree({ do: "cutRange", start: 4, end: 12 });
    await agree(add("no-sound", { start: 200, track: 2 }));
    await agree(add("no-part", {}, { from: 0, to: 2 }));
    await agree({ do: "delete", slots: ["over", "rest"] });
    expect(await clip("no-sound")).toBeUndefined();
    expect(await clip("no-part")).toBeUndefined();
  }, LIMIT);

  it("for a cut and its paste", async () => {
    const t = await now();
    const [a, , long, fast] = slots(t) as [string, string, string, string, string];
    await agree({ do: "delete", slots: [a, fast], cut: true });
    await agree({ do: "paste", cut: true, source: t, after: long, clips: [{ slot: fast }, { slot: a, as: "back" }] });
    await agree({ do: "paste", cut: true, source: t, clips: [{ slot: a, as: a }] });
  }, LIMIT);

  it("for a paste from another composition", async () => {
    await ok("POST", "/api/compositions", { name: "other", shots: [], width: 90, height: 160 });
    await ok("POST", "/api/compositions/other/audio/files?name=music.wav&track=1&start=0", media.get("music.wav"), { "content-type": "audio/wav" });
    let d = await ok("POST", "/api/compositions/other/recordings", { recording: "clips/long.mp4", span: { from: 2, to: 6 } });
    const slot = d.shotsInOrder[0]!.slot;
    await ok("PUT", "/api/compositions/other/cues", { slot, cue: caption("far", 0.5, 1) });
    d = await ok("PUT", `/api/compositions/other/scenes/${slot}/speed`, { rate: 2 });
    const source = timelineOf(d);
    const music = source.sounds.find((s) => s.clip === null)!.id;
    const { after } = await agree({ do: "paste", from: "other", source, after: "first", clips: [{ slot }], sounds: [{ id: music, start: 70, as: "theirs" }], texts: [{ slot, id: "far", start: 0.2 }] });
    const brought = slots(after)[1]!;
    expect(brought).toMatch(new RegExp(`^${slot}-\\d$`));
    // Its voice is on the voice track here, whatever track it was on there.
    expect(after.tracks.find((x) => x.n === own(after, brought).track)!.voice).toBe(true);
    // A film of this composition's own can't go to another.
    await ok("POST", "/api/compositions", { name: "filmed", shots: [{ producer: "t", shot: "alpha" }] });
    const filmed = timelineOf(await ok("GET", "/api/compositions/filmed"));
    await agree({ do: "paste", from: "filmed", source: filmed, clips: [{ slot: filmed.clips[0]!.slot }] });
  }, LIMIT);

  it("for an edit made before sounds were linked to clips", async () => {
    await writeFile(file("index.html"), (await readFile(file("index.html"), "utf8")).replace(/ data-hs-clip="[^"]*"/g, ""));
    const [a, block, long, fast, held] = slots(await now()) as [string, string, string, string, string];
    await agree({ do: "textTimes", edits: [{ slot: a, id: "hello", start: 0.3 }] });
    await agree({ do: "trimStart", slot: long, head: 1 });
    await agree({ do: "move", order: [long, held, a, block, fast] });
    await writeFile(file("index.html"), (await readFile(file("index.html"), "utf8")).replace(/ data-hs-clip="[^"]*"/g, ""));
    await agree({ do: "paste", after: a, clips: [{ slot: a }, { slot: held }] });
  }, LIMIT);

  it("for a brought-in project, whose clips start where the one before ends", async () => {
    const dir = path.join(project, "video/videos/concept");
    await mkdir(path.join(dir, "compositions"), { recursive: true });
    const host = (id: string, start: string, seconds: number) => `<div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${start}" data-duration="${seconds}" data-track-index="0"></div>`;
    await writeFile(path.join(dir, "index.html"), `<!doctype html><html><body><div id="root" data-composition-id="concept" data-start="0" data-duration="12" data-width="160" data-height="90">${host("one", "0", 5)}${host("two", "one", 4)}${host("three", "two", 3)}</div></body></html>`);
    for (const id of ["one", "two", "three"]) await writeFile(path.join(dir, "compositions", `${id}.html`), `<template id="${id}-template"><div data-composition-id="${id}"></div></template>`);
    const was = timelineOf(await ok("POST", "/api/compositions/import", { producer: "t", path: "video/videos/concept" }));
    const mine = applyEdit(was, { do: "trimEnd", slot: "two", seconds: 1.5 });
    expect(mine.clips.map((c) => [c.slot, c.start, c.seconds])).toEqual([["one", 0, 5], ["two", 5, 1.5], ["three", 6.5, 3]]);
    expect(differences(mine, timelineOf(await ok("PUT", "/api/compositions/concept/scenes/two/length", { seconds: 1.5 })))).toEqual([]);
    const order = ["two", "one", "three"];
    expect(applyEdit(was, { do: "move", order })).toBe(was);
    expect((await send("PUT", "/api/compositions/concept/order", { slots: order })).statusCode).toBeGreaterThanOrEqual(400);
  }, LIMIT);
});

describe("a comment", () => {
  const COMMENTS = `${EDIT}/comments`;
  const spans = async () => (await ok<{ comments: Comment[] }>("GET", COMMENTS)).comments.map(({ id, start, end }) => ({ id, start, end }));

  it("goes with the footage it is on through every kind of edit, on the page as in the engine, and one Undo takes both back", async () => {
    const t = await now();
    const [a, block, long, fast, held] = slots(t) as [string, string, string, string, string];
    for (const c of leaves(t)) for (const share of [0.1, 0.5, 0.9]) await ok("POST", COMMENTS, { start: Math.round((c.start + c.seconds * share) * 1000) / 1000, end: Math.round((c.start + c.seconds * share + 0.4) * 1000) / 1000, words: "look" });
    const edits: HandEdit[] = [
      { do: "move", order: [long, a, block, fast, held] },
      { do: "trimStart", slot: long, head: 9 },
      { do: "trimEnd", slot: a, seconds: 2 },
      { do: "split", slot: long, at: 2, next: "long-later" },
      { do: "speed", slot: "long-later", rate: 2 },
      { do: "cutRange", start: 1, end: 3 },
      { do: "delete", slots: [fast] },
    ];
    let moved = 0;
    for (const edit of edits) {
      const [was, drawn] = [await now(), await spans()];
      const { mine } = await agree(edit, was);
      const kept = await spans();
      commentsAfter(drawn, playedIn(was), playedIn(mine)).forEach((c, i) => {
        expect(Math.abs(c.start - kept[i]!.start), `${JSON.stringify(edit)}: ${JSON.stringify(c)}, the engine ${JSON.stringify(kept[i])}`).toBeLessThanOrEqual(FRAME);
        expect(Math.abs(c.end - kept[i]!.end)).toBeLessThanOrEqual(FRAME);
      });
      if (JSON.stringify(kept) !== JSON.stringify(drawn)) moved++;
      await ok("POST", `${EDIT}/undo`);
      expect(await spans()).toEqual(drawn);
      await ok("POST", `${EDIT}/redo`);
      expect(await spans()).toEqual(kept);
    }
    // A split moves nothing on the timeline.
    expect(moved).toBe(edits.length - 1);
  }, LIMIT);

  it("stays where it is when an agent makes the edit", async () => {
    const { clips } = await now();
    await ok("POST", COMMENTS, { start: 12, end: 13, words: "look" });
    await ok("PUT", `${EDIT}/scenes/${clips[0]!.slot}/length`, { seconds: 1 }, { "x-homestudio-tool": "set_scene_length" });
    expect((await spans())[0]).toMatchObject({ start: 12, end: 13 });
  }, LIMIT);
});

/**
 * The engine's whole answers to a run of edits, which the page's own test draws the same edits against
 * (`use-hand-edits.test.ts`). Recorded again when an answer's shape changes: `RECORD_HAND_DETAILS=1 vitest run hand-edits-agree -t recorded`.
 */
it.runIf(process.env.RECORD_HAND_DETAILS)("a run of edits is recorded for the page's test", async () => {
  const t = await now();
  const [a, block, long, fast, held] = slots(t) as [string, string, string, string, string];
  const voice = own(t, long).id;
  const music = t.sounds.find((s) => s.track === 2)!.id;
  for (const at of [1, 9, 15]) await ok("POST", `${EDIT}/comments`, { start: at, end: at + 0.5, words: "look" });
  const edits: HandEdit[] = [
    { do: "trimEnd", slot: a, seconds: 2 },
    { do: "trimStart", slot: long, head: 9 },
    { do: "split", slot: long, at: 2 },
    { do: "delete", slots: [`${long}-3`] },
    { do: "speed", slot: fast, rate: 1.5 },
    { do: "splitSound", id: music, at: 4 },
    { do: "moveSound", id: voice, start: 0.5, track: 3 },
    { do: "trimSound", id: music, duration: 2, mediaStart: 1 },
    { do: "textTimes", edits: [{ slot: long, id: "say", start: 0.4, duration: 0.8 }] },
    // Over the cuts before and after its clip, with another; the move then tears it.
    { do: "textTimes", edits: [{ slot: long, id: "say", start: -0.5, duration: 3 }, { slot: a, id: "hello", start: 1.5 }] },
    { do: "split", slot: block, at: 0.5 },
    { do: "move", order: [long, a, block, fast, held] },
    { do: "cutRange", start: 0.5, end: 1 },
    { do: "delete", texts: [{ slot: a, id: "hello" }], sounds: [voice] },
    { do: "lift", slots: [fast], at: 1 },
    { do: "trimEnd", slot: long, seconds: 0.8 },
    { do: "moveAbove", slots: [fast], at: 0.5, row: 2 },
    { do: "split", slot: fast, at: 0.5 },
    { do: "trimStart", slot: fast, head: 0.2 },
    { do: "lower", slots: [fast], before: a },
  ];
  const read = async (edit?: HandEdit) => ({ ...(edit ? { edit } : {}), detail: await ok("GET", EDIT), comments: await ok("GET", `${EDIT}/comments`) });
  const steps = [await read()];
  for (const edit of edits) {
    await ok(...ask(edit));
    steps.push(await read(edit));
  }
  await writeFile(path.join(import.meta.dirname, "../../ui/src/components/studio/fixtures/hand.details.json"), `[\n${steps.map((x) => JSON.stringify(x).replaceAll(store, "/store").replaceAll(project, "/project")).join(",\n")}\n]\n`);
}, LIMIT);

/** The same page's edits with another window's among them, one the engine refuses for it, and Undo and Redo: recorded for the page's test in the same way. */
it.runIf(process.env.RECORD_HAND_DETAILS)("a run of edits with another window's among them is recorded for the page's test", async () => {
  const t = await now();
  const [a, block, long, fast] = slots(t) as [string, string, string, string];
  const steps: object[] = [{ detail: await ok("GET", EDIT) }];
  const made = async (by: "ours" | "other", edit: HandEdit) => steps.push({ by, edit, detail: await ok(...ask(edit)) });
  await made("ours", { do: "trimEnd", slot: a, seconds: 2 });
  await made("other", { do: "trimEnd", slot: block, seconds: 3 });
  await made("ours", { do: "trimStart", slot: long, head: 9 });
  await made("other", { do: "delete", slots: [fast] });
  await made("ours", { do: "trimEnd", slot: block, seconds: 2 });
  // The page that hasn't read the delete yet asks this of a clip that is gone.
  const gone: HandEdit = { do: "speed", slot: fast, rate: 1.5 };
  const refusal = await send(...ask(gone));
  expect(refusal.statusCode).toBeGreaterThanOrEqual(400);
  steps.push({ by: "ours", edit: gone, refused: { status: refusal.statusCode, ...refusal.json<object>() } });
  await made("ours", { do: "trimEnd", slot: a, seconds: 1 });
  for (const step of ["undo", "undo", "redo", "redo"]) steps.push({ step, detail: (await ok<{ composition: CompositionDetail }>("POST", `${EDIT}/${step}`)).composition });
  await writeFile(path.join(import.meta.dirname, "../../ui/src/components/studio/fixtures/hand.turns.json"), `[\n${steps.map((x) => JSON.stringify(x).replaceAll(store, "/store").replaceAll(project, "/project")).join(",\n")}\n]\n`);
}, LIMIT);

describe("200 edits in a row", () => {
  /** Numbers from 0 to 1, the same every run (mulberry32). */
  function numbers(seed: number): () => number {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
  }

  it("agree at every step, the page never asking the engine where things are", async () => {
    await ok("POST", "/api/library/recordings?folder=clips&name=photo.jpg", media.get("photo.jpg"), { "content-type": "image/jpeg" });
    const library = await libraryNow();
    const next = numbers(Number(process.env.HAND_SEED ?? 824));
    const upTo = (n: number) => Math.round(next() * n * 1000) / 1000;
    const one = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
    let made = 0;
    /** An edit somebody could make to this timeline now: more of the ones that add when little is left. */
    function some(t: Timeline): HandEdit {
      const all = leaves(t);
      const c = one(all);
      const s = one(t.sounds);
      const above = t.above ?? [];
      const texts = all.flatMap((x) => x.texts.map((y) => ({ slot: x.slot, id: y.id, at: y.start, long: y.duration })));
      const few = all.length < 5;
      const kinds: (HandEdit["do"] | "deleteAbove" | "editAbove")[] = ["move", "move", "trimStart", "trimStart", "trimEnd", "trimEnd", "trimEnd", "split", "speed", "textTimes", ...(all.length < 9 ? (["paste", "add"] as const) : []), "lift", ...(above.length ? (["lower", "deleteAbove", "moveAbove", "moveAbove", "editAbove", "editAbove", "editAbove"] as const) : []), ...(few ? (["split", "split", "trimEnd"] as const) : (["delete", "delete", "cutRange"] as const)), ...(s ? (["splitSound", "moveSound", "trimSound", "unlink", "link"] as const) : [])];
      const kind = one(kinds);
      switch (kind) {
        case "move": {
          const block = t.clips.find((x) => x.scenes && x.scenes.length > 1);
          const within = block && next() < 0.3 ? block : undefined;
          const order = (within?.scenes ?? t.clips).map((x) => x.slot);
          order.splice(Math.floor(next() * order.length), 0, ...order.splice(Math.floor(next() * order.length), 1));
          return { do: "move", order, ...(within ? { within: within.slot } : {}) };
        }
        case "trimStart":
          return { do: "trimStart", slot: c.slot, head: Math.max(0, Math.round((c.head + (next() - 0.6) * 3) * 1000) / 1000) };
        case "trimEnd":
          return { do: "trimEnd", slot: c.slot, seconds: Math.max(0.02, Math.round((c.seconds + (next() - 0.4) * 4) * 1000) / 1000) };
        case "delete":
          return { do: "delete", ...(next() < 0.7 ? { slots: [c.slot] } : {}), ...(s && next() < 0.2 ? { sounds: [s.id] } : {}), ...(texts.length > 2 && next() < 0.2 ? { texts: [(({ slot, id }) => ({ slot, id }))(one(texts))] } : {}) };
        case "split":
          return { do: "split", slot: c.slot, at: upTo(c.seconds), ...(next() < 0.7 ? { next: `cut-${made}` } : {}) };
        case "lift":
          return { do: "lift", slots: [c.slot, ...(next() < 0.3 ? [one(all).slot] : [])], ...(next() < 0.4 ? { row: 1 + Math.floor(next() * 3) } : {}), ...(next() < 0.4 ? { at: upTo(12) } : {}) };
        case "lower":
          return { do: "lower", slots: [one(above).slot, ...(next() < 0.3 ? [one(above).slot] : [])], ...(next() < 0.5 ? { before: one(t.clips).slot } : {}) };
        case "moveAbove":
          return { do: "moveAbove", slots: [one(above).slot, ...(next() < 0.4 ? [one(above).slot] : [])], ...(next() < 0.8 ? { at: upTo(12) } : {}), ...(next() < 0.5 ? { row: 1 + Math.floor(next() * 3) } : {}) };
        case "editAbove": {
          const x = one(above);
          const how = one(["trimStart", "trimStart", "trimEnd", "trimEnd", "split", "speed"] as const);
          if (how === "trimStart") return { do: how, slot: x.slot, head: Math.max(0, Math.round((x.head + (next() - 0.6) * 3) * 1000) / 1000) };
          if (how === "trimEnd") return { do: how, slot: x.slot, seconds: Math.max(0.02, Math.round((x.seconds + (next() - 0.4) * 4) * 1000) / 1000) };
          if (how === "speed") return { do: how, slot: x.slot, rate: one([0.5, 1, 1.5, 2]) };
          return { do: how, slot: x.slot, at: upTo(x.seconds), ...(next() < 0.7 ? { next: `cut-${made}` } : {}) };
        }
        case "deleteAbove":
          return { do: "delete", slots: [one(above).slot, ...(next() < 0.3 && !few ? [c.slot] : [])] };
        case "splitSound":
          return { do: "splitSound", id: s!.id, at: Math.round((s!.start + upTo(s!.duration)) * 1000) / 1000, ...(next() < 0.7 ? { next: `sound-${made}` } : {}) };
        case "speed":
          return { do: "speed", slot: c.slot, rate: one([0.5, 1, 1, 1.5, 2]) };
        case "moveSound":
          return { do: "moveSound", id: s!.id, start: upTo(20), track: 1 + Math.floor(next() * 4) };
        case "trimSound":
          return { do: "trimSound", id: s!.id, duration: Math.max(0.05, upTo(s!.duration * 1.5)) };
        case "unlink":
          return { do: "unlink", id: s!.id };
        case "link":
          return { do: "link", id: s!.id, clip: c.slot };
        case "cutRange": {
          const start = upTo(t.clips.at(-1)!.start);
          return { do: "cutRange", start, end: Math.round((start + 0.1 + upTo(1.5)) * 1000) / 1000 };
        }
        case "paste": {
          const x = texts.length && next() < 0.4 ? one(texts) : null;
          const beside = one(t.clips).slot;
          return {
            do: "paste",
            ...(next() < 0.5 ? { before: beside } : { after: beside }),
            clips: [{ slot: one([...all, ...t.clips, ...above]).slot, ...(next() < 0.7 ? { as: `pasted-${made}` } : {}), ...(next() < 0.4 ? { start: upTo(12), ...(next() < 0.4 ? { row: 1 + Math.floor(next() * 3) } : {}) } : {}) }],
            ...(s && next() < 0.3 ? { sounds: [{ id: s.id, start: 50 + upTo(100), track: 6 }] } : {}),
            ...(x ? { texts: [{ slot: x.slot, id: x.id, start: upTo(5) }] } : {}),
          };
        }
        case "add": {
          const recordings = [0, 1].slice(next() < 0.3 ? 0 : 1).map((n) => {
            const rec = one(library);
            if (rec.kind === "image") return { recording: rec.path, as: `added-${made}-${n}`, sound: "" };
            const from = upTo(rec.seconds! - 1);
            return { recording: rec.path, as: `added-${made}-${n}`, sound: `added-${made}-${n}-voice`, ...(rec.seconds! > 10 || next() < 0.5 ? { span: { from, to: Math.round((from + 0.5 + upTo(Math.min(3, rec.seconds! - from - 0.5))) * 1000) / 1000 } } : {}) };
          });
          const where = next();
          const beside = one(t.clips).slot;
          const place = where < 0.4 ? { start: upTo(12), ...(next() < 0.4 ? { row: 1 + Math.floor(next() * 3) } : {}) } : where < 0.5 ? { start: 50 + upTo(100), track: 7 } : where < 0.7 ? { before: beside } : where < 0.9 ? { after: beside } : {};
          return { do: "add", library, recordings, ...place };
        }
        case "textTimes": {
          if (texts.length === 0) return { do: "trimEnd", slot: c.slot, seconds: 1 };
          const x = one(texts);
          return { do: "textTimes", edits: [{ slot: x.slot, id: x.id, start: r3(upTo(c.seconds * 3) - c.seconds), ...(next() < 0.5 ? { duration: r3(0.2 + upTo(next() < 0.5 ? 1 : 6)) } : {}) }] };
        }
      }
    }
    let mine = await now();
    const done = new Map<string, number>();
    const above = new Map<string, number>();
    const under = new Map<string, number>();
    let raised = 0;
    let cut = 0;
    let torn = 0;
    for (; made < 200; made++) {
      const edit = some(mine);
      const was = mine;
      ({ mine } = await agree(edit, was));
      if (mine === was) continue;
      done.set(edit.do, (done.get(edit.do) ?? 0) + 1);
      const [had, has] = [piecesOf(was), piecesOf(mine)];
      if (edit.do === "textTimes" && [...has].some(([x, of]) => of && !had.get(x))) cut++;
      if (edit.do !== "textTimes" && [...had].some(([x, of]) => has.has(x) && has.get(x) !== of)) torn++;
      // Never two in one row at one moment, and one the edit doesn't name goes up when another comes to it.
      for (const c of mine.above ?? []) {
        expect(mine.above!.filter((o) => o !== c && o.row === c.row && o.start < c.start + c.seconds - 0.002 && c.start < o.start + o.seconds - 0.002), `with ${c.slot} after ${JSON.stringify(edit)}`).toEqual([]);
        if (edit.do !== "moveAbove" && c.row > (was.above?.find((x) => x.slot === c.slot)?.row ?? 9)) raised++;
      }
      const main = was.clips.length !== mine.clips.length || was.clips.some((c, i) => c.slot !== mine.clips[i]!.slot || Math.abs(c.seconds - mine.clips[i]!.seconds) > FRAME);
      if (was.above?.length && main) under.set(edit.do, (under.get(edit.do) ?? 0) + 1);
      const up = "slot" in edit ? was.above?.some((c) => c.slot === edit.slot) : edit.do === "add" ? edit.start !== undefined && edit.track === undefined : edit.do === "paste" && edit.clips?.some((c) => c.start !== undefined);
      if (up) above.set(edit.do, (above.get(edit.do) ?? 0) + 1);
    }
    // Every kind was really made, not refused each time.
    expect([...done.keys()].sort()).toEqual(["add", "cutRange", "delete", "lift", "link", "lower", "move", "moveAbove", "moveSound", "paste", "speed", "split", "splitSound", "textTimes", "trimEnd", "trimSound", "trimStart", "unlink"]);
    expect([...above.keys()].sort(), "of clips above").toEqual(["add", "paste", "speed", "split", "trimEnd", "trimStart"]);
    expect([...under.keys()], "of the main row with clips above").toEqual(expect.arrayContaining(["cutRange", "delete", "move", "speed", "split", "trimEnd", "trimStart"]));
    expect(raised, "clips above that went a row up").toBeGreaterThan(0);
    expect(cut, "texts put over a cut").toBeGreaterThan(0);
    expect(torn, "texts pulled apart").toBeGreaterThan(0);
  }, LIMIT);
});
