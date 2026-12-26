// Recordings from Media and files from the computer put on the timeline by hand (editor-by-hand 837): dragged to any place in the main
// row, a row above or a sound row, or put in at the playhead with the plus. The studio's own engine keeps every edit, and each is held to what it kept.
// A photo goes in the same ways, for 5 seconds without sound (839).
// And a recording looked at over the picture before it goes in (838): only the part marked with I and O is put on the timeline.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import type { Browser } from "playwright-core";
import type { CompositionDetail } from "@homestudio/contract/api";
import { type Block, Hand, limit, machineLoad, recordingOf, say, seedEdit, SMOOTH } from "./hand";
import { launch } from "./screen";
import { call, ffmpeg, run, writeTranscript } from "./studio";

const studio = inject("studio");
const TUNE = "hand/tune.mp3";
/** Photos taller than the video: magenta at the top, cyan at the bottom. One is in Media, one only on the computer. */
const PHOTO = "hand/photo.jpg";
const SNAP = () => path.join(studio.root, "snap.jpg");
/** Eight seconds, each with its own colour and tone (300 Hz and 100 more each second), so a part of it is known by what it shows and sounds like. */
const STEPS = "hand/steps.mp4";
const COLORS = ["0xff0000", "0x00ff00", "0x0000ff", "0xffff00", "0xff00ff", "0x00ffff", "0xffffff", "0x808080"];
const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
let browser: Browser;
beforeAll(async () => {
  browser = await launch();
  await seedEdit(studio, "media-first", 3);
  if (!existsSync(path.join(studio.root, "store", "library", STEPS))) {
    const made = path.join(studio.root, "steps.mp4");
    const inputs = COLORS.flatMap((c, k) => ["-f", "lavfi", "-i", `color=c=${c}:size=320x180:rate=30:duration=1`, "-f", "lavfi", "-i", `sine=frequency=${300 + 100 * k}:duration=1`]);
    const graph = `${COLORS.map((_, k) => `[${2 * k}:v][${2 * k + 1}:a]`).join("")}concat=n=8:v=1:a=1[v][a]`;
    run(ffmpeg(), ["-loglevel", "error", "-y", ...inputs, "-filter_complex", graph, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-g", "15", "-pix_fmt", "yuv420p", "-c:a", "aac", made], studio.root, "Making steps.mp4");
    await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: "hand", name: "steps.mp4" })}`, new Blob([new Uint8Array(readFileSync(made))]), "video/mp4");
    writeTranscript(studio.root, STEPS, 8, WORDS);
  }
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=magenta:size=600x400", "-f", "lavfi", "-i", "color=c=cyan:size=600x400", "-filter_complex", "vstack", "-frames:v", "1", SNAP()], studio.root, "Making snap.jpg");
  await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: "hand", name: "photo.jpg" })}`, new Blob([new Uint8Array(readFileSync(SNAP()))]), "image/jpeg");
  if (existsSync(path.join(studio.root, "store", "library", TUNE))) return;
  const made = path.join(studio.root, "tune.mp3");
  run(ffmpeg(), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=3", made], studio.root, "Making tune.mp3");
  await call(studio.url, "POST", `library/recordings?${new URLSearchParams({ folder: "hand", name: "tune.mp3" })}`, new Blob([new Uint8Array(readFileSync(made))]), "audio/mpeg");
  writeTranscript(studio.root, TUNE, 3, []);
});
afterAll(async () => {
  await browser?.close();
});

const MAIN = ["red 0-4", "green 4-9", "blue 9-15"];
/** What each block is, by its colour or tune, whatever the page called it: "green 4-9". */
const lies = (b: Pick<Block, "key" | "from" | "to">) => `${/red|green|blue|tune|photo|snap/.exec(b.key)?.[0] ?? b.key} ${Number(b.from.toFixed(1))}-${Number(b.to.toFixed(1))}`;

async function open(name: string): Promise<Hand> {
  await seedEdit(studio, `media-${name}`, 3);
  const hand = await Hand.on(browser, studio, `media-${name}`);
  await expectRows(hand, MAIN);
  return hand;
}
/** The screen and the engine both say these clips, these sounds (the clips' own when unsaid) and these above. */
async function expectRows(hand: Hand, main: string[], sounds = main, above: string[] = []): Promise<void> {
  await hand.saved();
  const want = { main, above, sounds: [...sounds].sort() };
  for (const r of [await hand.rows(), await hand.kept()]) expect({ main: r.clips.map(lies), above: r.above.map((b) => `${lies(b)} row ${b.row}`), sounds: r.sounds.map(lies).sort() }).toEqual(want);
  expect(await hand.page.locator("[data-stand-in], [data-landing]").count()).toBe(0);
  expect(await hand.page.evaluate(() => String(getSelection()))).toBe("");
}
const mediaRow = (hand: Hand, recording: string) => hand.page.locator(`[data-recording="${recording}"]`);
/** Where to take hold of a recording: on its name, where a drag used to pick text. */
async function nameOf(hand: Hand, recording: string): Promise<{ x: number; y: number }> {
  const name = mediaRow(hand, recording).locator(`[title="${recording}"]`);
  await name.scrollIntoViewIfNeeded();
  const r = (await name.boundingBox())!;
  return { x: r.x + 5, y: r.y + r.height / 2 };
}
/** A moment of the timeline on screen, in the middle of the main row. */
async function spot(hand: Hand, seconds: number): Promise<{ x: number; y: number }> {
  const { clips } = await hand.rows();
  const scale = (clips.at(-1)!.right + 2 - clips[0]!.left) / clips.at(-1)!.to;
  const box = (await hand.page.locator("[data-main-row]").boundingBox())!;
  return { x: clips[0]!.left + seconds * scale, y: box.y + box.height / 2 };
}
const soundRow = async (hand: Hand, n: number) => {
  const row = hand.page.locator(`[data-sound-row="${n}"]`);
  await row.scrollIntoViewIfNeeded();
  const b = (await row.boundingBox())!;
  return b.y + b.height / 2;
};
async function shoot(hand: Hand, name: string): Promise<void> {
  const to = process.env.HOMESTUDIO_E2E_SHOTS;
  if (!to) return;
  mkdirSync(to, { recursive: true });
  await hand.page.screenshot({ path: path.join(to, `media-${name}.png`) });
}

/** Files of the computer held over the page, as the browser says it: their events, one every few dozen ms, until they're let go. */
async function dragFiles(hand: Hand, files: string[], to: { x: number; y: number }, held?: () => Promise<unknown>, end: "drop" | "leave" = "drop"): Promise<void> {
  const data = files.map((f) => ({ name: path.basename(f), type: f.endsWith(".jpg") ? "image/jpeg" : f.endsWith(".mp3") ? "audio/mpeg" : f.endsWith(".txt") ? "text/plain" : "video/mp4", bytes: existsSync(f) ? readFileSync(f).toString("base64") : "" }));
  await hand.page.evaluate(
    ({ data, to }) => {
      const carried = new DataTransfer();
      for (const f of data) carried.items.add(new File([Uint8Array.from(atob(f.bytes), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      const tell = (type: string) => document.elementFromPoint(to.x, to.y)!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: to.x, clientY: to.y, dataTransfer: carried }));
      const over = setInterval(() => tell("dragover"), 40);
      (window as unknown as { __let: (type: string) => void }).__let = (type) => {
        clearInterval(over);
        tell(type);
      };
    },
    { data, to },
  );
  await hand.page.waitForTimeout(250);
  await held?.();
  await hand.page.evaluate((type) => (window as unknown as { __let: (type: string) => void }).__let(type), end === "drop" ? "drop" : "dragleave");
}
const fileOf = (name: string) => path.join(studio.root, "store", "library", recordingOf(name as "red"));

it("a recording dragged between two clips lands at the line with its sound, one step back with Undo", async () => {
  const hand = await open("between");
  const [from, to] = [await nameOf(hand, recordingOf("green")), await spot(hand, 8)];
  const landed = await hand.timed(() =>
    hand.drag(from, to, async () => {
      // Drawn as it would land: the line, the recording at its length, blue made room for.
      expect(await hand.page.locator("[data-landing]").count()).toBe(1);
      expect(await hand.page.locator('[data-stand-in="green.mp4"]').count()).toBe(1);
      await expect.poll(async () => (await hand.rows()).clips.map(lies)).toEqual(["red 0-4", "green 4-9", "blue 14-20"]);
      expect(await hand.page.evaluate(() => String(getSelection()))).toBe("");
      await shoot(hand, "between");
    }),
  );
  say(`a recording let go between two clips: on screen in ${landed.ms.toFixed(0)} ms, ${machineLoad()}`);
  await expectRows(hand, ["red 0-4", "green 4-9", "green 9-14", "blue 14-20"]);
  expect(hand.sent).toEqual(["POST recordings"]);
  await hand.undo();
  await expectRows(hand, MAIN);
});

it("two files from the computer dragged to the start land there in order, as one Undo, the editor in use meanwhile", async () => {
  const hand = await open("files");
  // Each held back at the engine's door, so what is drawn meanwhile can be seen.
  let through = () => {};
  const gate = new Promise<void>((done) => (through = done));
  await hand.page.route("**/api/library/recordings?**", async (route) => {
    if (route.request().method() === "POST") await gate;
    await route.continue();
  });
  await dragFiles(hand, [fileOf("blue"), fileOf("red")], await spot(hand, 0.5), async () => {
    expect(await hand.page.locator("[data-landing]").count()).toBe(1);
    await shoot(hand, "files-held");
  });
  const standIns = hand.page.locator("[data-stand-in]");
  await expect.poll(() => standIns.evaluateAll((all) => all.map((el) => el.getAttribute("data-stand-in"))), { timeout: limit(5000) }).toEqual(["blue.mp4", "red.mp4"]);
  expect(await standIns.getByRole("progressbar").count()).toBe(2);
  await shoot(hand, "files-coming");
  // Another edit goes through while they come in.
  await hand.pick(2);
  await hand.press("Delete");
  await expect.poll(async () => (await hand.kept()).clips.map(lies), { timeout: limit(10_000) }).toEqual(["red 0-4", "green 4-9"]);
  expect(await standIns.count()).toBe(2);
  through();
  await expect.poll(() => standIns.count(), { timeout: limit(30_000) }).toBe(0);
  await expectRows(hand, ["blue 0-6", "red 6-10", "red 10-14", "green 14-19"]);
  await shoot(hand, "files-in");
  expect(hand.sent).toEqual(["POST delete", "POST recordings"]);
  await hand.undo();
  await expectRows(hand, ["red 0-4", "green 4-9"]);
});

it("a recording goes in a row above, and a sound in a sound row", async () => {
  const hand = await open("rows");
  const at = await spot(hand, 5);
  await hand.drag(await nameOf(hand, recordingOf("red")), { x: at.x, y: at.y - 45 }, async () => {
    // Rested over the main row: a row opens there.
    await expect.poll(() => hand.page.locator('[data-above-row="1"] [data-stand-in="red.mp4"]').count()).toBe(1);
    await shoot(hand, "above");
  });
  await hand.saved();
  const [up] = (await hand.kept()).above;
  expect(up).toMatchObject({ row: 1 });
  expect(Math.abs(up!.from - 5)).toBeLessThan(0.3);
  const above = `red ${Number(up!.from.toFixed(1))}-${Number(up!.to.toFixed(1))}`;
  await expectRows(hand, MAIN, [...MAIN, above], [`${above} row 1`]);

  // The row under the last one, which makes a new track.
  const from = await nameOf(hand, TUNE);
  const next = 1 + (await hand.page.locator("[data-sound-row]").evaluateAll((all) => Math.max(...all.slice(0, -1).map((el) => Number(el.getAttribute("data-sound-row"))))));
  const y = await soundRow(hand, next);
  await hand.drag(from, { x: (await spot(hand, 6)).x, y }, async () => {
    expect(await hand.page.locator(`[data-sound-row="${next}"] [data-stand-in="tune.mp3"]`).count()).toBe(1);
    await shoot(hand, "sound");
  });
  await hand.saved();
  const tune = (await hand.kept()).sounds.find((s) => s.key.startsWith("tune"))!;
  expect(Math.abs(tune.from - 6)).toBeLessThan(0.3);
  await expectRows(hand, MAIN, [...MAIN, above, lies(tune)], [`${above} row 1`]);
  expect(await hand.page.locator(`[data-sound-row="${next}"] [data-clip-button]`).count()).toBe(1);
  expect(hand.sent).toEqual(["POST recordings", "POST recordings"]);
});

it("the plus puts a recording in at the playhead, and several picked go in together, in Media's order", async () => {
  const hand = await open("plus");
  await hand.goTo(4.5);
  await mediaRow(hand, recordingOf("blue")).getByRole("button", { name: "Add blue.mp4 at the playhead" }).click();
  await expectRows(hand, ["red 0-4", "blue 4-10", "green 10-15", "blue 15-21"]);
  await hand.undo();
  await expectRows(hand, MAIN);

  await mediaRow(hand, recordingOf("red")).locator(".sr-only, [title]").first().click();
  await hand.page.keyboard.down("Meta");
  await mediaRow(hand, recordingOf("green")).locator("[title]").first().click();
  await hand.page.keyboard.up("Meta");
  expect(await hand.page.locator("[data-picked]").count()).toBe(2);
  const end = await spot(hand, 14);
  await hand.drag(await nameOf(hand, recordingOf("red")), end, () => shoot(hand, "several"));
  await expectRows(hand, [...MAIN, "green 15-20", "red 20-24"]);
  expect(hand.sent).toEqual(["POST recordings", "POST undo", "POST recordings"]);
});

it("a photo from Media and a photo file from the computer go in between two clips, whole over a soft copy, and are made longer and split", async () => {
  const hand = await open("photo");
  await hand.drag(await nameOf(hand, PHOTO), await spot(hand, 8), async () => {
    expect(await hand.page.locator('[data-stand-in="photo.jpg"]').count()).toBe(1);
    await expect.poll(async () => (await hand.rows()).clips.map(lies)).toEqual(["red 0-4", "green 4-9", "blue 14-20"]);
    await shoot(hand, "photo-held");
  });
  await expectRows(hand, ["red 0-4", "green 4-9", "photo 9-14", "blue 14-20"], MAIN.map((m) => m.replace("9-15", "14-20")));
  await dragFiles(hand, [SNAP()], await spot(hand, 3.5));
  await expect.poll(() => hand.page.locator("[data-stand-in]").count(), { timeout: limit(30_000) }).toBe(0);
  await expect.poll(async () => (await hand.kept()).clips.length, { timeout: limit(30_000) }).toBe(5);
  const sounds = ["red 0-4", "green 9-14", "blue 19-25"];
  await expectRows(hand, ["red 0-4", "snap 4-9", "green 9-14", "photo 14-19", "blue 19-25"], sounds);
  expect(hand.sent).toEqual(["POST recordings", "POST recordings"]);

  // Its picture: whole in the middle, its top over its bottom, and darker and soft beside it.
  await hand.goTo(6);
  await expect.poll(async () => [near(await pictured(hand, 0.5, 0.2), "0xff00ff"), near(await pictured(hand, 0.5, 0.8), "0x00ffff")], { timeout: limit(10_000) }).toEqual([true, true]);
  const [r, g, b] = (await pictured(hand, 0.1, 0.2)) as [number, number, number];
  expect(r > 60 && r < 200 && b > 60 && b < 200 && g < 60, `beside it: ${[r, g, b]}`).toBe(true);
  await shoot(hand, "photo-in");

  // Its right edge goes on past any length of its own; then it is cut in two.
  await hand.trim(1, "end", 6, () => shoot(hand, "photo-longer"));
  await hand.saved();
  const long = (await hand.kept()).clips[1]!;
  expect(long.to - long.from).toBeGreaterThan(9.5);
  await hand.goTo(8);
  await hand.press("s");
  await hand.saved();
  await expect.poll(async () => (await hand.kept()).clips.filter((c) => c.key.includes("snap")).length).toBe(2);
});

it("a photo looked at is shown still, with nothing to play or mark, and Enter puts it in at the playhead", async () => {
  const hand = await open("photo-look");
  await hand.goTo(4);
  const at = await nameOf(hand, PHOTO);
  await hand.page.mouse.click(at.x, at.y);
  const picture = preview(hand).locator("img");
  await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.complete && i.naturalHeight), { timeout: limit(10_000) }).toBe(800);
  for (const key of ["Space", "l", "k", "i", "o", "Home", "Shift+Period"]) await hand.press(key);
  expect(await preview(hand).locator("[data-preview-length]").textContent()).toBe("0:05.0");
  expect(await preview(hand).locator("video, [data-preview-bar], [data-preview-part]").count()).toBe(0);
  await shoot(hand, "photo-look");
  await hand.press("Enter");
  await expect.poll(() => preview(hand).count()).toBe(0);
  await expectRows(hand, ["red 0-4", "photo 4-9", "green 9-14", "blue 14-20"], ["red 0-4", "green 9-14", "blue 14-20"]);
});

it("Escape, letting go elsewhere and files that leave put nothing in and send nothing", async () => {
  const hand = await open("escape");
  const [from, to] = [await nameOf(hand, recordingOf("green")), await spot(hand, 8)];
  await hand.drag(from, to, () => hand.press("Escape"));
  await expectRows(hand, MAIN);
  await hand.drag(from, to, async () => {
    await hand.page.mouse.move(from.x + 40, from.y);
    await expect.poll(() => hand.page.locator("[data-stand-in]").count()).toBe(0);
  });
  await expectRows(hand, MAIN);
  await dragFiles(hand, [fileOf("red")], to, undefined, "leave");
  await expectRows(hand, MAIN);
  // What the library can't take is said, by the timeline.
  await dragFiles(hand, ["notes.txt"], to);
  await hand.page.getByText("notes.txt isn't footage").waitFor({ timeout: limit(5000) });
  await expectRows(hand, MAIN);
  expect(hand.sent).toEqual([]);
});

const preview = (hand: Hand) => hand.page.locator("[data-recording-preview]");
const videoTime = (hand: Hand) => preview(hand).locator("video").evaluate((v: HTMLVideoElement) => v.currentTime);
/** A click on the recording in Media opens it over the picture. */
async function look(hand: Hand): Promise<void> {
  const at = await nameOf(hand, STEPS);
  await hand.page.mouse.click(at.x, at.y);
  await expect.poll(() => preview(hand).locator("video").evaluate((v: HTMLVideoElement) => v.readyState), { timeout: limit(10_000) }).toBeGreaterThanOrEqual(2);
}
/** I at 3 s and O at 5 s, got to by the keys. */
async function markTwoSeconds(hand: Hand): Promise<void> {
  await hand.press("Home");
  for (let i = 0; i < 9; i++) await hand.press("Shift+Period");
  await hand.press("i");
  for (let i = 0; i < 6; i++) await hand.press("Shift+Period");
  await hand.press("o");
  await expect.poll(() => preview(hand).locator("[data-preview-length]").textContent()).toBe("0:03.0 – 0:05.0 · 2.0 s");
  expect(await preview(hand).locator("[data-preview-part]").count()).toBe(1);
}
const playheadShown = (hand: Hand) => hand.page.evaluate(() => [...document.querySelectorAll("span.text-primary")].map((el) => el.textContent ?? "").find((t) => /^\d\d+:\d\d:\d\d$/.test(t)));
/** The pitch, in Hz, of a second of the sound the composition plays for a clip, read from the file it was given. */
async function pitch(hand: Hand, file: string, from: number): Promise<number> {
  const res = await fetch(`${studio.url}/api/compositions/${hand.name}/files/audio/${encodeURIComponent(file)}`);
  expect(res.status).toBe(200);
  const at = path.join(studio.root, `heard-${path.basename(file)}`);
  writeFileSync(at, Buffer.from(await res.arrayBuffer()));
  const r = spawnSync(ffmpeg(), ["-loglevel", "error", "-ss", String(from + 0.25), "-t", "0.5", "-i", at, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1 << 20 });
  const samples = new Int16Array(new Uint8Array(r.stdout).buffer);
  let rises = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i - 1]! < 0 && samples[i]! >= 0) rises++;
  return (rises * 8000) / samples.length;
}
/** The colour of a spot of the composition's picture, shares of its width and height, as red, green and blue. */
async function pictured(hand: Hand, x = 0.5, y = 1 / 3): Promise<number[]> {
  const box = (await hand.page.locator("hyperframes-player").last().boundingBox())!;
  const shot = await hand.page.screenshot({ clip: { x: box.x + box.width * x - 2, y: box.y + box.height * y, width: 4, height: 4 } });
  const r = spawnSync(ffmpeg(), ["-loglevel", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: shot });
  return [...r.stdout.subarray(0, 3)];
}
const near = (rgb: number[], hex: string) => rgb.every((v, i) => Math.abs(v - parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16)) < 60);

it("a recording looked at plays with Space and J K L, and I and O mark a part that Enter puts in at the playhead: that picture and that sound", async () => {
  const hand = await open("look");
  await hand.goTo(4);
  await look(hand);
  expect(await preview(hand).locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);

  // Space plays and pauses, L plays on, K stops, J goes back.
  await hand.press("Space");
  await expect.poll(() => videoTime(hand)).toBeGreaterThan(0.3);
  await hand.press("Space");
  const stopped = await videoTime(hand);
  await hand.page.waitForTimeout(200);
  expect(await videoTime(hand)).toBe(stopped);
  await hand.press("l");
  await expect.poll(() => videoTime(hand)).toBeGreaterThan(stopped + 0.3);
  await hand.press("k");
  const on = await videoTime(hand);
  await hand.press("j");
  await expect.poll(() => videoTime(hand)).toBeLessThan(on - 0.2);
  await hand.press("k");
  // A word of the recording goes to where it is said.
  await preview(hand).getByRole("button", { name: "four", exact: true }).click();
  await expect.poll(() => videoTime(hand)).toBeCloseTo(1.5, 1);

  await markTwoSeconds(hand);
  await shoot(hand, "look");
  expect(hand.sent).toEqual([]);
  await hand.press("Enter");
  await expect.poll(() => preview(hand).count()).toBe(0);
  await hand.saved();
  await expect.poll(async () => (await hand.kept()).clips.map((c) => Number((c.to - c.from).toFixed(2)))).toEqual([4, 2, 5, 6]);
  expect(hand.sent).toEqual(["POST recordings"]);
  const d = await call<CompositionDetail>(studio.url, "GET", `compositions/${hand.name}`);
  const added = d.shotsInOrder[1]!;
  expect(added.start).toBeCloseTo(4, 1);
  const sound = d.audio.clips.find((c) => Math.abs(c.start - added.start) < 0.05)!;
  expect(sound.duration).toBeCloseTo(2, 1);
  // Seconds 3 and 4 of the recording: 600 and 700 Hz, yellow and magenta.
  const from = sound.mediaStart ?? 0;
  expect(Math.abs((await pitch(hand, sound.file, from)) - 600)).toBeLessThan(15);
  expect(Math.abs((await pitch(hand, sound.file, from + 1)) - 700)).toBeLessThan(15);
  await hand.goTo(4.5);
  await expect.poll(async () => near(await pictured(hand), COLORS[3]!), { timeout: limit(10_000) }).toBe(true);
  await hand.goTo(5.5);
  await expect.poll(async () => near(await pictured(hand), COLORS[4]!), { timeout: limit(10_000) }).toBe(true);
  await shoot(hand, "look-added");
});

it("the marked part is dragged from the picture to between two clips", async () => {
  const hand = await open("look-drag");
  await look(hand);
  await markTwoSeconds(hand);
  const box = (await preview(hand).locator("[data-preview-picture]").boundingBox())!;
  await hand.drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, await spot(hand, 8), async () => {
    expect(await hand.page.locator("[data-landing]").count()).toBe(1);
    expect(await hand.page.locator('[data-stand-in="steps.mp4"]').count()).toBe(1);
    await shoot(hand, "look-drag");
  });
  await expect.poll(() => preview(hand).count()).toBe(0);
  await hand.saved();
  await expect.poll(async () => (await hand.kept()).clips.map((c) => Number((c.to - c.from).toFixed(2)))).toEqual([4, 5, 2, 6]);
  expect((await hand.kept()).sounds.map((s) => Number((s.to - s.from).toFixed(1)))).toEqual([4, 5, 2, 6]);
  expect(hand.sent).toEqual(["POST recordings"]);
});

it("Escape leaves the recording with the playhead and the picked clip as they were", async () => {
  const hand = await open("look-escape");
  await hand.goTo(6);
  await hand.pick(2);
  await hand.saved();
  const before = { playhead: await playheadShown(hand), picked: (await hand.rows()).clips.map((c) => c.picked) };
  expect(before.picked).toEqual([false, false, true]);
  await look(hand);
  await hand.press("Space");
  await expect.poll(() => videoTime(hand)).toBeGreaterThan(0.3);
  await markTwoSeconds(hand);
  // The edit's own keys do nothing meanwhile.
  await hand.press("Delete");
  await hand.press("Escape");
  await expect.poll(() => preview(hand).count()).toBe(0);
  expect({ playhead: await playheadShown(hand), picked: (await hand.rows()).clips.map((c) => c.picked) }).toEqual(before);
  await expectRows(hand, MAIN);
  expect(hand.sent).toEqual([]);
});

it("inside a scene, the plus and Enter refuse as a drag does, and the recording looked at keeps its mark", async () => {
  await seedEdit(studio, "media-look-inside", 3);
  await call(studio.url, "POST", "compositions/media-look-inside/scenes/group", { slots: ["red", "green"] });
  const hand = await Hand.on(browser, studio, "media-look-inside");
  await hand.page.locator('[data-clip]').first().dblclick();
  await expect.poll(() => hand.page.url(), { timeout: limit(5000) }).toContain("in=");
  await hand.saved();
  const refused = hand.page.getByText("Go out of this scene first");

  await mediaRow(hand, STEPS).getByRole("button", { name: "Add steps.mp4 at the playhead" }).click();
  await refused.waitFor({ timeout: limit(5000) });
  await look(hand);
  await markTwoSeconds(hand);
  await hand.press("Enter");
  await refused.waitFor({ timeout: limit(5000) });
  await shoot(hand, "look-inside");
  expect(await preview(hand).locator("[data-preview-length]").textContent()).toBe("0:03.0 – 0:05.0 · 2.0 s");
  expect(hand.sent).toEqual([]);
});

it("a drag from Media keeps the page smooth, with 30 clips", async () => {
  await seedEdit(studio, "media-smooth", 30);
  const hand = await Hand.on(browser, studio, "media-smooth");
  const from = await nameOf(hand, recordingOf("green"));
  const { clips } = await hand.rows();
  const y = (await spot(hand, 1)).y;
  const s = await hand.smoothness(() => hand.drag(from, { x: clips[Math.min(6, clips.length - 1)]!.left, y }, undefined, 60));
  say(`a recording dragged over 30 clips: ${s.moving.toFixed(0)} of ${s.idle.toFixed(0)} frames a second, ${machineLoad()}`);
  expect(s.share).toBeGreaterThanOrEqual(SMOOTH);
});
