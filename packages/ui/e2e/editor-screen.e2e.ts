// The editor is one calm screen: nothing to press lies over the picture, the rows reach the bottom of the timeline, there is one
// clock and one yellow button, on a large and on a small laptop screen, whatever is picked.
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { call } from "./studio";
import { Hand, limit, seedEdit } from "./hand";
import { launch } from "./screen";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** What the page holds, read in it: names of controls over the picture, the empty height under the last row, clocks, yellow buttons, and controls cut off. */
const look = (page: Page) =>
  page.evaluate(() => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const seen = (el: Element) => {
      const r = rect(el);
      return r.width > 0 && r.height > 0 && (el as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    const name = (el: Element) => el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40) ?? el.tagName;
    // The player keeps its own controls in its shadow, so those are looked through as well.
    const everything = (root: Document | ShadowRoot): Element[] => [...root.querySelectorAll("*")].flatMap((el) => [el, ...(el.shadowRoot ? everything(el.shadowRoot) : [])]);
    const all = everything(document);
    const controls = all.filter((el) => el.matches("button, a[href], input, select, textarea, [role=button], [role=slider], [role=toolbar]") && seen(el));
    const player = rect(document.querySelector("hyperframes-player")!);
    // The part of it that shows: a list scrolled sideways cuts its last ones off, and they lie over nothing.
    const showing = (el: Element) => {
      const { left, right, top, bottom } = rect(el);
      const r = { left, right, top, bottom };
      for (let up = el.parentElement; up; up = up.parentElement) {
        if (getComputedStyle(up).overflow === "visible") continue;
        const o = rect(up);
        Object.assign(r, { left: Math.max(r.left, o.left), right: Math.min(r.right, o.right), top: Math.max(r.top, o.top), bottom: Math.min(r.bottom, o.bottom) });
      }
      return r;
    };
    const over = controls.filter((el) => {
      const r = showing(el);
      if (r.right <= r.left || r.bottom <= r.top) return false;
      return r.left < player.right - 1 && r.right > player.left + 1 && r.top < player.bottom - 1 && r.bottom > player.top + 1;
    });
    const timeline = document.querySelector("[data-timeline-scroller]")!;
    const box = rect(timeline);
    const rows = [...timeline.querySelectorAll("button")].filter(seen).map((el) => rect(el).bottom);
    const probe = document.body.appendChild(Object.assign(document.createElement("i"), { className: "bg-primary" }));
    const yellow = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      player: { width: player.width, height: player.height },
      over: over.map(name),
      strip: box.top + timeline.clientHeight - Math.max(...rows),
      scrolls: timeline.scrollHeight > timeline.clientHeight + 1,
      clocks: all.filter((el) => !el.children.length && seen(el) && /^\d\d+:\d\d:\d\d$/.test(el.textContent!.trim())).length,
      yellow: controls.filter((el) => el.matches("button") && getComputedStyle(el).backgroundColor === yellow && !timeline.contains(el)).map(name),
      cut: controls.filter((el) => !timeline.contains(el) && (rect(el).right > innerWidth + 1 || rect(el).left < -1)).map(name),
    };
  });

for (const [width, height] of [[1440, 900], [1280, 720]] as const) {
  describe(`${width}x${height}`, () => {
    it("has nothing over the picture and no empty strip, whatever is picked", async () => {
      const edit = `screen-${width}`;
      await seedEdit(studio, edit, 3);
      await call(studio.url, "PUT", `compositions/${edit}/cues`, { slot: "red", cue: { id: "say", kind: "caption", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, mark: null, start: 1, duration: 1.5, text: "HELLO THERE", textAt: "middle" } });
      const hand = await Hand.on(browser, studio, edit, { beforeOpen: (page) => page.setViewportSize({ width, height }) });
      const { page } = hand;
      page.setDefaultTimeout(limit(10_000));
      const picks: [string, () => Promise<unknown>][] = [
        ["nothing", async () => {}],
        ["a clip", () => page.locator("button[data-clip]").nth(1).click()],
        ["a text", () => page.locator("[data-cue]").first().click()],
        ["a sound", () => page.locator("[data-clip-button]").first().click()],
      ];
      for (const [picked, pick] of picks) {
        await pick();
        // With the pointer on the picture too: a control that shows only then is over it all the same.
        const box = (await page.locator("hyperframes-player").boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height - 12);
        await expect.poll(async () => (await look(page)).strip, { message: `the strip with ${picked} picked`, timeout: limit(5_000) }).toBeLessThanOrEqual(24);
        const shown = await look(page);
        if (process.env.HOMESTUDIO_E2E_SHOTS) await page.waitForTimeout(400); // What is picked glides in.
        if (process.env.HOMESTUDIO_E2E_SHOTS) await page.screenshot({ path: `${process.env.HOMESTUDIO_E2E_SHOTS}/editor-${picked.replace(" ", "-")}-${width}.png` });
        expect(shown.player.width, "a picture is drawn").toBeGreaterThan(200);
        expect(shown, `${picked} picked`).toMatchObject({ over: [], scrolls: false, clocks: 1, yellow: ["Export"], cut: [] });
      }
    });
  });
}
