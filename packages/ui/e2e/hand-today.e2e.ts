// What editing by hand does today, faults and all: each fault known on 2026-12-25 (the map editor-by-hand, its audit) is held to the exact
// wrong result it gives, which clip and which time, after proof that the hand did what it meant to: a test that broke can't pass as a fault.
// The ticket that fixes a fault turns its test into the right result. Times are printed with the machine's load, and not judged here.
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { Hand, limit, machineLoad, recordingOf, say, seedEdit, SMOOTH, type Block } from "./hand";
import { launch } from "./screen";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** An edit of its own for each test, open: red 0 to 4 s, green to 9, blue to 15. */
async function open(name: string, clips = 3): Promise<Hand> {
  await seedEdit(studio, `hand-${name}`, clips);
  return Hand.on(browser, studio, `hand-${name}`);
}

/** "red 0-4", as the tests say a row; a sound's end to a tenth, its file running a few ms past its picture. */
const said = (blocks: Pick<Block, "key" | "from" | "to">[]) => blocks.map((b) => `${b.key.replace(".m4a", "")} ${Number(b.from.toFixed(1))}-${Number(b.to.toFixed(1))}`);
const AS_SEEDED = ["red 0-4", "green 4-9", "blue 9-15"];

/** The screen and the engine both say these clips and these sounds. */
async function expectRows(hand: Hand, clips: string[], sounds: string[]): Promise<void> {
  const [shown, kept] = [await hand.rows(), await hand.kept()];
  expect({ clips: said(shown.clips), sounds: said(shown.sounds) }).toEqual({ clips, sounds });
  expect({ clips: said(kept.clips), sounds: said(kept.sounds) }).toEqual({ clips, sounds });
}

const tell = (what: string, ms: number) => say(`hand: ${what} shows ${Math.round(ms)} ms after letting go (${machineLoad()})`);

it("a move, its undo and a trim show on the screen with their sound", async () => {
  const hand = await open("times");
  await expectRows(hand, AS_SEEDED, AS_SEEDED);

  const move = await hand.timed(() => hand.dragClip(0, 1));
  tell("a move, 3 clips,", move.ms);
  await expectRows(hand, ["green 0-5", "red 5-9", "blue 9-15"], ["green 0-5", "red 5-9", "blue 9-15"]);

  const undo = await hand.timed(() => hand.undo());
  tell("an undo, 3 clips,", undo.ms);
  await expectRows(hand, AS_SEEDED, AS_SEEDED);

  let held: Block[] = [];
  const trim = await hand.timed(() => hand.trim(0, "end", -1.5, async () => (held = (await hand.rows()).clips)));
  tell("a trim, 3 clips,", trim.ms);
  // While the edge is held green follows it: a clip is drawn 2 px short of its end.
  expect(Math.abs(held[1]!.left - held[0]!.right - 2)).toBeLessThanOrEqual(1);
  expect(held[1]!.from).toBe(2.5);
  await expectRows(hand, ["red 0-2.5", "green 2.5-7.5", "blue 7.5-13.5"], ["red 0-2.5", "green 2.5-7.5", "blue 7.5-13.5"]);
  expect(hand.sent).toEqual(["PUT order", "POST undo", "PUT scenes/red/length"]);
});

it("the same three on 30 clips", async () => {
  const hand = await open("times-30", 30);
  const { clips, sounds } = await hand.rows();
  expect([clips.length, sounds.length, clips.at(-1)!.to]).toEqual([30, 30, 150]);

  const smooth = await hand.smoothness(() => hand.dragClip(1, 4));
  say(`hand: a drag over 30 clips runs at ${Math.round(smooth.moving)} frames a second, ${Math.round(smooth.share * 100)}% of idle's ${Math.round(smooth.idle)} (${SMOOTH * 100}% is smooth; ${machineLoad()})`);
  await hand.undo();
  await hand.saved();
  expect(said((await hand.rows()).clips)).toEqual(said(clips));

  tell("a move, 30 clips,", (await hand.timed(() => hand.dragClip(0, 1))).ms);
  expect(said((await hand.rows()).clips).slice(0, 3)).toEqual(["green 0-5", "red 5-9", "blue 9-15"]);
  tell("an undo, 30 clips,", (await hand.timed(() => hand.undo())).ms);
  expect(said((await hand.rows()).clips)).toEqual(said(clips));
  tell("a trim, 30 clips,", (await hand.timed(() => hand.trim(2, "end", -3))).ms);
  const blue = (await hand.rows()).clips[2]!;
  expect(blue.from).toBe(9);
  expect(blue.to).toBeGreaterThan(11.5);
  expect(blue.to).toBeLessThan(12.5);
}, limit(180_000));

it("a deleted clip takes its sound, and the other sounds follow their clips", async () => {
  const hand = await open("delete");
  await hand.pick(0);
  await hand.tool("Delete");
  await hand.saved();
  await expectRows(hand, ["green 0-5", "blue 5-11"], ["green 0-5", "blue 5-11"]);
});

/** Green was split at 6 s: its two halves meet there, `green` being its block before the split. */
async function expectSplitAt6(hand: Hand, green: Block): Promise<void> {
  const next = (await hand.rows()).clips[2]!;
  expect(Math.abs(next.left - (green.left + (green.right + 2 - green.left) * (2 / 5)))).toBeLessThan(4);
}

it("the two halves of a split clip are two clips: deleting one leaves the other", async () => {
  const hand = await open("split");
  const green = (await hand.rows()).clips[1]!;
  // The playhead goes inside green.
  await hand.goTo(6);
  await hand.press("s");
  await hand.saved();
  await expectSplitAt6(hand, green);
  // The second half's name is the first one free (`green-2` is green's sound). A sound is said by its file, and both halves play green's.
  await expectRows(hand, ["red 0-4", "green 4-6", "green-3 6-9", "blue 9-15"], ["red 0-4", "green 4-6", "green 6-9", "blue 9-15"]);
  // The second half clicked, then Delete: green keeps 4-6, blue follows.
  await hand.pick(2);
  expect((await hand.rows()).clips.filter((c) => c.picked).map((c) => c.key)).toEqual(["green-3"]);
  await hand.tool("Delete");
  await hand.saved();
  await expectRows(hand, ["red 0-4", "green 4-6", "blue 6-12"], ["red 0-4", "green 4-6", "blue 6-12"]);
  expect(hand.sent).toEqual(["POST scenes/green/split", "POST delete"]);
});

it("Escape in the middle of a move or a trim cancels it", async () => {
  const hand = await open("escape");
  await hand.dragClip(0, 2, { held: () => hand.press("Escape") });
  await hand.saved();
  await expectRows(hand, AS_SEEDED, AS_SEEDED);
  expect(hand.sent).toEqual([]);

  await hand.trim(1, "end", -2, () => hand.press("Escape"));
  await hand.saved();
  await expectRows(hand, AS_SEEDED, AS_SEEDED);
  expect(hand.sent).toEqual([]);
});

it("Delete and Backspace delete the clip picked", async () => {
  const hand = await open("delete-key");
  await hand.pick(1);
  await hand.press("Delete");
  await hand.saved();
  await expectRows(hand, ["red 0-4", "blue 4-10"], ["red 0-4", "blue 4-10"]);
  await hand.pick(0);
  await hand.press("Backspace");
  await hand.saved();
  await expectRows(hand, ["blue 0-6"], ["blue 0-6"]);
  expect(hand.sent).toEqual(["POST delete", "POST delete"]);
});

it("a recording dragged from Media goes in where it's let go, with its sound, and no text is selected (fault until 837)", async () => {
  const hand = await open("media");
  await hand.dragFromMedia(recordingOf("green"), 0);
  await hand.saved();
  expect(await hand.page.evaluate(() => String(getSelection()))).toBe("");
  const { clips, sounds } = await hand.kept();
  expect(clips.map((c) => `${c.key.split("-")[0]} ${c.from}-${c.to}`)).toEqual(["green 0-5", "red 5-9", "green 9-14", "blue 14-20"]);
  expect(said(sounds).map((s) => s.replace(/-\d+(?= )/, ""))).toEqual(["green 0-5", "red 5-9", "green 9-14", "blue 14-20"]);
  expect(hand.sent).toEqual(["POST recordings"]);
});

it("a clip dragged up out of the row lies in the one above, and the main row closes up (fault until 836)", async () => {
  const hand = await open("up");
  await hand.dragClip(0, 1, { up: 60 });
  await hand.saved();
  // At the moment under the hand, its sound with it; the main row keeps no gap.
  const { above, clips } = await hand.kept();
  expect({ above: said(above), main: said(clips) }).toEqual({ above: ["red 4.5-8.5"], main: ["green 0-5", "blue 5-11"] });
  expect(said((await hand.kept()).sounds)).toContain("red 4.5-8.5");
  expect(said((await hand.rows()).above)).toEqual(["red 4.5-8.5"]);
  expect(hand.sent).toEqual(["POST lift"]);
});

it("three trims one after another are all kept, however slow the saving", async () => {
  const hand = await open("slow");
  const HELD = 700;
  await hand.slowSaving(HELD);
  for (const i of [0, 1, 2]) await hand.trim(i, "end", -1);
  await hand.saved();
  expect(hand.sent).toEqual(["PUT scenes/red/length", "PUT scenes/green/length", "PUT scenes/blue/length"]);
  const lasts = (await hand.kept()).clips.map((c) => c.to - c.from);
  // An edge lands on a pixel, not on a frame.
  for (const [i, was] of [4, 5, 6].entries()) expect(Math.abs(lasts[i]! - (was - 1))).toBeLessThan(0.25);
  // The engine isn't waited for (how fast it is on screen is hand-instant.e2e.ts's to hold).
  expect((await hand.timed(() => hand.trim(0, "end", -1))).ms).toBeLessThan(HELD);
  await hand.slowSaving(0);
});

it("clicking the ruler before the player is ready and pressing S splits at the clicked time, 10 of 10 fresh edits", async () => {
  for (let i = 0; i < 10; i++) {
    const name = `hand-early-split-${i}`;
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
    const top = (await hand.page.locator(`button[data-clip="${first.key}"]`).boundingBox())!.y;
    await hand.page.mouse.click(first.left + (6 - first.from) * scale, top - 18);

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

    await expectSplitAt6(hand, green);
    expect(hand.sent).toEqual(["POST scenes/green/split"]);
  }
}, limit(180_000));
