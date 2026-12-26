// A text dragged anywhere, also over a cut (editor-by-hand 840), done for real, and what it did: on the timeline, in the picture, and as the engine keeps it.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail, CueElement } from "@homestudio/contract/api";
import { Hand, limit, seedEdit } from "./hand";
import { launch } from "./screen";
import { call, ffmpeg } from "./studio";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** Red 0 to 4 s, green to 9, blue to 15, and on red from 1 to 2.5 s the text HELLO THERE; `more` puts a second one, at the top, on green from 6 to 7 s. */
async function open(name: string, more = false): Promise<Hand> {
  const edit = `text-${name}`;
  await seedEdit(studio, edit, 3);
  const cue = { kind: "caption", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, mark: null };
  await call(studio.url, "PUT", `compositions/${edit}/cues`, { slot: "red", cue: { ...cue, id: "say", start: 1, duration: 1.5, text: "HELLO THERE", textAt: "middle" } });
  if (more) await call(studio.url, "PUT", `compositions/${edit}/cues`, { slot: "green", cue: { ...cue, id: "too", start: 2, duration: 1, text: "AND MORE", textAt: "top" } });
  const hand = await Hand.on(browser, studio, edit);
  hand.page.setDefaultTimeout(limit(10_000));
  await hand.page.getByRole("button", { name: /^Overlays/ }).click();
  await block(hand, "HELLO THERE").waitFor();
  return hand;
}

interface TextBlock {
  words: string;
  from: number;
  to: number;
  picked: boolean;
}
/** The texts as the timeline draws them, one for each block, left to right. */
const drawn = (hand: Hand) =>
  hand.page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-cue]")]
      .map((el) => {
        const [from, to] = ["start", "end"].map((edge) => Number(el.parentElement!.querySelector(`[data-cue="${CSS.escape(el.dataset.cue!)}"] ~ [data-cue-edge="${edge}"]`)?.getAttribute("aria-valuenow")));
        return { words: el.textContent!.trim(), from: from!, to: to!, picked: el.getAttribute("aria-pressed") === "true" };
      })
      .sort((a, b) => a.from - b.from),
  ) as Promise<TextBlock[]>;
/** The pieces the engine keeps: which clip each is on, when it plays, and its words. */
async function pieces(hand: Hand): Promise<{ slot: string; from: number; to: number; words: string }[]> {
  const d = await call<CompositionDetail>(studio.url, "GET", `compositions/${hand.name}`);
  return d.shotsInOrder.flatMap((s) => (s.elements as CueElement[]).map((e) => ({ slot: s.slot, from: s.start + e.start, to: s.start + e.start + e.duration, words: e.words.map((w) => w.text).join(" ") }))).sort((a, b) => a.from - b.from);
}
const block = (hand: Hand, words: string) => hand.page.locator("[data-cue]", { hasText: words });
const spot = async (hand: Hand, words: string) => {
  const r = (await block(hand, words).boundingBox())!;
  return { ...r, middle: { x: r.x + r.width / 2, y: r.y + r.height / 2 } };
};
/** Pixels of the timeline for a second. */
async function scale(hand: Hand): Promise<number> {
  const { clips } = await hand.rows();
  return (clips.at(-1)!.right + 2 - clips[0]!.left) / (clips.at(-1)!.to - clips[0]!.from);
}
/** Drags a text by `seconds`, held by its middle or by an edge. */
async function dragText(hand: Hand, words: string, seconds: number, by: "middle" | "start" | "end" = "middle", held?: () => Promise<unknown>): Promise<void> {
  const r = await spot(hand, words);
  const from = by === "middle" ? r.middle : { x: by === "start" ? r.x + 2 : r.x + r.width - 2, y: r.middle.y };
  await hand.drag(from, { x: from.x + seconds * (await scale(hand)), y: from.y }, held);
  await hand.saved();
}

/** How much of the picture's middle, clear of the player's controls, isn't the plain colour of its clip, and which clip that is. */
async function pictured(hand: Hand): Promise<{ clip: string; text: number }> {
  const box = (await hand.page.locator("hyperframes-player").last().boundingBox())!;
  const shot = await hand.page.screenshot({ clip: { x: box.x + box.width * 0.1, y: box.y + box.height * 0.3, width: box.width * 0.8, height: box.height * 0.4 } });
  const { stdout } = spawnSync(ffmpeg(), ["-loglevel", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: shot, maxBuffer: 1 << 26 });
  const plain = [stdout[0]!, stdout[1]!, stdout[2]!];
  let off = 0;
  for (let i = 0; i < stdout.length; i += 3) if (plain.some((v, k) => Math.abs(stdout[i + k]! - v) > 40)) off++;
  return { clip: ["red", "green", "blue"][plain.indexOf(Math.max(...plain))]!, text: off / (stdout.length / 3) };
}
/** The picture at `seconds`: this clip's, with a text in it or without. */
async function expectPicture(hand: Hand, seconds: number, clip: string, text: boolean): Promise<void> {
  // An edit's new picture is loaded behind the old one, up to 6 s with the playhead past the first clip (HfPlayer's PAINT_WAIT).
  await expect.poll(() => hand.page.locator("hyperframes-player").count(), { timeout: limit(15_000), message: "the edit's picture" }).toBe(1);
  await hand.goTo(seconds);
  await expect.poll(async () => { const p = await pictured(hand); return [p.clip, p.text > 0.005]; }, { timeout: 5000, message: `the picture at ${seconds} s` }).toEqual([clip, text]);
}

/** Kept for the ticket when HOMESTUDIO_E2E_SHOTS names a folder. */
async function shoot(hand: Hand, name: string): Promise<void> {
  const dir = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await hand.page.screenshot({ path: path.join(dir, `${name}.png`) });
}

it("a text dragged over a cut is one text on the timeline and in the picture on both sides, and one Undo puts it back", async () => {
  const hand = await open("over");
  const seeded = await drawn(hand);
  expect(seeded).toMatchObject([{ words: "HELLO THERE", from: 1, to: 2.5 }]);
  await expectPicture(hand, 2, "red", true);
  await expectPicture(hand, 4.4, "green", false);

  await dragText(hand, "HELLO THERE", 2.25, "middle", () => shoot(hand, "held-over-the-cut"));
  const [over, ...none] = await drawn(hand);
  expect(none).toEqual([]);
  expect(over!.from).toBeGreaterThan(3);
  expect(over!.from).toBeLessThan(3.5);
  expect(over!.to - over!.from).toBeCloseTo(1.5, 1);
  const kept = await pieces(hand);
  expect(kept.map((p) => [p.slot, p.words])).toEqual([["red", "HELLO THERE"], ["green", "HELLO THERE"]]);
  expect(kept[0]!.from).toBeCloseTo(over!.from, 1);
  expect([kept[0]!.to, kept[1]!.from]).toEqual([4, 4]);
  expect(kept[1]!.to).toBeCloseTo(over!.to, 1);

  await expectPicture(hand, 2, "red", false);
  await expectPicture(hand, 3.8, "red", true);
  await shoot(hand, "before-the-cut");
  await expectPicture(hand, 4.2, "green", true);
  await shoot(hand, "after-the-cut");
  await expectPicture(hand, 5.5, "green", false);

  // What the engine kept is drawn the same on a fresh page.
  await hand.reload();
  expect((await drawn(hand)).map(({ words, from, to }) => ({ words, from, to }))).toEqual([{ words: "HELLO THERE", from: over!.from, to: over!.to }]);
  await hand.undo();
  await hand.saved();
  expect(await drawn(hand)).toMatchObject([{ words: "HELLO THERE", from: 1, to: 2.5 }]);
  expect(hand.sent).toEqual(["PATCH elements/times", "POST undo"]);
});

it("a text over a cut is trimmed, moved, given other words and deleted as one", async () => {
  const hand = await open("as-one");
  // Its end out over the cut.
  await dragText(hand, "HELLO THERE", 2.5, "end");
  const [long] = await drawn(hand);
  expect(long!.from).toBe(1);
  expect(long!.to).toBeCloseTo(5, 0);
  expect((await pieces(hand)).map((p) => p.slot)).toEqual(["red", "green"]);

  // Held by the part of it on the second clip, and wholly onto that clip.
  await dragText(hand, "HELLO THERE", 3.6);
  expect(await drawn(hand)).toHaveLength(1);
  expect((await pieces(hand)).map((p) => p.slot)).toEqual(["green"]);
  await hand.undo();
  await hand.saved();
  expect(await drawn(hand)).toMatchObject([{ words: "HELLO THERE", from: long!.from, to: long!.to }]);

  await block(hand, "HELLO THERE").click();
  const words = hand.page.locator("textarea").filter({ visible: true }).first();
  await expect.poll(() => words.inputValue()).toBe("HELLO THERE");
  await words.fill("OTHER WORDS");
  await words.blur();
  await hand.saved();
  await shoot(hand, "changed-as-one");
  expect((await drawn(hand)).map((b) => b.words)).toEqual(["OTHER WORDS"]);
  expect((await pieces(hand)).map((p) => p.words)).toEqual(["OTHER WORDS", "OTHER WORDS"]);

  await block(hand, "OTHER WORDS").click();
  await hand.press("Delete");
  await hand.saved();
  expect(await drawn(hand)).toEqual([]);
  expect(await pieces(hand)).toEqual([]);
  await hand.undo();
  await hand.saved();
  expect((await drawn(hand)).map((b) => b.words)).toEqual(["OTHER WORDS"]);
  expect(await pieces(hand)).toHaveLength(2);
});

it("two picked texts move together, each over its own cut, in one edit; and they stay picked", async () => {
  const hand = await open("two", true);
  await block(hand, "HELLO THERE").click();
  await block(hand, "AND MORE").click({ modifiers: ["Shift"] });
  await dragText(hand, "AND MORE", 2.4);
  const [a, b, ...none] = await drawn(hand);
  expect(none).toEqual([]);
  expect([a!.words, b!.words]).toEqual(["HELLO THERE", "AND MORE"]);
  expect([a!.picked, b!.picked]).toEqual([true, true]);
  expect(b!.from - a!.from).toBeCloseTo(5, 1);
  expect(a!.from).toBeGreaterThan(3);
  expect((await pieces(hand)).map((p) => [p.slot, p.words])).toEqual([["red", "HELLO THERE"], ["green", "HELLO THERE"], ["green", "AND MORE"], ["blue", "AND MORE"]]);
  await shoot(hand, "two-together");
  expect(hand.sent).toEqual(["PATCH elements/times"]);
  await hand.undo();
  await hand.saved();
  expect(await drawn(hand)).toMatchObject([{ from: 1, to: 2.5 }, { from: 6, to: 7 }]);
});

it("a clip put in between makes two texts of it", async () => {
  const hand = await open("apart");
  await dragText(hand, "HELLO THERE", 2.25);
  expect(await drawn(hand)).toHaveLength(1);
  await hand.dragClip(2, 1);
  await hand.saved();
  expect((await hand.kept()).clips.map((c) => c.key)).toEqual(["red", "blue", "green"]);
  const two = await drawn(hand);
  expect(two.map((b) => b.words)).toEqual(["HELLO THERE", "HELLO THERE"]);
  expect([two[0]!.to, two[1]!.from]).toEqual([4, 10]);
});
