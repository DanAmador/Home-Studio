// A 40-minute show of 300 clips and 6,000 words is as quick under the hand as a short one: opening it, a click on the ruler, zooming,
// scrolling and dragging a clip, with all of it on screen and zoomed into a part (editor-by-hand 845).
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { Hand, limit, LONG, machineLoad, say, seedLong, SMOOTH } from "./hand";
import { launch } from "./screen";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
  await seedLong(studio, "long");
}, 300_000);
afterAll(async () => {
  await browser?.close();
});

let open: Promise<Hand> | undefined;
/** The show open in the studio, once for every test here: they change nothing of it. */
const whole = () => (open ??= Hand.on(browser, studio, "long"));

const median = (ms: number[]) => {
  const s = [...ms].sort((a, b) => a - b);
  return (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2;
};

/** The hand over the timeline, a frame of the page after each thing it does. */
async function over(hand: Hand) {
  const { page } = hand;
  const box = (await page.locator("[data-timeline-scroller]").first().boundingBox())!;
  const times = async (n: number, act: () => Promise<unknown>) => {
    for (let k = 0; k < n; k++) {
      await act();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
  };
  await page.mouse.move(box.x + 600, box.y + 60);
  const wheel = async (by: number) => {
    await page.keyboard.down("Meta");
    await page.mouse.wheel(0, by);
    await page.keyboard.up("Meta");
  };
  return {
    zoomBy: (steps: number, by: number) => times(steps, () => wheel(by)),
    zoom: async () => {
      await times(12, () => wheel(-20));
      await times(12, () => wheel(20));
    },
    scroll: () => times(40, () => page.mouse.wheel(60, 0)),
    /** Takes a clip along the row, past others, and puts it back with Escape. */
    drag: async () => {
      const clip = (await hand.rows()).clips.find((c) => c.left > box.x + 300)!;
      const at = (await page.locator(`button[data-clip="${clip.key}"]`).boundingBox())!;
      const [x, y] = [at.x + at.width / 2, at.y + 30];
      await page.mouse.move(x, y);
      await page.mouse.down();
      let k = 0;
      await times(30, () => page.mouse.move(x + ++k * 6, y));
      const held = (await hand.rows()).clips.find((c) => c.key === clip.key)!;
      expect(held.left - clip.left, "the clip goes along with the hand").toBeGreaterThan(100);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    },
  };
}

it("opens, and a clip can be picked, within two seconds", async () => {
  const hand = await (open = Hand.on(browser, studio, "long", { ready: false }));
  const { clips } = await hand.rows();
  expect(clips).toHaveLength(LONG.clips);
  await hand.pick(40);
  // From the page's first moment to the frame that shows it picked.
  const took = await hand.page.evaluate(
    (key) =>
      new Promise<number>((done) => {
        const look = () => (document.querySelector(`button[data-clip="${key}"]`)?.getAttribute("aria-pressed") === "true" ? done(performance.now()) : requestAnimationFrame(look));
        look();
      }),
    clips[40]!.key,
  );
  say(`Opened and a clip picked in ${Math.round(took)} ms (${machineLoad()}).`);
  expect(took).toBeLessThan(limit(2000));
}, 120_000);

it("a click on the ruler shows the new playhead within 100 ms, the median of ten, and the picture follows", async () => {
  const hand = await whole();
  const { page } = hand;
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement & { ready?: boolean }>("hyperframes-player")].some((p) => p.ready), undefined, { timeout: limit(30_000) });
  const ruler = (await page.locator("[data-ruler]").first().boundingBox())!;
  const took: number[] = [];
  for (let k = 0; k < 10; k++) {
    // From the press to the end of the frame that shows another time.
    await page.evaluate(() => {
      const w = window as unknown as { __hand: { playhead(): string }; __took: Promise<number> };
      w.__took = new Promise((done) =>
        window.addEventListener(
          "pointerdown",
          (e) => {
            const was = w.__hand.playhead();
            const look = () => (w.__hand.playhead() === was ? requestAnimationFrame(look) : setTimeout(() => done(performance.now() - e.timeStamp)));
            requestAnimationFrame(look);
          },
          { capture: true, once: true },
        ),
      );
    });
    // Back and forth over the show.
    const share = 0.15 + ((k * 7) % 10) * 0.08;
    await page.mouse.click(ruler.x + ruler.width * share, ruler.y + ruler.height / 2);
    took.push(await page.evaluate(() => (window as unknown as { __took: Promise<number> }).__took));
    await page.waitForFunction(
      () => {
        const [m, s] = (window as unknown as { __hand: { playhead(): string } }).__hand.playhead().split(":").map(Number);
        return [...document.querySelectorAll<HTMLElement & { currentTime: number }>("hyperframes-player")].some((p) => Math.abs(p.currentTime - (m! * 60 + s!)) <= 1);
      },
      undefined,
      // The test's browser winds a film of 40 minutes slowly, now and then for seconds: the picture is asked to arrive, not to hurry.
      { timeout: limit(20_000) },
    );
  }
  say(`A ruler click: ${took.map(Math.round).join(", ")} ms, the median ${Math.round(median(took))} (${machineLoad()}).`);
  expect(median(took)).toBeLessThan(limit(100));
}, 120_000);

it("zooming, scrolling and dragging a clip keep to 80 % of an idle page's frames, the whole show in view and a part of it", async () => {
  const hand = await whole();
  const on = await over(hand);
  const shares: Record<string, number> = {};
  const smooth = async (what: string, gesture: () => Promise<unknown>) => {
    const { idle, moving, share } = await hand.smoothness(gesture);
    say(`${what}: ${moving.toFixed(1)} of ${idle.toFixed(1)} frames a second, ${Math.round(share * 100)} % (${machineLoad()}).`);
    shares[what] = share;
  };
  await smooth("Zooming, the whole show in view", on.zoom);
  await smooth("Dragging a clip, the whole show in view", on.drag);
  await on.zoomBy(14, -100);
  await hand.saved();
  const drawn = (await hand.rows()).clips.length;
  expect(drawn, "clips drawn of a part").toBeLessThan(LONG.clips / 4);
  await smooth("Scrolling", on.scroll);
  await smooth("Zooming a part", on.zoom);
  await smooth("Dragging a clip in a part", on.drag);
  for (const [what, share] of Object.entries(shares)) expect(share, what).toBeGreaterThanOrEqual(SMOOTH);
}, 180_000);
