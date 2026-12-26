// Clips and sounds carried along the timeline (editor-by-hand 832): what is held goes with the hand, its sound too, a line says
// where it lands, the others make room, and the timeline scrolls when the hand comes near its side.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { FPS } from "../src/components/studio/composition-helpers";
import { type Block, Hand, limit, machineLoad, say, seedEdit, SMOOTH } from "./hand";
import { launch } from "./screen";
import { call, ffmpeg, run, writeTranscript } from "./studio";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
  for (const f of FILMS) {
    const file = path.join(studio.root, `${f.name}.mp4`);
    if (!existsSync(file))
      run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=${FPS}:duration=${f.seconds}`, "-f", "lavfi", "-i", `sine=frequency=${f.hz}:duration=${f.seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file], studio.root, `Making ${f.name}`);
    await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: "move", name: `${f.name}.mp4` })}`, new Blob([new Uint8Array(readFileSync(file))]), "video/mp4");
    writeTranscript(studio.root, `move/${f.name}.mp4`, f.seconds, []);
  }
}, limit(60_000));
afterAll(async () => {
  await browser?.close();
});

const FILMS = [
  { name: "brief", seconds: 1, hz: 330 },
  { name: "long", seconds: 20, hz: 440 },
  { name: "last", seconds: 4, hz: 550 },
] as const;

/** An edit of the three films, open: 1 second, then 20, then 4. */
async function open(name: string): Promise<Hand> {
  const edit = `move-${name}`;
  await call(studio.url, "POST", "compositions", { name: edit, title: edit, shots: [], width: 320, height: 180 });
  for (const f of FILMS) await call(studio.url, "POST", `compositions/${edit}/recordings`, { recording: `move/${f.name}.mp4` });
  return Hand.on(browser, studio, edit);
}

const times = (blocks: Pick<Block, "key" | "from" | "to">[]) => blocks.map((b) => `${b.key} ${b.from.toFixed(2)}-${b.to.toFixed(2)}`);
const keys = (blocks: Pick<Block, "key">[]) => blocks.map((b) => b.key);
/** Every clip's own sound starts with it (the file of one runs on a hundredth or two past its film). */
const expectSounds = ({ clips, sounds }: Record<"clips" | "sounds", Pick<Block, "key" | "from">[]>) => {
  const own = (b: Pick<Block, "key" | "from">) => `${b.key.replace(/\.\w+$/, "").replace(/-\d+$/, "")} ${b.from}`;
  expect(sounds.map(own)).toEqual(clips.map(own));
};
const frame = (hand: Hand) => hand.page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
/** What makes room has glided there. */
const settled = (hand: Hand) => hand.page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || (a as CSSTransition).transitionProperty !== "left"));
const line = async (hand: Hand) => {
  const mark = hand.page.locator("[data-landing]");
  const box = (await mark.count()) ? await mark.boundingBox() : null;
  return box && box.x + box.width / 2;
};
/** Pixels a second. */
const scaleOf = (clips: Block[]) => (clips.at(-1)!.right + 2 - clips[0]!.left) / (clips.at(-1)!.to - clips[0]!.from);
const at = async (hand: Hand, key: string) => {
  const box = (await hand.page.locator(`button[data-clip="${key}"]`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function shoot(hand: Hand, name: string): Promise<void> {
  const to = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!to) return;
  mkdirSync(to, { recursive: true });
  await hand.page.screenshot({ path: path.join(to, `move-${name}.png`) });
}
const near = (a: number, b: number, by = 3) => expect(Math.abs(a - b), `${a} is not within ${by} px of ${b}`).toBeLessThanOrEqual(by);

it("a 1 second clip goes past a 20 second one and lands at the line, its sound with it", async () => {
  const hand = await open("past-long");
  const was = await hand.rows();
  expect(times(was.clips)).toEqual(["brief 0.00-1.00", "long 1.00-21.00", "last 21.00-25.00"]);
  const scale = scaleOf(was.clips);
  const from = await at(hand, "brief");
  const to = (seconds: number) => ({ x: was.clips[0]!.left + seconds * scale, y: from.y });
  let landing = NaN;
  // Short of the long clip's middle (at 11 s) nothing makes room yet.
  await hand.drag(from, to(9), async () => {
    await frame(hand);
    near((await line(hand))!, was.clips[0]!.left);
    const held = await hand.rows();
    near(held.clips.find((c) => c.key === "long")!.left, was.clips[1]!.left);
    near(held.clips.find((c) => c.key === "brief")!.left, was.clips[0]!.left + 8.5 * scale);
    // Past it, the long one comes to the front, and the line stands after it.
    await hand.page.mouse.move(to(12).x, from.y, { steps: 5 });
    await frame(hand);
    await settled(hand);
    const past = await hand.rows();
    landing = (await line(hand))!;
    near(landing, was.clips[0]!.left + 20 * scale);
    near(past.clips.find((c) => c.key === "long")!.left, was.clips[0]!.left);
    // Under the hand, and its sound under it.
    const [clip, sound] = [past.clips.find((c) => c.key === "brief")!, past.sounds.find((s) => s.right - s.left < 5 * scale && Math.abs(s.left - was.clips[0]!.left - 11.5 * scale) < 4)];
    near(clip.left, was.clips[0]!.left + 11.5 * scale);
    expect(sound, `no sound under the clip held: ${JSON.stringify(past.sounds)}`).toBeDefined();
    near(sound!.left, clip.left);
    await shoot(hand, "past-long");
    expect(hand.sent).toEqual([]);
  });
  await hand.saved();
  expect(await line(hand)).toBeNull();
  const now = await hand.rows();
  expect(times(now.clips)).toEqual(["long 0.00-20.00", "brief 20.00-21.00", "last 21.00-25.00"]);
  near(now.clips[1]!.left, landing);
  expectSounds(now);
  expect(hand.sent).toEqual(["PUT order"]);
  const kept = await hand.kept();
  expect(times(kept.clips)).toEqual(times(now.clips));
  expect(times(kept.sounds)).toEqual(times(now.sounds));
}, limit(60_000));

it("three picked clips move as one, in their order, and one Undo puts them back", async () => {
  await seedEdit(studio, "move-three", 6);
  const hand = await Hand.on(browser, studio, "move-three");
  const was = await hand.rows();
  const [a, b, c, d, e, f] = keys(was.clips);
  await hand.pick(0);
  await hand.page.keyboard.down("Shift");
  await hand.pick(1);
  await hand.pick(3);
  await hand.page.keyboard.up("Shift");
  await hand.saved();
  // Taken by the second of them, past the middle of the fifth.
  await hand.dragClip(1, 4, {
    held: async () => {
      await frame(hand);
      await settled(hand);
      await shoot(hand, "three");
      expect(hand.sent).toEqual([]);
    },
  });
  await hand.saved();
  const now = await hand.rows();
  expect(keys(now.clips)).toEqual([c, e, a, b, d, f]);
  expectSounds(now);
  expect(hand.sent).toEqual(["PUT order"]);
  expect(times((await hand.kept()).clips)).toEqual(times(now.clips));
  await hand.undo();
  await hand.saved();
  expect(times((await hand.rows()).clips)).toEqual(times(was.clips));
  expect(times((await hand.kept()).clips)).toEqual(times(was.clips));
}, limit(60_000));

it("a clip is carried from the first place to the last of 30 while zoomed in: the timeline scrolls along", async () => {
  await seedEdit(studio, "move-far", 30);
  const hand = await Hand.on(browser, studio, "move-far");
  const { page } = hand;
  const first = (await hand.rows()).clips[0]!.key;
  for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Zoom in" }).click();
  const scroller = page.locator("[data-timeline-scroller]");
  await scroller.evaluate((el) => (el.scrollLeft = 0));
  await hand.saved();
  const box = (await scroller.boundingBox())!;
  const scrolled = () => scroller.evaluate((el) => [el.scrollLeft, el.scrollWidth - el.clientWidth] as const);
  // Read before anything is held: that sticks out past the end.
  const end = (await scrolled())[1];
  expect(end).toBeGreaterThan(box.width * 2);
  const from = await at(hand, first);
  /** Pixels scrolled in 20 frames with the hand held at `x`. */
  const speed = async (x: number) => {
    await page.mouse.move(x, from.y);
    await frame(hand);
    const before = (await scrolled())[0];
    await page.evaluate(() => new Promise<void>((done) => { let n = 20; const next = () => (n-- ? requestAnimationFrame(next) : done()); next(); }));
    return (await scrolled())[0] - before;
  };
  await hand.drag(from, { x: box.x + box.width / 2 + 100, y: from.y }, async () => {
    expect(await speed(box.x + box.width / 2)).toBe(0);
    const [far, close] = [await speed(box.x + box.width - 60), await speed(box.x + box.width - 15)];
    expect(far).toBeGreaterThan(0);
    expect(close).toBeGreaterThan(far * 1.5);
    await shoot(hand, "far");
    await page.mouse.move(box.x + box.width - 2, from.y);
    await page.waitForFunction((end) => document.querySelector("[data-timeline-scroller]")!.scrollLeft >= end - 1, end, { timeout: limit(15_000) });
    await speed(box.x + box.width - 2);
    near((await scrolled())[0], end);
    await frame(hand);
    expect(hand.sent).toEqual([]);
  });
  await hand.saved();
  const { clips, sounds } = await hand.kept();
  expect(clips).toHaveLength(30);
  expect(clips.at(-1)!.key).toBe(first);
  expectSounds({ clips, sounds });
  expect(hand.sent).toEqual(["PUT order"]);
}, limit(90_000));

it("Escape puts back what is held, and sends and picks nothing", async () => {
  const hand = await open("escape");
  await hand.pick(2);
  await hand.saved();
  const was = await hand.rows();
  await hand.dragClip(0, 1, { held: async () => (await hand.page.keyboard.press("Escape"), await frame(hand), expect(await line(hand)).toBeNull()) });
  await hand.saved();
  expect(await hand.rows()).toEqual(was);
  expect(hand.sent).toEqual([]);
}, limit(60_000));

it("from the keyboard a clip goes a place at a time, and lands where the line stands", async () => {
  const hand = await open("keys");
  await hand.page.locator('button[data-clip="brief"]').focus();
  await hand.page.keyboard.press("Space");
  await hand.page.locator("[data-landing]").waitFor();
  // dnd-kit hears the keys a tick after it lifts.
  await frame(hand);
  await hand.page.keyboard.press("ArrowRight");
  await hand.page.keyboard.press("ArrowRight");
  await frame(hand);
  await hand.page.keyboard.press("ArrowLeft");
  await frame(hand);
  await hand.page.keyboard.press("Space");
  await hand.saved();
  expect(keys((await hand.rows()).clips)).toEqual(["long", "brief", "last"]);
  expect(hand.sent).toEqual(["PUT order"]);
}, limit(60_000));

it("playing goes on while a clip is carried", async () => {
  const hand = await open("playing");
  const time = () => hand.page.evaluate(() => (window as unknown as { __hand: { playhead(): string } }).__hand.playhead());
  await hand.press(" ");
  await hand.page.waitForFunction(() => (window as unknown as { __hand: { playhead(): string } }).__hand.playhead() > "00:00:15", undefined, { timeout: limit(10_000) });
  await hand.dragClip(0, 1, {
    held: async () => {
      const before = await time();
      await hand.page.waitForFunction((t) => (window as unknown as { __hand: { playhead(): string } }).__hand.playhead() > t, before, { timeout: limit(5000) });
      const then = await time();
      await hand.page.waitForFunction((t) => (window as unknown as { __hand: { playhead(): string } }).__hand.playhead() > t, then, { timeout: limit(5000) });
    },
  });
}, limit(60_000));

it("a sound moves freely, snaps, and goes to another row", async () => {
  const hand = await open("sound");
  const { page } = hand;
  const was = await hand.rows();
  const scale = scaleOf(was.clips);
  const sound = was.sounds.at(-1)!;
  const row = page.locator("[data-sound-row]");
  const [own, other] = [(await row.first().boundingBox())!, (await row.last().boundingBox())!];
  expect(await row.count()).toBeGreaterThan(1);
  const from = { x: (sound.left + sound.right) / 2, y: own.y + own.height / 2 - 6 };
  // To the row below, its start 4 px short of where the long clip starts: it snaps there.
  const target = { x: from.x - (sound.from - 1) * scale - 4, y: other.y + other.height / 2 };
  await hand.drag(from, target, async () => {
    await frame(hand);
    const held = (await hand.rows()).sounds.find((s) => Math.abs(s.right - s.left - (sound.right - sound.left)) < 1)!;
    near(held.left, was.clips[1]!.left);
    await shoot(hand, "sound");
    expect(hand.sent).toEqual([]);
  });
  await hand.saved();
  const now = await call<{ audio: { clips: { file: string; start: number; track: number }[] } }>(studio.url, "GET", `compositions/${hand.name}`);
  const moved = now.audio.clips.find((c) => c.file === sound.key)!;
  expect(moved.start).toBeCloseTo(1, 2);
  expect(moved.track).toBeGreaterThan(1);
  expect(times((await hand.rows()).clips)).toEqual(times(was.clips));
  expect(hand.sent).toHaveLength(1);
}, limit(60_000));

it("a sound over another one of its row says it can't go there, and stays", async () => {
  const hand = await open("refused");
  const was = await hand.rows();
  const sound = was.sounds.at(-1)!;
  const row = (await hand.page.locator("[data-sound-row]").first().boundingBox())!;
  const from = { x: (sound.left + sound.right) / 2, y: row.y + row.height / 2 - 6 };
  await hand.drag(from, { x: from.x - 400, y: from.y }, async () => {
    await frame(hand);
    expect(await hand.page.locator("[data-sound-row] .ring-destructive").count()).toBe(1);
  });
  await hand.page.getByRole("alert").filter({ hasText: "Put this clip before or after it" }).waitFor({ timeout: limit(5000) });
  await hand.saved();
  expect(times((await hand.rows()).sounds)).toEqual(times(was.sounds));
}, limit(60_000));

it("a clip let go over Claude's drawer is mentioned there and moves nothing", async () => {
  const hand = await open("mention");
  await hand.page.getByRole("button", { name: "Talk to Claude" }).click();
  const drawer = hand.page.locator('aside[aria-label="Claude"]');
  const box = drawer.getByRole("textbox").last();
  await box.waitFor();
  await hand.saved();
  const was = await hand.rows();
  const over = (await box.boundingBox())!;
  await hand.drag(await at(hand, "brief"), { x: over.x + over.width / 2, y: over.y + over.height / 2 }, async () => {
    await frame(hand);
    await settled(hand);
    expect(await line(hand)).toBeCloseTo(was.clips[0]!.left, -1);
    // The others are back in their places; the held one is under the hand.
    expect(times((await hand.rows()).clips.filter((c) => c.key !== "brief"))).toEqual(times(was.clips.slice(1)));
    await shoot(hand, "mention");
  });
  await hand.saved();
  expect(times((await hand.rows()).clips)).toEqual(times(was.clips));
  expect(hand.sent).toEqual([]);
  expect(await drawer.textContent()).toContain("brief");
}, limit(60_000));

it(`a clip carried over 30 clips keeps ${SMOOTH * 100}% of the page's idle frames`, async () => {
  await seedEdit(studio, "move-smooth", 30);
  const hand = await Hand.on(browser, studio, "move-smooth");
  const { clips } = await hand.rows();
  const [from, to] = [await at(hand, clips[1]!.key), await at(hand, clips[24]!.key)];
  const smooth = await hand.smoothness(() => hand.drag(from, to, undefined, 90));
  say(`hand-move: a clip carried over 30 runs at ${Math.round(smooth.moving)} frames a second, ${Math.round(smooth.share * 100)}% of idle's ${Math.round(smooth.idle)} (${machineLoad()})`);
  expect(smooth.share).toBeGreaterThanOrEqual(SMOOTH);
}, limit(120_000));
