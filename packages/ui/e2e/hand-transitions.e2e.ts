// Transitions, on the cut between two clips (homestudio/editor-by-hand/843), by hand and by key: a click on a cut's mark
// picks the kind, its side drags the length, several cuts are set at once, and ⌫ takes one away. Each is held to what
// the studio's own engine kept.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { Hand, seedEdit } from "./hand";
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

const COMMAND = process.platform === "darwin" ? "Meta" : "Control";

async function open(name: string, clips = 3): Promise<Hand> {
  await seedEdit(studio, `joint-${name}`, clips);
  return Hand.on(browser, studio, `joint-${name}`);
}
/** Each clip's joint with the one before it, as the engine keeps it. */
const joints = async (hand: Hand) => (await call<CompositionDetail>(studio.url, "GET", `compositions/${hand.name}`)).shotsInOrder.map((s) => s.joint ?? null);
const slots = async (hand: Hand) => (await hand.rows()).clips.map((c) => c.key);
const mark = (hand: Hand, slot: string) => hand.page.locator(`[data-joint="${slot}"]`);
const menu = (hand: Hand) => hand.page.locator("[data-joint-menu]");
const kind = (hand: Hand, name: string) => menu(hand).getByRole("radio", { name });
/** A picture for the ticket's report, where HOMESTUDIO_E2E_PICTURES says. */
async function picture(hand: Hand, name: string): Promise<void> {
  const to = process.env.HOMESTUDIO_E2E_PICTURES;
  if (!to) return;
  mkdirSync(to, { recursive: true });
  await hand.page.screenshot({ path: path.join(to, `${name}.png`) });
}

it("a click on a cut picks Crossfade, and its side drags it to 1 second", async () => {
  const hand = await open("drag");
  const [, green] = await slots(hand);
  // A cut's mark shows while the row is pointed at, anywhere along its clips and well away from the mark.
  const opacity = () => mark(hand, green!).evaluate((el) => getComputedStyle(el).opacity);
  await hand.page.mouse.move(5, 5);
  await expect.poll(opacity).toBe("0");
  const blue = (await hand.page.locator('button[data-clip="blue"]').boundingBox())!;
  await hand.page.mouse.move(blue.x + blue.width / 2, blue.y + blue.height / 2);
  await expect.poll(opacity).toBe("0.8");
  await picture(hand, "pointed");
  await mark(hand, green!).hover();
  await expect.poll(opacity).toBe("1");

  await mark(hand, green!).click();
  await kind(hand, "Crossfade").click();
  await hand.saved();
  expect((await joints(hand))[1]).toEqual({ transition: "crossfade", blend: 0.4 });
  // Each kind's preview plays: held here halfway through, for the picture.
  const playing = await menu(hand).evaluate((el) => {
    const all = el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === Infinity);
    for (const a of all) {
      a.pause();
      a.currentTime = Number(a.effect!.getTiming().duration) / 2;
    }
    return all.length;
  });
  // One each, and two for Push, where both pictures move.
  expect(playing).toBe(6);
  await picture(hand, "kinds");

  await hand.press("Escape");
  await menu(hand).waitFor({ state: "detached" });
  const { clips } = await hand.rows();
  const scale = (clips[0]!.right + 2 - clips[0]!.left) / clips[0]!.to;
  const handle = (await hand.page.locator("[data-blend-handle]").boundingBox())!;
  const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await hand.drag(from, { x: from.x + 0.6 * scale, y: from.y }, () => picture(hand, "dragging"));
  await hand.saved();
  expect((await joints(hand))[1]).toEqual({ transition: "crossfade", blend: 1 });
  // Kept after the page is opened again, and shown without being pointed at.
  await hand.reload();
  await hand.page.mouse.move(5, 5);
  await expect.poll(opacity).toBe("1");
  await picture(hand, "mark");

  // The length is typed as well as dragged.
  await mark(hand, green!).click();
  const length = menu(hand).getByLabel("Length in seconds");
  expect(await length.inputValue()).toBe("1");
  await length.fill("1.5");
  await length.press("Enter");
  await hand.saved();
  expect((await joints(hand))[1]).toEqual({ transition: "crossfade", blend: 1.5 });
}, 120_000);

it("three cuts picked are set at once, and one Undo takes all of them back", async () => {
  const hand = await open("three", 4);
  const cuts = (await slots(hand)).slice(1);
  for (const slot of cuts) await mark(hand, slot).click({ modifiers: ["Shift"] });
  await mark(hand, cuts[1]!).click();
  expect(await menu(hand).innerText()).toContain("Transition on 3 clip edges");
  const before = hand.sent.length;
  await kind(hand, "Push").click();
  await hand.saved();
  expect(hand.sent.slice(before)).toHaveLength(1);
  const push = { transition: "push", blend: 0.4 };
  expect(await joints(hand)).toEqual([null, push, push, push]);
  await picture(hand, "three-cuts");

  await hand.press("Escape");
  await menu(hand).waitFor({ state: "detached" });
  await hand.undo();
  await hand.saved();
  expect(await joints(hand)).toEqual([null, null, null, null]);
}, 120_000);

it("is added and taken away with only the keyboard", async () => {
  const hand = await open("keys");
  const [, green, blue] = await slots(hand);
  // To the next cut, its transitions, along to Crossfade.
  await hand.press("ArrowDown");
  await hand.press("x");
  await expect.poll(() => kind(hand, "None").evaluate((el) => el === document.activeElement)).toBe(true);
  await hand.press("ArrowRight");
  await hand.press("Enter");
  await hand.saved();
  expect((await joints(hand))[1]).toEqual({ transition: "crossfade", blend: 0.4 });
  await hand.press("Escape");
  await menu(hand).waitFor({ state: "detached" });
  // Escape leaves the keys on the mark, where ⌫ takes the transition away and no clip.
  await expect.poll(() => mark(hand, green!).evaluate((el) => el === document.activeElement)).toBe(true);
  await hand.press("Delete");
  await hand.saved();
  expect(await joints(hand)).toEqual([null, null, null]);
  expect(await slots(hand)).toHaveLength(3);

  // Every clip picked is every cut between them; ⌫ in the open list takes all of theirs away.
  await hand.press(`${COMMAND}+a`);
  await hand.press("x");
  await expect.poll(() => kind(hand, "None").evaluate((el) => el === document.activeElement)).toBe(true);
  await hand.press("ArrowRight");
  await hand.press("Space");
  await hand.saved();
  expect((await joints(hand)).slice(1).map((j) => j?.transition)).toEqual(["crossfade", "crossfade"]);
  await hand.press("Backspace");
  await menu(hand).waitFor({ state: "detached" });
  await hand.saved();
  expect(await joints(hand)).toEqual([null, null, null]);
  expect(await slots(hand)).toEqual([(await slots(hand))[0], green, blue]);
}, 120_000);
