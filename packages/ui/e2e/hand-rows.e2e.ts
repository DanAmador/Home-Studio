// A clip in a row above the main one (editor-by-hand 835), by hand and by key: moved along with gaps left, trimmed, split,
// copied and deleted like any other; gone along with the clip under it; and in the picture for as long as it lasts.
// And dragged between the rows (836): up out of the main one, which closes up, and down again into it.
// The studio's own engine keeps every edit, and each is held to what it kept.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { type Block, Hand, limit, machineLoad, say, seedAbove, seedEdit, SMOOTH, type UpperBlock } from "./hand";
import { launch } from "./screen";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

const COMMAND = process.platform === "darwin" ? "Meta" : "Control";
const MAIN = ["red 0-4", "green 4-9", "blue 9-15"];
/** The clip above, as it is seeded: over green, row 1. */
const UPPER = "red-3 4.5-8.5 row 1";

const lies = (b: Pick<Block, "key" | "from" | "to">) => `${b.key.replace(".m4a", "")} ${Number(b.from.toFixed(1))}-${Number(b.to.toFixed(1))}`;
const above = (blocks: Pick<UpperBlock, "key" | "from" | "to" | "row">[]) => blocks.map((b) => `${lies(b)} row ${b.row}`);

async function open(name: string): Promise<Hand> {
  await seedAbove(studio, `rows-${name}`);
  const hand = await Hand.on(browser, studio, `rows-${name}`);
  await expectRows(hand, [UPPER]);
  return hand;
}
/** The screen and the engine both say these clips above, and these in the main row. */
async function expectRows(hand: Hand, upper: string[], main = MAIN): Promise<void> {
  await hand.saved();
  const [shown, kept] = [await hand.rows(), await hand.kept()];
  expect({ above: above(shown.above), main: shown.clips.map(lies) }).toEqual({ above: upper, main });
  expect({ above: above(kept.above), main: kept.clips.map(lies) }).toEqual({ above: upper, main });
}
/** Space takes a clip up and puts it down, at a person's pace: the keys are heard a moment after it's taken, and a click just after one let go is no pick. */
async function space(hand: Hand): Promise<void> {
  await hand.press("Space");
  await hand.page.waitForTimeout(300);
}
const button = (hand: Hand, slot: string) => hand.page.locator(`button[data-clip="${slot}"]`);
const boxOf = async (hand: Hand, slot: string) => (await button(hand, slot).boundingBox())!;
/** Pixels a second. */
async function scaleOf(hand: Hand): Promise<number> {
  const { clips } = await hand.rows();
  return (clips.at(-1)!.right + 2 - clips[0]!.left) / clips.at(-1)!.to;
}
/** Drags a clip above along by `seconds` and up by `up` pixels, on no snap point near by. */
async function carry(hand: Hand, slot: string, seconds: number, up = 0, held?: () => Promise<unknown>): Promise<void> {
  const [box, scale] = [await boxOf(hand, slot), await scaleOf(hand)];
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await hand.drag(from, { x: from.x + seconds * scale, y: from.y - up }, held);
}
async function trim(hand: Hand, slot: string, edge: "start" | "end", seconds: number, held?: () => Promise<unknown>): Promise<void> {
  const [box, scale] = [await boxOf(hand, slot), await scaleOf(hand)];
  const from = { x: edge === "start" ? box.x + 3 : box.x + box.width - 3, y: box.y + box.height * 0.8 };
  await hand.drag(from, { x: from.x + seconds * scale, y: from.y }, held);
}
const menu = async (hand: Hand, slot: string, item: string) => {
  await button(hand, slot).click({ button: "right" });
  await hand.page.getByRole("menuitem", { name: item }).click();
};

/** Which of the three videos the picture shows, by its colour in the middle. */
async function onScreen(hand: Hand): Promise<string> {
  const box = (await hand.page.locator("hyperframes-player").first().boundingBox())!;
  const spot = { x: box.x + box.width / 2 - 4, y: box.y + box.height * 0.4, width: 8, height: 8 };
  const shot = (await hand.page.screenshot({ clip: spot })).toString("base64");
  const [r, g, b] = await hand.page.evaluate(async (data) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const on = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    on.drawImage(image, 0, 0);
    return [...on.getImageData(4, 4, 1, 1).data];
  }, shot);
  const most = Math.max(r!, g!, b!);
  return most < 100 ? "nothing" : most === r ? "red" : most === g ? "green" : "blue";
}
const expectPicture = (hand: Hand, film: string) => expect.poll(() => onScreen(hand), { timeout: limit(8000) }).toBe(film);

async function shoot(hand: Hand, name: string): Promise<void> {
  const to = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!to) return;
  mkdirSync(to, { recursive: true });
  await hand.page.screenshot({ path: path.join(to, `rows-${name}.png`) });
}

it("a clip above is moved, trimmed, split and deleted by hand, leaving gaps, each one step back with Undo", async () => {
  const hand = await open("by-hand");
  await shoot(hand, "open");

  // Along its row, over the seam of the main one: it stays where it's let go, and nothing else moves.
  const moved = await hand.timed(() => carry(hand, "red-3", 2.8, 0, () => shoot(hand, "moving")));
  say(`a clip above let go: on screen in ${moved.ms.toFixed(0)} ms, ${machineLoad()}`);
  await expectRows(hand, ["red-3 7.3-11.3 row 1"]);
  await hand.undo();
  await expectRows(hand, [UPPER]);

  // Its end; then its start, which moves while its end stays.
  await trim(hand, "red-3", "end", -1.2);
  await expectRows(hand, ["red-3 4.5-7.3 row 1"]);
  await trim(hand, "red-3", "start", 1, async () => {
    const [clip] = (await hand.rows()).above;
    expect(above([clip!])).toEqual(["red-3 5.5-7.3 row 1"]);
    await shoot(hand, "trimming");
  });
  await expectRows(hand, ["red-3 5.5-7.3 row 1"]);

  // Split where it's right-clicked, its middle.
  await menu(hand, "red-3", "Split here");
  await expectRows(hand, ["red-3 5.5-6.4 row 1", "red-3-2 6.4-7.3 row 1"]);
  // The second half away, a gap between them; then up a row, over the highest.
  await carry(hand, "red-3-2", 4);
  await expectRows(hand, ["red-3 5.5-6.4 row 1", "red-3-2 10.4-11.3 row 1"]);
  // Held over the ruler, the row it makes is drawn there and then, the clip in it; and only that one.
  await carry(hand, "red-3-2", -4, 60, async () => {
    const drawn = await hand.page.locator("[data-above-row]").evaluateAll((all) => all.map((el) => el.getAttribute("data-above-row")));
    expect(drawn).toEqual(["2", "1"]);
    const [row, clip] = [(await hand.page.locator('[data-above-row="2"]').boundingBox())!, await boxOf(hand, "red-3-2")];
    expect(clip.y).toBeGreaterThanOrEqual(row.y);
    expect(clip.y + clip.height).toBeLessThanOrEqual(row.y + row.height);
    await shoot(hand, "up-a-row");
  });
  await expectRows(hand, ["red-3 5.5-6.4 row 1", "red-3-2 6.4-7.3 row 2"]);
  await shoot(hand, "two-rows");

  // Deleted, nothing closes up; its row is gone with its last clip.
  await menu(hand, "red-3", "Delete the clip");
  await expectRows(hand, ["red-3-2 6.4-7.3 row 2"]);
  await menu(hand, "red-3-2", "Delete the clip");
  await expectRows(hand, []);
  expect(await hand.page.locator("[data-above-row]").count()).toBe(0);
  await hand.undo();
  await expectRows(hand, ["red-3-2 6.4-7.3 row 2"]);
});

it("a clip above is moved, trimmed, split, copied, sped up and deleted by key", async () => {
  const hand = await open("by-key");
  await button(hand, "red-3").click();
  // S, Q and W: the clip picked, at the playhead; the main one under it stays whole.
  await hand.goTo(6.5);
  await hand.press("s");
  await expectRows(hand, ["red-3 4.5-6.5 row 1", "red-3-2 6.5-8.5 row 1"]);
  await button(hand, "red-3-2").click();
  await hand.goTo(7);
  await hand.press("q");
  await expectRows(hand, ["red-3 4.5-6.5 row 1", "red-3-2 7-8.5 row 1"]);
  await hand.goTo(8);
  await hand.press("w");
  await expectRows(hand, ["red-3 4.5-6.5 row 1", "red-3-2 7-8 row 1"]);
  await hand.press("Delete");
  await expectRows(hand, ["red-3 4.5-6.5 row 1"]);

  // Taken with Space, it goes a frame at a time; Escape leaves it where it was and sends nothing.
  await button(hand, "red-3").focus();
  const sent = hand.sent.length;
  await space(hand);
  for (let i = 0; i < 6; i++) await hand.press("ArrowRight");
  await hand.press("Escape");
  await expectRows(hand, ["red-3 4.5-6.5 row 1"]);
  expect(hand.sent.length).toBe(sent);
  await button(hand, "red-3").focus();
  await space(hand);
  for (let i = 0; i < 6; i++) await hand.press("ArrowRight");
  await space(hand);
  await expectRows(hand, ["red-3 4.7-6.7 row 1"]);

  // Copied, it is pasted above again, at the playhead.
  await button(hand, "red-3").click();
  await hand.press(`${COMMAND}+c`);
  await hand.goTo(10);
  await hand.press(`${COMMAND}+v`);
  await expect.poll(async () => (await hand.rows()).above.length, { timeout: limit(8000) }).toBe(2);
  await expectRows(hand, ["red-3 4.7-6.7 row 1", "red-3-2 10-12 row 1"]);

  // Twice as fast, half as long.
  await button(hand, "red-3").click();
  await hand.typeSpeed(2);
  await hand.press("Enter");
  await expectRows(hand, ["red-3 4.7-5.7 row 1", "red-3-2 10-12 row 1"]);
});

it("the main clip under it is moved and it goes along: with the hand, and at once when it's let go", async () => {
  const hand = await open("under");
  const was = await hand.rows();
  // The engine answers late: what the screen shows on letting go is its own.
  await hand.slowSaving(1500);
  const sent = hand.sent.length;
  const [green, red] = [was.clips[1]!, was.clips[0]!];
  await hand.dragClip(1, 0, {
    held: async () => {
      const now = await hand.rows();
      const by = (rows: typeof now, key: string) => [...rows.clips, ...rows.above].find((b) => b.key === key)!.left - [...was.clips, ...was.above].find((b) => b.key === key)!.left;
      expect(by(now, "green")).toBeLessThan(-20);
      expect(Math.abs(by(now, "green") - by(now, "red-3"))).toBeLessThan(2);
      await shoot(hand, "under-moving");
    },
  });
  await hand.page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const now = await hand.rows();
  expect({ above: above(now.above), main: now.clips.map(lies) }).toEqual({ above: ["red-3 0.5-4.5 row 1"], main: ["green 0-5", "red 5-9", "blue 9-15"] });
  expect(hand.sent.length).toBe(sent + 1);
  expect(green.key + red.key).toBe("greenred");
  await expectRows(hand, ["red-3 0.5-4.5 row 1"], ["green 0-5", "red 5-9", "blue 9-15"]);
  await hand.slowSaving(0);
  await hand.undo();
  await expectRows(hand, [UPPER]);
  // One before it cut shorter, both come earlier.
  await hand.trim(0, "end", -1.4);
  await expectRows(hand, ["red-3 3.1-7.1 row 1"], ["red 0-2.6", "green 2.6-7.6", "blue 7.6-13.6"]);
});

it("it is the picture for as long as it lasts, and the main clip before and after it", async () => {
  const hand = await open("picture");
  await hand.goTo(4.2);
  await expectPicture(hand, "green");
  await hand.goTo(6);
  await expectPicture(hand, "red");
  await shoot(hand, "picture-during");
  await hand.goTo(8.7);
  await expectPicture(hand, "green");
  await shoot(hand, "picture-after");
  // Moved off the playhead, the clip under it shows there.
  await hand.goTo(5);
  await expectPicture(hand, "red");
  await carry(hand, "red-3", 1.9);
  await expectRows(hand, ["red-3 6.4-10.4 row 1"]);
  await expectPicture(hand, "green");
  await hand.goTo(9.7);
  await expectPicture(hand, "red");
});

it("a clip above goes with the hand smoothly", async () => {
  const hand = await open("smooth");
  const { idle, moving, share } = await hand.smoothness(() => carry(hand, "red-3", 3));
  say(`a clip above dragged: ${moving.toFixed(0)} of ${idle.toFixed(0)} frames a second, ${machineLoad()}`);
  expect(share).toBeGreaterThanOrEqual(SMOOTH);
});

/** Drags a clip by `seconds` into the row `over` says (its y), let go there. */
async function carryTo(hand: Hand, slot: string, seconds: number, y: number, held?: () => Promise<unknown>): Promise<void> {
  const [box, scale] = [await boxOf(hand, slot), await scaleOf(hand)];
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await hand.drag(from, { x: from.x + seconds * scale, y }, held);
}
const mainRow = async (hand: Hand) => (await hand.page.locator("[data-main-row]").boundingBox())!;
const middleOf = (box: { y: number; height: number }) => box.y + box.height / 2;
const soundsOf = async (hand: Hand) => (await hand.rows()).sounds.map(lies);
const landing = (hand: Hand) => hand.page.locator("[data-landing]");
const opens = (hand: Hand) => hand.page.locator("[data-row-opens]");
/** A composition of the three clips alone, no row above. */
async function openFlat(name: string): Promise<Hand> {
  await seedEdit(studio, `rows-${name}`, 3);
  const hand = await Hand.on(browser, studio, `rows-${name}`);
  await expectRows(hand, []);
  return hand;
}
/** The clip is drawn inside this box. */
async function expectIn(hand: Hand, slot: string, row: { y: number; height: number }): Promise<void> {
  const clip = await boxOf(hand, slot);
  expect(clip.y).toBeGreaterThanOrEqual(row.y - 4);
  expect(clip.y + clip.height).toBeLessThanOrEqual(row.y + row.height + 1);
}

it("a main clip dragged up lies above with its sound and the main row closes up; dragged down it goes between two clips; one Undo each", async () => {
  const hand = await openFlat("up-and-down");
  const seeded = await soundsOf(hand);
  const [main, sent] = [await mainRow(hand), hand.sent.length];

  // Green, 2 s earlier: a row opens for it over the main one, marked with a line, and the others close up while it's held.
  await carryTo(hand, "green", -2, main.y - 12, async () => {
    expect(await opens(hand).count()).toBe(1);
    await expectIn(hand, "green", (await hand.page.locator('[data-above-row="1"]').boundingBox())!);
    expect((await hand.rows()).clips.filter((c) => c.key !== "green").map(lies)).toEqual(["red 0-4", "blue 4-10"]);
    await hand.page.waitForTimeout(200);
    await shoot(hand, "lifting");
  });
  await expectRows(hand, ["green 2-7 row 1"], ["red 0-4", "blue 4-10"]);
  expect(hand.sent.slice(sent)).toEqual(["POST lift"]);
  const lifted = ["green 2-7", "red 0-4", "blue 4-10"].sort();
  expect((await soundsOf(hand)).sort()).toEqual(lifted);
  expect((await hand.kept()).sounds.map(lies).sort()).toEqual(lifted);
  expect(await opens(hand).count()).toBe(0);
  await shoot(hand, "lifted");
  await hand.undo();
  await expectRows(hand, []);
  expect(await soundsOf(hand)).toEqual(seeded);

  // Up again, then down between red and blue.
  await carryTo(hand, "green", -1, main.y - 12);
  const up = ["green 3-8 row 1"];
  await expectRows(hand, up, ["red 0-4", "blue 4-10"]);
  const before = hand.sent.length;
  await carryTo(hand, "green", -0.5, middleOf(await mainRow(hand)), async () => {
    expect(await landing(hand).count()).toBe(1);
    await expectIn(hand, "green", await mainRow(hand));
    await hand.page.waitForTimeout(200);
    await shoot(hand, "lowering");
  });
  await expectRows(hand, []);
  expect(await soundsOf(hand)).toEqual(seeded);
  expect(hand.sent.slice(before)).toEqual(["POST lower"]);
  await hand.undo();
  await expectRows(hand, up, ["red 0-4", "blue 4-10"]);
  await hand.undo();
  await expectRows(hand, []);
});

it("Escape puts a clip held over another row back, and so does taking it back there; nothing is sent", async () => {
  const hand = await open("escape");
  const sent = hand.sent.length;
  await carryTo(hand, "blue", -3, (await mainRow(hand)).y - 10, async () => {
    expect(await landing(hand).count()).toBe(0);
    await hand.press("Escape");
  });
  await expectRows(hand, [UPPER]);
  await carryTo(hand, "red-3", -3, middleOf(await mainRow(hand)), async () => {
    expect(await landing(hand).count()).toBe(1);
    await hand.press("Escape");
  });
  await expectRows(hand, [UPPER]);
  // Up and down again to where it was, in one drag: it stays, and the row that opened is gone.
  const [box, main] = [await boxOf(hand, "blue"), await mainRow(hand)];
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await hand.drag(at, { x: at.x, y: main.y - 100 }, async () => {
    expect(await opens(hand).count()).toBe(1);
    await hand.page.mouse.move(at.x, at.y, { steps: 5 });
    await hand.page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    expect(await opens(hand).count()).toBe(0);
  });
  await expectRows(hand, [UPPER]);
  expect(hand.sent.length).toBe(sent);
});

it("a clip let go on another one above goes a row up, and several picked go up and down together", async () => {
  const hand = await open("together");
  // Red onto the one above: the row over it opens, though the hand is in this one.
  await carryTo(hand, "red", 3, middleOf(await boxOf(hand, "red-3")), () => shoot(hand, "onto-another"));
  const [first] = (await hand.rows()).above.filter((b) => b.key === "red");
  expect(first!.row).toBe(2);
  // The two of them, a row apart, both go down into the main one.
  await hand.saved();
  // For 50 ms after a drop dnd-kit takes any click for the drag's own.
  await hand.page.waitForTimeout(100);
  await button(hand, "red-3").click();
  await button(hand, "red").click({ modifiers: ["Shift"] });
  await carryTo(hand, "red-3", 4, middleOf(await mainRow(hand)), async () => {
    for (const slot of ["red-3", "red"]) await expectIn(hand, slot, await mainRow(hand));
  });
  await hand.saved();
  expect((await hand.rows()).above).toEqual([]);
  expect((await hand.kept()).clips.map((c) => c.key)).toEqual(["green", "red-3", "red", "blue"]);
  await hand.undo();
  await hand.undo();
  await expectRows(hand, [UPPER]);

  // Red and blue, 5 s between them, over what is left of the main row: they keep their distance, in one row.
  await button(hand, "red").click();
  await button(hand, "blue").click({ modifiers: ["Shift"] });
  await carryTo(hand, "red", 0, (await boxOf(hand, "red-3")).y - 12, () => shoot(hand, "several"));
  await hand.saved();
  // Green alone is 5 s long, so nothing can start 9 s in: refused, and all is as it was.
  await expectRows(hand, [UPPER]);

  // Red and green over blue: one after the other above as they were, then down again in one go.
  await button(hand, "red").click();
  await button(hand, "green").click({ modifiers: ["Shift"] });
  await hand.press("Escape");
  await button(hand, "red-3").click();
  await hand.press("Delete");
  await expectRows(hand, []);
  await button(hand, "red").click();
  await button(hand, "green").click({ modifiers: ["Shift"] });
  await carryTo(hand, "red", 1, (await mainRow(hand)).y - 12);
  await expectRows(hand, ["red 1-5 row 1", "green 5-10 row 1"], ["blue 0-6"]);
  const at = hand.sent.length;
  await carryTo(hand, "red", 3, middleOf(await mainRow(hand)), () => shoot(hand, "several-down"));
  await expectRows(hand, [], ["blue 0-6", "red 6-10", "green 10-15"]);
  expect(hand.sent.slice(at)).toEqual(["POST lower"]);
  await hand.undo();
  await expectRows(hand, ["red 1-5 row 1", "green 5-10 row 1"], ["blue 0-6"]);
  await hand.undo();
  await expectRows(hand, []);
});

it("a clip goes up out of the main row smoothly", async () => {
  const hand = await openFlat("smooth-up");
  const up = (await mainRow(hand)).y - 12;
  const { idle, moving, share } = await hand.smoothness(() => carryTo(hand, "green", 3, up));
  say(`a main clip dragged up: ${moving.toFixed(0)} of ${idle.toFixed(0)} frames a second, ${machineLoad()}`);
  expect(share).toBeGreaterThanOrEqual(SMOOTH);
});

// A row locked or hidden (editor-by-hand 842).

const toggle = (hand: Hand, name: RegExp) => hand.page.getByRole("button", { name });
/** A press and a drag where the clip is drawn, as a person would try it: a locked row's clips take no pointer. */
async function pull(hand: Hand, slot: string, seconds: number, up = 0): Promise<void> {
  await carry(hand, slot, seconds, up);
  await hand.saved();
}
const soundTimes = async (hand: Hand) => (await hand.kept()).sounds.map(lies).sort();

it("a locked row's clips stay where they are: after a drag, Delete, a key, and Cmd+A then Delete", async () => {
  const hand = await open("locked");
  const sounds = await soundTimes(hand);
  // Picked before the lock: the lock lets go of it.
  await button(hand, "green").click();
  await toggle(hand, /^Lock the main row/).click();
  await hand.saved();
  await expect.poll(() => button(hand, "green").getAttribute("aria-pressed")).toBe("false");
  await shoot(hand, "main-locked");
  const sent = hand.sent.length;

  await pull(hand, "green", -4);
  await hand.press("Delete");
  const box = await boxOf(hand, "blue");
  await hand.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await hand.press("Delete");
  // At a moment no clip above plays, so the keys are the main row's.
  await hand.goTo(2);
  await hand.press("s");
  await hand.press("q");
  // A clip above dragged down into the locked row stays above.
  await carryTo(hand, "red-3", 0, middleOf(await mainRow(hand)));
  await expectRows(hand, [UPPER]);
  expect(hand.sent.length).toBe(sent);
  expect(await soundTimes(hand)).toEqual(sounds);

  // All picked leaves the locked ones out: only the clip above goes.
  await hand.press(`${COMMAND}+a`);
  await hand.press("Delete");
  await expectRows(hand, []);
  await hand.undo();
  await expectRows(hand, [UPPER]);

  // Its row locked too, nothing at all is taken.
  await toggle(hand, /^Lock row Above 1/).click();
  await hand.saved();
  const locked = hand.sent.length;
  await hand.press(`${COMMAND}+a`);
  await hand.press("Delete");
  await pull(hand, "red-3", 3);
  await expectRows(hand, [UPPER]);
  expect(hand.sent.length).toBe(locked);
  expect(await soundTimes(hand)).toEqual(sounds);
  await shoot(hand, "both-locked");

  // Kept with the edit; unlocked, it moves again.
  await hand.reload();
  await toggle(hand, /^Unlock row Above 1/).click();
  await hand.saved();
  await pull(hand, "red-3", 2.8);
  await expectRows(hand, ["red-3 7.3-11.3 row 1"]);
});

it("a locked sound row keeps its sound, which still goes with its clip", async () => {
  const hand = await openFlat("locked-sound");
  await toggle(hand, /^Lock row A1/).click();
  await hand.saved();
  const sent = hand.sent.length;
  const sound = hand.page.locator("[data-clip-button]").first();
  const box = (await sound.boundingBox())!;
  await hand.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await hand.press("Delete");
  const seeded = await soundsOf(hand);
  expect(seeded).toEqual(["red 0-4", "green 4-9", "blue 9-15"]);
  expect(hand.sent.length).toBe(sent);
  await hand.dragClip(1, 0);
  await expectRows(hand, [], ["green 0-5", "red 5-9", "blue 9-15"]);
  expect(await soundTimes(hand)).toEqual(["blue 9-15", "green 0-5", "red 5-9"]);
});

it("a hidden row is out of the picture, still hidden after a reload, and back with Undo", async () => {
  const hand = await open("hidden");
  await hand.goTo(6);
  await expectPicture(hand, "red");
  await toggle(hand, /^Hide row Above 1/).click();
  await hand.saved();
  await expectPicture(hand, "green");
  await shoot(hand, "hidden");
  await hand.reload();
  await expect.poll(() => toggle(hand, /^Show row Above 1/).getAttribute("aria-pressed")).toBe("true");
  await hand.goTo(6);
  await expectPicture(hand, "green");
  await hand.page.getByRole("button", { name: "Export", exact: true }).click();
  await hand.page.getByText("Hidden rows are left out: row Above 1.").waitFor({ timeout: limit(5000) });
  await hand.page.waitForTimeout(400); // the window fades in; the picture of it waits
  await shoot(hand, "export");
  await hand.press("Escape");
  await hand.page.getByRole("dialog").waitFor({ state: "hidden" });
  await hand.undo();
  await hand.saved();
  await expectPicture(hand, "red");
});
