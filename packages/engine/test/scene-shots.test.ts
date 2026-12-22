import { existsSync, lstatSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompositionDetail } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { cueHtmlOf, lintScene, sceneRootOf, sceneSlotHtml } from "../src/compositions/scene-shots";
import { clearLeftoverRefs, linkRefs } from "../src/refs";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer, queueHarness, request, settled, shotOutcome, stateOf } from "./fake-producer";
import { makeProducer, makeStore, manifest } from "./fixtures";

/**
 * A shot that is a scene (CONTEXT.md, "Shot"): a scene recipe's scene.html and the files it names, played
 * by a composition through a wrapper that holds it by reference, its variables changed per use.
 */

/** A scene recipe's film: a title card whose subtitle is a variable, its font beside it. */
export const titleScene = (id = "title-a1b2", subtitle = "Brawl. Board. Build.") => `<!doctype html>
<html lang="en" data-composition-variables='[{"id":"subtitle","type":"string","label":"Subtitle","default":${JSON.stringify(subtitle)}}]'>
  <head><meta charset="utf-8" /></head>
  <body>
    <template>
      <style>
        @font-face { font-family: "Fredoka"; src: url("fonts/fredoka.woff2") format("woff2"); font-weight: 700; }
        #${id}-root { position: absolute; inset: 0; background: #050608; color: #fff; font-family: "Fredoka", sans-serif; }
      </style>
      <div id="${id}-root" data-composition-id="${id}" data-width="1920" data-height="1080" data-duration="4">
        <h1 id="${id}-title">OVERDRIVE</h1>
        <p id="${id}-sub" data-var-text="subtitle">${subtitle}</p>
      </div>
      <script>
        window.__timelines["${id}"] = gsap.timeline({ paused: true });
      </script>
    </template>
  </body>
</html>
`;

/** Writes a scene shot into a producer's shots folder. */
async function sceneShot(shots: string, id: string, html = titleScene()): Promise<void> {
  const dir = path.join(shots, id);
  await mkdir(path.join(dir, "fonts"), { recursive: true });
  await writeFile(path.join(dir, "scene.html"), html);
  await writeFile(path.join(dir, "fonts", "fredoka.woff2"), "font");
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest({ recipe: "arcade-title", frames: 120, parameters: { subtitle: "Brawl. Board. Build." } })));
}

describe("a scene's file", () => {
  it("says its root: id, size and length", () => {
    expect(sceneRootOf(titleScene())).toEqual({ id: "title-a1b2", width: 1920, height: 1080, seconds: 4 });
    expect(sceneRootOf("<template><p>no root</p></template>")).toBeNull();
  });

  it("a wrapper keeps its cues when it's written again", () => {
    const cue = '<div id="t-cue-1" class="cue" data-cue="caption" data-start="1" data-duration="2">Hi <b>there</b></div>';
    const wrapper = sceneSlotHtml("t", 1920, 1080, 4, { ref: "refs/shots/p/title/scene.html", root: { id: "title-a1b2", width: 1920, height: 1080, seconds: 4 } }, [cue], "data.js");
    expect(cueHtmlOf(wrapper)).toEqual([cue]);
    expect(cueHtmlOf("")).toEqual([]);
  });
});

describe("HyperFrames' lint of a scene", () => {
  it("passes a scene whose files are there, and says each error of one that isn't right", async () => {
    const folder = path.join(await makeStore(), "..", "shot");
    await mkdir(path.join(folder, "fonts"), { recursive: true });
    await writeFile(path.join(folder, "fonts", "fredoka.woff2"), "font");
    expect(await lintScene(titleScene(), folder)).toBeNull();
    const broken = titleScene().replace("<h1 ", '<video id="v" crossorigin src="missing.mp4" data-start="0"></video><h1 ');
    const why = await lintScene(broken, folder);
    expect(why).toContain("media_crossorigin_breaks_preview");
    expect(why).toContain("missing.mp4");
  }, 60_000);
});

describe("a composition playing a scene recipe's shot", () => {
  let engine: Engine;
  let store: string;
  let shots: string;

  beforeEach(async () => {
    const made = await makeProducer();
    shots = made.shots;
    await sceneShot(shots, "title");
    store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  });

  afterEach(async () => {
    await engine.close();
  });

  const call = (method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const file = (rel: string) => readFile(path.join(store, "compositions", "showcase", rel), "utf8");
  const make = async () => {
    const res = await call("POST", "/api/compositions", { name: "showcase", shots: [{ producer: "t", shot: "alpha" }, { producer: "t", shot: "title" }] });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as CompositionDetail;
  };

  it("lists the shot as a scene, with its thumbnail's file", async () => {
    const res = await call("GET", "/api/shots?producer=t");
    const title = (res.json() as { shots: { id: string; media: string; health: { code: string }[] }[] }).shots.find((s) => s.id === "title");
    expect(title?.media).toBe("scene");
    expect(title?.health.map((h) => h.code)).not.toContain("no_media");
    expect(title?.health.map((h) => h.code)).not.toContain("no_data");
  });

  it("plays its scene.html by reference through a wrapper, its variables the scene's", async () => {
    const detail = await make();
    const scene = detail.shotsInOrder[1]!;
    expect(scene).toMatchObject({ slot: "title", producer: "t", shot: "title", scene: "title-a1b2", seconds: 4, recipe: "arcade-title" });
    expect(scene.variables).toEqual([{ id: "subtitle", type: "string", label: "Subtitle", default: "Brawl. Board. Build." }]);
    const wrapper = await file("compositions/title.html");
    expect(wrapper).toContain('data-composition-src="refs/shots/t/title/scene.html"');
    expect(wrapper).toContain('data-composition-id="title-a1b2"');
    expect(wrapper).toContain('data-hs-scene="refs/shots/t/title/scene.html"');
    // Nothing of the scene is copied into the composition.
    expect(existsSync(path.join(store, "compositions", "showcase", "refs"))).toBe(false);
    expect(detail.footage.find((f) => f.shot === "title")).toMatchObject({ media: "scene", present: true });

    // The player is handed the scene inlined, its values handed on as it loads.
    const played = await call("GET", "/api/compositions/showcase/files/index.html");
    expect(played.body).toContain('id="title-a1b2-sub"');
    expect(played.body).toContain('by["title-a1b2"]');
    // And the scene's font, where the shot keeps it.
    expect((await call("GET", "/api/compositions/showcase/files/refs/shots/t/title/fonts/fredoka.woff2")).statusCode).toBe(200);
  });

  it("takes a new subtitle per use as a variable, one change Undo takes back, without filming again", async () => {
    await make();
    const set = await call("PUT", "/api/compositions/showcase/variables", { slot: "title", values: { subtitle: "Out now on itch.io" } });
    expect(set.statusCode, set.body).toBe(200);
    expect((set.json() as CompositionDetail).shotsInOrder[1]!.values).toEqual({ subtitle: "Out now on itch.io" });
    expect(await file("index.html")).toContain("Out now on itch.io");
    expect((await call("POST", "/api/compositions/showcase/undo")).statusCode).toBe(200);
    expect(await file("index.html")).not.toContain("Out now on itch.io");
  });

  it("lasts as long as it's set, its scene with it; its head can't be trimmed, as it plays no footage", async () => {
    await make();
    const longer = await call("PUT", "/api/compositions/showcase/scenes/title/length", { seconds: 6 });
    expect(longer.statusCode, longer.body).toBe(200);
    expect((longer.json() as CompositionDetail).shotsInOrder[1]!.seconds).toBe(6);
    expect(await file("compositions/title.html")).toMatch(/id="title-scene"[^>]*data-duration="6"|data-duration="6"[^>]*id="title-scene"/);
    const head = await call("PUT", "/api/compositions/showcase/scenes/title/head", { head: 1 });
    expect(head.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("is refused a second time in one composition: HyperFrames keys a scene's variables by its id", async () => {
    await make();
    const again = await call("POST", "/api/compositions/showcase/shots", { shots: [{ producer: "t", shot: "title" }] });
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toContain("film its case again");
  });

  it("links the scene's file and the files beside it for a run, and takes them out after", async () => {
    await make();
    const folder = path.join(store, "compositions", "showcase");
    const roots = { shots: (p: string) => (p === "t" ? shots : null), library: () => path.join(store, "library"), composition: () => null };
    const end = await linkRefs(folder, roots);
    const copy = path.join(folder, "refs", "shots", "t", "title", "scene.html");
    expect(lstatSync(copy).isSymbolicLink()).toBe(false);
    expect(await readFile(copy, "utf8")).toBe(titleScene());
    // Its font goes in as a copy: HyperFrames' bundler reads a font through no link.
    const font = path.join(folder, "refs", "shots", "t", "title", "fonts", "fredoka.woff2");
    expect(lstatSync(font).isSymbolicLink()).toBe(false);
    expect(await readFile(font, "utf8")).toBe("font");
    expect(existsSync(path.join(folder, "refs", "shots", "t", "title", "manifest.json"))).toBe(false);
    await end();
    expect(existsSync(path.join(folder, "refs"))).toBe(false);
  });

  it("clears a run's copies of a scene and its files that an engine stopped mid-run left", async () => {
    await make();
    const folder = path.join(store, "compositions", "showcase");
    const roots = { shots: (p: string) => (p === "t" ? shots : null), library: () => path.join(store, "library"), composition: () => null };
    await linkRefs(folder, roots);
    await writeFile(path.join(folder, "refs", "owner.txt"), "the owner's");
    await clearLeftoverRefs(path.join(store, "compositions"), roots);
    expect(existsSync(path.join(folder, "refs", "shots"))).toBe(false);
    expect(existsSync(path.join(folder, "refs", "owner.txt"))).toBe(true);
  });
});

describe("a scene that lands from a film", () => {
  const { setup } = queueHarness();

  it("fails the film with the lint's words when the landing check says why", async () => {
    const { queue, fake, shotsDir } = await setup({ landed: async (folders) => `bad scene in ${path.basename(folders[0]!)}` });
    fake.filmAnswer = () => shotOutcome(path.join(shotsDir(), "one"));
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(stateOf(queue, job.id)).toBe("failed");
    const ended = queue.list().find((j) => j.id === job.id)!;
    expect(ended.outcome).toMatchObject({ state: "failed", code: "stage_failed", message: "bad scene in one" });
  });

  it("is done when the landing check passes it", async () => {
    const { queue, fake, shotsDir } = await setup({ landed: async () => null });
    fake.filmAnswer = () => shotOutcome(path.join(shotsDir(), "one"));
    const job = queue.enqueue(request({ shot: "one" }));
    await settled(queue, job.id);
    expect(stateOf(queue, job.id)).toBe("done");
  });
});
