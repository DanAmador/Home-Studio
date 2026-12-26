// The keys an editor expects (editor-by-hand 833), each pressed for real, and what it did: on the screen, and as the engine keeps it.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { FPS } from "../src/components/studio/composition-helpers";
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
const AS_SEEDED = ["red 0-4", "green 4-9", "blue 9-15"];
const MUSIC = "music 5-8";
const COMMAND = process.platform === "darwin" ? "Meta" : "Control";

/** Red 0 to 4 s, green to 9, blue to 15; with `more`, music from 5 to 8 s and a text on blue too. */
async function open(name: string, more = false): Promise<Hand> {
  const edit = `keys-${name}`;
  await seedEdit(studio, edit, 3);
  if (more) {
    const file = path.join(studio.root, "music.m4a");
    run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=3", "-c:a", "aac", file], studio.root, "Making music");
    await call(studio.url, "POST", `compositions/${edit}/audio/files?${new URLSearchParams({ name: "music.m4a", track: "2", start: "5" })}`, new Blob([new Uint8Array(readFileSync(file))]), "audio/mp4");
    const cue = { id: "hello", kind: "caption", start: 1, duration: 2, text: "Hello there", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom", mark: null };
    await call(studio.url, "PUT", `compositions/${edit}/cues`, { slot: "blue", cue });
  }
  return Hand.on(browser, studio, edit);
}

/** The screen and the engine both say these clips and these sounds. */
async function expectRows(hand: Hand, clips: string[], sounds = clips): Promise<void> {
  await hand.saved();
  const [shown, kept] = [await hand.rows(), await hand.kept()];
  expect({ clips: said(shown.clips), sounds: said(shown.sounds) }).toEqual({ clips, sounds });
  expect({ clips: said(kept.clips), sounds: said(kept.sounds) }).toEqual({ clips, sounds });
}
const texts = async (hand: Hand) => (await call<CompositionDetail>(studio.url, "GET", `compositions/${hand.name}`)).shotsInOrder.flatMap((s) => s.elements.map((e) => e.id));
const pickedOf = async (hand: Hand) => {
  const { clips, sounds } = await hand.rows();
  return [...clips, ...sounds].filter((b) => b.picked).map((b) => b.key);
};
/** The playhead's frame, as the tool row shows it. */
const frame = async (hand: Hand) => {
  const [m, s, f] = (await hand.page.evaluate(() => (window as unknown as { __hand: { playhead(): string } }).__hand.playhead())).split(":").map(Number);
  return (m! * 60 + s!) * FPS + f!;
};
const expectFrame = (hand: Hand, seconds: number) => expect.poll(() => frame(hand), { timeout: limit(10_000) }).toBe(Math.round(seconds * FPS));
const sound = (hand: Hand, name: string) => hand.page.locator(`[data-clip-button][aria-label="${name}.m4a"]`);
const text = (hand: Hand) => hand.page.locator('[data-cue="blue:hello"]');
/** The player that shows: whether it plays, and how fast. */
const player = (hand: Hand) =>
  hand.page.evaluate(() => {
    const p = [...document.querySelectorAll<HTMLElement & { paused?: boolean; playbackRate?: number }>("hyperframes-player")].at(-1)!;
    return p.paused === false ? (p.playbackRate ?? 1) : 0;
  });

/** Kept for the ticket when HOMESTUDIO_E2E_SHOTS names a folder. */
async function shoot(hand: Hand, name: string): Promise<void> {
  const dir = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await hand.page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || (a.effect?.getTiming().iterations ?? 1) === Infinity));
  await hand.page.screenshot({ path: path.join(dir, `${name}.png`) });
}

it("Delete and Backspace delete the clip picked, with its sound", async () => {
  const hand = await open("delete");
  for (const key of ["Delete", "Backspace"]) {
    await hand.pick(1);
    await hand.press(key);
    await expectRows(hand, ["red 0-4", "blue 4-10"]);
    expect(await pickedOf(hand)).toEqual([]);
    await hand.undo();
    await expectRows(hand, AS_SEEDED);
  }
  expect(hand.sent).toEqual(["POST delete", "POST undo", "POST delete", "POST undo"]);
});

it("a clip, a music clip and a text picked together go with one Delete and come back with one Undo", async () => {
  const hand = await open("together", true);
  const all = ["red 0-4", "green 4-9", MUSIC, "blue 9-15"];
  await expectRows(hand, AS_SEEDED, all);
  await hand.pick(0);
  await sound(hand, "music").click({ modifiers: ["Shift"] });
  await text(hand).click({ modifiers: ["Shift"] });
  await hand.saved();
  expect((await pickedOf(hand)).sort()).toEqual(["music.m4a", "red"]);
  expect(await text(hand).getAttribute("aria-pressed")).toBe("true");
  await shoot(hand, "picked-together");
  await hand.press("Delete");
  await expectRows(hand, ["green 0-5", "blue 5-11"]);
  expect(await texts(hand)).toEqual([]);
  expect(await text(hand).count()).toBe(0);
  await hand.undo();
  await expectRows(hand, AS_SEEDED, all);
  expect(await texts(hand)).toEqual(["hello"]);
  await text(hand).waitFor();
  expect(hand.sent).toEqual(["POST delete", "POST undo"]);
});

it("typing jkl and Backspace in a field leaves the timeline as it is", async () => {
  const hand = await open("typing", true);
  await text(hand).click();
  await hand.saved();
  const field = hand.page.locator("textarea").filter({ visible: true }).first();
  await field.click();
  const before = await field.inputValue();
  const at = await frame(hand);
  await hand.page.keyboard.press("End");
  await hand.page.keyboard.type("jkl");
  expect(await field.inputValue()).toBe(`${before}jkl`);
  for (const key of ["Backspace", "Backspace", "Backspace", "Home", "ArrowUp"]) await hand.press(key);
  expect(await field.inputValue()).toBe(before);
  expect(await player(hand)).toBe(0);
  expect(await frame(hand)).toBe(at);
  await expectRows(hand, AS_SEEDED, ["red 0-4", "green 4-9", MUSIC, "blue 9-15"]);
  expect(await texts(hand)).toEqual(["hello"]);
});

it("J, K and L play back, stop and play on, faster on a second press", async () => {
  const hand = await open("shuttle");
  await hand.goTo(6);
  const from = await frame(hand);
  await hand.press("l");
  await expect.poll(() => player(hand)).toBe(1);
  await expect.poll(() => frame(hand), { timeout: limit(10_000) }).toBeGreaterThan(from);
  await hand.press("l");
  await expect.poll(() => player(hand)).toBe(2);
  await hand.press("k");
  await expect.poll(() => player(hand)).toBe(0);
  await hand.saved();
  const stopped = await frame(hand);

  await hand.press("j");
  await expect.poll(() => frame(hand), { timeout: limit(10_000) }).toBeLessThan(stopped - 5);
  await hand.press("k");
  await hand.saved();
  const back = await frame(hand);
  expect(back).toBeLessThan(stopped);
  await hand.saved();
  expect(await frame(hand)).toBe(back);

  // Pressed twice it goes twice as fast: frames gone over the same time, by the page's own clock.
  const pace = (presses: number) =>
    hand.page.evaluate(async (n) => {
      const w = window as unknown as { __hand: { playhead(): string } };
      const at = () => w.__hand.playhead().split(":").map(Number).reduce((sum, x, i) => sum + x * [3600, 60, 1][i]!, 0);
      const key = (k: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: `Key${k.toUpperCase()}` }));
      for (let i = 0; i < n; i++) key("j");
      const [a, t] = [at(), performance.now()];
      await new Promise((r) => setTimeout(r, 700));
      const gone = (at() - a) / ((performance.now() - t) / 1000);
      key("k");
      return -gone;
    }, presses);
  await hand.goTo(14);
  const once = await pace(1);
  await hand.goTo(14);
  const twice = await pace(2);
  expect(twice / once).toBeGreaterThan(1.5);
  expect(twice / once).toBeLessThan(2.6);
  expect(hand.sent).toEqual([]);
});

it("Home and End, ↑ and ↓ go to the ends and between cuts", async () => {
  const hand = await open("moves");
  await hand.goTo(6);
  for (const [key, seconds] of [["ArrowUp", 4], ["ArrowUp", 0], ["ArrowUp", 0], ["ArrowDown", 4], ["ArrowDown", 9], ["End", 15], ["ArrowUp", 9], ["Home", 0]] as const) {
    await hand.press(key);
    await expectFrame(hand, seconds);
  }
  expect(hand.sent).toEqual([]);
});

it("Q and W trim the clip under the playhead to it, whatever is picked", async () => {
  const hand = await open("trims");
  await hand.pick(0);
  await hand.goTo(6);
  await hand.press("w");
  await expectRows(hand, ["red 0-4", "green 4-6", "blue 6-12"]);
  await hand.undo();
  await expectRows(hand, AS_SEEDED);
  await hand.goTo(6);
  await hand.press("q");
  await expectRows(hand, ["red 0-4", "green 4-7", "blue 7-13"]);
  await expectFrame(hand, 4);
});

it("S splits the sound picked under the playhead, which a click on the ruler keeps picked, else the clip there", async () => {
  const hand = await open("splits", true);
  await sound(hand, "music").click();
  await hand.goTo(6);
  await hand.press("s");
  await expectRows(hand, AS_SEEDED, ["red 0-4", "green 4-9", "music 5-6", "music 6-8", "blue 9-15"]);
  await hand.undo();
  await expectRows(hand, AS_SEEDED, ["red 0-4", "green 4-9", MUSIC, "blue 9-15"]);
  await hand.press("Escape");
  await hand.press("s");
  await expectRows(hand, ["red 0-4", "green 4-6", "green-3 6-9", "blue 9-15"], ["red 0-4", "green 4-6", MUSIC, "green 6-9", "blue 9-15"]);
});

it("clicking the ruler before the player is ready and pressing S splits at the clicked time, 10 of 10 fresh edits", async () => {
  for (let i = 0; i < 10; i++) {
    const name = `keys-early-split-${i}`;
    await seedEdit(studio, name, 3);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const hand = await Hand.on(browser, studio, name, {
      ready: false,
      beforeOpen: async (page) => {
        await page.route(
          `**/api/compositions/${name}/files/index.html*`,
          async (route) => {
            await held;
            await route.continue();
          },
          { times: 1 },
        );
      },
    });
    const isReady = await hand.page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement & { ready?: boolean }>("hyperframes-player")].some((p) => p.ready === true),
    );
    expect(isReady).toBe(false);

    // Bare click on the ruler at 6 s (inside green, 4-9 s) before the player is ready.
    const { clips } = await hand.rows();
    const [first, green, last] = [clips[0]!, clips[1]!, clips.at(-1)!];
    const scale = (last.right + 2 - first.left) / (last.to - first.from);
    const ruler = (await hand.page.locator("[data-ruler]").boundingBox())!;
    await hand.page.mouse.click(first.left + (6 - first.from) * scale, ruler.y + ruler.height / 2);

    // Release the preview document so `ready` arrives after the click, then press S right in the post-ready window.
    const readyArrived = hand.page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const p = document.querySelector<HTMLElement & { ready?: boolean }>("hyperframes-player");
          if (!p || p.ready) resolve();
          else p.addEventListener("ready", () => resolve(), { once: true });
        }),
    );
    release();
    await readyArrived;
    await hand.page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    await hand.press("s");
    await hand.saved();

    // Green's two halves meet at 6 s, in its block as it was before the split.
    const half = (await hand.rows()).clips[2]!;
    expect(Math.abs(half.left - (green.left + (green.right + 2 - green.left) * (2 / 5)))).toBeLessThan(4);
    expect(hand.sent).toEqual(["POST scenes/green/split"]);
  }
}, limit(180_000));

it("⌘A picks all the clips and Escape lets go", async () => {
  const hand = await open("all");
  await hand.press(`${COMMAND}+a`);
  await expect.poll(() => pickedOf(hand)).toEqual(["red", "green", "blue"]);
  // The page's own text isn't what's picked.
  expect(await hand.page.evaluate(() => String(getSelection()))).toBe("");
  await hand.press("Escape");
  await expect.poll(() => pickedOf(hand)).toEqual([]);
  // The browser's Ctrl does the same.
  await hand.press("Control+a");
  await expect.poll(() => pickedOf(hand)).toEqual(["red", "green", "blue"]);
  expect(hand.sent).toEqual([]);
});

it("a right-click on a clip shows the same actions with their keys, and Unlink sound", async () => {
  const hand = await open("menu", true);
  await hand.goTo(6);
  await hand.page.locator('button[data-clip="green"]').click({ button: "right" });
  const item = (name: string) => hand.page.getByRole("menuitem", { name });
  await item("Unlink sound").waitFor();
  const shown = await hand.page.getByRole("menuitem").allInnerTexts();
  const line = (name: string) => shown.find((t) => t.startsWith(name))?.replace(/\s+/g, " ");
  const [command, del] = await hand.page.evaluate(() => (navigator.platform.startsWith("Mac") ? ["⌘", "⌫"] : ["Ctrl", "Delete"]));
  expect([line("Split at the playhead"), line("Trim start"), line("Trim end"), line("Delete")].map((l) => l?.replace(/ /g, ""))).toEqual([
    `SplitattheplayheadS/${command}B`,
    "TrimstarttotheplayheadQ",
    "TrimendtotheplayheadW",
    `Deletethescene${del}`,
  ]);
  await shoot(hand, "clip-menu");
  await item("Unlink sound").click();
  await hand.saved();
  expect(hand.sent).toHaveLength(1);
  // Its sound stays when the clip goes.
  await hand.pick(1);
  await hand.press("Delete");
  await hand.saved();
  expect(said((await hand.kept()).clips)).toEqual(["red 0-4", "blue 4-10"]);
  expect((await hand.kept()).sounds.map((s) => s.key)).toContain("green.m4a");

  await sound(hand, "red").click({ button: "right" });
  await item("Unlink sound").waitFor();
  await hand.press("Escape");
});

it("? lists every key", async () => {
  const hand = await open("sheet");
  await hand.page.keyboard.press("?");
  const sheet = hand.page.getByRole("dialog");
  await sheet.locator('[data-key="play-back"]').waitFor();
  expect(await sheet.locator("[data-key]").count()).toBeGreaterThan(40);
  await shoot(hand, "key-sheet");
});
