import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppliedLook, BrandKit, BrandKitList, CompositionDetail, CutRangeAnswer, ProducerSummary, ProjectsAnswer, SaveBrandKit } from "@homestudio/contract/api";
import { captionsHtml, captionStyleOf, overridesOf } from "../src/compositions/captions";
import { STYLESHEET } from "../src/compositions/project";
import { ConfigError, resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

// A busy machine (CI runners, a render beside it) stretches an engine start and its lint through npx; a hang still fails.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/**
 * Brand kits and the look made from one (prep-recipes#178): a kit is values in the store, and the look puts a title card,
 * the captions dressed in the brand, a tag over the footage and an end card on a composition as one change. A second
 * kit with other colours is a second set of values. Needs ffmpeg on PATH (the voice is a made sound, transcribed by a fake).
 */

let engine: Engine;
let store: string;
let sounds: string;
/** The fake producer's shots, where a rendered test puts a real clip. */
let shotsDir: string;

const asked = process.env.HOMESTUDIO_CLI_TESTS === "1";
// The suite gives each file a home of its own; the CLI's package cache and its browser live in the real one.
if (asked) process.env.HOME = userInfo().homedir;

const WORDS = [
  { id: "w0", text: "One", start: 0.2, end: 0.5 },
  { id: "w1", text: "two", start: 0.6, end: 0.9 },
  { id: "w2", text: "three.", start: 1.0, end: 1.3 },
];

/** Two kits that share nothing but their shape: the look has no colour, font or word of its own. */
const SHOW: SaveBrandKit = {
  name: "Night Owls",
  tagline: "Comedy after dark",
  colours: { background: "#F07B83", backgroundTo: "#E9418C", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" },
  fonts: { display: "Lilita One" },
  call: "Tickets: link in bio",
};
const OTHER: SaveBrandKit = {
  name: "Deep Blue Podcast",
  colours: { background: "#0B1D3A", title: "#7FD3E6", shadow: "#123456", text: "#F5F7FC" },
  fonts: { display: "Bebas Neue", text: "Inter" },
};

beforeAll(async () => {
  sounds = path.join(path.dirname(await makeStore()), "sounds");
  await mkdir(sounds, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:a=0.5:r=48000", "-ac", "1", path.join(sounds, "voice.wav")]);
});

beforeEach(async () => {
  const made = await makeProducer();
  shotsDir = made.shots;
  const dir = path.join(made.shots, "long");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
  await writeFile(path.join(dir, "clip.mp4"), "0123456789");
  await writeFile(path.join(dir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame }))));
  store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
  engine = await createEngine({ config, adapters: { fake: { create: () => fake } }, commitOf: async () => null, transcriber: async () => ({ model: "parakeet-tdt-0.6b-v3", words: WORDS }) });
});

afterEach(async () => {
  await engine.close();
});

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
const call = (method: Method, url: string, payload?: unknown, headers?: Record<string, string>) => engine.app.inject({ method, url, payload: payload as never, headers });
async function ok<T = CompositionDetail>(method: Method, url: string, payload?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await call(method, url, payload, headers);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}
const fileIn = (name: string, rel: string) => readFile(path.join(store, "compositions", name, rel), "utf8");
/** A tiny PNG's bytes: what a picture is is the store's to keep, not to read. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

/** A 3 s footage scene with a voice on A1 under it, its words heard: what cut_bits leaves. */
async function footage(name: string): Promise<CompositionDetail> {
  await ok("POST", "/api/compositions", { name, shots: [{ producer: "t", shot: "long" }], width: 1080, height: 1080 });
  await ok("PATCH", `/api/compositions/${name}/audio/tracks/1`, { voice: true });
  await ok("POST", `/api/compositions/${name}/audio/files?name=voice.wav&track=1&start=0`, await readFile(path.join(sounds, "voice.wav")), { "content-type": "audio/wav" });
  for (let i = 0; i < 800; i++) {
    const d = await ok("GET", `/api/compositions/${name}`);
    if (d.audio.files.find((f) => f.file === "voice.wav")?.transcript.state === "done" && d.captions) return d;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("The transcript never settled.");
}

describe("brand kits", () => {
  it("are made, read, listed, written over and given a picture through their routes", async () => {
    expect((await ok<BrandKitList>("GET", "/api/brands")).brands).toEqual([]);
    const made = await call("PUT", "/api/brands/night-owls", SHOW);
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json()).toMatchObject({ id: "night-owls", name: "Night Owls", tagline: "Comedy after dark", fonts: { display: "Lilita One" } });
    expect(JSON.parse(await readFile(path.join(store, "brands", "night-owls.json"), "utf8"))).toMatchObject({ colours: SHOW.colours });

    const pictured = await ok<BrandKit>("PUT", "/api/brands/night-owls/picture", PNG, { "content-type": "image/png" });
    expect(pictured.picture).toBe("night-owls.png");
    const served = await call("GET", "/api/brands/night-owls/picture");
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toContain("image/png");
    expect(served.rawPayload.equals(PNG)).toBe(true);

    // Written over whole, it keeps its picture: that is its own route's.
    const again = await call("PUT", "/api/brands/night-owls", { ...SHOW, tagline: "Late and loud" });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ tagline: "Late and loud", picture: "night-owls.png" });
    await ok("PUT", "/api/brands/deep-blue", OTHER);
    expect((await ok<BrandKitList>("GET", "/api/brands")).brands.map((b) => b.id)).toEqual(["deep-blue", "night-owls"]);
    expect(await ok<BrandKit>("GET", "/api/brands/deep-blue")).toMatchObject({ name: "Deep Blue Podcast", fonts: { display: "Bebas Neue", text: "Inter" } });
  });

  it("refuse what could not be written into a stylesheet, an id that is no file name, and a brand there isn't", async () => {
    expect((await call("PUT", "/api/brands/x", { ...SHOW, colours: { ...SHOW.colours, title: "yellow" } })).statusCode).toBe(400);
    expect((await call("PUT", "/api/brands/x", { ...SHOW, fonts: { display: 'Evil"; } body { x' } })).statusCode).toBe(400);
    expect((await call("PUT", "/api/brands/Not%20An%20Id", SHOW)).statusCode).toBe(400);
    expect((await call("GET", "/api/brands/none")).statusCode).toBe(404);
    expect((await call("PUT", "/api/brands/none/picture", PNG, { "content-type": "image/png" })).statusCode).toBe(404);
    await ok("PUT", "/api/brands/x", SHOW);
    expect((await call("PUT", "/api/brands/x/picture", Buffer.from("hi"), { "content-type": "text/plain" })).statusCode).toBe(400);
    expect((await call("GET", "/api/brands/x/picture")).statusCode).toBe(404);
  });

  it("are never written over unkept: what a kit had goes to the trash, and an agent says replace to write over one (prep-recipes#181 D2)", async () => {
    const trash = () => readdir(path.join(store, ".trash", "brands")).catch(() => [] as string[]);
    const agent = { "x-homestudio-tool": "save_brand" };
    expect((await call("PUT", "/api/brands/night-owls", SHOW, agent)).statusCode).toBe(201);
    expect(await trash()).toEqual([]);
    await ok("PUT", "/api/brands/night-owls/picture", PNG, { "content-type": "image/png" });

    // An agent's guess at an id that is taken changes nothing.
    const refused = await call("PUT", "/api/brands/night-owls", { ...SHOW, name: "Someone Else" }, agent);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toContain("replace: true");
    expect((await ok<BrandKit>("GET", "/api/brands/night-owls")).name).toBe("Night Owls");

    // Said, it writes over, and the kit as it was is in the trash.
    expect((await call("PUT", "/api/brands/night-owls", { ...SHOW, tagline: "Later", replace: true }, agent)).statusCode).toBe(200);
    const kept = (await trash()).filter((f) => f.endsWith(".json"));
    expect(kept.length).toBeGreaterThan(0);
    const latest = JSON.parse(await readFile(path.join(store, ".trash", "brands", kept.sort().at(-1)!), "utf8")) as BrandKit;
    expect(latest.tagline).toBe("Comedy after dark");
    expect(await ok<BrandKit>("GET", "/api/brands/night-owls")).toMatchObject({ tagline: "Later", picture: "night-owls.png" });

    // The owner's page writes over without it; a new picture puts the old one in the trash, not away.
    expect((await call("PUT", "/api/brands/night-owls", { ...SHOW, tagline: "Owner's" })).statusCode).toBe(200);
    const jpeg = Buffer.from("ffd8ffe000104a464946", "hex");
    expect(await ok<BrandKit>("PUT", "/api/brands/night-owls/picture", jpeg, { "content-type": "image/jpeg" })).toMatchObject({ picture: "night-owls.jpg" });
    expect(existsSync(path.join(store, "brands", "night-owls.png"))).toBe(false);
    const pictures = (await trash()).filter((f) => f.endsWith(".png"));
    expect(pictures).toHaveLength(1);
    expect(await readFile(path.join(store, ".trash", "brands", pictures[0]!))).toEqual(PNG);
  });

  it("are held to the same rules as they are read, so a hand-edited kit can't put script in a stylesheet or name another file as its picture (prep-recipes#181 D1, D9)", async () => {
    await mkdir(path.join(store, "brands"), { recursive: true });
    // A kit as the studio wrote one, a picture beside it: read as it is.
    const kept = { id: "night-owls", name: "Night Owls", tagline: "English Comedy Show", colours: { background: "#F07B83", backgroundTo: "#E9418C", title: "#FFE51A", shadow: "#E9418C", text: "#FFFFFF" }, fonts: { display: "Lilita One" }, call: "Next show: link in bio", savedAt: "2026-10-27T08:44:03.801Z", picture: "night-owls.png" };
    await writeFile(path.join(store, "brands", "night-owls.json"), JSON.stringify(kept, null, 2));
    await writeFile(path.join(store, "brands", "night-owls.png"), PNG);
    expect(await ok<BrandKit>("GET", "/api/brands/night-owls")).toEqual(kept);
    expect((await call("GET", "/api/brands/night-owls/picture")).statusCode).toBe(200);

    // A colour that ends the declaration: refused whole, named, and off the list.
    await writeFile(path.join(store, "brands", "evil.json"), JSON.stringify({ ...SHOW, colours: { ...SHOW.colours, title: "red;}</style><script>alert(1)</script>" } }));
    const evil = await call("GET", "/api/brands/evil");
    expect(evil.statusCode).toBe(409);
    expect(evil.json().message).toContain("colours.title");
    expect((await ok<BrandKitList>("GET", "/api/brands")).brands.map((b) => b.id)).toEqual(["night-owls"]);
    await footage("dressed");
    expect((await call("POST", "/api/compositions/dressed/look", { brand: "evil" })).statusCode).toBe(409);
    expect(await fileIn("dressed", "index.html")).not.toContain("<script>alert");

    // A picture naming another store file is never served, nor taken away when a picture is put.
    await writeFile(path.join(store, "brands", "thief.json"), JSON.stringify({ ...SHOW, picture: "../compositions/dressed/index.html" }));
    expect((await ok<BrandKit>("GET", "/api/brands/thief")).picture).toBeUndefined();
    expect((await call("GET", "/api/brands/thief/picture")).statusCode).toBe(404);
    await ok("PUT", "/api/brands/thief/picture", PNG, { "content-type": "image/png" });
    expect(existsSync(path.join(store, "compositions", "dressed", "index.html"))).toBe(true);

    // No SVG: a picture served from the engine must not run script.
    expect((await call("PUT", "/api/brands/thief/picture", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), { "content-type": "image/svg+xml" })).statusCode).toBeGreaterThanOrEqual(400);
    await writeFile(path.join(store, "brands", "thief.svg"), "<svg/>");
    await writeFile(path.join(store, "brands", "thief.json"), JSON.stringify({ ...SHOW, picture: "thief.svg" }));
    expect((await call("GET", "/api/brands/thief/picture")).statusCode).toBe(404);
  });
});

describe("a look", () => {
  it("puts a title card, a dressed rail, a tag and an end card on a composition as one change, the sound moved with the picture", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await ok("PUT", "/api/brands/night-owls/picture", PNG, { "content-type": "image/png" });
    const before = await footage("bit");
    const scene = before.shotsInOrder[0]!.slot;
    const indexBefore = await fileIn("bit", "index.html");
    const captionsBefore = await fileIn("bit", "compositions/captions.html");

    const res = await call("POST", "/api/compositions/bit/look", { brand: "night-owls", title: "The bit about owls", performer: "Sam Example" });
    expect(res.statusCode, res.body).toBe(200);
    const looked = res.json() as AppliedLook;
    expect(looked).toMatchObject({ brand: { id: "night-owls", name: "Night Owls" }, title: "look-title", end: "look-end", captions: true, shifted: 1.5 });
    const d = looked.composition;
    expect(d.shotsInOrder.map((s) => s.slot)).toEqual(["look-title", scene, "look-end"]);
    expect(d.shotsInOrder.map((s) => s.seconds)).toEqual([1.5, 3, 2.5]);
    expect(d.shotsInOrder[1]!.start).toBe(1.5);
    expect(d.shotsInOrder[1]!.overlays).toEqual([expect.objectContaining({ slot: looked.tag, block: "look-tag", at: 0, seconds: 3 })]);
    // The voice starts with its picture, and the captions with the voice.
    expect(d.audio.clips.map((c) => c.start)).toEqual([1.5]);
    expect(d.captions!.groups[0]!.start).toBeCloseTo(1.62, 2);

    const title = await fileIn("bit", "compositions/look-title.html");
    expect(title).toContain('data-look="title"');
    expect(title).toContain("Comedy after dark");
    expect(title).toContain("The bit about owls");
    expect(title).toContain("#FFE51A");
    expect(title).toContain('"Lilita One"');
    const end = await fileIn("bit", "compositions/look-end.html");
    expect(end).toContain('src="look/night-owls.png"');
    expect(end).toContain("Tickets: link in bio");
    expect((await readFile(path.join(store, "compositions", "bit", "look", "night-owls.png"))).equals(PNG)).toBe(true);
    const tag = await fileIn("bit", `compositions/${looked.tag}.html`);
    expect(tag).toContain("Sam Example");
    expect(tag).toContain("The bit about owls");

    // The rail dressed: kept on the caption host, written into the captions from the words.
    const index = await fileIn("bit", "index.html");
    const host = /<div[^>]*data-track-kind="captions"[^>]*>/.exec(index)![0];
    expect(host).toContain("data-caption-style=");
    const captions = await fileIn("bit", "compositions/captions.html");
    expect(captions).toContain('font-family: "Lilita One"');
    expect(captions).toContain('data-lit="0"');
    expect(captions).toContain('.word[data-lit="1"] { color: #FFE51A; }');

    // Undo takes the whole look back.
    await ok("POST", "/api/compositions/bit/undo");
    const undone = await ok("GET", "/api/compositions/bit");
    expect(undone.shotsInOrder.map((s) => s.slot)).toEqual([scene]);
    expect(undone.shotsInOrder[0]!.overlays ?? []).toEqual([]);
    expect(undone.audio.clips.map((c) => c.start)).toEqual([0]);
    expect(await fileIn("bit", "index.html")).toBe(indexBefore);
    expect(await fileIn("bit", "compositions/captions.html")).toBe(captionsBefore);
    expect(existsSync(path.join(store, "compositions", "bit", "look", "night-owls.png"))).toBe(false);
  });

  it("moves the comments with the cut, and keeps the first scene's anchor from stretching the title card (prep-recipes#181 D4)", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    const before = await footage("pinned");
    const scene = before.shotsInOrder[0]!.slot;
    const clip = before.audio.clips[0]!.id;
    // An anchor a first scene holds (left from when it was second) says nothing, a first scene starting at 0; second again, it would end the card on its word.
    const root = path.join(store, "compositions", "pinned", "index.html");
    const html = await readFile(root, "utf8");
    expect(html).toContain(`data-composition-id="${scene}"`);
    await writeFile(root, html.replace(`data-composition-id="${scene}"`, `data-composition-id="${scene}" data-anchor="${clip}:w1/start"`));
    expect((await ok("GET", "/api/compositions/pinned")).shotsInOrder[0]!.start).toBe(0);
    await ok("POST", "/api/compositions/pinned/comments", { start: 1, end: 2, words: "Louder here" });
    const commentsBefore = await fileIn("pinned", "comments.json");

    const looked = await ok<AppliedLook>("POST", "/api/compositions/pinned/look", { brand: "night-owls", title: "Pinned" });
    expect(looked.composition.shotsInOrder.map((s) => [s.slot, s.seconds])).toEqual([["look-title", 1.5], [scene, 3], ["look-end", 2.5]]);
    expect(looked.composition.shotsInOrder[1]!.start).toBe(1.5);
    expect(await fileIn("pinned", "index.html")).not.toContain("data-anchor=");
    const pinned = await ok<{ comments: { start: number; end: number }[] }>("GET", "/api/compositions/pinned/comments");
    expect(pinned.comments.map((c) => [c.start, c.end])).toEqual([[2.5, 3.5]]);

    // Undo takes the move back with the rest.
    await ok("POST", "/api/compositions/pinned/undo");
    expect(await fileIn("pinned", "comments.json")).toBe(commentsBefore);
    expect(await fileIn("pinned", "index.html")).toContain(`data-anchor="${clip}:w1/start"`);
  });

  it("never guesses a name, and puts on no title card with no title given: never the composition's own, a short's bit title that can name its punchline (327)", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await footage("plain");
    await ok("PATCH", "/api/compositions/plain", { title: "The sex tape" });
    const looked = await ok<AppliedLook>("POST", "/api/compositions/plain/look", { brand: "night-owls" });
    expect(looked).toMatchObject({ title: null, end: "look-end", shifted: 0 });
    expect(looked.composition.shotsInOrder.map((s) => s.slot)).not.toContain("look-title");
    expect(existsSync(path.join(store, "compositions", "plain", "compositions", "look-title.html"))).toBe(false);
    const tag = await fileIn("plain", `compositions/${looked.tag}.html`);
    expect(tag).not.toContain('class="who"');
    expect(tag).not.toContain('class="head"');
    expect(tag).not.toContain("The sex tape");
    expect(tag).toContain("Night Owls");
    // No picture, no image on the end card.
    expect(await fileIn("plain", "compositions/look-end.html")).not.toContain("<img");
  });

  it("puts a brand's own end card on, its placeholders filled, and the stock card when it has none; a card that isn't an end card is refused", async () => {
    const CARD = `<template id="{{slot}}">
  <div id="{{slot}}-root" data-composition-id="{{slot}}" data-look="end" data-start="0" data-duration="{{seconds}}" data-width="{{width}}" data-height="{{height}}">
    <style>#{{slot}}-root { position: absolute; inset: 0; background: #123; }</style>
    <img id="{{slot}}-pic" src="{{picture}}" alt="">
    <div id="{{slot}}-t" style="position:absolute;left:10px;top:10px;color:#fff">OWN CARD</div>
    <script>
      (function () {
        const tl = gsap.timeline({ paused: true });
        tl.fromTo("#{{slot}}-t", { opacity: 0 }, { opacity: 1, duration: 0.3 }, 0);
        window.__timelines["{{slot}}"] = tl;
      })();
    </script>
  </div>
</template>
`;
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await ok("PUT", "/api/brands/night-owls/picture", PNG, { "content-type": "image/png" });
    // Refused: no data-look="end", or a lint error (Math.random); nothing is written.
    expect((await call("PUT", "/api/brands/night-owls/endcard", CARD.replace(' data-look="end"', ""), { "content-type": "text/html" })).statusCode).toBe(400);
    const noTimeline = await call("PUT", "/api/brands/night-owls/endcard", { html: CARD.replace("const tl", "Math.random(); const tl") });
    expect(noTimeline.statusCode, noTimeline.body).toBe(400);
    expect(existsSync(path.join(store, "brands", "night-owls.endcard.html"))).toBe(false);
    expect((await ok<BrandKit>("GET", "/api/brands/night-owls")).endCard).toBeUndefined();

    // Without its own card the look puts the stock one.
    await footage("stock");
    await ok("POST", "/api/compositions/stock/look", { brand: "night-owls" });
    expect(await fileIn("stock", "compositions/look-end.html")).not.toContain("OWN CARD");

    const put = await call("PUT", "/api/brands/night-owls/endcard", CARD, { "content-type": "text/html" });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json()).toMatchObject({ endCard: "night-owls.endcard.html", picture: "night-owls.png" });
    // Written over whole, the kit keeps its card.
    expect((await ok<BrandKit>("PUT", "/api/brands/night-owls", { ...SHOW, tagline: "Later" })).endCard).toBe("night-owls.endcard.html");
    // A second card puts the first in the trash.
    await ok("PUT", "/api/brands/night-owls/endcard", { html: CARD.replace("OWN CARD", "SECOND") });
    expect((await readdir(path.join(store, ".trash", "brands"))).filter((f) => f.endsWith(".html"))).toHaveLength(1);
    await ok("PUT", "/api/brands/night-owls/endcard", CARD, { "content-type": "text/html" });

    await footage("bit");
    const looked = await ok<AppliedLook>("POST", "/api/compositions/bit/look", { brand: "night-owls", endSeconds: 2.5 });
    const end = await fileIn("bit", `compositions/${looked.end}.html`);
    expect(end).toContain("OWN CARD");
    expect(end).toContain('data-look="end"');
    expect(end).toContain(`<template id="${looked.end}">`);
    expect(end).toContain(`window.__timelines["${looked.end}"]`);
    expect(end).toContain('data-duration="2.5" data-width="1080" data-height="1080"');
    expect(end).toContain('src="look/night-owls.png"');
    expect(end).not.toContain("{{");
    // A second look writes the same card where it is, not another.
    expect((await ok<AppliedLook>("POST", "/api/compositions/bit/look", { brand: "night-owls" })).end).toBe(looked.end);
  });

  it("takes a second brand with other colours by writing the same parts anew, nothing put on twice and nothing moved again", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await ok("PUT", "/api/brands/deep-blue", OTHER);
    await footage("twice");
    const first = await ok<AppliedLook>("POST", "/api/compositions/twice/look", { brand: "night-owls", title: "Owls" });
    const second = await ok<AppliedLook>("POST", "/api/compositions/twice/look", { brand: "deep-blue", title: "Owls", call: "Subscribe" });
    expect(second).toMatchObject({ title: first.title, end: first.end, tag: first.tag, shifted: 0 });
    expect(second.composition.shotsInOrder.map((s) => s.slot)).toEqual(first.composition.shotsInOrder.map((s) => s.slot));
    expect(second.composition.audio.clips.map((c) => c.start)).toEqual([1.5]);
    const title = await fileIn("twice", "compositions/look-title.html");
    expect(title).toContain("#7FD3E6");
    expect(title).not.toContain("#FFE51A");
    expect(title).toContain('"Bebas Neue"');
    expect(await fileIn("twice", "compositions/look-end.html")).toContain("Subscribe");
    expect(await fileIn("twice", "compositions/captions.html")).toContain('.word[data-lit="1"] { color: #7FD3E6; }');
    // And the 9:16 format plays the same parts at its own size.
    await ok("POST", "/api/compositions/twice/formats", { width: 1080, height: 1920 });
    const tall = await call("GET", "/api/compositions/twice/files/index.html?format=9x16");
    expect(tall.statusCode).toBe(200);
    expect(tall.body).toContain("look-title");
  });

  it("themes the cue captions: the stylesheet reads --hs-cue-* with today's look for a fallback, and the look sets them on the root, replaced by a second brand's", async () => {
    // Unthemed: the stylesheet's fallbacks are the fixed look, and a composition no look has touched sets none.
    expect(STYLESHEET).toContain("var(--hs-cue-accent, #f5b83d)");
    expect(STYLESHEET).toContain("var(--hs-cue-ground, rgba(0, 0, 0, 0.65))");
    expect(STYLESHEET).toContain("var(--hs-cue-font, serif)");
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await ok("PUT", "/api/brands/deep-blue", OTHER);
    await footage("themed");
    expect(await fileIn("themed", "index.html")).not.toContain("--hs-cue");
    await ok<AppliedLook>("POST", "/api/compositions/themed/look", { brand: "night-owls" });
    const root = (html: string) => /<div[^>]*\bid="root"[^>]*>/.exec(html)![0];
    const first = root(await fileIn("themed", "index.html"));
    expect(first).toContain("--hs-cue-accent: #FFE51A");
    expect(first).toContain("--hs-cue-ground: #E9418C");
    expect(first).toContain("--hs-cue-font: &quot;Lilita One&quot;");
    expect(first).toContain("--hs-ripple: #FFE51A");
    await ok<AppliedLook>("POST", "/api/compositions/themed/look", { brand: "deep-blue" });
    const second = root(await fileIn("themed", "index.html"));
    expect(second).toContain("--hs-cue-accent: #7FD3E6");
    expect(second).toContain("&quot;Inter&quot;, &quot;Bebas Neue&quot;");
    expect(second).not.toContain("#FFE51A");
    expect(second.match(/--hs-cue-accent/g)).toHaveLength(1);
  });

  it("keeps a root's own style, written without a trailing semicolon, beside the cue theme", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await footage("bare");
    const file = path.join(store, "compositions", "bare", "index.html");
    await writeFile(file, (await readFile(file, "utf8")).replace(/(<div[^>]*\bid="root"[^>]*?)(\sstyle="[^"]*")?(\s*>)/, '$1 style="width: 1920px; height: 1080px"$3'));
    for (const brand of ["night-owls", "night-owls"]) await ok<AppliedLook>("POST", "/api/compositions/bare/look", { brand });
    const root = /<div[^>]*\bid="root"[^>]*>/.exec(await fileIn("bare", "index.html"))![0];
    expect(root).toContain("width: 1920px; height: 1080px; --hs-cue-font:");
    expect(root.match(/--hs-cue-font/g)).toHaveLength(1);
  });

  /** An authored card put first, its own heading where a tag would cover it: the owner's own title card. */
  const card = (slot: string) =>
    `<template id="${slot}"><div id="${slot}-root" data-composition-id="${slot}" data-start="0" data-duration="2" data-width="1080" data-height="1080"><style>#${slot}-root { background: #fff; }</style><h1>Annotate the motor</h1><script>window.__timelines["${slot}"] = gsap.timeline({ paused: true });</script></div></template>`;
  async function carded(name: string): Promise<{ footage: string; detail: CompositionDetail }> {
    const d = await footage(name);
    const scene = d.shotsInOrder[0]!.slot;
    await ok("POST", `/api/compositions/${name}/authored`, { slot: "own-title", html: card("own-title"), seconds: 2, at: 0 });
    await ok("POST", `/api/compositions/${name}/authored`, { slot: "own-end", html: card("own-end"), seconds: 2 });
    const detail = await ok("GET", `/api/compositions/${name}`);
    expect(detail.shotsInOrder.map((s) => s.slot)).toEqual(["own-title", scene, "own-end"]);
    return { footage: scene, detail };
  }

  it("puts the tag over the first footage scene, never over an authored card first on the cut", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    const { footage: scene } = await carded("cards");
    const looked = await ok<AppliedLook>("POST", "/api/compositions/cards/look", { brand: "night-owls", title: "Owls" });
    const over = looked.composition.shotsInOrder.filter((s) => s.overlays?.length).map((s) => [s.slot, s.overlays!.map((o) => o.block)]);
    expect(over).toEqual([[scene, ["look-tag"]]]);
  });

  it("moves a tag an older look put over a card onto the footage when applied again", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    const { footage: scene } = await carded("moved");
    const first = await ok<AppliedLook>("POST", "/api/compositions/moved/look", { brand: "night-owls", cards: false });
    // What a look did before: its tag over the card.
    const index = path.join(store, "compositions", "moved", "index.html");
    await writeFile(index, (await readFile(index, "utf8")).replace(`data-over="${scene}"`, 'data-over="own-title"'));
    expect((await ok("GET", "/api/compositions/moved")).shotsInOrder[0]!.overlays).toEqual([expect.objectContaining({ slot: first.tag, block: "look-tag" })]);

    const again = await ok<AppliedLook>("POST", "/api/compositions/moved/look", { brand: "night-owls", cards: false });
    const d = again.composition;
    expect(d.shotsInOrder[0]!.overlays ?? []).toEqual([]);
    expect(d.shotsInOrder[1]!.overlays).toEqual([expect.objectContaining({ slot: again.tag, block: "look-tag", seconds: 3 })]);
    expect((await fileIn("moved", "index.html")).match(/data-block="look-tag"/g)).toHaveLength(1);
  });

  it("without cards puts on neither card and moves nothing, for a composition with its own", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    const { footage: scene, detail } = await carded("own");
    const voice = detail.audio.clips.map((c) => c.start);
    const looked = await ok<AppliedLook>("POST", "/api/compositions/own/look", { brand: "night-owls", cards: false });
    expect(looked).toMatchObject({ title: null, end: null, shifted: 0, captions: true });
    expect(looked.composition.shotsInOrder.map((s) => s.slot)).toEqual(["own-title", scene, "own-end"]);
    expect(looked.composition.audio.clips.map((c) => c.start)).toEqual(voice);
    expect(looked.tag).not.toBeNull();
    expect(existsSync(path.join(store, "compositions", "own", "compositions", "look-title.html"))).toBe(false);
    expect(existsSync(path.join(store, "compositions", "own", "look"))).toBe(false);
  });

  it("dresses the cue captions with no card of its own on the cut: the theme on the root and the brand's fonts loaded by it", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    await ok("PUT", "/api/brands/deep-blue", OTHER);
    const { footage: scene } = await carded("cued");
    await ok("PUT", "/api/compositions/cued/cues", { slot: scene, cue: { id: `${scene}-say-1`, kind: "caption", start: 0.2, duration: 2, text: "Pick a step", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "bottom" } });
    expect(await fileIn("cued", `compositions/${scene}.html`)).toContain('data-cue="caption"');
    const before = await fileIn("cued", "index.html");

    await ok<AppliedLook>("POST", "/api/compositions/cued/look", { brand: "night-owls", cards: false });
    const html = await fileIn("cued", "index.html");
    const root = /<div[^>]*\bid="root"[^>]*>(<style[^>]*>[^<]*<\/style>)?/.exec(html)!;
    expect(root[0]).toContain("--hs-cue-font: &quot;Lilita One&quot;");
    expect(root[1]).toBe('<style data-look="fonts">@import url("https://fonts.googleapis.com/css2?family=Lilita+One&display=swap");</style>');

    // A second brand's fonts replace the first's; the 9:16 format's root loads them too.
    await ok<AppliedLook>("POST", "/api/compositions/cued/look", { brand: "deep-blue", cards: false });
    const second = await fileIn("cued", "index.html");
    expect(second.match(/data-look="fonts"/g)).toHaveLength(1);
    expect(second).toContain('font-family: "Bebas Neue"');
    expect(second).not.toContain("fonts.googleapis.com");
    expect(second).not.toContain("Lilita");
    await ok("POST", "/api/compositions/cued/formats", { width: 1080, height: 1920 });
    const tall = await call("GET", "/api/compositions/cued/files/index.html?format=9x16");
    expect(tall.body).toContain('font-family: "Bebas Neue"');
    expect(tall.body).toContain("--hs-cue-font: &quot;Inter&quot;");

    // Undo takes the second look back, and the first; the root is as it was.
    await ok("POST", "/api/compositions/cued/undo");
    await ok("POST", "/api/compositions/cued/undo");
    await ok("POST", "/api/compositions/cued/undo");
    expect(await fileIn("cued", "index.html")).toBe(before);
  });

  it("refuses a brand there isn't, and changes nothing", async () => {
    await footage("none");
    const before = await fileIn("none", "index.html");
    expect((await call("POST", "/api/compositions/none/look", { brand: "nobody" })).statusCode).toBe(404);
    expect(await fileIn("none", "index.html")).toBe(before);
  });
});

describe("an overlay", () => {
  it("is taken off its scene with its file by remove_overlay's route, as one change Undo takes back; an id no overlay has is a 404", async () => {
    await ok("PUT", "/api/brands/night-owls", SHOW);
    const d = await footage("tagged");
    const scene = d.shotsInOrder[0]!.slot;
    const looked = await ok<AppliedLook>("POST", "/api/compositions/tagged/look", { brand: "night-owls", cards: false });
    const tag = looked.tag!;
    const file = path.join(store, "compositions", "tagged", "compositions", `${tag}.html`);
    expect(existsSync(file)).toBe(true);
    const withTag = await fileIn("tagged", "index.html");

    expect((await call("DELETE", "/api/compositions/tagged/overlays?id=nothing")).statusCode).toBe(404);
    expect((await call("DELETE", `/api/compositions/tagged/overlays?id=${scene}`)).statusCode).toBe(404);
    const removed = await ok("DELETE", `/api/compositions/tagged/overlays?id=${tag}`);
    expect(removed.shotsInOrder[0]!.overlays ?? []).toEqual([]);
    expect(removed.shotsInOrder.map((s) => s.slot)).toEqual([scene]);
    expect(existsSync(file)).toBe(false);
    expect(await fileIn("tagged", "index.html")).not.toContain(tag);

    await ok("POST", "/api/compositions/tagged/undo");
    expect(await fileIn("tagged", "index.html")).toBe(withTag);
    expect(existsSync(file)).toBe(true);
  });
});

/**
 * A cue caption of a dressed composition as it is drawn (`HOMESTUDIO_CLI_TESTS=1`, like the other renders with the real
 * CLI; needs ffmpeg): the theme is set on the composition's root and read by the cue stylesheet inside a scene's file,
 * so only a picture says it got there. The clip is black and the caption at the top, clear of the rail and the tag.
 */
describe.skipIf(!asked)("a look's cue captions rendered", () => {
  const snapshot = async (name: string, at: number[]): Promise<string[]> => {
    const res = await engine.app.inject({
      method: "POST",
      url: "/mcp/compose",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "snapshot", arguments: { name, at } } },
    });
    const result = res.json().result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return (JSON.parse(result.content[0]!.text) as { files: string[] }).files.map((f) => path.join(store, "compositions", name, f));
  };
  /** How many pixels of the picture's top third are the brand's shadow colour, #E9418C. */
  const pink = (file: string): number => {
    const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-vf", "crop=iw:ih/3:0:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
    let n = 0;
    for (let i = 0; i + 2 < raw.length; i += 3) if (Math.abs(raw[i]! - 0xe9) < 20 && Math.abs(raw[i + 1]! - 0x41) < 20 && Math.abs(raw[i + 2]! - 0x8c) < 20) n++;
    return n;
  };

  it("draws a cue caption on the brand's shadow colour, where with no look it is the stylesheet's dark ground", async () => {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=1080x1080:d=3:r=30", "-pix_fmt", "yuv420p", path.join(shotsDir, "long", "clip.mp4")]);
    await ok("PUT", "/api/brands/night-owls", SHOW);
    const scene = (await footage("lit")).shotsInOrder[0]!.slot;
    await ok("PUT", "/api/compositions/lit/cues", { slot: scene, cue: { id: `${scene}-say-1`, kind: "caption", start: 0, duration: 3, text: "Pick a step, then an option", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0.25, textAt: "top" } });
    const [plain] = await snapshot("lit", [1]);
    expect(pink(plain!)).toBe(0);
    await ok<AppliedLook>("POST", "/api/compositions/lit/look", { brand: "night-owls", cards: false });
    const [dressed] = await snapshot("lit", [1]);
    expect(pink(dressed!)).toBeGreaterThan(2000);
  }, 600_000);
});

describe("a caption style", () => {
  const words = [{ id: "v:w0", text: "Hello", start: 0, end: 0.4 }];
  const groups = [{ id: "cg-0", start: 0, end: 1, words: ["v:w0"], text: "Hello" }];
  it("leaves the rail exactly as it was when there is none", () => {
    expect(captionsHtml(groups, words, {}, { width: 1080, height: 1920 }, 1)).not.toMatch(/data-lit|@import/);
  });
  it("keeps only what can be written into a stylesheet", () => {
    expect(captionStyleOf({ font: "Lilita One", colour: "#fff", lit: "red", shadow: "#000;}", box: false, upper: true, scale: 9 })).toEqual({ font: "Lilita One", colour: "#fff", box: false, upper: true });
    expect(overridesOf({ "data-caption-style": "{not json" }).style).toBeUndefined();
    expect(captionStyleOf({ lit: "#f0f", now: true })).toEqual({ lit: "#f0f", now: true });
  });
  it("lights only the word being said when asked: each goes back as the next is said", () => {
    const two = [...words, { id: "v:w1", text: "there", start: 0.5, end: 0.9 }];
    const g = [{ ...groups[0]!, words: ["v:w0", "v:w1"], text: "Hello there" }];
    const now = captionsHtml(g, two, { words: true, style: { lit: "#f0f", now: true } }, { width: 1080, height: 1920 }, 1);
    expect(now).toContain('{ attr: { "data-lit": "0" } }');
    expect(captionsHtml(g, two, { words: true, style: { lit: "#f0f" } }, { width: 1080, height: 1920 }, 1)).not.toContain('"data-lit": "0"');
    expect(captionsHtml(g, two, { style: { now: true } }, { width: 1080, height: 1920 }, 1)).not.toMatch(/data-lit/);
  });
});

describe("a producer's own look (618)", () => {
  it("validates brand in resolveConfig and resolves module brand fallback", async () => {
    const made = await makeProducer();
    expect(() => resolveConfig({ port: 80, store, producers: [{ id: "bad", adapter: "fake", path: made.project, brand: "" }] }, made.project)).toThrow(ConfigError);

    const modFile = path.join(made.project, "video", "homestudio", "index.ts");
    await mkdir(path.dirname(modFile), { recursive: true });
    await writeFile(modFile, 'export const brand = "deep-blue-podcast";\n');
    const s = await makeStore();
    const cfg = resolveConfig(
      {
        port: 80,
        store: s,
        producers: [
          { id: "acme", name: "Acme", adapter: "fake", path: made.project, shotsDir, brand: "night-owls" },
          { id: "plugin-p", name: "Plugin", adapter: "fake", path: made.project, shotsDir, module: "video/homestudio/index.ts" },
        ],
      },
      made.project,
    );
    const e = await createEngine({
      config: cfg,
      adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "acme") } },
      commitOf: async () => null,
    });
    try {
      const list = (await e.app.inject({ method: "GET", url: "/api/producers" })).json() as ProducerSummary[];
      expect(list.find((p) => p.id === "acme")?.brand).toBe("night-owls");
      expect(list.find((p) => p.id === "plugin-p")?.brand).toBe("deep-blue-podcast");
    } finally {
      await e.close();
    }
  });

  it("dresses new compositions and range cuts in the producer's brand and allows per-composition override", async () => {
    const made = await makeProducer();
    const clipDir = path.join(made.shots, "long");
    await mkdir(clipDir, { recursive: true });
    await writeFile(path.join(clipDir, "manifest.json"), JSON.stringify(manifest({ frames: 90 })));
    await writeFile(path.join(clipDir, "clip.mp4"), "0123456789");
    await writeFile(path.join(clipDir, "data.json"), JSON.stringify(Array.from({ length: 90 }, (_, frame) => ({ frame }))));
    const s = await makeStore();
    const cfg = resolveConfig(
      {
        port: 80,
        store: s,
        producers: [{ id: "acme", name: "Acme", adapter: "fake", path: made.project, shotsDir: made.shots, brand: "night-owls" }],
      },
      made.project,
    );
    const e = await createEngine({
      config: cfg,
      adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "acme") } },
      commitOf: async () => null,
    });
    const send = (method: Method, url: string, payload?: unknown) => e.app.inject({ method, url, payload: payload as never });
    try {
      expect((await send("PUT", "/api/brands/night-owls", SHOW)).statusCode).toBe(201);
      expect((await send("PUT", "/api/brands/deep-blue-podcast", OTHER)).statusCode).toBe(201);

      // Empty composition made under the producer starts in its look (without cards shifting empty timeline).
      const emptyRes = await send("POST", "/api/compositions", { name: "empty-motor", shots: [], width: 1920, height: 1080, producer: "acme", title: "Motor Tutorial" });
      expect(emptyRes.statusCode).toBe(201);
      const emptyDetail = emptyRes.json() as CompositionDetail;
      expect(emptyDetail.meta.brand).toBe("night-owls");
      expect(emptyDetail.meta.brandFrom).toBe("acme");
      expect(emptyDetail.shotsInOrder).toEqual([]);
      const emptyIndex = await readFile(path.join(s, "compositions", "empty-motor", "index.html"), "utf8");
      expect(emptyIndex).toContain('data-look="fonts"');
      expect(emptyIndex).toContain("--hs-cue-accent");

      // Composition with shots starts in the producer's look with end card + tag + project brand default.
      const shotRes = await send("POST", "/api/compositions", { name: "motor-tour", shots: [{ producer: "acme", shot: "long" }], title: "Motor" });
      expect(shotRes.statusCode).toBe(201);
      const shotDetail = shotRes.json() as CompositionDetail;
      expect(shotDetail.meta.brand).toBe("night-owls");
      expect(shotDetail.meta.brandFrom).toBe("acme");
      expect(shotDetail.shotsInOrder.some((sh) => sh.slot === "look-end")).toBe(true);

      const projectsList = (await send("GET", "/api/projects-list")).json() as ProjectsAnswer;
      expect(projectsList.projects.find((p) => p.name === "Acme")?.brand).toBe("night-owls");

      // Range cut on that composition starts with the producer's brand look.
      const cutRes = await send("POST", "/api/compositions/motor-tour/cuts/ranges", { name: "Highlight", from: 0, to: 2 });
      expect(cutRes.statusCode).toBe(201);
      expect((cutRes.json() as CutRangeAnswer).range?.look).toEqual({ brand: "night-owls" });

      // Changing the look per composition works and clears brandFrom.
      const overrideRes = await send("POST", "/api/compositions/motor-tour/look", { brand: "deep-blue-podcast", cards: false });
      expect(overrideRes.statusCode).toBe(200);
      const updated = (overrideRes.json() as AppliedLook).composition;
      expect(updated.meta.brand).toBe("deep-blue-podcast");
      expect(updated.meta.brandFrom).toBeUndefined();
    } finally {
      await e.close();
    }
  });
});
