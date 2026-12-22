import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublisher, elementPickOf, selectionOf, type PathNode } from "./studio-state";

const none = { pick: null, scenePicks: new Set<string>(), cuePicks: new Set<string>(), camera: null, words: [] };

describe("the studio's picks as the engine keeps them", () => {
  it("lists the lead cue first, then the cues picked with it, each by its scene and id", () => {
    const s = selectionOf({ ...none, pick: { kind: "cue", slot: "intro", id: "zoom:1" }, cuePicks: new Set(["intro:zoom:1", "outro:cap-2"]) });
    expect(s).toEqual({ scenes: [], cues: [{ slot: "intro", id: "zoom:1" }, { slot: "outro", id: "cap-2" }], camera: [], audioClips: [], tracks: [], words: [], comments: [] });
  });

  it("puts a picked audio clip, track, camera keyframe and words in their own lists", () => {
    expect(selectionOf({ ...none, pick: { kind: "audio", id: "voice" }, words: ["voice:w3", "voice:w4"], camera: { slot: "intro", id: "intro-camera-1" } })).toEqual({
      scenes: [],
      cues: [],
      camera: [{ slot: "intro", id: "intro-camera-1" }],
      audioClips: ["voice"],
      tracks: [],
      words: ["voice:w3", "voice:w4"],
      comments: [],
    });
    expect(selectionOf({ ...none, pick: { kind: "track", n: 2 } }).tracks).toEqual([2]);
    expect(selectionOf({ ...none, pick: { kind: "scene", slot: "a" }, scenePicks: new Set(["b", "a"]) }).scenes).toEqual(["a", "b"]);
  });
});

describe("a picked comment", () => {
  it("is told to the engine by its id", () => {
    expect(selectionOf({ ...none, pick: { kind: "comment", id: "c2" } }).comments).toEqual(["c2"]);
    expect(selectionOf(none).comments).toEqual([]);
  });
});

describe("the range marked on the timeline", () => {
  it("is told to the engine with the picks, and left out when none is marked", () => {
    const s = selectionOf({ ...none, pick: { kind: "scene", slot: "a" }, range: { start: 9.2, end: 10.467 } });
    expect(s.range).toEqual({ start: 9.2, end: 10.467 });
    expect(s.scenes).toEqual(["a"]);
    expect("range" in selectionOf({ ...none, range: null })).toBe(false);
    expect("range" in selectionOf(none)).toBe(false);
  });
});

/** A node of a document as a path reads one: a tag, an id, attributes, and its parent and children linked. */
function node(tagName: string, attrs: Record<string, string> = {}, children: PathNode[] = []): PathNode {
  const n: PathNode = { tagName: tagName.toUpperCase(), id: attrs.id ?? "", parentElement: null, children, getAttribute: (name) => attrs[name] ?? null };
  for (const c of children) c.parentElement = n;
  return n;
}

describe("an element picked on the picture (loose-ends/226)", () => {
  // The owner's case: a half-opacity picture over the whole frame, with no id, in an authored scene.
  const img = node("img");
  const cam = node("div", { class: "cam" }, [node("video", { id: "set-footage" })]);
  const veil = node("div", {}, [node("span"), img]);
  const heading = node("h2", { id: "set-heading" });
  const root = node("div", { id: "set-root", "data-composition-id": "set" }, [node("style"), cam, heading, veil]);
  node("div", { "data-composition-id": "set" }, [root]);

  it("is named by its scene and its path from the scene's root, each step its tag and place among its parent's children of that tag, with the time", () => {
    expect(elementPickOf(img, 24.4666)).toEqual({ slot: "set", path: "div[2]/img[1]", time: 24.467 });
  });

  it("is named by its id when it has one", () => {
    expect(elementPickOf(heading, 3)).toEqual({ slot: "set", id: "set-heading", time: 3 });
  });

  it("is named from the scene file's root the player puts inside its host, the root's id kept aside", () => {
    const pic = node("img");
    const inner = node("div", { "data-hf-inner-root": "true", "data-hf-authored-id": "set-root" }, [node("div", { class: "cam" }), node("div", {}, [pic])]);
    node("div", { id: "set", "data-composition-id": "set" }, [inner]);
    expect(elementPickOf(pic, 24.467)).toEqual({ slot: "set", path: "div[2]/img[1]", time: 24.467 });
    expect(elementPickOf(inner, 24.467)).toBeNull();
  });

  it("is no element pick for a scene's root, or for an element in no scene", () => {
    expect(elementPickOf(root, 1)).toBeNull();
    expect(elementPickOf(node("div", {}, []), 1)).toBeNull();
  });

  it("is told to the engine with the picks, and left out when none is picked", () => {
    expect(selectionOf({ ...none, elements: [{ slot: "set", path: "div[2]/img[1]", time: 24.467 }] }).elements).toEqual([{ slot: "set", path: "div[2]/img[1]", time: 24.467 }]);
    expect("elements" in selectionOf({ ...none, elements: [] })).toBe(false);
  });
});

describe("the studio telling the engine what it shows", () => {
  afterEach(() => vi.useRealTimers());
  const setup = () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    let hidden = false;
    const p = createPublisher(async (state) => void sent.push(state), () => hidden);
    return { p, sent, hide: (h: boolean) => (hidden = h) };
  };

  it("sends once it has settled, and not again for the same state", () => {
    const { p, sent } = setup();
    p.push('{"a":1}');
    vi.advanceTimersByTime(300);
    p.push('{"a":1}');
    vi.advanceTimersByTime(300);
    expect(sent).toEqual([{ a: 1 }]);
  });

  it("sends nothing from a hidden page, and sends what it shows when it comes back to the front", () => {
    const { p, sent, hide } = setup();
    hide(true);
    p.push('{"a":1}');
    vi.advanceTimersByTime(300);
    expect(sent).toEqual([]);
    hide(false);
    p.resync();
    vi.advanceTimersByTime(300);
    expect(sent).toEqual([{ a: 1 }]);
  });

  it("sends the same state again when the page returns to the front, for another tab may have been the last to tell the engine", () => {
    const { p, sent } = setup();
    p.push('{"a":1}');
    vi.advanceTimersByTime(300);
    p.resync();
    vi.advanceTimersByTime(300);
    expect(sent).toEqual([{ a: 1 }, { a: 1 }]);
  });
});
