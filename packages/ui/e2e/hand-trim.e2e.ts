// An edge dragged by hand (editor-by-hand 831): what comes after it follows the whole way, the picture shows the frame at the edge,
// Escape puts it back, a word is snapped to and never held to, and a clip a few pixels wide is trimmed and moved like any other.
// The film here says its own time: a white bar crosses it from left to right, so the picture is read, not trusted.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { FPS } from "../src/components/studio/composition-helpers";
import { type Block, Hand, limit, machineLoad, say, seedEdit, SMOOTH } from "./hand";
import { launch } from "./screen";
import { call, ffmpeg, run, writeTranscript } from "./studio";

const studio = inject("studio");
let browser: Browser;
let reader: Page;
beforeAll(async () => {
  browser = await launch();
  reader = await (await browser.newContext()).newPage();
  seedClocks();
  for (const c of CLOCKS)
    await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: "trim", name: `${c.name}.mp4` })}`, new Blob([new Uint8Array(readFileSync(path.join(studio.root, `${c.name}.mp4`)))]), "video/mp4");
  // w0 is said from 0.3 to 0.6, w1 from 0.7 to 1, and so on.
  for (const c of CLOCKS) writeTranscript(studio.root, `trim/${c.name}.mp4`, SECONDS, Array.from({ length: 20 }, (_, i) => `word${i}`));
}, limit(60_000));
afterAll(async () => {
  await browser?.close();
});

const SECONDS = 10;
const CLOCKS = [
  { name: "dawn", color: "0x903030", hz: 330 },
  { name: "dusk", color: "0x305090", hz: 550 },
] as const;
const BAR = 8;
const WIDE = 320;

/** Two films of ten seconds whose bar is at the left at 0 s and at the right at 10. */
function seedClocks(): void {
  for (const c of CLOCKS) {
    const file = path.join(studio.root, `${c.name}.mp4`);
    if (existsSync(file)) continue;
    const of = (what: string) => ["-f", "lavfi", "-i", what];
    run(ffmpeg(), ["-loglevel", "error", "-y", ...of(`color=c=${c.color}:size=${WIDE}x180:rate=${FPS}:duration=${SECONDS}`), ...of(`color=c=white:size=${BAR}x180:rate=${FPS}:duration=${SECONDS}`), ...of(`sine=frequency=${c.hz}:duration=${SECONDS}`),
      "-filter_complex", `[0][1]overlay=x='t/${SECONDS}*${WIDE - BAR}':y=0[v]`, "-map", "[v]", "-map", "2", "-c:v", "libx264", "-g", "15", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file], studio.root, `Making ${c.name}`);
  }
}

/** An edit of dawn then dusk, ten seconds each unless told, open. */
async function open(name: string, lengths: Record<string, number> = {}): Promise<Hand> {
  const edit = `trim-${name}`;
  await call(studio.url, "POST", "compositions", { name: edit, title: edit, shots: [], width: WIDE, height: 180 });
  for (const c of CLOCKS) await call(studio.url, "POST", `compositions/${edit}/recordings`, { recording: `trim/${c.name}.mp4` });
  for (const [slot, seconds] of Object.entries(lengths)) await call(studio.url, "PUT", `compositions/${edit}/scenes/${slot}/length`, { seconds });
  return Hand.on(browser, studio, edit);
}
const detailOf = (hand: Hand) => call<CompositionDetail>(studio.url, "GET", `compositions/${hand.name}`);
const times = (blocks: Pick<Block, "key" | "from" | "to">[]) => blocks.map((b) => `${b.key} ${b.from.toFixed(2)}-${b.to.toFixed(2)}`);
const frame = (hand: Hand) => hand.page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
const label = (hand: Hand) => hand.page.locator("[data-edge-label]");

/** The film's own time and whether it's dawn (red) or dusk (blue), as the picture on the page shows them now. */
async function onScreen(hand: Hand): Promise<{ film: string; second: number }> {
  const box = (await hand.page.locator("hyperframes-player").first().boundingBox())!;
  const shot = (await hand.page.screenshot({ clip: box })).toString("base64");
  return reader.evaluate(
    async ({ shot, wide, bar, seconds }) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [image.width, image.height];
      const on = canvas.getContext("2d")!;
      on.drawImage(image, 0, 0);
      const line = on.getImageData(0, Math.round(image.height * 0.4), image.width, 1).data;
      const at = (x: number) => [line[x * 4]!, line[x * 4 + 1]!, line[x * 4 + 2]!] as const;
      const film: number[] = [];
      const white: number[] = [];
      let red = 0;
      for (let x = 0; x < image.width; x++) {
        const [r, g, b] = at(x);
        if (Math.min(r, g, b) > 180) white.push(x);
        else if (Math.abs(r - b) > 50) (film.push(x), (red += r > b ? 1 : -1));
      }
      if (!film.length || !white.length) return { film: "none", second: NaN };
      const [left, right] = [Math.min(film[0]!, white[0]!), Math.max(film.at(-1)!, white.at(-1)!) + 1];
      const middle = (white[0]! + white.at(-1)! + 1) / 2;
      return { film: red > 0 ? "dawn" : "dusk", second: ((((middle - left) / (right - left)) * wide - bar / 2) / (wide - bar)) * seconds };
    },
    { shot, wide: WIDE, bar: BAR, seconds: SECONDS },
  );
}
/** The picture comes to `film` at `second` (within two frames, a pixel of the bar being about one) and stays there. */
async function expectPicture(hand: Hand, film: string, second: number): Promise<void> {
  let seen = await onScreen(hand);
  const right = () => seen.film === film && Math.abs(seen.second - second) <= 2.5 / FPS;
  for (const end = Date.now() + limit(5000); !right() && Date.now() < end; ) seen = await onScreen(hand);
  expect(right(), `the picture shows ${seen.film} at ${seen.second.toFixed(2)} s; wanted ${film} at ${second.toFixed(2)}`).toBe(true);
  await new Promise((r) => setTimeout(r, 400));
  seen = await onScreen(hand);
  expect(right(), `then the picture went to ${seen.film} at ${seen.second.toFixed(2)} s; wanted ${film} at ${second.toFixed(2)}`).toBe(true);
}
async function shoot(hand: Hand, name: string): Promise<void> {
  const to = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!to) return;
  mkdirSync(to, { recursive: true });
  await hand.page.screenshot({ path: path.join(to, `trim-${name}.png`) });
}

interface Grip {
  y: number;
  /** Pixels a second. */
  scale: number;
  clip: Block;
  next: Block | undefined;
}
/** Where the clip at `i` is, at a height where its edges are grabbed however narrow it is. */
async function grip(hand: Hand, i: number): Promise<Grip> {
  const { clips } = await hand.rows();
  const clip = clips[i]!;
  const box = (await hand.page.locator(`button[data-clip="${clip.key}"]`).boundingBox())!;
  const all = [clips[0]!, clips.at(-1)!] as const;
  return { y: box.y + box.height * 0.85, scale: (all[1].right + 2 - all[0].left) / all[1].to, clip, next: clips[i + 1] };
}
/** Presses the edge at `x`, and gives a way to go on to another place, a frame of the page at a time, looking at each. */
async function hold(hand: Hand, x: number, y: number) {
  const { mouse } = hand.page;
  await mouse.move(x, y);
  await mouse.down();
  let at = x;
  return {
    to: async (seconds: number, scale: number, each?: () => Promise<unknown>, steps = 12) => {
      const [from, end] = [at, x + seconds * scale];
      for (let k = 1; k <= steps; k++) {
        at = from + ((end - from) * k) / steps;
        await mouse.move(at, y);
        await frame(hand);
        await each?.();
      }
    },
    letGo: () => mouse.up(),
  };
}

it("while an end is dragged the next clip touches it at every step, the sound goes along, and the picture shows the frame at the edge", async () => {
  const hand = await open("follow");
  const { y, scale, clip } = await grip(hand, 0);
  const before = await hand.rows();
  const gaps: number[] = [];
  const apart: number[] = [];
  const touching = async () => {
    const { clips, sounds } = await hand.rows();
    gaps.push(clips[1]!.left - clips[0]!.right);
    apart.push(...clips.map((c, i) => Math.abs(c.from - sounds[i]!.from)));
  };
  const edge = await hold(hand, clip.right - 3, y);
  await edge.to(-6.1, scale, touching);
  const near = (await hand.rows()).clips[0]!.to;
  expect(near).toBeGreaterThan(3.5);
  expect(near).toBeLessThan(4.4);
  // The last frame it plays: the one before its end.
  await expectPicture(hand, "dawn", near - 1 / FPS);
  expect(await label(hand).textContent()).toContain(`${near.toFixed(2)}s−${(10 - near).toFixed(2)}s`);
  await shoot(hand, "end-held");
  await edge.to(-3, scale, touching);
  const back = (await hand.rows()).clips[0]!.to;
  expect(back).toBeGreaterThan(near + 2);
  await expectPicture(hand, "dawn", back - 1 / FPS);
  expect(gaps).toHaveLength(24);
  // A clip is drawn 2 px short of its end.
  for (const g of gaps) expect(Math.abs(g - 2)).toBeLessThanOrEqual(1);
  for (const a of apart) expect(a).toBeLessThanOrEqual(0.04);
  expect(hand.sent).toEqual([]);
  await edge.letGo();
  await hand.saved();
  expect(hand.sent).toEqual(["PUT scenes/dawn/length"]);
  const after = await hand.rows();
  expect(after.clips[0]!.to).toBe(back);
  expect(times((await hand.kept()).clips)).toEqual(times(after.clips));
  expect(before.clips[0]!.to).toBe(10);
  expect(await label(hand).count()).toBe(0);
}, limit(90_000));

it("an end let out again shows the footage that was cut away, and stops at the end of the file and says so", async () => {
  const hand = await open("out", { dawn: 4 });
  const { y, scale, clip } = await grip(hand, 0);
  const edge = await hold(hand, clip.right - 3, y);
  await edge.to(3, scale);
  const out = (await hand.rows()).clips[0]!.to;
  expect(out).toBeGreaterThan(6.5);
  await expectPicture(hand, "dawn", out - 1 / FPS);
  await edge.to(9, scale);
  const { clips } = await hand.rows();
  expect(clips[0]!.to).toBeCloseTo(10, 1);
  expect(Math.abs(clips[1]!.left - clips[0]!.right - 2)).toBeLessThanOrEqual(1);
  expect(await label(hand).textContent()).toContain("end of file");
  await expectPicture(hand, "dawn", clips[0]!.to - 1 / FPS);
  await shoot(hand, "end-of-file");
  await edge.letGo();
  await hand.saved();
  expect((await hand.kept()).clips[0]!.to).toBeCloseTo(10, 1);
  expect(hand.sent).toEqual(["PUT scenes/dawn/length"]);
}, limit(90_000));

it("while a start is dragged the picture shows the frame it starts on, and the next clip follows", async () => {
  const hand = await open("start");
  const { y, scale, clip } = await grip(hand, 1);
  const edge = await hold(hand, clip.left + 3, y);
  await edge.to(3, scale);
  const { clips, sounds } = await hand.rows();
  const cut = 10 - (clips[1]!.to - clips[1]!.from);
  expect(cut).toBeGreaterThan(2.5);
  expect(Math.abs(clips[1]!.left - clips[0]!.right - 2)).toBeLessThanOrEqual(1);
  expect(sounds[1]!.to).toBeCloseTo(clips[1]!.to, 1);
  await expectPicture(hand, "dusk", cut);
  await shoot(hand, "start-held");
  await edge.letGo();
  await hand.saved();
  expect(hand.sent).toHaveLength(1);
  expect(times((await hand.kept()).clips)).toEqual(times((await hand.rows()).clips));
}, limit(90_000));

it("Escape in a trim changes nothing and sends nothing, and the picture goes back to the playhead", async () => {
  const hand = await open("escape", { dawn: 6 });
  await hand.goTo(2);
  const [rows, kept] = [await hand.rows(), JSON.stringify(await detailOf(hand))];
  const { second: was } = await onScreen(hand);
  for (const [i, side, by] of [[0, "end", -3], [0, "end", 2], [1, "start", 2], [0, "start", 1.5]] as const) {
    const { y, scale, clip } = await grip(hand, i);
    const edge = await hold(hand, side === "end" ? clip.right - 3 : clip.left + 3, y);
    await edge.to(by, scale);
    // It did take hold: else nothing changed would say nothing.
    expect(times((await hand.rows()).clips)).not.toEqual(times(rows.clips));
    await hand.press("Escape");
    await frame(hand);
    expect(await hand.rows()).toEqual({ ...rows, clips: rows.clips.map((c) => ({ ...c, picked: expect.any(Boolean) })), sounds: rows.sounds.map((s) => ({ ...s, picked: expect.any(Boolean) })) });
    // What the hand still does until it lets go is nobody's.
    await edge.to(by / 2, scale);
    await edge.letGo();
    await hand.saved();
    expect(times((await hand.rows()).clips)).toEqual(times(rows.clips));
    await expectPicture(hand, "dawn", was);
  }
  expect(hand.sent).toEqual([]);
  expect(JSON.stringify(await detailOf(hand))).toBe(kept);
}, limit(120_000));

it("an edge let go on a word is a trim to that word, not a pin", async () => {
  const hand = await open("word");
  const { y, scale, clip } = await grip(hand, 0);
  const edge = await hold(hand, clip.right - 3, y);
  // word10 ends at 4.6 s; the hand stops 4 px before it, clear of word11, which starts 6 px after.
  await edge.to(4.6 - 10 - 4 / scale, scale);
  expect((await hand.rows()).clips[0]!.to).toBeCloseTo(4.6, 2);
  await edge.letGo();
  await hand.saved();
  expect(hand.sent).toEqual(["PUT scenes/dawn/length"]);
  const kept = await detailOf(hand);
  expect(kept.shotsInOrder[0]!.seconds).toBeCloseTo(4.6, 2);
  expect(kept.shotsInOrder.map((s) => s.anchor ?? null)).toEqual([null, null]);

  // Holding a clip to a word is asked for by name, in its own menu; the first clip always starts at 0.
  await hand.page.locator('button[data-clip="dusk"]').click({ button: "right" });
  const line = hand.page.getByRole("menuitem", { name: /^Hold to this word: “word\d+”$/ });
  await line.waitFor({ timeout: limit(5000) });
  await shoot(hand, "hold-to-word");
  await line.click();
  await expect.poll(() => hand.sent.length, { timeout: limit(10_000) }).toBe(2);
  await hand.saved();
  expect((await detailOf(hand)).shotsInOrder[1]!.anchor).toBeTruthy();
}, limit(90_000));

it("a clip 20 px wide is trimmed at both edges and moved by its middle", async () => {
  // The row is as wide as the page gives it: the length that makes 20 px of it.
  const wide = await open("measure");
  const { clips: full } = await wide.rows();
  const row = full.at(-1)!.right + 2 - full[0]!.left;
  const hand = await open("narrow", { dawn: (10 * 22) / (row - 22) });
  const { y, scale, clip } = await grip(hand, 0);
  const width = clip.right - clip.left;
  say(`hand-trim: the narrow clip is ${width.toFixed(1)} px`);
  expect(width).toBeGreaterThan(17);
  expect(width).toBeLessThan(23);

  // Held at the outer 3 px of each edge.
  const end = await hold(hand, clip.right - 2, y);
  await end.to(2, scale);
  await shoot(hand, "narrow-held");
  await end.letGo();
  await hand.saved();
  const longer = (await hand.rows()).clips[0]!;
  expect(longer.to).toBeGreaterThan(clip.to + 1.5);
  await hand.undo();
  await hand.saved();

  const again = await grip(hand, 0);
  expect(again.clip.to).toBe(clip.to);
  const start = await hold(hand, again.clip.left + 2, again.y);
  await start.to(8 / again.scale, again.scale);
  await start.letGo();
  await hand.saved();
  const shorter = (await hand.rows()).clips[0]!;
  expect(shorter.to).toBeLessThan(clip.to);
  expect((await detailOf(hand)).shotsInOrder[0]!.head).toBeGreaterThan(0);
  await hand.undo();
  await hand.saved();
  const trims = hand.sent.length;
  expect(trims).toBe(4);

  await hand.dragClip(0, 1);
  await hand.saved();
  expect((await hand.rows()).clips.map((c) => c.key)).toEqual(["dusk", "dawn"]);
  expect((await hand.kept()).clips.map((c) => c.key)).toEqual(["dusk", "dawn"]);
  expect(hand.sent.slice(trims)).toEqual(["PUT order"]);
}, limit(120_000));

it("a sound's edge and a text's do the same: a label, the frame at the edge, and Escape", async () => {
  const hand = await open("others");
  const sound = async () => {
    const box = (await hand.page.locator("[data-sound-edge=end]").first().boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(8);
    return box;
  };
  const { scale } = await grip(hand, 0);
  const rows = await hand.rows();
  for (const escape of [true, false]) {
    const at = await sound();
    const edge = await hold(hand, at.x + at.width / 2, at.y + at.height * 0.8);
    await edge.to(-4, scale);
    const now = (await hand.rows()).sounds[0]!;
    expect(await label(hand).count()).toBe(1);
    const said = Number(/([\d.]+)s/.exec((await label(hand).textContent())!)![1]);
    expect(said).toBeGreaterThan(5);
    expect(said).toBeLessThan(7);
    expect(now.right).toBeLessThan(rows.sounds[0]!.right - 3 * scale);
    await expectPicture(hand, "dawn", said - 1 / FPS);
    if (escape) await hand.press("Escape");
    else await shoot(hand, "sound-held");
    await edge.letGo();
    await hand.saved();
    if (escape) {
      expect(hand.sent).toEqual([]);
      expect(times((await hand.rows()).sounds)).toEqual(times(rows.sounds));
    } else expect(hand.sent).toHaveLength(1);
  }

  await hand.goTo(2);
  await hand.press("t");
  await hand.saved();
  const texts = hand.sent.length;
  // The texts' own row is shut until it's opened, in Tracks and then in Overlays.
  await hand.page.getByTitle("Tracks", { exact: true }).click();
  await hand.page.getByText("Overlays", { exact: true }).click();
  const cue = hand.page.locator("[data-cue]").first();
  await cue.waitFor({ timeout: limit(5000) });
  for (const escape of [true, false]) {
    const [box, at] = [(await cue.boundingBox())!, (await hand.page.locator("[data-cue-edge=end]").first().boundingBox())!];
    expect(at.width).toBeGreaterThanOrEqual(8);
    const edge = await hold(hand, at.x + at.width / 2, at.y + at.height * 0.8);
    await edge.to(1.5, scale);
    expect((await cue.boundingBox())!.width).toBeGreaterThan(box.width + scale);
    expect(await label(hand).count()).toBe(1);
    if (escape) await hand.press("Escape");
    else await shoot(hand, "text-held");
    await edge.letGo();
    await hand.saved();
    if (escape) expect(Math.abs((await cue.boundingBox())!.width - box.width)).toBeLessThan(1);
    expect(hand.sent.length - texts).toBe(escape ? 0 : 1);
  }
}, limit(120_000));

it("a trim over 30 clips keeps the page's frames", async () => {
  await seedEdit(studio, "trim-smooth", 30);
  const hand = await Hand.on(browser, studio, "trim-smooth");
  const smooth = await hand.smoothness(() => hand.trim(2, "end", -3, undefined, 60));
  say(`hand-trim: a trim over 30 clips runs at ${Math.round(smooth.moving)} frames a second, ${Math.round(smooth.share * 100)}% of idle's ${Math.round(smooth.idle)} (${machineLoad()})`);
  expect(smooth.share).toBeGreaterThanOrEqual(SMOOTH);
}, limit(120_000));
