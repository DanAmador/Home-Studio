import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openComposition } from "@hyperframes/sdk";
import { mentionsOfSelection, resolveMentions, type MentionTimeline } from "../src/compositions/mentions";
import { elementAtPath, sceneElementsOf, sceneSourceOf } from "../src/compositions/scene-elements";

/**
 * A scene's elements by id (`#round1-t7`): read from its file's markup and its GSAP timeline, so a
 * comment can pin to one and the `element` mention resolves it, with the generator function that writes
 * its scene when the project has one.
 */

/** A scene as playtest's generator writes one: ids on its elements, their times only in its timeline. */
const scene = `<template id="round1">
  <div id="round1-root" data-composition-id="round1" data-width="1920" data-height="1080">
    <div class="win" id="round1-w1"><video id="round1-w1-v" class="clip" src="shots/r1/clip.mp4" data-start="0" data-duration="13.44" muted></video></div>
    <div class="slam" id="round1-t6"><span>Throw.</span></div>
    <div class="head" id="round1-t7"><b>damage</b></div>
    <div class="hud" id="round1-h10"><div><span>P1</span><em id="round1-h10-brute">0%</em></div></div>
    <div class="badge" id="round1-b2">1</div>
    <div class="clip cue" id="round1-cap" data-cue="caption" data-start="1" data-duration="1">A cue</div>
    <div id="round1-never">Never timed</div>
  </div>
  <script>
    (function () {
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("#round1-t6", { opacity: 0 }, { opacity: 1, duration: 0.18 }, 3.36);
      tl.to("#round1-t6", { opacity: 0, duration: 0.08 }, 5.2);
      tl.fromTo("#round1-t7", { opacity: 0 }, { opacity: 1, duration: 0.28 }, 7.68);
      tl.to("#round1-t7", { opacity: 0, duration: 0.08 }, 9.52);
      tl.fromTo("#round1-h10", { opacity: 0 }, { opacity: 1, duration: 0.3 }, 5.76);
      tl.to("#round1-h10", { opacity: 0, duration: 0.12 }, 13.32);
      tl.set(["#round1-b2", "#round1-t6"], { opacity: 0 }, 2);
      tl.to("#round1-t7", { opacity: 0, duration: 4 }, 12);
      window.__timelines["round1"] = tl;
    })();
  </script>
</template>`;

const read = async () => sceneElementsOf((await openComposition(scene)).getRootElements(), scene, 13.44, new Set(["round1-cap"]));

describe("a scene's elements by id", () => {
  it("are timed by their tweens, first to last, clamped to the scene, with their words", async () => {
    const got = await read();
    expect(got.find((e) => e.id === "round1-t6")).toEqual({ id: "round1-t6", tag: "div", start: 2, duration: 3.28, text: "Throw." });
    // Its last tween runs past the scene's end: it ends with the scene.
    expect(got.find((e) => e.id === "round1-t7")).toMatchObject({ start: 7.68, duration: 5.76, text: "damage" });
  });

  it("are timed by their own data-start and data-duration", async () => {
    expect((await read()).find((e) => e.id === "round1-w1-v")).toMatchObject({ tag: "video", start: 0, duration: 13.44, text: null });
  });

  it("take the times of the timed element holding them when they have none", async () => {
    expect((await read()).find((e) => e.id === "round1-h10-brute")).toMatchObject({ tag: "em", start: 5.76, duration: 7.68, text: "0%" });
  });

  it("hold to the scene's end from a single moment's set", async () => {
    expect((await read()).find((e) => e.id === "round1-b2")).toMatchObject({ start: 2, duration: 11.44 });
  });

  it("leave out the scene's root, its cue elements and what nothing times", async () => {
    const ids = (await read()).map((e) => e.id);
    expect(ids).not.toContain("round1-root");
    expect(ids).not.toContain("round1-cap");
    expect(ids).not.toContain("round1-never");
  });
});

describe("a scene's element by its path from the root (HomeStudio loose-ends/226)", () => {
  const at = async (path: string) => elementAtPath((await openComposition(scene)).getRootElements(), scene, 13.44, "round1", path);

  it("is found step by step, each its tag and place among its parent's children of that tag, timed as the timed element holding it", async () => {
    // The HUD's first div has no id: it is on while #round1-h10 around it is.
    expect(await at("div[4]/div[1]")).toEqual({ path: "div[4]/div[1]", tag: "div", start: 5.76, duration: 7.68, text: "P1 0%" });
    expect(await at("div[2]/span[1]")).toMatchObject({ tag: "span", start: 2, duration: 3.28, text: "Throw." });
  });

  it("says the id of one that has one, and times it by its own tweens", async () => {
    expect(await at("div[3]")).toEqual({ id: "round1-t7", path: "div[3]", tag: "div", start: 7.68, duration: 5.76, text: "damage" });
  });

  it("is null where the path finds nothing, or isn't a path", async () => {
    expect(await at("div[9]")).toBeNull();
    expect(await at("div[4]/em[1]")).toBeNull();
    expect(await at("div > em")).toBeNull();
    expect(elementAtPath((await openComposition(scene)).getRootElements(), scene, 13.44, "round2", "div[1]")).toBeNull();
  });
});

describe("a scene's source", () => {
  const project = async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "hs-source-"));
    await mkdir(path.join(folder, "score"));
    await mkdir(path.join(folder, "compositions"));
    await writeFile(
      path.join(folder, "score", "build.py"),
      ["def b(n):", "    return n", "", "def open_():", '    s = scene("open", 0, 1, "")', "", "def round1():", '    s = scene("round1", 1, 2, "")', "", "def finale():", '    s = scene("end", 2, 3, "")', ""].join("\n"),
    );
    // Generated files don't count.
    await writeFile(path.join(folder, "compositions", "gen.js"), "function round1() {}\n");
    return folder;
  };

  it("is the generator's function named after the slot", async () => {
    const folder = await project();
    expect(await sceneSourceOf(folder, "round1")).toEqual({ file: "score/build.py", line: 7, function: "round1" });
    expect(await sceneSourceOf(folder, "open")).toEqual({ file: "score/build.py", line: 4, function: "open_" });
  });

  it("is else the function that names the slot in quotes, and null when none does", async () => {
    const folder = await project();
    expect(await sceneSourceOf(folder, "end")).toEqual({ file: "score/build.py", line: 10, function: "finale" });
    expect(await sceneSourceOf(folder, "arcade-end")).toBeNull();
  });
});

describe("a mention of an element", () => {
  const timeline: MentionTimeline = {
    composition: "playtest",
    width: 1920,
    height: 1080,
    scenes: [
      { slot: "open", producer: "arcade", shot: "r1", title: null, start: 0, end: 3.917, seconds: 3.917, head: 0, rate: 1, cues: [], camera: [] },
      {
        slot: "round1",
        producer: "arcade",
        shot: "r1",
        title: null,
        start: 3.917,
        end: 17.357,
        seconds: 13.44,
        head: 3.917,
        rate: 1,
        cues: [],
        camera: [],
        elements: [{ id: "round1-t7", tag: "div", start: 11.597, end: 13.517, text: "damage" }],
      },
    ],
    audio: { tracks: [] },
    voices: [],
  };
  const sources = new Map([["round1", { file: "score/build.py", line: 373, function: "round1" }]]);

  it("is resolved to its scene, its times and words, and the function that writes its scene", () => {
    const [got] = resolveMentions(timeline, [], [{ kind: "element", id: "round1-t7" }], [], sources);
    expect(got).toEqual({
      label: "#round1-t7",
      kind: "element",
      found: true,
      slot: "round1",
      sceneStart: 3.917,
      sceneEnd: 17.357,
      element: { id: "round1-t7", tag: "div", start: 11.597, end: 13.517, text: "damage" },
      inScene: { start: 7.68, end: 9.6 },
      source: { file: "score/build.py", line: 373, function: "round1" },
    });
  });

  it("says it names nothing when no scene has it", () => {
    const [got] = resolveMentions(timeline, [], [{ kind: "element", id: "round1-t7", slot: "open" }]);
    expect(got).toMatchObject({ label: "#round1-t7", kind: "element", found: false });
  });

  it("without an id is named by its path in its scene, with the time it was picked at", () => {
    const withPath: MentionTimeline = { ...timeline, scenes: timeline.scenes.map((s) => (s.slot === "round1" ? { ...s, elements: [...s.elements!, { path: "div[4]/div[1]", tag: "div", start: 9.677, end: 17.357, text: "P1 0%" }] } : s)) };
    const [got] = resolveMentions(withPath, [], [{ kind: "element", slot: "round1", path: "div[4]/div[1]", time: 12.4 }], [], sources);
    expect(got).toEqual({
      label: "@round1 div[4]/div[1]",
      kind: "element",
      found: true,
      slot: "round1",
      sceneStart: 3.917,
      sceneEnd: 17.357,
      element: { path: "div[4]/div[1]", tag: "div", start: 9.677, end: 17.357, text: "P1 0%" },
      inScene: { start: 5.76, end: 13.44 },
      source: { file: "score/build.py", line: 373, function: "round1" },
      time: 12.4,
    });
    expect(resolveMentions(withPath, [], [{ kind: "element", slot: "open", path: "div[4]/div[1]" }])[0]).toMatchObject({ found: false, note: expect.stringMatching(/Nothing is at/) });
    expect(resolveMentions(withPath, [], [{ kind: "element", path: "div[4]/div[1]" }])[0]).toMatchObject({ found: false, note: expect.stringMatching(/slot/) });
  });

  it("picked on the picture is a mention of studio_state's selection, by its id or else its path", () => {
    const picked = mentionsOfSelection({ scenes: [], cues: [], camera: [], audioClips: [], tracks: [], words: [], comments: [], elements: [{ slot: "round1", path: "div[4]/div[1]", time: 12.4 }, { slot: "round1", id: "round1-t7", time: 12 }] });
    expect(picked).toEqual([
      { kind: "element", slot: "round1", path: "div[4]/div[1]", time: 12.4 },
      { kind: "element", slot: "round1", id: "round1-t7", time: 12 },
    ]);
  });

  it("is given with a comment pinned to it, as it is now", () => {
    const comment = { id: "c1", start: 11, end: 13, words: "#round1-t7 bigger", who: "owner" as const, state: "open" as const, at: "", thread: [], answeredBy: [], element: { slot: "round1", id: "round1-t7" } };
    const [got] = resolveMentions(timeline, [comment], [{ kind: "comment", id: "c1" }]);
    expect(got!.element).toEqual({ slot: "round1", id: "round1-t7", tag: "div", start: 11.597, end: 13.517, text: "damage" });
  });
});
