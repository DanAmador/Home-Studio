// Copy, cut, paste, duplicate and the box that picks (editor-by-hand 834), each done for real, and what it did: on the screen, and as the engine keeps it.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { compositionHref } from "../src/lib/route";
import { type Block, Hand, limit, seedEdit } from "./hand";
import { launch } from "./screen";
import { call, ffmpeg, run } from "./studio";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

const said = (blocks: Pick<Block, "key" | "from" | "to">[]) => blocks.map((b) => `${b.key.replace(".m4a", "")} ${Number(b.from.toFixed(1))}-${Number(b.to.toFixed(1))}`);
/** "green-3 0-5" as "green 0-5": a copy is numbered past every clip and sound there is. */
const unnumbered = (rows: string[]) => rows.map((row) => row.replace(/^(\w+)-\d+/, "$1"));
const AS_SEEDED = ["red 0-4", "green 4-9", "blue 9-15"];
const COMMAND = process.platform === "darwin" ? "Meta" : "Control";

/** Red 0 to 4 s, green to 9, blue to 15, red again to 19 when there are four. */
async function open(name: string, clips = 3): Promise<Hand> {
  await seedEdit(studio, `copy-${name}`, clips);
  return Hand.on(browser, studio, `copy-${name}`);
}
/** The screen and the engine both say these clips and these sounds; sounds by the file they play. */
async function expectRows(hand: Hand, clips: string[], sounds?: string[]): Promise<void> {
  await hand.saved();
  const [shown, kept] = [await hand.rows(), await hand.kept()];
  expect(said(shown.clips)).toEqual(clips);
  expect(said(kept.clips)).toEqual(clips);
  expect(said(shown.sounds)).toEqual(said(kept.sounds));
  if (sounds) expect(said(kept.sounds)).toEqual(sounds);
}
const detailOf = (name: string) => call<CompositionDetail>(studio.url, "GET", `compositions/${name}`);
/** Each clip with the sound linked to it: where both play. */
const linked = async (name: string) => {
  const d = await detailOf(name);
  return d.shotsInOrder.map((s) => {
    const own = d.audio.clips.filter((c) => c.clip === s.slot);
    return [s.slot, Number(s.start.toFixed(2)), own.map((c) => Number(c.start.toFixed(2)))];
  });
};
const pickedOf = async (hand: Hand) => (await hand.rows()).clips.filter((b) => b.picked).map((b) => b.key);
const key = (hand: Hand, letter: string) => hand.press(`${COMMAND}+${letter}`);
const box = (hand: Hand) => hand.page.locator("[data-pick-box]");

/** An empty spot of the timeline at `seconds`, under its rows. */
async function empty(hand: Hand, seconds: number): Promise<{ x: number; y: number }> {
  const { clips } = await hand.rows();
  const [first, last] = [clips[0]!, clips.at(-1)!];
  const x = first.left + (seconds - first.from) * ((last.right + 2 - first.left) / (last.to - first.from));
  const r = (await hand.page.locator("[data-timeline-scroller]").boundingBox())!;
  return { x, y: r.y + r.height - 14 };
}
/** Draws a box from the empty timeline under `from` seconds up over the clips to `to` seconds. */
async function drawBox(hand: Hand, from: number, to: number, held?: () => Promise<unknown>): Promise<void> {
  const [start, end] = [await empty(hand, from), await empty(hand, to)];
  const row = (await hand.page.locator("button[data-clip]").first().boundingBox())!;
  await hand.drag(start, { x: end.x, y: row.y + row.height / 2 }, held);
}

/** Kept for the ticket when HOMESTUDIO_E2E_SHOTS names a folder. */
async function shoot(hand: Hand, name: string): Promise<void> {
  const dir = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await hand.page.screenshot({ path: path.join(dir, `${name}.png`) });
}

it("two clips copied are pasted at the playhead with their sound, and one Undo takes them away", async () => {
  const hand = await open("two");
  await hand.pick(0);
  await hand.page.keyboard.down("Shift");
  await hand.pick(1);
  await hand.page.keyboard.up("Shift");
  await key(hand, "c");
  // Past the middle of blue: after it.
  await hand.goTo(13);
  await key(hand, "v");
  await hand.saved();
  const kept = await linked(hand.name);
  expect(kept.map(([, start, sounds]) => [start, sounds])).toEqual([[0, [0]], [4, [4]], [9, [9]], [15, [15]], [19, [19]]]);
  const pasted = kept.slice(3).map(([slot]) => slot);
  expect((await pickedOf(hand)).sort()).toEqual([...pasted].sort());
  await expectRows(hand, [...AS_SEEDED, `${pasted[0]} 15-19`, `${pasted[1]} 19-24`], ["red 0-4", "green 4-9", "blue 9-15", "red 15-19", "green 19-24"]);
  await shoot(hand, "pasted-with-sound");
  await hand.undo();
  await expectRows(hand, AS_SEEDED, AS_SEEDED);

  // Before the middle of green: before it.
  await hand.goTo(5);
  await key(hand, "v");
  await hand.saved();
  expect((await linked(hand.name)).map(([slot, start]) => [String(slot).split("-")[0], start])).toEqual([["red", 0], ["red", 4], ["green", 8], ["green", 13], ["blue", 18]]);
});

it("a box drawn over three clips picks them, Delete takes them out, and one Undo brings them back", async () => {
  const hand = await open("box", 4);
  const { clips } = await hand.rows();
  const all = said(clips);
  await drawBox(hand, 0.5, 11, async () => {
    expect(await box(hand).count()).toBe(1);
    await shoot(hand, "box");
  });
  expect(await box(hand).count()).toBe(0);
  expect(await pickedOf(hand)).toEqual(clips.slice(0, 3).map((c) => c.key));
  await hand.press("Delete");
  await expectRows(hand, [`${clips[3]!.key} 0-4`], ["red 0-4"]);
  await hand.undo();
  await expectRows(hand, all, ["red 0-4", "green 4-9", "blue 9-15", "red 15-19"]);
  expect(hand.sent).toEqual(["POST delete", "POST undo"]);
});

it("Shift adds what a box touches, Escape drops it, and a click on empty timeline moves the playhead", async () => {
  await seedEdit(studio, "copy-box-more", 3);
  const cue = { id: "hello", kind: "caption", start: 1, duration: 2, text: "Hello there", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null };
  await call(studio.url, "PUT", "compositions/copy-box-more/cues", { slot: "red", cue });
  const hand = await Hand.on(browser, studio, "copy-box-more");
  await hand.pick(0);
  await hand.page.keyboard.down("Shift");
  await drawBox(hand, 10, 12);
  await hand.page.keyboard.up("Shift");
  expect(await pickedOf(hand)).toEqual(["red", "blue"]);
  await drawBox(hand, 5, 7, async () => {
    await hand.page.keyboard.press("Escape");
    expect(await box(hand).count()).toBe(0);
  });
  expect(await pickedOf(hand)).toEqual(["red", "blue"]);
  // Beside the text, on its row.
  const at = await empty(hand, 7);
  const text = (await hand.page.locator('[data-cue="red:hello"]').boundingBox())!;
  await hand.page.mouse.click(at.x, text.y + text.height / 2);
  await expect.poll(() => hand.page.evaluate(() => (window as unknown as { __hand: { playhead(): string } }).__hand.playhead()), { timeout: limit(10_000) }).toMatch(/^00:(06:2\d|07:0\d)$/);
  expect(await pickedOf(hand)).toEqual([]);
  // What the empty row under the clips offers is pressed, not dragged: a box begun and let go on it opens nothing.
  const audio = hand.page.getByRole("tab", { name: "Audio", exact: true });
  await hand.drag(at, { x: at.x + 60, y: at.y + 2 });
  expect(await audio.getAttribute("aria-selected")).toBe("false");
  await hand.page.mouse.click(at.x, at.y);
  await expect.poll(() => audio.getAttribute("aria-selected"), { timeout: limit(5_000) }).toBe("true");
  expect(hand.sent).toEqual([]);
});

it("what is copied is pasted into a second composition of the project, with its sound", async () => {
  await seedEdit(studio, "copy-second", 3);
  const hand = await open("first");
  for (const name of ["copy-first", "copy-second"]) await call(studio.url, "PUT", `compositions/${name}/project`, { project: "Two cuts" });
  expect((await detailOf("copy-second")).project).toBe((await detailOf("copy-first")).project);
  await hand.pick(1);
  await key(hand, "c");
  await hand.page.evaluate((to) => void (location.hash = to), compositionHref("copy-second"));
  await expect.poll(() => hand.page.locator('button[data-clip="red"][aria-pressed="true"], button[data-clip="green"][aria-pressed="true"]').count(), { timeout: limit(10_000) }).toBe(0);
  await hand.page.waitForFunction(() => [...document.querySelectorAll<HTMLElement & { ready?: boolean }>("hyperframes-player")].every((p) => p.ready) && document.querySelectorAll("button[data-clip]").length === 3, undefined, { timeout: limit(30_000) });
  await hand.goTo(1);
  await key(hand, "v");
  await expect.poll(async () => (await linked("copy-second")).map(([, start, sounds]) => [start, sounds]), { timeout: limit(20_000) }).toEqual([[0, [0]], [5, [5]], [9, [9]], [14, [14]]]);
  await expect.poll(async () => unnumbered(said((await hand.rows()).clips)), { timeout: limit(20_000) }).toEqual(["green 0-5", "red 5-9", "green 9-14", "blue 14-20"]);
  await shoot(hand, "second-composition");
  expect((await detailOf("copy-first")).shotsInOrder.map((s) => s.slot)).toEqual(["red", "green", "blue"]);
});

it("a cut takes a clip out and a paste puts it back, twice, and what was copied outlives its delete", async () => {
  const hand = await open("cut");
  await hand.pick(0);
  await key(hand, "x");
  await expectRows(hand, ["green 0-5", "blue 5-11"], ["green 0-5", "blue 5-11"]);
  await hand.goTo(10);
  // Pressed twice at once: the second waits for the first.
  await key(hand, "v");
  await key(hand, "v");
  await hand.saved();
  expect((await linked(hand.name)).map(([, start, sounds]) => [start, sounds])).toEqual([[0, [0]], [5, [5]], [11, [11]], [15, [15]]]);
  for (const _ of [1, 2, 3]) await hand.undo();
  await expectRows(hand, AS_SEEDED, AS_SEEDED);

  await hand.pick(2);
  await key(hand, "c");
  await hand.press("Delete");
  await expectRows(hand, ["red 0-4", "green 4-9"]);
  await hand.goTo(1);
  await key(hand, "v");
  await hand.saved();
  expect(said((await hand.kept()).sounds)).toEqual(["blue 0-6", "red 6-10", "green 10-15"]);
});

it("music and a text are duplicated at the playhead, and the menu has the same four", async () => {
  await seedEdit(studio, "copy-rest", 3);
  const file = path.join(studio.root, "tune.m4a");
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=3", "-c:a", "aac", file], studio.root, "Making music");
  await call(studio.url, "POST", `compositions/copy-rest/audio/files?${new URLSearchParams({ name: "tune.m4a", track: "2", start: "5" })}`, new Blob([new Uint8Array(readFileSync(file))]), "audio/mp4");
  const cue = { id: "hello", kind: "caption", start: 1, duration: 2, text: "Hello there", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null };
  await call(studio.url, "PUT", "compositions/copy-rest/cues", { slot: "blue", cue });
  const hand = await Hand.on(browser, studio, "copy-rest");
  await hand.page.locator('[data-clip-button][aria-label="tune.m4a"]').click();
  await hand.page.locator('[data-cue="blue:hello"]').click({ modifiers: ["Shift"] });
  await hand.goTo(1);
  await key(hand, "d");
  await hand.saved();
  const d = await detailOf(hand.name);
  expect(d.audio.clips.filter((c) => c.file === "tune.m4a").map((c) => c.start).sort((a, b) => a - b)).toEqual([1, 5]);
  // The text began 5 s after the music: 6 s, on green.
  expect(d.shotsInOrder.map((s) => s.elements.map((e) => Number((s.start + e.start).toFixed(2))))).toEqual([[], [6], [10]]);
  expect(await hand.page.locator('[data-clip-button][aria-label="tune.m4a"][aria-pressed="true"]').count()).toBe(1);

  await hand.page.locator('button[data-clip="green"]').click({ button: "right" });
  const menu = hand.page.getByRole("menu");
  for (const name of [/^Copy ?(⌘|Ctrl)/, /^Cut/, /^Paste at the playhead/, /^Duplicate at the playhead/]) expect(await menu.getByRole("menuitem", { name }).count(), String(name)).toBe(1);
  await shoot(hand, "menu");
  await menu.getByRole("menuitem", { name: /^Duplicate at the playhead/ }).click();
  await hand.saved();
  expect(unnumbered(said((await hand.kept()).clips))).toEqual(["green 0-5", "red 5-9", "green 9-14", "blue 14-20"]);
});
