import { describe, expect, it } from "vitest";
import type { Mark } from "@homestudio/contract/api";
import { briefOf, clipCopyOf } from "../src/brief";
import { mark } from "./fixtures";

/** A web shot of a take's clip, as the browser adapter writes it: 90 frames, two clicks, a beat, two regions. */
const manifest = {
  recipe: "explorer-tour",
  parameters: { clip: "Pick and play" },
  commit: "abc",
  fps: 30,
  width: 1920,
  height: 1080,
  frames: 90,
  filmedAt: "2026-10-07T10:00:00.000Z",
  url: "https://example.test/",
  about: "A tour of the explorer.",
  take: "explorer-tour",
  clip: { name: "Pick and play", title: "Pick a step and play it" },
  beats: [{ name: "open", frame: 0 }, { name: "played", frame: 75 }],
  actions: [
    { frame: 20, do: "click", who: "step:3", words: "Click step 3", region: "step-3" },
    { frame: 50, do: "click", who: "button:play", words: "Click Play", region: "button-play" },
    { frame: 60, do: "click", who: "step:3", words: "Click step 3", region: "step-3" },
  ],
};
const rows = Array.from({ length: 90 }, (_, frame) => ({
  frame,
  t: frame / 30,
  regions: { "step-3": frame >= 10 ? [100, 200, 40, 40] : null, "button-play": frame >= 40 && frame < 80 ? [500, 900, 120, 48] : null },
}));

describe("a shot's brief", () => {
  it("says each action in words on its frame, with the region it acted on and where that was, by the event id a mark pins to", () => {
    const brief = briefOf({ producer: "web", shot: "explorer-tour-pick-and-play", manifest, rows, marks: [] });
    expect(brief).toMatchObject({
      producer: "web",
      shot: "explorer-tour-pick-and-play",
      recipe: "explorer-tour",
      take: "explorer-tour",
      clip: "Pick and play",
      copy: { title: "Pick a step and play it", about: "A tour of the explorer." },
      fps: 30,
      frames: 90,
      seconds: 3,
      width: 1920,
      height: 1080,
    });
    expect(brief.actions).toEqual([
      { event: "action:Click step 3#1", frame: 20, at: 0.667, do: "click", who: "step:3", words: "Click step 3", region: "step-3", box: [100, 200, 40, 40] },
      { event: "action:Click Play#1", frame: 50, at: 1.667, do: "click", who: "button:play", words: "Click Play", region: "button-play", box: [500, 900, 120, 48] },
      { event: "action:Click step 3#2", frame: 60, at: 2, do: "click", who: "step:3", words: "Click step 3", region: "step-3", box: [100, 200, 40, 40] },
    ]);
    expect(brief.beats).toEqual([
      { event: "beat:open#1", name: "open", frame: 0, at: 0 },
      { event: "beat:played#1", name: "played", frame: 75, at: 2.5 },
    ]);
    expect(brief.regions).toEqual([
      { name: "button-play", from: 40, to: 79, frames: 40 },
      { name: "step-3", from: 10, to: 89, frames: 80 },
    ]);
  });

  it("gives a click that takes its target off the screen the box its target had when it was pressed", () => {
    // A click that opens another page: the button is gone on the frame its click lands.
    const leaving = rows.map((r) => ({ ...r, regions: { ...r.regions, "button-play": r.frame >= 40 && r.frame < 50 ? [500, 900, 120, 48] : null } }));
    const brief = briefOf({ producer: "web", shot: "s", manifest, rows: leaving, marks: [] });
    expect(brief.actions[1]).toMatchObject({ frame: 50, region: "button-play", box: [500, 900, 120, 48] });
    // Never a box from before the action before it: that was another press.
    const never = rows.map((r) => ({ ...r, regions: { ...r.regions, "button-play": r.frame < 15 ? [1, 2, 3, 4] : null } }));
    expect(briefOf({ producer: "web", shot: "s", manifest, rows: never, marks: [] }).actions[1]?.box).toBeNull();
  });

  it("places each mark: on its event's words, on its frame or its range, in seconds", () => {
    const marks = [
      mark({ id: "e1", kind: "caption", text: "Pick the third step", pin: { type: "event", event: "action:Click step 3#2", before: 3, after: 15 } }),
      mark({ id: "f1", kind: "zoom", text: "", pin: { type: "frame", frame: 45 }, target: "button-play" }),
      mark({ id: "r1", kind: "highlight", text: "", pin: { type: "range", from: 30, to: 0 } }),
      mark({ id: "lost", kind: "note", text: "Was on a hit", pin: { type: "event", event: "hit:fat#2", before: 0, after: 0 } }),
    ] as Mark[];
    expect(briefOf({ producer: "web", shot: "s", manifest, rows, marks }).marks).toEqual([
      { id: "e1", kind: "caption", text: "Pick the third step", target: null, on: "Click step 3", from: 1.9, to: 2.5 },
      { id: "f1", kind: "zoom", text: "", target: "button-play", on: null, from: 1.5, to: 1.5 },
      { id: "r1", kind: "highlight", text: "", target: null, on: null, from: 0, to: 1 },
      { id: "lost", kind: "note", text: "Was on a hit", target: null, on: "hit:fat#2", from: null, to: null },
    ]);
  });

  it("names each action of a shot filmed since by its verb and who, as its data track does, and places a mark pinned to its words before", () => {
    const keyed = rows.map((r) => {
      const a = manifest.actions.find((x) => x.frame === r.frame);
      return a ? { ...r, action: a.words, action_key: `${a.do}:${a.who}` } : r;
    });
    const marks = [
      mark({ id: "k", kind: "caption", text: "Play it", pin: { type: "event", event: "action:click:button:play#1", before: 0, after: 15 } }),
      mark({ id: "w", kind: "caption", text: "Again", pin: { type: "event", event: "action:Click step 3#2", before: 0, after: 15 } }),
    ] as Mark[];
    const brief = briefOf({ producer: "web", shot: "s", manifest, rows: keyed, marks });
    expect(brief.actions.map((a) => [a.event, a.words])).toEqual([
      ["action:click:step:3#1", "Click step 3"],
      ["action:click:button:play#1", "Click Play"],
      ["action:click:step:3#2", "Click step 3"],
    ]);
    expect(brief.marks.map((m) => [m.id, m.on, m.from])).toEqual([["k", "Click Play", 1.667], ["w", "Click step 3", 2]]);
  });

  it("gives a helper verb's action the first control it clicked as its region, with the box it had once the pointer reached it", () => {
    // A helper verb is who "page": it fills a field (frames 20 to 39), then clicks Save, measured from frame 40, then Agree from 70.
    const helper = { ...manifest, actions: [{ frame: 20, do: "save-name", who: "page", words: 'Save the name: "Grace"', region: "Save" }, { frame: 85, do: "click", who: "step:3", words: "Click step 3", region: "step-3" }] };
    const measured = rows.map((r) => ({ ...r, regions: { Save: r.frame >= 40 ? [900, 700, 120, 48] : null, Agree: r.frame >= 70 ? [900, 800, 20, 20] : null } }));
    const brief = briefOf({ producer: "web", shot: "s", manifest: helper, rows: measured, marks: [] });
    expect(brief.actions[0]).toMatchObject({ frame: 20, who: "page", region: "Save", box: [900, 700, 120, 48] });
    expect(brief.regions).toEqual([{ name: "Agree", from: 70, to: 89, frames: 20 }, { name: "Save", from: 40, to: 89, frames: 50 }]);
  });

  it("is short for a shot that records no actions or beats, such as one from Unity", () => {
    const brief = briefOf({ producer: "arcade", shot: "alpha", manifest: { recipe: "range", fps: 30, width: 1920, height: 1080, frames: 3 }, rows: [{ frame: 0 }, { frame: 1 }, { frame: 2 }], marks: [] });
    expect(brief).toMatchObject({ recipe: "range", clip: null, take: null, copy: { title: null, about: null }, actions: [], beats: [], regions: [], marks: [] });
  });
});

describe("a clip's copy from its manifest", () => {
  it("is its clip's title (its name without one) and what it shows (its own, else the performance's)", () => {
    expect(clipCopyOf(manifest)).toEqual({ title: "Pick a step and play it", about: "A tour of the explorer." });
    expect(clipCopyOf({ clip: { name: "Open", about: "The composer opens." }, about: "Tour" })).toEqual({ title: "Open", about: "The composer opens." });
    expect(clipCopyOf({ recipe: "range" })).toEqual({ title: null, about: null });
    // The name a producer gave its take (731) comes before the clip's name, and after a title the clip says.
    expect(clipCopyOf({ recipe: "range", label: "Blast on Bat", clip: { name: "again" } })).toEqual({ title: "Blast on Bat", about: null });
    expect(clipCopyOf({ recipe: "range", label: "Blast on Bat", clip: { name: "again", title: "Again" } })).toEqual({ title: "Again", about: null });
  });
});

describe("a shot's brief of its camera", () => {
  it("lists each camera action filmed into the picture, in words, on the frame it began, by the event id its data track gives it", () => {
    const filmed = {
      ...manifest,
      camera: [
        { frame: 40, do: "frame", who: "testid:details", size: "close", words: "frame Details, close" },
        { frame: 10, do: "orbit", who: "model", words: "orbit model" },
        { frame: 70, do: "wide", words: "wide" },
      ],
    };
    expect(briefOf({ producer: "web", shot: "s", manifest: filmed, rows, marks: [] }).camera).toEqual([
      { event: "camera:orbit:model#1", frame: 10, at: 0.333, do: "orbit", who: "model", size: null, words: "orbit model" },
      { event: "camera:frame:testid:details#1", frame: 40, at: 1.333, do: "frame", who: "testid:details", size: "close", words: "frame Details, close" },
      { event: "camera:wide#1", frame: 70, at: 2.333, do: "wide", who: null, size: null, words: "wide" },
    ]);
    // A shot whose camera moved nothing in the picture says so: none.
    expect(briefOf({ producer: "web", shot: "s", manifest, rows, marks: [] }).camera).toEqual([]);
  });
});
