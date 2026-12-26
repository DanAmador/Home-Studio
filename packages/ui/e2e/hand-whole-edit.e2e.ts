// A whole edit made by hand (editor-by-hand 851): three videos and a photo dropped on an empty timeline, every kind of edit done to them,
// the page opened again, and the edit exported by the studio's own renderer. The exported film is then held to the timeline, every frame and
// every tenth of a second of it: each clip's colour and tone are there when the timeline says, and no other's.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail, Export } from "@homestudio/contract/api";
import { dragFiles, Hand, limit, makeVideo, near, say, spot } from "./hand";
import { launch } from "./screen";
import { call, ffmpeg, run } from "./studio";

const studio = inject("studio");
const EDIT = "whole-edit";
const COMMAND = process.platform === "darwin" ? "Meta" : "Control";
/** Each its own colour, and a tone that is no multiple of another's, so one heard over another is still told apart. */
const FILMS = [
  { name: "cherry", color: "0xd03030", hz: 300, seconds: 4 },
  { name: "leaf", color: "0x30a040", hz: 470, seconds: 5 },
  { name: "sky", color: "0x3050d0", hz: 730, seconds: 6 },
] as const;
const PHOTO = { name: "sand", color: "0xe0c040" } as const;
const TUNE = { name: "hum", hz: 1130, seconds: 3 } as const;
const COLOURS = [...FILMS, PHOTO];
const TONES = [...FILMS, TUNE];
/** Which of them a clip or a sound is, whatever number it was given: "leaf-3" is leaf. */
const kindOf = (key: string) => key.split(/[-.]/)[0]!;

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
  for (const v of FILMS) makeVideo(studio, v);
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${PHOTO.color}:size=640x360`, "-frames:v", "1", "sand.jpg"], studio.root, "Making sand.jpg");
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${TUNE.hz}:duration=${TUNE.seconds}`, "hum.mp3"], studio.root, "Making hum.mp3");
  await call(studio.url, "POST", "compositions", { name: EDIT, title: "Whole edit", shots: [], width: 320, height: 180 });
});
afterAll(async () => {
  await browser?.close();
});

const file = (name: string) => path.join(studio.root, name);
const detail = () => call<CompositionDetail>(studio.url, "GET", `compositions/${EDIT}`);

/** The screen and the engine both say these clips, in this order and this long, with no gap; an edge lands on a pixel, not on a frame. */
async function expectMain(hand: Hand, want: [string, number][]): Promise<void> {
  await hand.saved();
  for (const { clips } of [await hand.rows(), await hand.kept()]) {
    expect(clips.map((c) => kindOf(c.key))).toEqual(want.map(([name]) => name));
    for (const [i, c] of clips.entries()) {
      expect(Math.abs(c.to - c.from - want[i]![1]), `${c.key} is ${c.from}-${c.to}`).toBeLessThan(0.25);
      expect(Math.abs(c.from - (clips[i - 1]?.to ?? 0)), `${c.key} follows the one before it`).toBeLessThan(0.04);
    }
  }
}
const landed = (hand: Hand) => expect.poll(() => hand.page.locator("[data-stand-in]").count(), { timeout: limit(30_000) }).toBe(0);

async function shoot(hand: Hand, name: string): Promise<void> {
  const to = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!to) return;
  mkdirSync(to, { recursive: true });
  await hand.page.screenshot({ path: path.join(to, `whole-${name}.png`) });
}

/** The exported film, read whole: its picture at 160 by 90, and its sound at 8,000 samples a second. */
interface Film {
  seconds: number;
  /** The colour of a spot of the picture at a moment, x and y shares of its width and height. */
  colour(at: number, x: number, y: number): number[];
  /** How much of the picture isn't the colour of its top: a text's part of it. */
  other(at: number): number;
  /** How loud a tone is over the tenth of a second at a moment. */
  tone(at: number, hz: number): number;
}
const [WIDE, HIGH, FPS, RATE] = [160, 90, 30, 8000];
function readFilm(at: string): Film {
  const read = (args: string[]) => {
    const r = spawnSync(ffmpeg(), ["-loglevel", "error", "-i", at, ...args, "-"], { maxBuffer: 1 << 29 });
    if (r.status !== 0 || !r.stdout.length) throw new Error(`The export can't be read: ${r.stderr}`);
    return r.stdout;
  };
  const picture = read(["-map", "0:v", "-vf", `scale=${WIDE}:${HIGH}`, "-r", String(FPS), "-f", "rawvideo", "-pix_fmt", "rgb24"]);
  const sound = new Int16Array(new Uint8Array(read(["-map", "0:a", "-ac", "1", "-ar", String(RATE), "-f", "s16le"])).buffer);
  const frame = WIDE * HIGH * 3;
  const colour = (t: number, x: number, y: number) => {
    const from = Math.floor(t * FPS + 0.001) * frame + (Math.floor(y * HIGH) * WIDE + Math.floor(x * WIDE)) * 3;
    return [...picture.subarray(from, from + 3)];
  };
  return {
    seconds: picture.length / frame / FPS,
    colour,
    other: (t) => {
      const plain = colour(t, 0.5, 0.1);
      const from = Math.floor(t * FPS + 0.001) * frame;
      let off = 0;
      for (let i = from; i < from + frame; i += 3) if (plain.some((v, k) => Math.abs(picture[i + k]! - v) > 60)) off++;
      return off / (WIDE * HIGH);
    },
    tone: (t, hz) => {
      const [from, n] = [Math.floor((t - 0.05) * RATE), RATE / 10];
      let [re, im] = [0, 0];
      for (let i = 0; i < n; i++) {
        const [v, turn] = [(sound[from + i] ?? 0) * (1 - Math.cos((2 * Math.PI * i) / n)), (2 * Math.PI * hz * i) / RATE];
        re += v * Math.cos(turn);
        im += v * Math.sin(turn);
      }
      return (2 * Math.hypot(re, im)) / n;
    },
  };
}

it("three videos and a photo, cut together by hand with every kind of edit, are after a reload and an export where the timeline says", async () => {
  const hand = await Hand.on(browser, studio, EDIT, { empty: true });

  // In from the computer, all four at once.
  const empty = (await hand.page.locator("[data-main-row]").boundingBox())!;
  await dragFiles(hand, [...FILMS.map((v) => file(`${v.name}.mp4`)), file("sand.jpg")], { x: empty.x + empty.width / 2, y: empty.y + empty.height / 2 }, () => shoot(hand, "dropping"));
  await expect.poll(async () => (await hand.kept()).clips.length, { timeout: limit(60_000) }).toBe(4);
  await landed(hand);
  await expectMain(hand, [["cherry", 4], ["leaf", 5], ["sky", 6], ["sand", 5]]);

  // Moved: the photo to the second place, clicked first, for all four came in picked.
  await hand.pick(3);
  await hand.dragClip(3, 1, { held: () => shoot(hand, "moving") });
  await expectMain(hand, [["cherry", 4], ["sand", 5], ["leaf", 5], ["sky", 6]]);

  // Trimmed: an end, then a start.
  await hand.trim(0, "end", -1);
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 5], ["sky", 6]]);
  await hand.trim(2, "start", 1.5);
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 6]]);

  // Split, and the first half deleted.
  await hand.goTo(13.5);
  await hand.press("s");
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 2], ["sky", 4]]);
  await hand.pick(3);
  await hand.press("Delete");
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 4]]);

  // Copied, and pasted at the end; then twice as fast.
  await hand.pick(0);
  await hand.press(`${COMMAND}+c`);
  await hand.goTo(15);
  await hand.press(`${COMMAND}+v`);
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 4], ["cherry", 3]]);
  await hand.pick(4);
  await hand.typeSpeed(2);
  await hand.press("Enter");
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 4], ["cherry", 1.5]]);

  // Duplicated at the playhead, after the sky, and the copy dragged up over the photo, which closes the main row up; undone, and done again.
  await hand.pick(2);
  await hand.press(`${COMMAND}+d`);
  await expectMain(hand, [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 4], ["leaf", 3.5], ["cherry", 1.5]]);
  await hand.dragClip(4, 1, { up: 60 });
  const main: [string, number][] = [["cherry", 3], ["sand", 5], ["leaf", 3.5], ["sky", 4], ["cherry", 1.5]];
  await expectMain(hand, main);
  expect((await hand.kept()).above.map((b) => kindOf(b.key))).toEqual(["leaf"]);
  await hand.undo();
  await hand.saved();
  expect((await hand.kept()).above).toEqual([]);
  await hand.press(`${COMMAND}+Shift+z`);
  await expectMain(hand, main);
  expect((await hand.kept()).above.map((b) => kindOf(b.key))).toEqual(["leaf"]);

  // A crossfade into the last sky.
  const { clips } = await hand.rows();
  await hand.page.locator(`[data-joint="${clips[3]!.key}"]`).click();
  await hand.page.locator("[data-joint-menu]").getByRole("radio", { name: "Crossfade" }).click();
  await hand.saved();
  await hand.press("Escape");
  await hand.page.locator("[data-joint-menu]").waitFor({ state: "detached" });

  // A text on the first clip.
  await hand.goTo(0.5);
  await hand.press("t");
  await hand.page.locator("[data-cue]").first().waitFor({ timeout: limit(10_000) });
  await hand.saved();
  await hand.press("Escape");

  // A sound of its own, from the computer, in the row under the last.
  const rows = hand.page.locator("[data-sound-row]");
  await rows.last().scrollIntoViewIfNeeded();
  const row = (await rows.last().boundingBox())!;
  await dragFiles(hand, [file("hum.mp3")], { x: (await spot(hand, 9)).x, y: row.y + row.height / 2 });
  await expect.poll(async () => (await hand.kept()).sounds.some((s) => kindOf(s.key) === "hum"), { timeout: limit(30_000) }).toBe(true);
  await landed(hand);
  await expectMain(hand, main);
  await shoot(hand, "made");

  // Opened again, it is the same edit.
  const [shown, kept] = [await hand.rows(), await hand.kept()];
  await hand.reload();
  const lies = (r: Pick<typeof kept, "clips" | "above" | "sounds">) => JSON.stringify([r.clips, r.above, r.sounds].map((all) => all.map((b) => [b.key, b.from.toFixed(1), b.to.toFixed(1)]).sort()));
  expect(await hand.kept()).toEqual(kept);
  expect(lies(await hand.rows())).toBe(lies(shown));
  await shoot(hand, "opened-again");

  // Exported as a person does it.
  await hand.page.getByRole("button", { name: "Export", exact: true }).first().click();
  const dialog = hand.page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Export$/ }).click();
  const started = Date.now();
  let made: Export | undefined;
  await expect
    .poll(
      async () => {
        made = (await call<{ exports: Export[] }>(studio.url, "GET", "exports?limit=50")).exports.find((e) => e.composition === EDIT);
        return made?.error ?? made?.state;
      },
      // Not `limit`: an export that hangs is to be named here before ci.yml ends the job, at 15 minutes.
      { timeout: 360_000, interval: 1000 },
    )
    .toBe("done");
  say(`hand: an edit of ${kept.clips.at(-1)!.to} s was exported in ${Math.round((Date.now() - started) / 1000)} s`);
  await shoot(hand, "exported");
  const res = await fetch(new URL(made!.file!, studio.url));
  expect(res.status).toBe(200);
  writeFileSync(file("whole-edit.mp4"), Buffer.from(await res.arrayBuffer()));

  const film = readFilm(file("whole-edit.mp4"));
  const edit = await detail();
  expect(compare(film, edit)).toEqual([]);
  // The comparison sees a fault: the same film isn't this edit with a clip a quarter of a second later, or with one sound less.
  const later = { ...edit, shotsInOrder: edit.shotsInOrder.map((s, i) => (i === 2 ? { ...s, start: s.start + 0.25, seconds: s.seconds - 0.25 } : i === 1 ? { ...s, seconds: s.seconds + 0.25 } : s)) };
  expect(compare(film, later).join("\n")).toContain("the picture is leaf, not sand");
  const silent = { ...edit, audio: { ...edit.audio, clips: edit.audio.clips.filter((c) => kindOf(c.file) !== "hum") } };
  expect(compare(film, silent).join("\n")).toContain("hum's tone is heard");
}, 600_000);

/** A tone made by ffmpeg is about 4,000 loud of 32,768. */
const [LOUD, QUIET] = [1000, 300];

/** Everything in the film that isn't as the timeline says, in words; nothing within two frames of an edge, where either side is right. */
function compare(film: Film, edit: CompositionDetail): string[] {
  const wrong: string[] = [];
  const EDGE = 2 / FPS;
  const within = (t: number, b: { start: number; seconds: number }, by = EDGE) => t > b.start + by && t < b.start + b.seconds - by;
  const nextTo = (t: number, edges: number[], by = EDGE) => edges.some((e) => Math.abs(t - e) <= by);
  const main = edit.shotsInOrder;
  const above = [...(edit.above ?? [])].sort((a, b) => b.row - a.row);
  const ends = (all: { start: number; seconds: number }[]) => all.flatMap((b) => [b.start, b.start + b.seconds]);
  const total = Math.max(...ends([...main, ...above]));
  if (Math.abs(film.seconds - total) > 0.1) wrong.push(`the film lasts ${film.seconds.toFixed(2)} s and the timeline ${total.toFixed(2)} s`);
  const blends = main.filter((s) => s.joint?.blend).map((s) => ({ start: s.start, seconds: s.joint!.blend! }));
  const called = (rgb: number[]) => COLOURS.find((c) => near(rgb, c.color))?.name ?? `rgb ${rgb.join(" ")}`;
  const texts = main.flatMap((s) => s.elements.map((e) => ({ start: s.start + e.start, seconds: e.duration })));

  for (let t = 0.5 / FPS; t < Math.min(total, film.seconds); t += 1 / FPS) {
    if (nextTo(t, ends([...main, ...above]))) continue;
    const top = above.find((b) => within(t, b, 0));
    const blend = !top && blends.find((b) => t < b.start + b.seconds + EDGE && t > b.start);
    if (blend) continue;
    const want = kindOf((top ?? main.find((b) => within(t, b, 0)))!.slot);
    const got = called(film.colour(t, 0.5, 0.1));
    if (got !== want) wrong.push(`at ${t.toFixed(2)} s the picture is ${got}, not ${want}`);
    if (!nextTo(t, ends(texts), 0.5) && !top && film.other(t) > 0.003 !== texts.some((b) => within(t, b))) wrong.push(`at ${t.toFixed(2)} s the text is ${film.other(t) > 0.003 ? "there" : "missing"}`);
  }
  // Halfway through a crossfade it is both, so neither.
  for (const b of blends) {
    const got = called(film.colour(b.start + b.seconds / 2, 0.5, 0.1));
    if (!got.startsWith("rgb")) wrong.push(`halfway through the crossfade at ${b.start.toFixed(2)} s the picture is only ${got}`);
  }

  const sounds = edit.audio.clips.map((c) => ({ name: kindOf(c.file), start: c.start, seconds: c.duration }));
  for (let t = 0.1; t < total - 0.1; t += 0.1) {
    for (const tone of TONES) {
      const own = sounds.filter((s) => s.name === tone.name);
      if (nextTo(t, ends(own), 0.1)) continue;
      const [want, got] = [own.some((s) => within(t, s, 0)), film.tone(t, tone.hz)];
      if (want ? got < LOUD : got > QUIET) wrong.push(`at ${t.toFixed(1)} s ${tone.name}'s tone is ${want ? "missing" : "heard"} (${Math.round(got)})`);
    }
  }
  return wrong;
}
