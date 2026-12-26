// An edit by hand shows the moment it is made, and edits made faster than the engine saves them are all kept (editor-by-hand 829).
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import { type Block, Hand, limit, machineLoad, say, seedEdit } from "./hand";
import { launch } from "./screen";

const studio = inject("studio");
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

async function open(name: string, clips: number): Promise<Hand> {
  await seedEdit(studio, `instant-${name}`, clips);
  return Hand.on(browser, studio, `instant-${name}`);
}

const times = (blocks: Pick<Block, "key" | "from" | "to">[]) => blocks.map((b) => `${b.key} ${b.from.toFixed(2)}-${b.to.toFixed(2)}`);
const lengths = (blocks: Pick<Block, "key" | "from" | "to">[]) => blocks.map((b) => [b.key, Number((b.to - b.from).toFixed(1))]);
const pause = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
/** How often "saving" is written on the page. */
const saving = (hand: Hand) => hand.page.getByText("saving", { exact: true }).count();

/** Once these changes are sent and saved, and the page opened again, it shows what it showed before, and the engine keeps the same. */
async function expectKept(hand: Hand, sent: string[] | number): Promise<void> {
  const all = typeof sent === "number" ? sent : sent.length;
  // Counted, not only quiet: on a busy machine a save may be answered well before the next one goes out.
  await expect.poll(() => hand.sent.length, { timeout: limit(60_000) }).toBe(all);
  await hand.saved(60_000);
  if (typeof sent !== "number") expect(hand.sent).toEqual(sent);
  const shown = await hand.rows();
  await hand.reload();
  const [again, kept] = [await hand.rows(), await hand.kept()];
  expect(times(again.clips)).toEqual(times(shown.clips));
  expect(times(again.sounds)).toEqual(times(shown.sounds));
  expect(times(kept.clips)).toEqual(times(shown.clips));
}

it("a trim, a split, a delete and a speed show within 50 ms of letting go, the median of five, with saving a second slower", async () => {
  const hand = await open("fast", 12);
  await hand.slowSaving(1000);
  const took: Record<"trim" | "split" | "delete" | "speed", number[]> = { trim: [], split: [], delete: [], speed: [] };
  for (let i = 0; i < 5; i++) {
    const count = (await hand.rows()).clips.length;
    took.trim.push((await hand.timed(() => hand.trim(i, "end", -1))).ms);

    const clip = (await hand.rows()).clips[i]!;
    await hand.goTo((clip.from + clip.to) / 2);
    const split = await hand.timed(() => hand.press("s"));
    expect(split.rows.clips).toHaveLength(count + 1);
    took.split.push(split.ms);

    await hand.pick(i + 1);
    const gone = await hand.timed(() => hand.tool("Delete"));
    expect(gone.rows.clips).toHaveLength(count);
    took.delete.push(gone.ms);

    await hand.pick(i);
    const was = (await hand.rows()).clips[i]!;
    await hand.typeSpeed(2);
    const sped = await hand.timed(() => hand.press("Enter"));
    expect(sped.rows.clips[i]!.to - was.from).toBeCloseTo((was.to - was.from) / 2, 1);
    took.speed.push(sped.ms);
  }
  const median = (ms: number[]) => [...ms].sort((a, b) => a - b)[2]!;
  for (const [what, ms] of Object.entries(took)) say(`hand: a ${what} shows ${Math.round(median(ms))} ms after letting go, of ${ms.map(Math.round).join(", ")} (${machineLoad()})`);
  expect(hand.sent).toHaveLength(20);
  for (const [what, ms] of Object.entries(took)) expect(median(ms), what).toBeLessThanOrEqual(limit(50));
}, limit(180_000));

it("ten edits 60 ms apart are all there after a reload", async () => {
  const hand = await open("ten", 11);
  const { mouse, keyboard } = hand.page;
  const { clips } = await hand.rows();
  // The playhead inside the fourth clip, the fifth picked.
  await hand.goTo(clips[3]!.from + 2);
  await hand.pick(4);
  await hand.saved();
  // Slower than the hand, so most are still to be sent as the last is made.
  await hand.slowSaving(300);
  const y = (await hand.page.locator(`button[data-clip="${clips[0]!.key}"]`).boundingBox())!.y + 20;
  const button = (await hand.page.getByRole("button", { name: "Delete", exact: true }).first().boundingBox())!;
  /** A second off the end of a clip where it is now: the row is drawn wider as it gets shorter. */
  const trim = (i: number) => async () => {
    const clip = (await hand.rows()).clips.find((c) => c.key === clips[i]!.key)!;
    const [x, second] = [clip.right - 3, (clip.right + 2 - clip.left) / (clip.to - clip.from)];
    // No waiting for a frame: a quick hand.
    await mouse.move(x, y);
    await mouse.down();
    await mouse.move(x - second, y, { steps: 2 });
    await mouse.up();
  };
  const remove = () => mouse.click(button.x + button.width / 2, button.y + button.height / 2);
  const edits = [trim(9), trim(8), trim(7), trim(6), trim(5), remove, () => keyboard.press("s"), trim(2), trim(1), trim(0)];
  // When each is let go, by the page's own clock.
  await hand.page.evaluate(() => {
    const at: number[] = ((window as unknown as { __made: number[] }).__made = []);
    for (const type of ["pointerup", "keydown"]) window.addEventListener(type, (e) => at.push(e.timeStamp), true);
  });
  const start = Date.now();
  for (const [i, edit] of edits.entries()) {
    await pause(start + i * 60 - Date.now());
    await edit();
  }
  const sent = hand.sent.length;
  const at = await hand.page.evaluate(() => (window as unknown as { __made: number[] }).__made);
  say(`hand: ten edits, ${at.slice(1).map((t, i) => Math.round(t - at[i]!)).join(", ")} ms apart, ${sent} of them sent by the last (${machineLoad()})`);
  expect(at).toHaveLength(10);
  expect(sent).toBeLessThan(6);
  await expectKept(hand, 10);
  const now = (await hand.rows()).clips;
  const was = (i: number) => clips[i]!.to - clips[i]!.from;
  const [split, half] = [now[3]!, now[4]!];
  expect(now.map((c) => c.key)).toEqual([...clips.slice(0, 4).map((c) => c.key), half.key, ...clips.slice(5).map((c) => c.key)]);
  expect(split.to - split.from + half.to - half.from).toBeCloseTo(was(3), 1);
  for (const i of [0, 1, 2, 5, 6, 7, 8, 9]) expect(Math.abs(now[i]!.to - now[i]!.from - (was(i) - 1)), clips[i]!.key).toBeLessThan(0.25);
  expect(now[10]!.to - now[10]!.from).toBeCloseTo(was(10), 1);
  expect(hand.sent).toHaveLength(10);
}, limit(120_000));

it("a clip split and its new half deleted 60 ms later, with saving a second slower: only that half is gone after a reload", async () => {
  const hand = await open("half", 3);
  await hand.goTo(6);
  await hand.slowSaving(1000);
  await hand.press("s");
  await pause(60);
  await hand.pick(2);
  await hand.tool("Delete");
  const left = ["red 0.00-4.00", "green 4.00-6.00", "blue 6.00-12.00"];
  expect(times((await hand.rows()).clips)).toEqual(left);
  // Both were made before the engine had the first.
  expect(hand.sent).toEqual(["POST scenes/green/split"]);
  await expectKept(hand, ["POST scenes/green/split", "POST delete"]);
  expect(times((await hand.rows()).clips)).toEqual(left);
});

it("saving is said only after a second, and closing the tab before it is saved asks first", async () => {
  const hand = await open("asks", 3);
  await hand.slowSaving(2500);
  const asked: string[] = [];
  hand.page.on("dialog", (d) => {
    asked.push(d.type());
    void d.dismiss();
  });
  await hand.trim(0, "end", -1);
  const made = Date.now();
  expect(await saving(hand)).toBe(0);
  await hand.page.getByText("saving", { exact: true }).first().waitFor({ timeout: limit(5000) });
  expect(Date.now() - made).toBeGreaterThan(900);
  // Leaving by the page's own door: the question is the same as a closed tab's.
  await hand.page.evaluate(() => void setTimeout(() => location.reload()));
  await expect.poll(() => asked, { timeout: limit(5000) }).toEqual(["beforeunload"]);
  await hand.saved();
  expect(await saving(hand)).toBe(0);
  await hand.reload();
  expect(asked).toHaveLength(1);
  expect(lengths((await hand.rows()).clips)[1]).toEqual(["green", 5]);
});
