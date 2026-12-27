// Editing by hand, tried as a person does it: a real pointer and real keys on the timeline of the throwaway studio (studio.ts),
// and how long the screen took to answer. Nothing here waits a fixed time: it waits for frames to stand still and for saves to end,
// and every time is read by a frame loop in the page itself, so the test's own round trips aren't in it.
import { existsSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import path from "node:path";
import type { Browser, Page, Request, Route } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { timecode } from "../src/lib/format";
import { FPS } from "../src/components/studio/composition-helpers";
import { compositionHref } from "../src/lib/route";
import { newScreen, openScreen } from "./screen";
import { call, ffmpeg, run, writeTranscript, type Studio } from "./studio";

/** The three videos an edit is made of: each its own colour, tone and length, so a clip left behind or lost is known by any of them. */
export const VIDEOS = [
  { name: "red", color: "0xd03030", hz: 220, seconds: 4 },
  { name: "green", color: "0x30a040", hz: 440, seconds: 5 },
  { name: "blue", color: "0x3050d0", hz: 880, seconds: 6 },
] as const;
const FOLDER = "hand";
/** A video of these as Media names it. */
export const recordingOf = (name: (typeof VIDEOS)[number]["name"]) => `${FOLDER}/${name}.mp4`;

/** A time limit, in ms, as this machine is held to it: HOMESTUDIO_HAND_SLOW times as long (1 when unset; ci.yml says 4). Every limit goes through here. */
export function limit(ms: number): number {
  const slow = Number(process.env.HOMESTUDIO_HAND_SLOW || 1);
  if (!(slow > 0)) throw new Error(`HOMESTUDIO_HAND_SLOW=${process.env.HOMESTUDIO_HAND_SLOW} isn't a number above 0.`);
  return ms * slow;
}

/** How much of the idle frame rate a gesture must keep to be called smooth. */
export const SMOOTH = 0.8;

/** How near an idle page must come to the frame rate of an empty one before anything is held against it. */
const IDLE = 0.9;

const rateOf = (times: number[]) => ((times.length - 1) * 1000) / (times.at(-1)! - times[0]!);

/** The frames a second a page draws now, over 45 of them. */
const frameRate = async (page: Page) =>
  rateOf(
    await page.evaluate(async () => {
      const times: number[] = [];
      for (let i = 0; i < 45; i++) times.push(await new Promise<number>((r) => requestAnimationFrame(r)));
      return times;
    }),
  );

/** The machine's load as a time is printed with it: a slow answer on a busy Mac isn't a slow editor. (Windows has none and says 0.) */
export const machineLoad = () => `load ${loadavg()[0]!.toFixed(1)} on ${cpus().length} cores`;

/** Prints a line whatever becomes of the test: vitest keeps a passing test's console to itself when an agent runs it. */
export const say = (line: string) => void process.stdout.write(`${line}\n`);

/** A video of one colour and one tone on the studio's own computer, in no library yet: where it is. */
export function makeVideo(studio: Studio, v: { name: string; color: string; hz: number; seconds: number }): string {
  const made = path.join(studio.root, `${v.name}.mp4`);
  const picture = `color=c=${v.color}:size=320x180:rate=30:duration=${v.seconds}`;
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", `sine=frequency=${v.hz}:duration=${v.seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", made], studio.root, `Making ${v.name}.mp4`);
  return made;
}

/**
 * An edit named `name` of `clips` clips, the three videos over and over (red, green, blue, red…). A studio's videos are
 * brought in once and its first edit of each size made clip by clip, close to a second each; every edit asked for is a copy of that one.
 */
export async function seedEdit(studio: Studio, name: string, clips: number): Promise<void> {
  for (const v of VIDEOS) {
    const file = `${v.name}.mp4`;
    if (existsSync(path.join(studio.root, "store", "library", FOLDER, file))) continue;
    const made = makeVideo(studio, v);
    await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: FOLDER, name: file })}`, new Blob([new Uint8Array(readFileSync(made))]), "video/mp4");
    // Heard already, with no words: a speech model at work would be in every time measured.
    writeTranscript(studio.root, recordingOf(v.name), v.seconds, []);
  }
  const size = { width: 320, height: 180 };
  const first = `hand-${clips}-clips`;
  if (!(await call<{ name: string }[]>(studio.url, "GET", "compositions")).some((c) => c.name === first)) {
    await call(studio.url, "POST", "compositions", { name: first, title: first, shots: [], ...size });
    for (let i = 0; i < clips; i++) await call(studio.url, "POST", `compositions/${first}/recordings`, { recording: recordingOf(VIDEOS[i % VIDEOS.length]!.name) });
  }
  await call(studio.url, "POST", `compositions/${first}/copy`, { to: name, ...size });
}

/** `seedEdit` of three clips with the red video a second time in the row above, over the green one (which plays from 4 to 9 s). */
export async function seedAbove(studio: Studio, name: string, start = 4.5): Promise<void> {
  await seedEdit(studio, name, VIDEOS.length);
  await call(studio.url, "POST", `compositions/${name}/recordings`, { recording: recordingOf("red"), start, row: 1 });
}

/** The long show of `seedLong`: 40 minutes in 300 clips, with 6,000 words said over it. */
export const LONG = { recording: `${FOLDER}/show.mp4`, seconds: 2400, clips: 300, words: 6000 } as const;
const SAID = ["so", "I", "went", "to", "the", "doctor", "and", "he", "says", "you", "need", "to", "laugh", "more", "often"];

/**
 * An edit named `name` made as a recorded show is: one recording of 40 minutes, heard, cut into 300 clips of 8 s that play it from
 * start to end, each with its sound and its words. The engine makes it, in three calls: the show brought in whole (so its sound is one
 * file), its clips, and the whole one taken away.
 */
export async function seedLong(studio: Studio, name: string): Promise<void> {
  const file = LONG.recording.slice(FOLDER.length + 1);
  const made = path.join(studio.root, file);
  // A minute of it, played over and over without encoding it again: 40 minutes of frames all alike would take one.
  const minute = path.join(studio.root, "minute.mp4");
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x505090:size=320x180:rate=30:duration=60", "-f", "lavfi", "-i", "sine=frequency=330:duration=60", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", minute], studio.root, "Making a minute of the show");
  run(ffmpeg(), ["-loglevel", "error", "-y", "-stream_loop", "-1", "-i", minute, "-t", String(LONG.seconds), "-c", "copy", made], studio.root, `Making ${file}`);
  await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: FOLDER, name: file })}`, new Blob([new Uint8Array(readFileSync(made))]), "video/mp4");
  writeTranscript(studio.root, LONG.recording, LONG.seconds, Array.from({ length: LONG.words }, (_, i) => SAID[i % SAID.length]!));
  await call(studio.url, "POST", "compositions", { name, title: name, shots: [], width: 320, height: 180 });
  await call(studio.url, "POST", `compositions/${name}/recordings`, { recordings: [{ recording: LONG.recording, as: "whole" }] });
  const each = LONG.seconds / LONG.clips;
  const recordings = Array.from({ length: LONG.clips }, (_, i) => ({ recording: LONG.recording, span: { from: i * each, to: (i + 1) * each }, as: `bit-${i + 1}` }));
  await call(studio.url, "POST", `compositions/${name}/recordings`, { recordings });
  await call(studio.url, "POST", `compositions/${name}/delete`, { slots: ["whole"] });
}

/** A clip or a sound: when it plays, in seconds, and where it is drawn, in pixels of the page. */
export interface Block {
  /** The clip's slot; a sound's file. */
  key: string;
  from: number;
  to: number;
  left: number;
  right: number;
  /** It's the one picked. */
  picked: boolean;
}
/** A clip above the main row, in row 1 (the lowest) to 3. */
export type UpperBlock = Block & { row: number };
export interface Rows {
  /** The main row's. */
  clips: Block[];
  above: UpperBlock[];
  sounds: Block[];
}

/** What a gesture did on the screen, by the page's own frame loop. */
export interface Timing {
  /** From letting go (the pointer up, or the key down) to the first frame that shows the end result, and shows it from then on. */
  ms: number;
  rows: Rows;
}
export interface Smoothness {
  /** Frames a second with nothing going on, and during the gesture. */
  idle: number;
  moving: number;
  /** `moving` as a part of `idle`: SMOOTH or more is smooth. */
  share: number;
}

interface Point {
  x: number;
  y: number;
}
interface InPage {
  rows(): Rows;
  /** The playhead's time as the tool row shows it, "00:06:00" (minutes, seconds, frames). */
  playhead(): string;
  /** The last key that came down in the page, by its name and its place; none after `forget` until the next. */
  lastKey(forget?: boolean): string[];
  /** Frames on end, until `n` in a row were alike, the playhead's time with them. */
  still(n: number): Promise<void>;
  /** Starts the frame loop; `look` reads where everything is drawn on each frame, which itself costs frames while things move. */
  start(look: boolean): void;
  stop(): { release: number; frames: { t: number; at: number[] }[] };
  /** After a stop: how long after letting go the first frame came that shows what the last one does, and so does every frame after it. */
  settled(): number;
}
type HandWindow = Window & { __hand: InPage };

/** Put in the page once it's open: what reads the timeline, and the frame loop that times it. */
function install(): void {
  const block = (el: Element, key: string, from: number, to: number, picked: boolean): Block => {
    const r = el.getBoundingClientRect();
    return { key, from, to, left: r.left, right: r.right, picked };
  };
  const rowOf = (el: Element) => Number(el.closest<HTMLElement>("[data-above-row]")?.dataset.aboveRow ?? 0);
  const clips = () =>
    [...document.querySelectorAll("button[data-clip]")]
      .map((el) => {
        const [head, end] = ["head", "end"].map((edge) => Number(el.querySelector(`[role=separator][aria-label*="'s ${edge} "]`)?.getAttribute("aria-valuenow") ?? NaN));
        return { ...block(el, el.getAttribute("data-clip")!, head!, end!, el.getAttribute("aria-pressed") === "true"), row: rowOf(el) };
      })
      .sort((a, b) => a.left - b.left);
  const rows = (): Rows => ({
    clips: clips().flatMap(({ row, ...c }) => (row ? [] : [c])),
    above: clips().filter((c) => c.row),
    sounds: [...document.querySelectorAll("[data-clip-button]")]
      .map((el) => {
        const [, from, lasts] = / · ([\d.]+)s for ([\d.]+)s/.exec(el.getAttribute("title") ?? "") ?? [];
        return block(el, el.getAttribute("aria-label")!, Number(from), Number((Number(from) + Number(lasts)).toFixed(2)), el.getAttribute("aria-pressed") === "true");
      })
      .sort((a, b) => a.left - b.left || a.key.localeCompare(b.key)),
  });
  // Where everything is drawn, as numbers: two frames a pixel apart are the same picture.
  const at = () => {
    const r = rows();
    return [r.clips.length, ...r.clips.flatMap((b) => [b.left, b.right]), ...r.above.flatMap((b) => [b.left, b.right, b.row * 100]), ...r.sounds.flatMap((b) => [b.left, b.right])];
  };
  const playhead = () => document.querySelector("[data-clock]")?.textContent ?? "";
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= 1);
  let release = NaN;
  // The last of them is what let go: for ⌘Z, the Z.
  for (const type of ["pointerup", "keydown"]) window.addEventListener(type, (e) => (release = e.timeStamp), true);
  let key: string[] = [];
  window.addEventListener("keydown", (e) => (key = [e.key, e.code]), true);
  let loop = 0;
  let frames: { t: number; at: number[] }[] = [];
  (window as unknown as HandWindow).__hand = {
    rows,
    playhead,
    lastKey: (forget) => (forget ? (key = []) : key),
    still: (n) =>
      new Promise((done) => {
        let last = at();
        let time = playhead();
        let alike = 0;
        const next = () => {
          const [now, shown] = [at(), playhead()];
          alike = same(last, now) && time === shown ? alike + 1 : 0;
          [last, time] = [now, shown];
          if (alike >= n) done();
          else requestAnimationFrame(next);
        };
        requestAnimationFrame(next);
      }),
    start: (look) => {
      cancelAnimationFrame(loop);
      frames = [];
      release = NaN;
      const next = () => {
        frames.push({ t: performance.now(), at: look ? at() : [] });
        loop = requestAnimationFrame(next);
      };
      next();
    },
    stop: () => {
      cancelAnimationFrame(loop);
      return { release, frames };
    },
    settled: () => {
      const after = frames.filter((f) => f.t >= release);
      const wrong = after.findLastIndex((f) => !same(f.at, after.at(-1)!.at));
      return after.length ? after[wrong + 1]!.t - release : NaN;
    },
  };
}

/** As many frames standing still as say that nothing more is coming. */
const STILL = 12;

/** An edit open in the studio, and a hand on it. Clips are named by their place in the row, 0 the first. */
export class Hand {
  /** The changes sent to the engine since it opened, as "PUT scenes/red/length". */
  readonly sent: string[] = [];
  private readonly open = new Set<Request>();
  private began = 0;
  /** What an empty page draws in this browser, frames a second: read before the editor opens. */
  private screenRate = 0;
  private slowed: ((route: Route) => Promise<void>) | null = null;

  private constructor(
    readonly page: Page,
    readonly thrown: string[],
    private readonly url: string,
    readonly name: string,
  ) {
    const mine = `${url}/api/compositions/${name}`;
    const counts = (r: Request) => r.url().startsWith(mine) && (r.method() !== "GET" || r.url() === mine);
    page.on("request", (r) => {
      if (!counts(r)) return;
      this.open.add(r);
      this.began++;
      if (r.method() !== "GET") this.sent.push(`${r.method()} ${r.url().slice(mine.length + 1)}`);
    });
    page.on("requestfinished", (r) => this.open.delete(r));
    page.on("requestfailed", (r) => this.open.delete(r));
  }

  /** Opens the edit `name` on a page of its own, and waits until its timeline is drawn (and, unless `ready` is false, its player is ready and all of it stands still). `empty`: it has no clip yet, and is ready for its first. */
  static async on(
    browser: Browser,
    studio: Studio,
    name: string,
    { ready = true, empty = false, beforeOpen }: { ready?: boolean; empty?: boolean; beforeOpen?: (page: Page) => Promise<void> } = {},
  ): Promise<Hand> {
    const screen = await newScreen(browser);
    if (beforeOpen) await beforeOpen(screen.page);
    const hand = new Hand(screen.page, screen.thrown, studio.url, name);
    // The better of two: one window may meet something else at work.
    hand.screenRate = Math.max(await frameRate(screen.page), await frameRate(screen.page));
    await openScreen(screen, studio.url, compositionHref(name), "Export");
    if (empty) await hand.page.evaluate(install);
    else await hand.drawn(ready);
    return hand;
  }

  /** Waits until its player has the film: until then the page is still at work loading it. */
  async playerReady(): Promise<void> {
    await this.page
      .waitForFunction(() => {
        const players = [...document.querySelectorAll<HTMLElement & { ready?: boolean }>("hyperframes-player")];
        return players.length > 0 && players.every((p) => p.ready === true);
      }, undefined, { timeout: limit(30_000) })
      .catch(() => {
        throw new Error(`The player of ${this.name} wasn't ready in ${limit(30_000)} ms.`);
      });
    await this.saved();
  }

  /** Opens the page again, as ⌘R does: what it shows then is what the engine kept. */
  async reload(): Promise<void> {
    await this.page.reload();
    await this.drawn(true);
  }

  private async drawn(ready: boolean): Promise<void> {
    await this.page.locator("button[data-clip]").first().waitFor({ timeout: limit(30_000) });
    await this.page.evaluate(install);
    if (ready) await this.playerReady();
  }

  /** The clips and the sounds as the screen shows them now, left to right. */
  rows(): Promise<Rows> {
    return this.page.evaluate(() => (window as unknown as HandWindow).__hand.rows());
  }

  /** The same as the engine keeps them, whatever the screen shows. */
  async kept(): Promise<{ clips: Pick<Block, "key" | "from" | "to">[]; above: Pick<UpperBlock, "key" | "from" | "to" | "row">[]; sounds: Pick<Block, "key" | "from" | "to">[] }> {
    const d = await call<CompositionDetail>(this.url, "GET", `compositions/${this.name}`);
    const block = (key: string, start: number, lasts: number) => ({ key, from: Number(start.toFixed(2)), to: Number((start + lasts).toFixed(2)) });
    return {
      clips: d.shotsInOrder.map((s) => block(s.slot, s.start, s.seconds)),
      above: (d.above ?? []).map((s) => ({ ...block(s.slot, s.start, s.seconds), row: s.row })).sort((a, b) => a.from - b.from),
      sounds: d.audio.clips.map((c) => block(c.file, c.start, c.duration)).sort((a, b) => a.from - b.from || a.key.localeCompare(b.key)),
    };
  }

  /** Where the picture is. A player that gives way to the next one can be gone between being found and being measured: then the next one is. */
  async playerBox(): Promise<{ x: number; y: number; width: number; height: number }> {
    for (const end = Date.now() + limit(5000); ; await this.page.waitForTimeout(20)) {
      const box = await this.page.locator("hyperframes-player").last().boundingBox();
      if (box) return box;
      if (Date.now() > end) throw new Error(`${this.name} shows no player.`);
    }
  }

  /** Waits until every change sent has been answered, none has followed it, and the timeline stands still. */
  async saved(ms = 20_000): Promise<void> {
    const end = Date.now() + limit(ms);
    for (;;) {
      // Quiet before the frames as well as after: a save answered during them may have the next edit right behind it.
      const [began, quiet] = [this.began, !this.open.size];
      await this.page.evaluate((n) => (window as unknown as HandWindow).__hand.still(n), STILL);
      if (this.thrown.length) throw new Error(`The page threw: ${this.thrown.join("\n")}`);
      if (quiet && !this.open.size && began === this.began) return;
      if (Date.now() > end) throw new Error(`Not saved after ${limit(ms)} ms; still open: ${[...this.open].map((r) => `${r.method()} ${r.url()}`).join(", ") || "nothing, but more kept coming"}`);
    }
  }

  /** Holds every change back `ms` before the engine gets it, as a slow machine would; 0 lets them go as they come. */
  async slowSaving(ms: number): Promise<void> {
    const where = `**/api/compositions/${this.name}/**`;
    if (this.slowed) await this.page.unroute(where, this.slowed);
    this.slowed = null;
    if (!ms) return;
    this.slowed = async (route) => {
      if (route.request().method() !== "GET") await new Promise((r) => setTimeout(r, ms));
      await route.continue();
    };
    await this.page.route(where, this.slowed);
  }

  /** ⌘Z, or Ctrl+Z off the Mac. */
  undo(): Promise<void> {
    return this.press(`${process.platform === "darwin" ? "Meta" : "Control"}+z`);
  }

  /** Presses `key` ("Delete", "s", "Meta+z") and holds that the page got it: a key gone astray can't pass as one that does nothing. */
  async press(key: string): Promise<void> {
    await this.page.evaluate(() => (window as unknown as HandWindow).__hand.lastKey(true));
    await this.page.keyboard.press(key);
    const got = await this.page.evaluate(() => (window as unknown as HandWindow).__hand.lastKey());
    const want = key.slice(key.lastIndexOf("+", key.length - 2) + 1);
    if (!got.some((k) => k.toLowerCase() === want.toLowerCase())) throw new Error(`${key} was pressed and the page got ${got.join(", ") || "no key"}.`);
  }

  /** Clicks the ruler at `seconds`, and waits until the playhead shows that time and stays there. */
  async goTo(seconds: number): Promise<void> {
    const { clips } = await this.rows();
    const [first, last] = [this.clipAt(clips, 0), clips.at(-1)!];
    // A clip is drawn 2 px short of its end.
    const scale = (last.right + 2 - first.left) / (last.to - first.from);
    const ruler = (await this.page.locator("[data-ruler]").first().boundingBox())!;
    await this.page.mouse.click(first.left + (seconds - first.from) * scale, ruler.y + ruler.height / 2);
    // The frame meant, or as near to it as a pixel is.
    const [frame, near] = [Math.round(seconds * FPS), Math.ceil(FPS / scale)];
    const want = Array.from({ length: 2 * near + 1 }, (_, k) => timecode(frame - near + k, FPS));
    const shown = () => this.page.evaluate(() => (window as unknown as HandWindow).__hand.playhead());
    await this.page
      .waitForFunction((times) => times.includes((window as unknown as HandWindow).__hand.playhead()), want, { timeout: limit(10_000) })
      .catch(async () => {
        throw new Error(`The ruler was clicked at ${timecode(frame, FPS)} and the playhead shows ${(await shown()) || "no time"}.`);
      });
    await this.saved();
    const now = await shown();
    if (!want.includes(now)) throw new Error(`The playhead went to ${timecode(frame, FPS)} and then to ${now || "no time"}.`);
  }

  /** Clicks the clip at `i`, which picks it (hold Shift with `page.keyboard.down` to pick one more). */
  async pick(i: number): Promise<void> {
    const at = await this.middle(i);
    await this.page.mouse.click(at.x, at.y);
  }

  /** Presses at `from`, goes to `to` a frame at a time, does `held` while still holding, and lets go. */
  async drag(from: Point, to: Point, held?: () => Promise<unknown>, steps = 20): Promise<void> {
    const { mouse } = this.page;
    await mouse.move(from.x, from.y);
    await mouse.down();
    for (let k = 1; k <= steps; k++) {
      await mouse.move(from.x + ((to.x - from.x) * k) / steps, from.y + ((to.y - from.y) * k) / steps);
      await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    await held?.();
    await mouse.up();
  }

  /** Drags the clip at `i` onto the place of the one at `to`; `up` pixels above the row, when it is to leave it. */
  async dragClip(i: number, to: number, { up = 0, held }: { up?: number; held?: () => Promise<unknown> } = {}): Promise<void> {
    const [from, over] = [await this.middle(i), await this.middle(to)];
    await this.drag(from, { x: over.x, y: over.y - up }, held);
  }

  /** Drags an edge of the clip at `i` by `seconds` (below 0 to the left). An edge near another one snaps to it, as it does for a person. */
  async trim(i: number, edge: "start" | "end", seconds: number, held?: () => Promise<unknown>, steps?: number): Promise<void> {
    const { clips } = await this.rows();
    const clip = this.clipAt(clips, i);
    const y = (await this.middle(i)).y;
    // A clip is drawn 2 px short of its end, so the next one stands apart.
    const scale = (clip.right - clip.left + 2) / (clip.to - clip.from);
    const x = edge === "start" ? clip.left + 3 : clip.right - 3;
    await this.drag({ x, y }, { x: x + seconds * scale, y }, held, steps);
  }

  /** Types `rate` into the picked clip's speed, for `press("Enter")` to set. */
  async typeSpeed(rate: number): Promise<void> {
    await this.page.getByLabel("Any other speed").fill(String(rate));
  }

  /** Clicks a button of the timeline's action row ("Delete"). */
  async tool(name: string): Promise<void> {
    await this.page.getByRole("button", { name, exact: true }).first().click();
  }

  /** Picks an action under More on the timeline's action row ("Move later"). */
  async more(name: string): Promise<void> {
    await this.page.getByRole("button", { name: "More actions", exact: true }).click();
    await this.page.getByRole("menuitem", { name }).click();
  }

  /** Drags a recording from Media to the middle of the clip at `i`. */
  async dragFromMedia(recording: string, i: number, held?: () => Promise<unknown>): Promise<void> {
    const row = this.page.locator(`[data-recording="${recording}"] [title="${recording}"]`);
    await row.scrollIntoViewIfNeeded();
    const r = await row.boundingBox();
    if (!r) throw new Error(`Media doesn't show ${recording}.`);
    await this.drag({ x: r.x + 5, y: r.y + r.height / 2 }, await this.middle(i), held);
  }

  /** Does `gesture`, waits until it's saved, and says how long after letting go the screen showed what it ended as. */
  async timed(gesture: () => Promise<unknown>): Promise<Timing> {
    const before = await this.page.evaluate(() => {
      const h = (window as unknown as HandWindow).__hand;
      h.start(true);
      return JSON.stringify([...h.rows().clips, ...h.rows().above, ...h.rows().sounds].map((b) => [b.key, b.from, b.to]));
    });
    await gesture();
    await this.page
      .waitForFunction((was) => {
        const r = (window as unknown as HandWindow).__hand.rows();
        return JSON.stringify([...r.clips, ...r.above, ...r.sounds].map((b) => [b.key, b.from, b.to])) !== was;
      }, before, { timeout: limit(10_000) })
      .catch(() => {
        throw new Error(`Nothing changed on the timeline in ${limit(10_000)} ms.`);
      });
    await this.saved();
    const ms = await this.page.evaluate(() => {
      const h = (window as unknown as HandWindow).__hand;
      h.stop();
      return h.settled();
    });
    if (!Number.isFinite(ms)) throw new Error("The page saw nobody let go, or drew no frame after it.");
    return { ms, rows: await this.rows() };
  }

  /**
   * The page's frames a second with nothing going on. A page still at work draws few of them, and against those any gesture is smooth:
   * it is read again until it comes near what an empty page drew in the same browser. One that comes close and no nearer, on a slow
   * machine, answers the empty page's rate: a gesture is held to more than the page itself draws, never to less. One that stays far off fails.
   */
  private async idle(): Promise<number> {
    const end = Date.now() + limit(30_000);
    const seen: number[] = [];
    // Two in a row: a page still loading has quiet moments too.
    for (let rests = 0; ; ) {
      const rate = await frameRate(this.page);
      rests = rate >= this.screenRate * IDLE ? rests + 1 : 0;
      if (rests === 2) return rate;
      if (rests) continue;
      seen.push(rate);
      if (Date.now() > end && Math.max(...seen) >= this.screenRate * SMOOTH) return this.screenRate;
      if (Date.now() > end) throw new Error(`${this.name} never came to rest: ${Math.round(Math.max(...seen))} frames a second at best with nothing going on, where an empty page draws ${Math.round(this.screenRate)} (${machineLoad()}).`);
      await this.page.waitForTimeout(500);
    }
  }

  /** The page's frames a second over `gesture` until it lets go, against the same page's with nothing going on, before it and once it's saved. */
  async smoothness(gesture: () => Promise<unknown>): Promise<Smoothness> {
    const before = await this.idle();
    await this.page.evaluate(() => (window as unknown as HandWindow).__hand.start(false));
    await gesture();
    const { release, frames } = await this.page.evaluate(() => (window as unknown as HandWindow).__hand.stop());
    await this.saved();
    // The faster of the two: a browser skips a frame now and then on an empty page too, and a low reading would flatter the gesture.
    const still = Math.max(before, await this.idle());
    const moving = rateOf(frames.filter((f) => !(f.t > release)).map((f) => f.t));
    return { idle: still, moving, share: moving / still };
  }

  private clipAt(clips: Block[], i: number): Block {
    const clip = clips[i];
    if (!clip) throw new Error(`No clip at ${i}: the row holds ${clips.map((c) => c.key).join(", ")}.`);
    return clip;
  }

  private async middle(i: number): Promise<Point> {
    const { key } = this.clipAt((await this.rows()).clips, i);
    const r = await this.page.locator(`button[data-clip="${key}"]`).boundingBox();
    if (!r) throw new Error(`The clip ${key} isn't drawn.`);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }
}

/** A moment of the timeline on screen, in the middle of the main row. */
export async function spot(hand: Hand, seconds: number): Promise<{ x: number; y: number }> {
  const { clips } = await hand.rows();
  const scale = (clips.at(-1)!.right + 2 - clips[0]!.left) / clips.at(-1)!.to;
  const box = (await hand.page.locator("[data-main-row]").boundingBox())!;
  return { x: clips[0]!.left + seconds * scale, y: box.y + box.height / 2 };
}

/** Files of the computer held over the page, as the browser says it: their events, one every few dozen ms, until they're let go. */
export async function dragFiles(hand: Hand, files: string[], to: { x: number; y: number }, held?: () => Promise<unknown>, end: "drop" | "leave" = "drop"): Promise<void> {
  const data = files.map((f) => ({ name: path.basename(f), type: f.endsWith(".jpg") ? "image/jpeg" : f.endsWith(".mp3") ? "audio/mpeg" : f.endsWith(".txt") ? "text/plain" : "video/mp4", bytes: existsSync(f) ? readFileSync(f).toString("base64") : "" }));
  await hand.page.evaluate(
    ({ data, to }) => {
      const carried = new DataTransfer();
      for (const f of data) carried.items.add(new File([Uint8Array.from(atob(f.bytes), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      const tell = (type: string) => document.elementFromPoint(to.x, to.y)!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: to.x, clientY: to.y, dataTransfer: carried }));
      const over = setInterval(() => tell("dragover"), 40);
      (window as unknown as { __let: (type: string) => void }).__let = (type) => {
        clearInterval(over);
        tell(type);
      };
    },
    { data, to },
  );
  await hand.page.waitForTimeout(250);
  await held?.();
  await hand.page.evaluate((type) => (window as unknown as { __let: (type: string) => void }).__let(type), end === "drop" ? "drop" : "dragleave");
}

/** `rgb` is this colour ("0xd03030"), as near as a film keeps one. */
export const near = (rgb: number[], hex: string) => rgb.every((v, i) => Math.abs(v - parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16)) < 60);
