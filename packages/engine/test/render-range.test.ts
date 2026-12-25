import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { BrandKit, CaptionGroup } from "@homestudio/contract/api";
import { captionsHtml, type CaptionWord } from "../src/compositions/captions";
import { dropCaptionWords, openFramed, rangeRoot, restyleCaptions, shiftMedia, windable, windCues, windMedia, writeRangeRoot } from "../src/compositions/render-range";
import { captionStyleFor } from "../src/looks";

const ROOT = `<!doctype html>
<html>
  <body>
    <div id="root" data-composition-id="demo" data-start="0" data-duration="20" data-width="1920" data-height="1080">
      <div id="a" data-composition-id="a" data-composition-src="compositions/a.html" data-start="0" data-duration="5" data-track-index="0"></div>
      <div id="b" data-composition-id="b" data-composition-src="compositions/b.html" data-start="5" data-duration="5.4" data-track-index="1"></div>
      <div id="c" data-composition-id="c" data-composition-src="compositions/c.html" data-start="10" data-duration="5" data-track-index="0"></div>
      <div id="d" data-composition-id="d" data-composition-src="compositions/d.html" data-start="c" data-duration="5" data-track-index="1"></div>
      <audio id="music" src="audio/music.mp3" data-start="0" data-duration="20" data-fade-in="1" data-track-index="9"></audio>
      <audio id="sting" src="audio/sting.wav" data-start="1" data-duration="1" data-track-index="10"></audio>
      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-track-kind="captions" data-start="0" data-duration="20" data-track-index="5"></div>
    </div>
    <script>
      window.__timelines["demo"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;

const clip = (html: string, id: string) => new RegExp(`<[a-z]+[^>]*\\sid="${id}"[^>]*>`).exec(html)?.[0] ?? null;
const attr = (tag: string | null, name: string) => (tag ? (new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null) : null);

describe("rangeRoot", () => {
  it("starts on the scene playing at from, moves what plays earlier, and lasts to `to`", () => {
    const { html, start, wound } = rangeRoot(ROOT, { from: 7, to: 17 });
    // b plays at 7 s, so the range root starts at b's start; what's before from is cut off afterwards.
    expect(start).toBe(5);
    expect(attr(clip(html, "root"), "data-duration")).toBe("12");
    expect(attr(clip(html, "b"), "data-start")).toBe("0");
    expect(attr(clip(html, "c"), "data-start")).toBe("5");
    // A start said after another clip becomes a number, moved the same.
    expect(attr(clip(html, "d"), "data-start")).toBe("10");
    // Sound that began earlier starts at 0, on from where it had got to, its length what is left and its fade-in done.
    const music = clip(html, "music");
    expect(attr(music, "data-start")).toBe("0");
    expect(attr(music, "data-media-start")).toBe("5");
    expect(attr(music, "data-duration")).toBe("15");
    expect(attr(music, "data-fade-in")).toBe("0");
    // What ends by from goes.
    expect(clip(html, "a")).toBeNull();
    expect(clip(html, "sting")).toBeNull();
    // The caption track crosses the start: it starts at 0 and plays a copy wound on by 5 s.
    expect(clip(html, "captions")).toContain('data-composition-src="homestudio-made/range/compositions/captions.html"');
    expect(attr(clip(html, "captions"), "data-start")).toBe("0");
    expect(attr(clip(html, "captions"), "data-duration")).toBe("15");
    expect(wound).toEqual([{ src: "compositions/captions.html", id: "captions", by: 5 }]);
    // So is the root's own timeline.
    expect(html).toMatch(/var id = "demo", by = 5,[\s\S]*<\/script>\s*<\/body>/);
  });

  it("drops what starts at or after `to`", () => {
    const { html } = rangeRoot(ROOT, { from: 0, to: 5 });
    expect(clip(html, "a")).not.toBeNull();
    expect(clip(html, "b")).toBeNull();
    expect(clip(html, "c")).toBeNull();
  });

  it("from a scene's start, starts there", () => {
    const { html, start } = rangeRoot(ROOT.replace('data-start="5" data-duration="5.4"', 'data-start="5" data-duration="5"'), { from: 10, to: 20 });
    expect(start).toBe(10);
    expect(attr(clip(html, "c"), "data-start")).toBe("0");
    expect(clip(html, "b")).toBeNull();
  });

  it("starts on the earlier of two scenes that overlap at from, as a scene held past its cut for a transition does", () => {
    // b's host runs to 10.4, so at 10 both b and c play.
    const { html, start } = rangeRoot(ROOT, { from: 10, to: 20 });
    expect(start).toBe(5);
    expect(attr(clip(html, "b"), "data-start")).toBe("0");
    expect(attr(clip(html, "c"), "data-start")).toBe("5");
  });

  it("with no scene playing at from, starts at from itself", () => {
    const { start } = rangeRoot(ROOT.replace('data-start="5" data-duration="5.4"', 'data-start="6" data-duration="4"'), { from: 5.5, to: 9 });
    expect(start).toBe(5.5);
  });
});

// One long scene of footage, as a stack of a whole camera makes it, and the file it plays.
const LONG = `<html><body>
  <div id="root" data-composition-id="demo" data-start="0" data-duration="2700" data-width="1080" data-height="1920">
    <div id="camera-1" data-composition-id="camera-1" data-composition-src="compositions/camera-1.html" data-start="0" data-duration="2700" data-track-index="0"></div>
    <audio id="voice" src="audio/voice.m4a" data-start="0" data-duration="2700" data-media-start="50" data-track-index="10"></audio>
  </div>
  <script>window.__timelines["demo"] = gsap.timeline({ paused: true });</script>
</body></html>`;
const LONG_FILE = `<template id="camera-1">
  <div id="camera-1-root" data-composition-id="camera-1" data-start="0" data-duration="2700">
    <video id="camera-1-footage" src="refs/library/mic/camera-1.mp4" data-start="0" data-media-start="30" muted playsinline></video>
    <script>window.__timelines["camera-1"] = gsap.timeline({ paused: true });</script>
  </div>
</template>`;

describe("a scene that began long before from", () => {
  it("is wound, not started on: the range root starts at from and cuts nothing off", () => {
    const { html, start, wound } = rangeRoot(LONG, { from: 700, to: 720 }, () => true);
    expect(start).toBe(700);
    expect(attr(clip(html, "root"), "data-duration")).toBe("20");
    expect(clip(html, "camera-1")).toContain('data-composition-src="homestudio-made/range/compositions/camera-1.html"');
    expect(attr(clip(html, "camera-1"), "data-start")).toBe("0");
    expect(attr(clip(html, "camera-1"), "data-duration")).toBe("2000");
    expect(wound).toEqual([{ src: "compositions/camera-1.html", id: "camera-1", by: 700 }]);
    expect(attr(clip(html, "voice"), "data-start")).toBe("0");
    expect(attr(clip(html, "voice"), "data-media-start")).toBe("750");
    expect(attr(clip(html, "voice"), "data-duration")).toBe("2000");
  });

  it("is started on when its file can't be wound, or the head is short", () => {
    expect(rangeRoot(LONG, { from: 700, to: 720 }).start).toBe(0);
    expect(rangeRoot(LONG, { from: 8, to: 20 }, () => true).start).toBe(0);
  });
});

describe("windMedia", () => {
  it("starts footage that began earlier at 0, its media start on by what it skipped, at its rate", () => {
    const out = windMedia(LONG_FILE, 700);
    expect(attr(clip(out, "camera-1-footage"), "data-start")).toBe("0");
    expect(attr(clip(out, "camera-1-footage"), "data-media-start")).toBe("730");
    const fast = windMedia('<video id="v" data-start="0" data-media-start="0" data-playback-rate="2" data-duration="50"></video>', 10);
    expect(attr(clip(fast, "v"), "data-media-start")).toBe("20");
    expect(attr(clip(fast, "v"), "data-duration")).toBe("40");
  });

  it("moves footage that starts later earlier, and leaves what it can't read", () => {
    expect(attr(clip(windMedia('<audio id="a" data-start="15"></audio>', 10), "a"), "data-start")).toBe("5");
    expect(clip(windMedia('<audio id="a" data-start="other"></audio>', 10), "a")).toBe('<audio id="a" data-start="other">');
  });

  it("windable: footage on plain numbers and no scene of its own", () => {
    expect(windable(LONG_FILE)).toBe(true);
    expect(windable(`${LONG_FILE}<div data-composition-src="compositions/inner.html"></div>`)).toBe(false);
    expect(windable('<video id="v" data-start="other"></video>')).toBe(false);
  });

  it("windable: not a scene with cue elements or an Auto framing path, which would be shifted twice (ticket 325)", () => {
    // A recording's scene as it is written (a data track script and the cue runtime) can still be wound.
    expect(windable(`${LONG_FILE}<script src="refs/composition/c/shots/camera-1/data.js"></script><script src="hyper/cues.js"></script><script>window.__timelines["camera-1"] = window.homestudioCues.timeline("camera-1");</script>`)).toBe(true);
    expect(windable(`${LONG_FILE}<div id="camera-1-zoom" class="clip cue" data-cue="zoom" data-start="2" data-duration="3"></div>`)).toBe(false);
    expect(windable(`${LONG_FILE}<script>window.homestudioCues.frame("camera-1", [], 2700);</script>`)).toBe(false);
    expect(windable(LONG_FILE.replace("<video ", '<video data-hs-frame="0" '))).toBe(false);
  });
});

describe("a range opens on its framing (433)", () => {
  const key = (id: string, start: number, duration: number, blend = 0.9) => `<div id="${id}" class="clip cue" data-cue="zoom" data-start="${start}" data-duration="${duration}" data-camera="frame" data-target="P1" data-blend="${blend}"></div>`;
  it("snaps the blend of the key still blending at the first frame to its end", () => {
    const out = windCues(key("k1", 10, 5) + key("k2", 99.7, 10) + key("k3", 105, 5), 100);
    expect(attr(clip(out, "k2"), "data-start")).toBe("-0.3");
    expect(attr(clip(out, "k2"), "data-blend")).toBe("0");
    expect(attr(clip(out, "k1"), "data-blend")).toBe("0.9");
    expect(attr(clip(out, "k3"), "data-blend")).toBe("0.9");
  });

  it("opens on a key that starts just after the first frame, from 0 and without a blend", () => {
    const out = openFramed(key("k1", -4, 4.3) + key("k2", 0.3, 5) + key("k3", 5.3, 5));
    expect([attr(clip(out, "k2"), "data-start"), attr(clip(out, "k2"), "data-duration"), attr(clip(out, "k2"), "data-blend")]).toEqual(["0", "5.3", "0"]);
    expect(attr(clip(out, "k1"), "data-blend")).toBe("0.9");
    expect(attr(clip(out, "k3"), "data-start")).toBe("5.3");
    // Other cues, and a text without keys, are left as they are.
    const caption = '<div id="c1" class="clip cue" data-cue="caption" data-start="0.2" data-duration="1"></div>';
    expect(openFramed(caption)).toBe(caption);
  });

  it("opens on the second it is given: a scene played from its start, its head cut off (436)", () => {
    const pulled = openFramed(key("k1", 4.12, 3.18, 3.18) + key("k2", 7.3, 2.59, 0.35) + key("k3", 9.89, 0.6), 7);
    expect([attr(clip(pulled, "k2"), "data-start"), attr(clip(pulled, "k2"), "data-duration"), attr(clip(pulled, "k2"), "data-blend")]).toEqual(["7", "2.89", "0"]);
    expect(attr(clip(pulled, "k1"), "data-blend")).toBe("3.18");
    // With none starting just after, the key on there is at its view from the scene's second it opens on.
    const snapped = openFramed(key("k1", 4.12, 3.18, 3.18) + key("k2", 7.3, 2.59, 0.35), 6);
    expect(attr(clip(snapped, "k1"), "data-blend")).toBe("0");
    expect(attr(clip(snapped, "k2"), "data-start")).toBe("7.3");
  });
});

describe("writeRangeRoot", () => {
  it("writes <entry>.range.html and each wound copy, and says what to cut and what to remove", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.1080x1920.html"), ROOT);
    await writeFile(
      path.join(folder, "compositions/captions.html"),
      `<template id="captions">\n  <div id="captions-root" data-composition-id="captions">\n    <script>\n      window.__timelines["captions"] = gsap.timeline({ paused: true });\n    </script>\n  </div>\n</template>\n`,
    );
    const made = await writeRangeRoot(folder, "index.1080x1920.html", { from: 7, to: 12 });
    expect(made).toEqual({ entry: "index.1080x1920.range.html", head: 2, files: ["homestudio-made/range/compositions/captions.html", "index.1080x1920.range.html"] });
    expect(existsSync(path.join(folder, made.entry))).toBe(true);
    const copy = readFileSync(path.join(folder, "homestudio-made/range/compositions/captions.html"), "utf8");
    // Wound inside the scene's element, after the script that makes its timeline.
    expect(copy).toMatch(/gsap\.timeline\(\{ paused: true \}\);\s*<\/script>\s*<script>[\s\S]*var id = "captions", by = 5,[\s\S]*<\/script>\s*<\/div>\s*<\/template>/);
  });

  it("winds a long scene's file, so the render plays only the range's footage", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.html"), LONG);
    await writeFile(path.join(folder, "compositions/camera-1.html"), LONG_FILE);
    const made = await writeRangeRoot(folder, "index.html", { from: 700, to: 720 });
    expect(made).toEqual({ entry: "index.range.html", head: 0, files: ["homestudio-made/range/compositions/camera-1.html", "index.range.html"] });
    const copy = readFileSync(path.join(folder, "homestudio-made/range/compositions/camera-1.html"), "utf8");
    expect(copy).toContain('data-media-start="730"');
    expect(copy).toMatch(/var id = "camera-1", by = 700,/);
    // The scene's own file is untouched.
    expect(readFileSync(path.join(folder, "compositions/camera-1.html"), "utf8")).toBe(LONG_FILE);
  });

  it("rebases a scene the cue runtime plays with camera keys: footage and keys from the range's 0, its timeline not wound (ticket 432)", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.html"), LONG);
    const keyed = LONG_FILE.replace(
      /<script>.*<\/script>/,
      '<script src=".hyper/homestudio-cues.js"></script><script>window.__timelines["camera-1"] = window.homestudioCues.timeline("camera-1");</script>' +
        '<div id="camera-1-camera-1" class="clip cue" data-cue="zoom" data-start="650" data-duration="58" data-camera="frame" data-target="P1" data-blend="0.6"></div>' +
        '<div id="camera-1-camera-2" class="clip cue" data-cue="zoom" data-start="708" data-duration="30" data-camera="wide" data-blend="0.6"></div>',
    );
    expect(windable(keyed)).toBe(true);
    await writeFile(path.join(folder, "compositions/camera-1.html"), keyed);
    const made = await writeRangeRoot(folder, "index.html", { from: 700, to: 720 });
    // Wound, not started on: nothing to cut off, the render reads only the range's frames.
    expect(made.head).toBe(0);
    const copy = readFileSync(path.join(folder, "homestudio-made/range/compositions/camera-1.html"), "utf8");
    expect(attr(clip(copy, "camera-1-footage"), "data-media-start")).toBe("730");
    // The key before the range stays before 0 (it sets the starting view); the one inside moves with the footage.
    expect(attr(clip(copy, "camera-1-camera-1"), "data-start")).toBe("-50");
    expect(attr(clip(copy, "camera-1-camera-2"), "data-start")).toBe("8");
    // The runtime places frames from the wound media start: winding its timeline too would shift them twice.
    expect(copy).not.toMatch(/var id = "camera-1", by = /);
  });

  it("plays each recording a range's shifts name that much later in its file, wound or not, its own files untouched (two-new-shows 437)", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    const room = LONG.replace("</audio>", '</audio>\n    <audio id="room" src="audio/room.m4a" data-start="0" data-duration="2700" data-media-start="0.01" data-hs-recording="mic/room.wav" data-track-index="11"></audio>');
    await writeFile(path.join(folder, "index.html"), room);
    await writeFile(path.join(folder, "compositions/camera-1.html"), LONG_FILE);
    const shifts = { "mic/camera-1.mp4": -0.018, "mic/room.wav": -0.02 };
    // Wound: the camera's copy is on by the range's 700 s, less 18 ms; the room sound by 700 s less 20 ms, never before its file's start.
    let made = await writeRangeRoot(folder, "index.html", { from: 700, to: 720, shifts });
    expect(readFileSync(path.join(folder, "homestudio-made/range/compositions/camera-1.html"), "utf8")).toContain('data-media-start="729.982"');
    const root = readFileSync(path.join(folder, made.entry), "utf8");
    expect(attr(clip(root, "room"), "data-media-start")).toBe("699.99");
    expect(attr(clip(root, "voice"), "data-media-start")).toBe("750");
    // Not wound (the range starts on the scene): a shifted copy all the same.
    made = await writeRangeRoot(folder, "index.html", { from: 5, to: 20, shifts });
    expect(made.files).toContain("homestudio-made/range/compositions/camera-1.html");
    expect(readFileSync(path.join(folder, made.entry), "utf8")).toContain('data-composition-src="homestudio-made/range/compositions/camera-1.html"');
    expect(readFileSync(path.join(folder, "homestudio-made/range/compositions/camera-1.html"), "utf8")).toContain('data-media-start="29.982"');
    expect(attr(clip(readFileSync(path.join(folder, made.entry), "utf8"), "room"), "data-media-start")).toBe("0");
    expect(readFileSync(path.join(folder, "compositions/camera-1.html"), "utf8")).toBe(LONG_FILE);
    // No shifts, nothing moved.
    expect(shiftMedia(LONG_FILE, undefined)).toBe(LONG_FILE);
    expect(shiftMedia(LONG_FILE, { "mic/other.mp4": 1 })).toBe(LONG_FILE);
  });

  it("opens a scene it starts on, the head cut off, framed at the range's first frame (436), its own file untouched", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.html"), LONG);
    const keyed = LONG_FILE.replace(
      /<script>.*<\/script>/,
      '<script src=".hyper/homestudio-cues.js"></script><script>window.__timelines["camera-1"] = window.homestudioCues.timeline("camera-1");</script>' +
        '<div id="camera-1-camera-1" class="clip cue" data-cue="zoom" data-start="2" data-duration="5.3" data-camera="frame" data-target="P1" data-blend="0"></div>' +
        '<div id="camera-1-camera-2" class="clip cue" data-cue="zoom" data-start="7.3" data-duration="30" data-camera="frame" data-target="P2" data-blend="0.35"></div>',
    );
    await writeFile(path.join(folder, "compositions/camera-1.html"), keyed);
    const made = await writeRangeRoot(folder, "index.html", { from: 7, to: 12 });
    expect(made).toEqual({ entry: "index.range.html", head: 7, files: ["homestudio-made/range/compositions/camera-1.html", "index.range.html"] });
    const root = readFileSync(path.join(folder, made.entry), "utf8");
    expect(attr(clip(root, "camera-1"), "data-composition-src")).toBe("homestudio-made/range/compositions/camera-1.html");
    const copy = readFileSync(path.join(folder, "homestudio-made/range/compositions/camera-1.html"), "utf8");
    // The pan 0.3 s in is on from the range's first frame, without a blend; the footage plays from the scene's start.
    expect([attr(clip(copy, "camera-1-camera-2"), "data-start"), attr(clip(copy, "camera-1-camera-2"), "data-blend")]).toEqual(["7", "0"]);
    expect(attr(clip(copy, "camera-1-footage"), "data-media-start")).toBe("30");
    expect(readFileSync(path.join(folder, "compositions/camera-1.html"), "utf8")).toBe(keyed);
  });

  it("starts on the scene when its file isn't there to wind", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-"));
    await writeFile(path.join(folder, "index.html"), LONG);
    expect((await writeRangeRoot(folder, "index.html", { from: 700, to: 720 })).head).toBe(700);
  });
});

describe("a range dressed in a look (514)", () => {
  const BRAND: BrandKit = {
    id: "cellar-club",
    name: "Cellar Club",
    tagline: "Springfield's pop-up comedy club",
    colours: { background: "#6A1FE0", backgroundTo: "#A0208F", title: "#FF4FD8", shadow: "#5E17EB", text: "#FFFFFF" },
    fonts: { display: "Archivo Black", text: "Archivo" },
    savedAt: "2026-11-08T00:00:00.000Z",
  };
  const WORDS: CaptionWord[] = [
    { id: "v:w0", text: "Hello", start: 8, end: 8.4 },
    { id: "v:w1", text: "there", start: 8.4, end: 8.9 },
    { id: "v:w2", text: "later", start: 18, end: 18.5 },
  ];
  const GROUPS: CaptionGroup[] = [
    { id: "v:w0", start: 8, end: 9.5, words: ["v:w0", "v:w1"], text: "" },
    { id: "v:w2", start: 18, end: 19.1, words: ["v:w2"], text: "" },
  ];
  const SIZE = { width: 1920, height: 1080 };
  const PLAIN = captionsHtml(GROUPS, WORDS, { words: true }, SIZE, 20);
  const HOST = { "data-track-kind": "captions", "data-composition-src": "compositions/captions.html", "data-reveal": "words" };

  async function folderOf(): Promise<string> {
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-look-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.html"), ROOT.replace('data-track-index="5"', 'data-track-index="5" data-reveal="words"'));
    await writeFile(path.join(folder, "compositions/captions.html"), PLAIN);
    return folder;
  }

  it("restyleCaptions writes the captions file again in the style, as captionsHtml would have with it", () => {
    const style = captionStyleFor(BRAND);
    expect(restyleCaptions(PLAIN, HOST, style)).toBe(captionsHtml(GROUPS, WORDS, { words: true, style }, SIZE, 20));
  });

  it("with no end card: the captions in the brand's style and its fonts on the root, the length the range's alone", async () => {
    const folder = await folderOf();
    const made = await writeRangeRoot(folder, "index.html", { from: 7, to: 17, look: { brand: BRAND.id } }, { brand: BRAND, card: null, picture: null });
    const root = readFileSync(path.join(folder, made.entry), "utf8");
    expect(attr(clip(root, "root"), "data-duration")).toBe("12");
    expect(root).toContain('data-look="fonts"');
    expect(root).toContain('font-family: "Archivo Black"');
    expect(JSON.parse(attr(clip(root, "captions"), "data-caption-style")!.replace(/&quot;/g, '"'))).toEqual(captionStyleFor(BRAND));
    expect(root).not.toContain("hs-range-look-end");
    // What plays on past `to` is cut there by the render's end, as today.
    expect(attr(clip(root, "captions"), "data-duration")).toBe("15");
    const copy = readFileSync(path.join(folder, "homestudio-made/range/compositions/captions.html"), "utf8");
    expect(copy).toContain('font-family: "Archivo Black"');
    expect(copy).toContain(".word[data-lit=\"1\"] { color: #FF4FD8; }");
    expect(copy).toContain('data-lit="0"');
    // The source's own file is untouched.
    expect(readFileSync(path.join(folder, "compositions/captions.html"), "utf8")).toBe(PLAIN);
  });

  it("with an end card: the brand's card after the range's end, the render that much longer, and nothing of the range under it", async () => {
    const folder = await folderOf();
    const picture = path.join(folder, "brand.png");
    await writeFile(picture, "png");
    const own = '<template id="{{slot}}"><div id="{{slot}}-root" data-composition-id="{{slot}}" data-start="0" data-duration="{{seconds}}" data-width="{{width}}" data-height="{{height}}"><img src="{{picture}}"></div></template>';
    const made = await writeRangeRoot(folder, "index.html", { from: 7, to: 17, look: { brand: BRAND.id, endSeconds: 4 } }, { brand: BRAND, card: own, picture });
    const root = readFileSync(path.join(folder, made.entry), "utf8");
    // The range root starts at b's 5 s: the range is 12 s of it, the card 4 s after.
    expect(attr(clip(root, "root"), "data-duration")).toBe("16");
    const card = clip(root, "hs-range-look-end");
    expect([attr(card, "data-start"), attr(card, "data-duration"), attr(card, "data-composition-src")]).toEqual(["12", "4", "homestudio-made/range/hs-range-look-end.html"]);
    // Last in the root, so it paints over the rest.
    expect(root.indexOf("hs-range-look-end")).toBeGreaterThan(root.indexOf('id="captions"'));
    expect(readFileSync(path.join(folder, "homestudio-made/range/hs-range-look-end.html"), "utf8")).toBe(own.replace(/\{\{slot\}\}/g, "hs-range-look-end").replace("{{seconds}}", "4").replace("{{width}}", "1920").replace("{{height}}", "1080").replace("{{picture}}", "homestudio-made/range/look/brand.png"));
    expect(readFileSync(path.join(folder, "homestudio-made/range/look/brand.png"), "utf8")).toBe("png");
    expect(made.files).toEqual(expect.arrayContaining(["homestudio-made/range/look/brand.png", "homestudio-made/range/hs-range-look-end.html"]));
    // The captions, the music and the scene playing at `to` end there; what came after the range stays after the card.
    expect(attr(clip(root, "captions"), "data-duration")).toBe("12");
    expect(attr(clip(root, "music"), "data-duration")).toBe("12");
    expect(Number(attr(clip(root, "c"), "data-start")) + Number(attr(clip(root, "c"), "data-duration"))).toBe(10);
    expect(Number(attr(clip(root, "d"), "data-start")) + Number(attr(clip(root, "d"), "data-duration"))).toBe(12);
  });

  it("the stock end card when the brand has none of its own, its picture beside it", async () => {
    const folder = await folderOf();
    const picture = path.join(folder, "brand.png");
    await writeFile(picture, "png");
    await writeRangeRoot(folder, "index.html", { from: 7, to: 17, look: { brand: BRAND.id, endSeconds: 2 } }, { brand: BRAND, card: null, picture });
    const card = readFileSync(path.join(folder, "homestudio-made/range/hs-range-look-end.html"), "utf8");
    expect(card).toContain('data-look="end"');
    expect(card).toContain('src="homestudio-made/range/look/brand.png"');
  });

  it("a range without a look renders as today, and one with a look isn't rendered undressed", async () => {
    const folder = await folderOf();
    const plain = await writeRangeRoot(folder, "index.html", { from: 7, to: 17 });
    const root = readFileSync(path.join(folder, plain.entry), "utf8");
    expect(root).toBe(rangeRoot(readFileSync(path.join(folder, "index.html"), "utf8"), { from: 7, to: 17 }).html);
    expect(readFileSync(path.join(folder, "homestudio-made/range/compositions/captions.html"), "utf8")).not.toContain("Archivo");
    await expect(writeRangeRoot(folder, "index.html", { from: 7, to: 17, look: { brand: BRAND.id } })).rejects.toThrow(/cellar-club/);
  });

  it("dropCaptionWords removes taken-out words and emptied groups, honours host data-start, and runs before restyleCaptions in writeRangeRoot", async () => {
    const words: CaptionWord[] = [
      { id: "v:w0", text: "Hello", start: 8, end: 8.4 },
      { id: "v:w1", text: "stumble", start: 8.4, end: 8.9 },
      { id: "v:w2", text: "there", start: 9.0, end: 9.4 },
      { id: "v:w3", text: "gone", start: 13, end: 13.5 },
      { id: "v:w4", text: "after", start: 18, end: 18.5 },
    ];
    const groups: CaptionGroup[] = [
      { id: "cg-0", start: 8, end: 10, words: ["v:w0", "v:w1", "v:w2"], text: "" },
      { id: "cg-1", start: 13, end: 14, words: ["v:w3"], text: "" },
      { id: "cg-2", start: 18, end: 19, words: ["v:w4"], text: "" },
    ];
    const plain = captionsHtml(groups, words, { words: true }, SIZE, 20);

    // Drops v:w1 (mid 8.65) and v:w3 (mid 13.25 -> empties cg-1).
    const trimmed = dropCaptionWords(plain, HOST, [{ from: 8.4, to: 8.9 }, { from: 12.8, to: 13.8 }]);
    const transcript = JSON.parse(/^\s*const TRANSCRIPT = (.*);$/m.exec(trimmed)![1]!) as CaptionWord[];
    expect(transcript.map((w) => w.id)).toEqual(["v:w0", "v:w2", "v:w4"]);
    expect(trimmed).toContain('id="captions-cg-0"');
    expect(trimmed).not.toContain('id="captions-cg-1"');
    expect(trimmed).toContain('id="captions-cg-2"');
    expect(trimmed).not.toContain("stumble");
    expect(trimmed).not.toContain("gone");

    // Non-zero host data-start shifts the check by `- data-start`.
    const shifted = dropCaptionWords(plain, { ...HOST, "data-start": "5" }, [{ from: 7.9, to: 8.6 }]);
    const shiftedIds = (JSON.parse(/^\s*const TRANSCRIPT = (.*);$/m.exec(shifted)![1]!) as CaptionWord[]).map((w) => w.id);
    expect(shiftedIds).not.toContain("v:w3");
    expect(shiftedIds).toEqual(["v:w0", "v:w1", "v:w2", "v:w4"]);

    // No matching word leaves the file untouched.
    expect(dropCaptionWords(plain, HOST, [{ from: 50, to: 55 }])).toBe(plain);

    // writeRangeRoot drops taken-out words both without a look and before restyling with a look, leaving the source untouched.
    const folder = await mkdtemp(path.join(tmpdir(), "homestudio-range-out-"));
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.html"), ROOT.replace('data-track-index="5"', 'data-track-index="5" data-reveal="words"'));
    await writeFile(path.join(folder, "compositions/captions.html"), plain);

    await writeRangeRoot(folder, "index.html", { from: 7, to: 19, out: [{ from: 8.4, to: 8.9 }, { from: 12.8, to: 13.8 }] });
    const bareCopy = readFileSync(path.join(folder, "homestudio-made/range/compositions/captions.html"), "utf8");
    expect(bareCopy).not.toContain("stumble");
    expect(bareCopy).not.toContain("gone");
    expect(bareCopy).toContain("Hello");
    expect(bareCopy).toContain("after");

    await writeRangeRoot(
      folder,
      "index.html",
      { from: 7, to: 19, out: [{ from: 8.4, to: 8.9 }, { from: 12.8, to: 13.8 }], look: { brand: BRAND.id } },
      { brand: BRAND, card: null, picture: null },
    );
    const dressedCopy = readFileSync(path.join(folder, "homestudio-made/range/compositions/captions.html"), "utf8");
    expect(dressedCopy).not.toContain("stumble");
    expect(dressedCopy).not.toContain("gone");
    expect(dressedCopy).toContain('font-family: "Archivo Black"');
    expect(readFileSync(path.join(folder, "compositions/captions.html"), "utf8")).toBe(plain);
  });
});
