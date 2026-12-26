// What the timeline and the picture show while you work (editor-by-hand 841): the view follows what plays, a zoom stays where you
// are looking, F makes the picture full screen, and the player's speed button stays inside a tall picture.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { GUTTER } from "../src/components/studio/tracks";
import { Hand, limit, seedEdit } from "./hand";
import { launch } from "./screen";
import { call } from "./studio";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

const shots = process.env.HOMESTUDIO_E2E_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

/** Three clips, 15 s. */
async function open(name: string): Promise<Hand> {
  await seedEdit(studio, `view-${name}`, 3);
  return Hand.on(browser, studio, `view-${name}`);
}

/** The playhead's place in the timeline's scroller, from its left edge, and how the scroller stands. */
const view = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-timeline-scroller]")!;
    const line = scroller.querySelector("[data-playhead]")!.getBoundingClientRect();
    return { x: line.left - scroller.getBoundingClientRect().left, width: scroller.clientWidth, scroll: scroller.scrollLeft };
  });
/** Whether the playhead is on the plot's visible part. */
const inView = (v: Awaited<ReturnType<typeof view>>) => v.x >= GUTTER - 1 && v.x <= v.width;
const player = (page: Page) =>
  page.evaluate(() => {
    const p = [...document.querySelectorAll<HTMLElement & { paused: boolean; currentTime: number }>("hyperframes-player")].at(-1)!;
    return { paused: p.paused, at: p.currentTime };
  });
const expectPlaying = (page: Page, playing: boolean) => expect.poll(async () => !(await player(page)).paused, { timeout: limit(10_000) }).toBe(playing);
const frames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
async function zoomTo(page: Page, zoom: number): Promise<void> {
  await page.getByLabel("Zoom", { exact: true }).fill(String(zoom));
  await frames(page);
}
/** A trackpad swipe sideways over the timeline. */
async function swipe(page: Page, by: number): Promise<void> {
  const box = (await page.locator("[data-timeline-scroller]").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.wheel(by, 0);
  await page.waitForTimeout(200);
}

it("keeps the playhead in view while it plays zoomed in, until the person scrolls, and again from the next play", async () => {
  const hand = await open("follow");
  const { page } = hand;
  await zoomTo(page, 8);
  await hand.goTo(0.5);
  const before = await view(page);
  await hand.press("Space");
  await expectPlaying(page, true);
  const seen: Awaited<ReturnType<typeof view>>[] = [];
  const began = Date.now();
  while (Date.now() - began < 6000) {
    seen.push(await view(page));
    await page.waitForTimeout(100);
  }
  await shot(page, "follow");
  expect(seen.filter((v) => !inView(v))).toEqual([]);
  // It played far past what the first view held, so the view turned.
  expect((await player(page)).at).toBeGreaterThan(5.5);
  expect(seen.at(-1)!.scroll).toBeGreaterThan(before.scroll + before.width / 2);

  // A swipe back to the start: the view stays there while it goes on playing.
  await swipe(page, -100_000);
  expect((await view(page)).scroll).toBe(0);
  await page.waitForTimeout(800);
  expect((await view(page)).scroll).toBe(0);
  expect((await player(page)).paused).toBe(false);

  await hand.press("Space");
  await expectPlaying(page, false);
  expect((await view(page)).scroll).toBe(0);
  await hand.press("Space");
  await expectPlaying(page, true);
  await expect.poll(async () => inView(await view(page)), { timeout: limit(5_000) }).toBe(true);
  await hand.press("Space");

  // Back too, on J.
  await hand.press("j");
  await hand.press("j");
  await hand.press("j");
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(100);
    expect(inView(await view(page))).toBe(true);
  }
  await hand.press("k");
});

it("zooms around the playhead with the slider, the buttons and the keys, and shows the whole edit on Shift+Z", async () => {
  const hand = await open("zoom");
  const { page } = hand;
  await hand.goTo(6);
  // From the whole edit in: the playhead is on screen, so it stays put.
  const stays = async (zoom: () => Promise<unknown>) => {
    const was = await view(page);
    await zoom();
    await frames(page);
    const now = await view(page);
    expect(now.scroll).not.toBe(was.scroll);
    expect(Math.abs(now.x - was.x)).toBeLessThanOrEqual(4);
  };
  await stays(() => zoomTo(page, 4));
  await stays(() => zoomTo(page, 12));
  await stays(() => zoomTo(page, 7));
  await stays(() => page.getByRole("button", { name: "Zoom in" }).click());
  await stays(() => page.getByRole("button", { name: "Zoom out" }).click());
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await stays(() => hand.press("="));
  await stays(() => hand.press("-"));
  await shot(page, "zoomed");

  // Off screen, what's in the middle stays in the middle.
  await swipe(page, 100_000);
  await zoomTo(page, 6);
  await swipe(page, 100_000);
  expect(inView(await view(page))).toBe(false);
  /** The middle of the plot, as a part of the whole plot (its 12 px ends aside). */
  const middle = () =>
    page.evaluate((gutter) => {
      const el = document.querySelector<HTMLElement>("[data-timeline-scroller]")!;
      return (el.scrollLeft + (el.clientWidth - gutter) / 2 - 12) / (el.scrollWidth - gutter - 24);
    }, GUTTER);
  const was = await middle();
  await zoomTo(page, 9);
  expect(await middle()).toBeCloseTo(was, 2);

  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await hand.press("Shift+Z");
  await frames(page);
  expect(await page.getByLabel("Zoom", { exact: true }).inputValue()).toBe("1");
  expect((await view(page)).scroll).toBe(0);
});

it("makes the picture full screen on F, plays and pauses there, and leaves on Escape", async () => {
  const hand = await open("full");
  const { page } = hand;
  await hand.goTo(6);
  const full = () => page.evaluate(() => !!document.fullscreenElement?.querySelector("hyperframes-player"));
  await hand.press("f");
  await expect.poll(full, { timeout: limit(5_000) }).toBe(true);
  await hand.press("Space");
  await expectPlaying(page, true);
  await shot(page, "full-screen");
  await hand.press("Space");
  await expectPlaying(page, false);
  await hand.press("l");
  await expectPlaying(page, true);
  await hand.press("k");
  await expectPlaying(page, false);
  const at = (await player(page)).at;
  await hand.press("j");
  await expect.poll(async () => (await player(page)).at, { timeout: limit(5_000) }).toBeLessThan(at);
  await hand.press("k");
  await hand.press("Escape");
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { timeout: limit(5_000) }).toBe(false);
  // F leaves it too.
  await hand.press("f");
  await expect.poll(full, { timeout: limit(5_000) }).toBe(true);
  await hand.press("f");
  await expect.poll(full, { timeout: limit(5_000) }).toBe(false);
});

it("keeps the play row whole under a tall picture", async () => {
  await seedEdit(studio, "view-wide", 3);
  await call(studio.url, "POST", "compositions/view-wide/copy", { to: "view-tall", width: 180, height: 320 });
  const hand = await Hand.on(browser, studio, "view-tall");
  const { page } = hand;
  for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 650 }]) {
    await page.setViewportSize(size);
    // The picture is fitted to its stage again a moment after the window changes.
    await expect
      .poll(() => page.evaluate(() => document.querySelector("hyperframes-player")!.getBoundingClientRect().bottom <= document.querySelector("[data-monitor]")!.getBoundingClientRect().bottom), { timeout: limit(10_000) })
      .toBe(true);
    const row = (await page.getByRole("group", { name: "Play the video" }).boundingBox())!;
    const box = (await page.locator("hyperframes-player").boundingBox())!;
    await shot(page, `tall-${size.height}`);
    expect(box.width).toBeLessThan(box.height);
    // Every control of the row is under the picture, inside the row and pressable.
    expect(row.y).toBeGreaterThanOrEqual(box.y + box.height);
    for (const name of ["Play", "Sound", /^Playback speed/, "Full screen"]) {
      const button = page.getByRole("button", { name, exact: true });
      const at = (await button.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(row.x);
      expect(at.x + at.width).toBeLessThanOrEqual(row.x + row.width);
      await button.click({ trial: true });
    }
  }
});
