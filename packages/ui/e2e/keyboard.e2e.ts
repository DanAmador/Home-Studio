// The studio's pointer handles from the keyboard, in a real browser on the real engine (763): a voice clip, the
// timeline's height and a cue's edge.
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { compositionHref } from "../src/lib/route";
import { SEED } from "./studio";
import { launch, newScreen, openScreen } from "./screen";

const { url } = inject("studio");
let browser: Browser;

beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

it("Tab reaches the timeline's handles, and Enter and the arrows work them", async () => {
  const screen = await newScreen(browser);
  const { page } = screen;
  await openScreen(screen, url, compositionHref(SEED.composition, SEED.project), SEED.words[1], "keyboard-studio");
  const reached = new Set<string>();
  for (let i = 0; i < 300 && reached.size < 3; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      return el.hasAttribute("data-clip-button") ? "clip" : el.hasAttribute("data-cue-edge") ? "edge" : el.getAttribute("role") === "separator" && el.getAttribute("aria-orientation") === "horizontal" ? "timeline" : "";
    });
    if (!at || reached.has(at)) continue;
    reached.add(at);
    const focused = page.locator(":focus");
    if (at === "clip") {
      await page.keyboard.press("Enter");
      await expect.poll(() => focused.getAttribute("aria-pressed")).toBe("true");
      continue;
    }
    const value = async () => Number(await focused.getAttribute("aria-valuenow"));
    const before = await value();
    await page.keyboard.press(at === "timeline" ? "ArrowUp" : "ArrowRight");
    await expect.poll(value).toBeGreaterThan(before);
  }
  console.log("reached by Tab:", [...reached].join(", "));
  expect([...reached]).toEqual(expect.arrayContaining(["clip", "timeline"]));
});
