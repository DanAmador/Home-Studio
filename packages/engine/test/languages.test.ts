import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, CompositionLines, RenderJob, RenderRecord } from "@homestudio/contract/api";
import { isStyled, keepStyling } from "@homestudio/contract/styled";
import { languageScene, withLanguage } from "../src/compositions/languages";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** A composition keeps its words in several languages and renders the one picked (ADR 0008, speaks-languages 381). */

describe("the language pass", () => {
  const scene = `<template id="cut"><div data-hf-id="hf-1" id="cut-root" data-composition-id="cut" data-width="1920" data-height="1080">
    <div data-hf-id="hf-2" id="cut-caption" class="clip cue" data-cue="caption" data-text-at="bottom" data-text-at-es="top" data-text-es="Corta &quot;el&quot; modelo">Cut "the" model</div>
    <div data-hf-id="hf-3" class="title">Untranslated</div>
    <audio data-hf-id="hf-4" data-language="es" src="audio/es.wav"></audio>
    <div data-hf-id="hf-5" data-language="en"><span>English only</span><div><div>deep</div></div></div>
  </div></template>`;

  it("puts each line's words in the language in place of its own, and its other values in place of the shared ones", () => {
    const es = languageScene(scene, "es", "en");
    expect(es).toContain('data-text-at="top"');
    expect(es).toContain(">Corta &quot;el&quot; modelo</div>");
    expect(es).not.toContain('Cut "the" model');
    // A line with no words in it plays its own language's.
    expect(es).toContain(">Untranslated</div>");
    // An element of another language is dropped with all it holds; its own language's stays.
    expect(es).not.toContain("English only");
    expect(es).not.toContain("deep");
    expect(es).toContain('src="audio/es.wav"');
  });

  it("leaves its own language's words alone, dropping only the other languages' elements", () => {
    const en = languageScene(scene, "en", "en");
    expect(en).toContain(`>Cut "the" model</div>`);
    expect(en).toContain('data-text-at="bottom"');
    expect(en).toContain("English only");
    expect(en).not.toContain("audio/es.wav");
    // Nothing to drop: the file as it was.
    const plain = scene.replace(/\s*<audio[^]*?<\/audio>/, "").replace(/\s*<div data-hf-id="hf-5"[^]*?deep<\/div><\/div><\/div>/, "");
    expect(languageScene(plain, "en", "en")).toBe(plain);
  });

  it("says the root's language", () => {
    expect(withLanguage('<html lang="en"><head></head></html>', "es")).toBe('<html lang="es"><head></head></html>');
    expect(withLanguage("<html><head></head></html>", "es")).toBe('<html lang="es"><head></head></html>');
  });
});

describe("a composition's languages", () => {
  let engine: Engine;
  let store: string;
  const rendered: { entry: string; root: string | null; folder: string }[] = [];
  const renderer: Renderer = {
    version: "0.8.82",
    render: async (folder, entry, output) => {
      rendered.push({ entry, folder, root: await readFile(path.join(folder, entry), "utf8").catch(() => null) });
      await writeFile(output, "mp4");
    },
  };
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const caption = (text: string) => ({ id: "alpha-caption", kind: "caption", start: 0, duration: 0.1, text, target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom" });
  const folder = () => path.join(store, "compositions", "first");

  beforeEach(async () => {
    rendered.length = 0;
    const made = await makeProducer();
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, renderer });
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
    const set = await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: caption("Cut the model") });
    expect(set.statusCode, set.body).toBe(200);
  });
  afterEach(async () => engine.close());

  it("starts as its own, and gains and loses others; its own can't be taken away", async () => {
    expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).languages).toBeUndefined();
    expect(((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).languages).toEqual(["en"]);
    const added = await call("POST", "/api/compositions/first/languages", { language: "ES" });
    expect(added.statusCode, added.body).toBe(201);
    expect((added.json() as CompositionDetail).languages).toEqual(["en", "es"]);
    expect((await call("POST", "/api/compositions/first/languages", { language: "es" })).statusCode).toBe(409);
    expect((await call("POST", "/api/compositions/first/languages", { language: "not a tag" })).statusCode).toBe(400);
    expect((await call("DELETE", "/api/compositions/first/languages/en")).statusCode).toBe(409);
    expect((await call("DELETE", "/api/compositions/first/languages/fr")).statusCode).toBe(404);
    expect(((await call("DELETE", "/api/compositions/first/languages/es")).json() as CompositionDetail).languages).toBeUndefined();
    // Each was one change: Undo brings Spanish back.
    expect((await call("POST", "/api/compositions/first/undo")).statusCode).toBe(200);
    expect(((await call("GET", "/api/compositions/first")).json() as CompositionDetail).languages).toEqual(["en", "es"]);
  });

  it("lists its lines with each language's words, sets one in one language as one change, and plays the Spanish root in Spanish, the English unchanged", async () => {
    await call("POST", "/api/compositions/first/languages", { language: "es" });
    const before = (await call("GET", "/api/compositions/first/lines")).json() as CompositionLines;
    expect(before.missing).toEqual({ es: 1 });
    const line = before.lines.find((l) => l.element === "alpha-caption")!;
    expect(line).toMatchObject({ src: "compositions/alpha.html", kind: "caption", text: { en: "Cut the model" }, missing: ["es"] });
    expect(line.id).toMatch(/^hf-/);

    // A language it doesn't speak, and a line it hasn't, are refused.
    expect((await call("PUT", "/api/compositions/first/lines", { src: line.src, id: line.id, language: "fr", text: "Coupe" })).statusCode).toBe(404);
    expect((await call("PUT", "/api/compositions/first/lines", { src: line.src, id: "hf-none", language: "es", text: "Corta" })).statusCode).toBe(404);
    expect((await call("PUT", "/api/compositions/first/lines", { src: line.src, id: line.id, language: "en", text: " " })).statusCode).toBe(400);

    const set = await call("PUT", "/api/compositions/first/lines", { src: line.src, id: line.id, language: "es", text: "Corta el modelo" });
    expect(set.statusCode, set.body).toBe(200);
    const after = (await call("GET", "/api/compositions/first/lines")).json() as CompositionLines;
    expect(after.missing).toEqual({ es: 0 });
    expect(after.lines.find((l) => l.id === line.id)!.text).toEqual({ en: "Cut the model", es: "Corta el modelo" });
    // The scene file keeps its own words, the Spanish beside them.
    const own = await readFile(path.join(folder(), "compositions", "alpha.html"), "utf8");
    expect(own).toContain('data-text-es="Corta el modelo"');
    expect(own).toContain(">Cut the model</div>");

    // Words with < > & stay one line: escaped on the element, read back as typed.
    const odd = await call("PUT", "/api/compositions/first/lines", { src: line.src, id: line.id, language: "es", text: "<b> & < x" });
    expect(odd.statusCode, odd.body).toBe(200);
    expect(((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).lines.find((l) => l.id === line.id)!.text).toEqual({ en: "Cut the model", es: "<b> & < x" });
    expect(await readFile(path.join(folder(), "compositions", "alpha.html"), "utf8")).toContain('data-text-es="&lt;b&gt; &amp; &lt; x"');
    await call("POST", "/api/compositions/first/undo");

    // The Spanish root plays a copy of the scene in Spanish, even in its own shape.
    const es = await call("GET", "/api/compositions/first/files/index.html?language=es");
    expect(es.statusCode, es.body).toBe(200);
    expect(es.body).toMatch(/<html[^>]*lang="es"/);
    expect(es.body).toContain('data-composition-src="homestudio-made/formats/16x9.es/compositions/alpha.html"');
    const copy = await readFile(path.join(folder(), "homestudio-made", "formats", "16x9.es", "compositions", "alpha.html"), "utf8");
    expect(copy).toMatch(/id="alpha-caption"[^>]*>Corta el modelo<\/div>/);
    expect(copy).not.toContain(">Cut the model<");
    // The English root is the cut as it was: its own scene, its own words.
    const en = await call("GET", "/api/compositions/first/files/index.html?format=16x9&language=en");
    expect(en.body).toContain('data-composition-src="compositions/alpha.html"');
    expect((await call("GET", "/api/compositions/first/files/index.html?format=16x9")).body).toContain('data-composition-src="compositions/alpha.html"');
    expect((await call("GET", "/api/compositions/first/files/index.html?language=fr")).statusCode).toBe(404);

    // The English words changed are the element's own; Undo takes that back, then the Spanish.
    expect((await call("PUT", "/api/compositions/first/lines", { src: line.src, id: line.id, language: "en", text: "Cut the whole model" })).statusCode).toBe(200);
    expect(await readFile(path.join(folder(), "compositions", "alpha.html"), "utf8")).toContain(">Cut the whole model</div>");
    await call("POST", "/api/compositions/first/undo");
    await call("POST", "/api/compositions/first/undo");
    const undone = (await call("GET", "/api/compositions/first/lines")).json() as CompositionLines;
    expect(undone.lines.find((l) => l.id === line.id)!.text).toEqual({ en: "Cut the model" });
  });

  it("finds an authored scene's text elements as lines beside the captions", async () => {
    const html = `<template id="card"><div id="card-root" data-composition-id="card" data-width="1920" data-height="1080" data-duration="2"><div class="safe"><div id="card-title" class="title">Section View</div><div id="card-sub" class="sub">Planes <b>cut</b></div></div></div><script>(function(){window.__timelines["card"]=gsap.timeline({paused:true});})();</script></template>`;
    const added = await call("POST", "/api/compositions/first/authored", { slot: "card", html, seconds: 2 });
    expect(added.statusCode, added.body).toBe(201);
    await call("POST", "/api/compositions/first/languages", { language: "es" });
    const lines = ((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).lines;
    expect(lines.map((l) => [l.kind, l.element, l.text.en])).toEqual([
      ["caption", "alpha-caption", "Cut the model"],
      ["text", "card-title", "Section View"],
      // A text with inline markup is one line; the bold word is part of it.
      ["text", "card-sub", "Planes cut"],
    ]);
    const title = lines[1]!;
    expect((await call("PUT", "/api/compositions/first/lines", { src: title.src, id: title.id, language: "es", text: "Vista de sección" })).statusCode).toBe(200);
    await call("GET", "/api/compositions/first/files/index.html?language=es");
    expect(await readFile(path.join(folder(), "homestudio-made", "formats", "16x9.es", "compositions", "card.html"), "utf8")).toMatch(/id="card-title"[^>]*>Vista de sección<\/div>/);
  }, 60_000);

  it("lists the words of title and end cards as labelled lines, edits them in the own language and in Spanish", async () => {
    // The shapes of the Section View film's title.html and end.html (copied, not read from the owner's store).
    const title = `<template id="title"><div data-hf-id="hf-pi5y" id="title-root" data-composition-id="title" data-start="0" data-duration="3.5" data-width="1920" data-height="1080"><div id="title-card" class="card"><div data-hf-id="hf-kxq8" class="grid"></div><div data-hf-id="hf-zbmn" class="safe"><div data-hf-id="hf-6r3f" id="title-kicker" class="kicker">New in the workshop</div><div data-hf-id="hf-tan6" class="stage"><div data-hf-id="hf-r067" id="title-title" class="title">Section View</div><div data-hf-id="hf-7wy7" id="title-plane" class="plane"></div></div><div data-hf-id="hf-f6i2" id="title-sub" class="sub">Clipping planes cut through any assembly, so every step shows what's inside.</div></div></div></div><script>(function(){window.__timelines["title"]=gsap.timeline({paused:true});})();</script></template>`;
    const end = `<template id="end"><div data-hf-id="hf-lxtf" id="end-root" data-composition-id="end" data-start="0" data-duration="4" data-width="1920" data-height="1080"><div id="end-card" class="card"><div data-hf-id="hf-0oij" class="center"><div data-hf-id="hf-dvym" id="end-title" class="title">See inside every step</div><div id="end-sub" class="sub">Up to eight clipping planes<br>per step, set from the <span>hierarchy</span>.</div><div data-hf-id="hf-iqxq" id="end-call" class="call" data-var-text="call">Open a step › Section View › +</div></div></div></div><script>(function(){window.__timelines["end"]=gsap.timeline({paused:true});})();</script></template>`;
    { const r = await call("POST", "/api/compositions/first/authored", { slot: "title", html: title, seconds: 3.5 }); expect(r.statusCode, r.body).toBe(201); }
    expect((await call("POST", "/api/compositions/first/authored", { slot: "end", html: end, seconds: 4 })).statusCode).toBe(201);
    await call("POST", "/api/compositions/first/languages", { language: "es" });
    const listed = async () => ((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).lines.filter((l) => l.kind === "text");
    let found = await listed();
    expect(found.map((l) => [l.src, l.label, l.text.en])).toEqual([
      ["compositions/title.html", "Kicker", "New in the workshop"],
      ["compositions/title.html", "Title", "Section View"],
      ["compositions/title.html", "Sub", "Clipping planes cut through any assembly, so every step shows what's inside."],
      ["compositions/end.html", "Title", "See inside every step"],
      ["compositions/end.html", "Sub", "Up to eight clipping planes\nper step, set from the hierarchy."],
      ["compositions/end.html", "Call", "Open a step › Section View › +"],
    ]);
    // An element without a data-hf-id is addressed by its id: strip them from end.html and the six lines still stand.
    const endFile = path.join(folder(), "compositions", "end.html");
    await writeFile(endFile, (await readFile(endFile, "utf8")).replace(/ data-hf-id="[^"]*"/g, ""));
    const bare = ((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).lines.filter((l) => l.src === "compositions/end.html");
    expect(bare.map((l) => l.id)).toEqual(["#end-title", "#end-sub", "#end-call"]);
    found = await listed();
    expect(found).toHaveLength(6);
    const put = (l: (typeof found)[number], language: string, text: string) => call("PUT", "/api/compositions/first/lines", { src: l.src, id: l.id, language, text });
    // Own language: the element's text, the markup rewritten, one Undo.
    expect((await put(found[1]!, "en", "Section Views")).statusCode).toBe(200);
    expect((await put(found[4]!, "en", "Eight planes\nper step")).statusCode).toBe(200);
    expect(await readFile(path.join(folder(), "compositions", "title.html"), "utf8")).toContain(">Section Views</div>");
    expect(await readFile(path.join(folder(), "compositions", "end.html"), "utf8")).toContain('id="end-sub" class="sub">Eight planes<br>per step</div>');
    const en = await call("GET", "/api/compositions/first/files/index.html?format=16x9&language=en");
    expect(en.body).toContain('data-composition-src="compositions/title.html"');
    await call("POST", "/api/compositions/first/undo");
    expect(await readFile(path.join(folder(), "compositions", "end.html"), "utf8")).toContain("<span>hierarchy</span>");
    // Spanish lands in the Spanish root only.
    expect((await put(found[1]!, "es", "Vista de sección")).statusCode).toBe(200);
    expect((await put(found[5]!, "es", "Abre un paso")).statusCode).toBe(200);
    const es = await call("GET", "/api/compositions/first/files/index.html?language=es");
    expect(es.statusCode).toBe(200);
    expect(await readFile(path.join(folder(), "homestudio-made", "formats", "16x9.es", "compositions", "title.html"), "utf8")).toMatch(/id="title-title"[^>]*>Vista de sección<\/div>/);
    expect(await readFile(path.join(folder(), "homestudio-made", "formats", "16x9.es", "compositions", "end.html"), "utf8")).toMatch(/id="end-call"[^>]*>Abre un paso<\/div>/);
    expect(await readFile(path.join(folder(), "compositions", "title.html"), "utf8")).toContain(">Section Views</div>");
    expect(((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).missing).toEqual({ es: 5 });
  }, 60_000);

  it("keeps a styled line's markup when an edit stays inside one text run, and drops it for a rewrite (408)", async () => {
    const title = `<template id="hero"><div data-hf-id="hf-h0" id="hero-root" data-composition-id="hero" data-start="0" data-duration="3" data-width="1920" data-height="1080"><div data-hf-id="hf-h1" id="hero-title" class="title">Cut <span class="accent">anything</span> fast</div></div></template>`;
    expect((await call("POST", "/api/compositions/first/authored", { slot: "hero", html: title, seconds: 3 })).statusCode).toBe(201);
    const line = async () => ((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).lines.find((l) => l.src === "compositions/hero.html")!;
    expect((await line()).styled).toBe(true);
    const file = path.join(folder(), "compositions", "hero.html");
    const put = (text: string) => call("PUT", "/api/compositions/first/lines", { src: "compositions/hero.html", id: "hf-h1", language: "en", text });
    expect((await put("Cut everything fast")).statusCode).toBe(200);
    expect(await readFile(file, "utf8")).toMatch(/>Cut <span data-hf-id="[^"]*" class="accent">everything<\/span> fast<\/div>/);
    expect((await put("Trim everything fast")).statusCode).toBe(200);
    expect(await readFile(file, "utf8")).toMatch(/>Trim <span data-hf-id="[^"]*" class="accent">everything<\/span> fast<\/div>/);
    expect((await put("Corta todo ya")).statusCode).toBe(200);
    const rewritten = await readFile(file, "utf8");
    expect(rewritten).toContain(">Corta todo ya</div>");
    expect(rewritten).not.toContain("accent");
    expect((await line()).styled).toBeUndefined();
  }, 60_000);

  it("says whether an edit of a styled line's words keeps its markup", () => {
    const inner = 'Cut <span class="accent">anything</span> now<br>for <b>free</b>';
    expect(isStyled(inner)).toBe(true);
    expect(isStyled("a<br>b")).toBe(false);
    expect(keepStyling(inner, "Cut every thing now\nfor free")).toBe('Cut <span class="accent">every thing</span> now<br>for <b>free</b>');
    expect(keepStyling(inner, "Cut anything now\nfor <3 & more")).toBe('Cut <span class="accent">anything</span> now<br>for <b>&lt;3 &amp; more</b>');
    expect(keepStyling(inner, "Cut anything now\nfor FREE")).toBe('Cut <span class="accent">anything</span> now<br>for <b>FREE</b>');
    expect(keepStyling(inner, "Corta todo ya\npor nada")).toBeNull();
    expect(keepStyling(inner, "Cut anything\nnow for free")).toBeNull();
    expect(keepStyling(inner, "Cut anything now")).toBeNull();
  });

  it("renders one job per format and language, named <format>.<language>, each from its own root", async () => {
    await call("POST", "/api/compositions/first/languages", { language: "es" });
    const line = ((await call("GET", "/api/compositions/first/lines")).json() as CompositionLines).lines[0]!;
    await call("PUT", "/api/compositions/first/lines", { src: line.src, id: line.id, language: "es", text: "Corta el modelo" });
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const jobs = (await call("POST", "/api/renders", { composition: "first", requestedBy: "ui" })).json() as RenderJob[];
    expect(jobs.map((j) => j.format)).toEqual(["16x9.en", "16x9.es", "9x16.en", "9x16.es"]);
    await vi.waitFor(async () => expect((await call("GET", "/api/renders?composition=first")).json()).toHaveLength(4), { timeout: 10_000 });
    expect(rendered.map((r) => r.entry)).toEqual(["index.16x9.en.html", "index.16x9.es.html", "index.9x16.en.html", "index.9x16.es.html"]);
    const tallEs = rendered[3]!.root!;
    expect(tallEs).toContain('data-format="9x16"');
    expect(tallEs).toContain('data-composition-src="homestudio-made/formats/9x16.es/compositions/alpha.html"');
    const tallCopy = await readFile(path.join(folder(), "homestudio-made", "formats", "9x16.es", "compositions", "alpha.html"), "utf8");
    expect(tallCopy).toContain(">Corta el modelo</div>");
    expect(tallCopy).toContain('data-width="1080" data-height="1920"');
    expect(rendered[0]!.root).toContain('data-composition-src="compositions/alpha.html"');
    const records = (await call("GET", "/api/renders?composition=first")).json() as RenderRecord[];
    const es = records.find((r) => r.format === "16x9.es")!;
    expect(existsSync(path.join(store, "renders", "first", "16x9.es", es.id, "render.mp4"))).toBe(true);
    expect((await call("GET", `/api/renders/first/16x9.es/${es.id}/render.mp4`)).statusCode).toBe(200);
    // One language asked by name; one it doesn't speak is refused.
    expect(((await call("POST", "/api/renders", { composition: "first", formats: ["9x16"], languages: ["es"] })).json() as RenderJob[]).map((j) => j.format)).toEqual(["9x16.es"]);
    expect((await call("POST", "/api/renders", { composition: "first", languages: ["fr"] })).statusCode).toBe(400);
    await vi.waitFor(async () => expect((await call("GET", "/api/renders?composition=first")).json()).toHaveLength(5), { timeout: 10_000 });
  }, 30_000);

  it("keeps a one-language composition's render names as they are", async () => {
    await call("POST", "/api/compositions/first/formats", { width: 1080, height: 1920 });
    const jobs = (await call("POST", "/api/renders", { composition: "first", requestedBy: "ui" })).json() as RenderJob[];
    expect(jobs.map((j) => j.format)).toEqual(["16x9", "9x16"]);
    expect(((await call("POST", "/api/renders", { composition: "first", formats: ["16x9"], languages: ["en"] })).json() as RenderJob[]).map((j) => j.format)).toEqual(["16x9"]);
    await vi.waitFor(async () => expect((await call("GET", "/api/renders?composition=first")).json()).toHaveLength(3), { timeout: 10_000 });
    expect(rendered.map((r) => r.entry)).toEqual(["index.16x9.html", "index.9x16.html", "index.16x9.html"]);
    expect(rendered[1]!.root).toContain('data-composition-src="homestudio-made/formats/9x16/compositions/alpha.html"');
    const records = (await call("GET", "/api/renders?composition=first")).json() as RenderRecord[];
    expect(records.map((r) => r.format).sort()).toEqual(["16x9", "16x9", "9x16"]);
  }, 30_000);
});
