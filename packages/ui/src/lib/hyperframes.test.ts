import { describe, expect, it } from "vitest";
import { appliedAs, blockMark, codeParts, componentsSaid, droppedSecond, elementsCarrying, fromRegistry, heldBy, lengthSaid, madeOfSaid, mountCutShort, overlayLabel, overlaysOf, previewOf, previewPlays, putSaid, sceneLabel, shapeAgainst, titlesOf, topTags } from "./hyperframes";

const block = (dimensions?: { width: number; height: number }) => ({ type: "block" as const, dimensions });

describe("shapeAgainst", () => {
  it("says nothing when a block is the composition's shape", () => {
    expect(shapeAgainst(block({ width: 1920, height: 1080 }), { width: 1920, height: 1080 })).toBeNull();
  });

  it("says a tall block is taller, and why that matters", () => {
    expect(shapeAgainst(block({ width: 1080, height: 1920 }), { width: 1920, height: 1080 })).toEqual({
      words: "1080×1920, taller than this one",
      why: "1080×1920 against the composition's 1920×1080: it plays at its own size, pinned top left, until a block's shape can be fitted.",
    });
  });

  it("says a landscape block is wider than a tall composition", () => {
    expect(shapeAgainst(block({ width: 1920, height: 1080 }), { width: 1080, height: 1920 })?.words).toContain("wider than this one");
  });

  it("says the same shape at another size when only the size differs", () => {
    expect(shapeAgainst(block({ width: 1920, height: 1080 }), { width: 3840, height: 2160 })?.words).toBe("1920×1080, the same shape at another size");
  });

  it("says nothing for a component, which declares no shape", () => {
    expect(shapeAgainst({ type: "component", dimensions: undefined }, { width: 1920, height: 1080 })).toBeNull();
  });
});

describe("previewOf", () => {
  it("gives both when the item has both", () => {
    expect(previewOf({ preview: { video: "a.mp4", poster: "a.png" } })).toEqual({ video: "a.mp4", poster: "a.png" });
  });

  it("gives null for the field the item hasn't, and for no preview at all", () => {
    expect(previewOf({ preview: { video: "a.mp4" } })).toEqual({ video: "a.mp4", poster: null });
    expect(previewOf({ preview: { poster: "a.png" } })).toEqual({ video: null, poster: "a.png" });
    expect(previewOf({})).toEqual({ video: null, poster: null });
  });

  it("plays only with a video: a poster alone is a picture", () => {
    expect(previewPlays({ preview: { video: "a.mp4" } })).toBe(true);
    expect(previewPlays({ preview: { poster: "a.png" } })).toBe(false);
    expect(previewPlays({})).toBe(false);
  });
});

describe("lengthSaid", () => {
  it("says the seconds a block declares, and nothing for a component", () => {
    expect(lengthSaid({ duration: 12 })).toBe("12 s");
    expect(lengthSaid({ duration: 7.4 })).toBe("7 s");
    expect(lengthSaid({})).toBeNull();
    expect(lengthSaid({ duration: 0 })).toBeNull();
  });
});

describe("topTags", () => {
  it("puts the most carried first, then alphabetically, cut to n", () => {
    const items = [{ tags: ["data", "chart"] }, { tags: ["data", "ranking"] }, { tags: ["data", "chart"] }, { tags: ["text"] }];
    expect(topTags(items, 3)).toEqual([
      { tag: "data", count: 3 },
      { tag: "chart", count: 2 },
      { tag: "ranking", count: 1 },
    ]);
  });

  it("has none for items with none", () => {
    expect(topTags([{ tags: [] }], 5)).toEqual([]);
    expect(topTags([{ tags: ["a"] }], 0)).toEqual([]);
  });
});

describe("droppedSecond", () => {
  it("is the frame in seconds, to the millisecond", () => {
    expect(droppedSecond(75, 30, 10)).toBe(2.5);
    expect(droppedSecond(1, 30, 10)).toBe(0.033);
  });

  it("is 0 before the first scene and never past the end", () => {
    expect(droppedSecond(-40, 30, 10)).toBe(0);
    expect(droppedSecond(9000, 30, 10)).toBe(10);
  });

  it("is 0 for a composition with nothing on it, and for no frame rate", () => {
    expect(droppedSecond(300, 30, 0)).toBe(0);
    expect(droppedSecond(300, 0, 10)).toBe(0);
  });
});

describe("appliedAs", () => {
  const item = { name: "badge-pop", type: "component" as const };
  const merged = { slot: "intro", how: "merged" as const };

  it("says a component whose notes were written is running, and how many were", () => {
    const said = appliedAs({ item, scene: merged, wiring: [], wired: 2, bare: false });
    expect(said.state).toBe("running");
    expect(said.words).toBe("badge-pop is in intro, with 2 wiring notes written into the scene as timeline calls: it animates from the scene's start.");
    expect(said.notes).toEqual([]);
    expect(said.needs).toBeNull();
  });

  it("says a mounted sub-composition animates itself", () => {
    const said = appliedAs({ item, scene: { slot: "intro", how: "mounted" }, wiring: [], wired: 0, bare: false });
    expect(said.state).toBe("running");
    expect(said.words).toContain("animates itself");
  });

  it("says a component with no note and markup of its own needs no wiring", () => {
    const said = appliedAs({ item, scene: merged, wiring: [], wired: 0, bare: false });
    expect(said).toMatchObject({ state: "running", words: "badge-pop is in intro and needs no wiring.", notes: [] });
  });

  it("hands back the note whole when it could not be written, and does not call the component running", () => {
    const note = "const rows = [...document.querySelectorAll('.row')];\nrows.forEach((r, i) => tl.to(r, { x: 0 }, i));";
    const said = appliedAs({ item, scene: merged, wiring: [note], wired: 0, bare: false });
    expect(said.state).toBe("by-hand");
    expect(said.words).toContain("will not animate until it is wired by hand");
    expect(said.notes).toEqual([note]);
    expect(said.needs).toBeNull();
  });

  it("says what was written beside what is still to do", () => {
    const said = appliedAs({ item, scene: merged, wiring: ["a", "b"], wired: 1, bare: false });
    expect(said.words).toContain("1 wiring note was written into the scene; the rest is below");
    expect(said.notes).toEqual(["a", "b"]);
  });

  it("makes a component with no markup its own state, whether or not its calls were written", () => {
    const written = appliedAs({ item, scene: merged, wiring: [], wired: 1, bare: true });
    expect(written.state).toBe("element");
    expect(written.words).toBe("badge-pop is in intro, and it has nothing to show yet.");
    expect(written.needs).toContain("elements of your own in intro have to carry them");
    expect(written.needs).toContain("1 wiring note was written into the scene as timeline calls and play once there is an element for them");
    const none = appliedAs({ item, scene: merged, wiring: [], wired: 0, bare: true });
    expect(none.state).toBe("element");
    expect(none.needs).not.toContain("written");
  });

  it("reads a component with no markup and an unwritten note as an element-less one first, with the note still handed back", () => {
    const said = appliedAs({ item, scene: merged, wiring: ["note"], wired: 0, bare: true });
    expect(said.state).toBe("element");
    expect(said.notes).toEqual(["note"]);
    expect(said.needs).toContain("elements of your own in intro have to carry them");
    expect(said.needs).toContain("still to be wired by hand is below");
  });

  describe("naming what a component with no markup needs", () => {
    const soft = { item: { name: "soft-blur-in", type: "component" as const }, scene: merged, wiring: [], wired: 1, bare: true, places: [".hf-soft-blur-in"] };

    it("names the class when the engine does, and no longer says only 'that class'", () => {
      const said = appliedAs(soft);
      expect(said.state).toBe("element");
      expect(said.words).toBe("soft-blur-in is in intro, and it has nothing to show yet.");
      expect(said.needs).toBe("It brought no element of its own: put `.hf-soft-blur-in` on an element in intro before there is anything to animate. Its 1 wiring note was written into the scene as timeline calls and play once there is an element for them.");
      expect(said.needs).not.toContain("that class");
    });

    it("names several, as a list, on elements", () => {
      const two = appliedAs({ ...soft, places: [".parallax-zoom-grid", ".parallax-zoom-card"] }).needs;
      expect(two).toContain("put `.parallax-zoom-grid` and `.parallax-zoom-card` on elements in intro");
      expect(appliedAs({ ...soft, places: [".a", ".b", "#c"] }).needs).toContain("put `.a`, `.b` and `#c` on elements in intro");
    });

    it("says nothing of a class the engine could not tell, rather than something wrong", () => {
      for (const places of [undefined, []]) {
        const said = appliedAs({ ...soft, places });
        expect(said.state).toBe("element");
        expect(said.needs).toContain("its style and script name classes");
        expect(said.needs).not.toContain("`");
      }
    });

    it("says which of them the scene already has, and asks only for the others", () => {
      const said = appliedAs({ ...soft, places: [".grid", ".card"] }, { ".grid": 1, ".card": 0 });
      expect(said.state).toBe("element");
      expect(said.needs).toContain("put `.card` on an element in intro");
      expect(said.needs).not.toContain("put `.grid`");
      expect(said.needs).toContain("intro already has 1 element with `.grid`.");
    });

    it("is not element-less when the scene has an element for every one of them: it animates them", () => {
      const said = appliedAs(soft, { ".hf-soft-blur-in": 2 });
      expect(said.state).toBe("running");
      expect(said.words).toBe("soft-blur-in is in intro, with 1 wiring note written into the scene as timeline calls: it animates from the scene's start. It brought no element of its own: intro already has 2 elements with `.hf-soft-blur-in`, which it animates.");
      expect(said.needs).toBeNull();
    });

    it("keeps a note still to be wired by hand when every selector is held", () => {
      const said = appliedAs({ ...soft, wiring: ["note"] }, { ".hf-soft-blur-in": 1 });
      expect(said.state).toBe("by-hand");
      expect(said.notes).toEqual(["note"]);
      expect(said.words).toContain("1 element with `.hf-soft-blur-in`");
    });

    it("asks as before when the scene was not read or the answer is none", () => {
      expect(appliedAs(soft, undefined).state).toBe("element");
      expect(appliedAs(soft, { ".hf-soft-blur-in": 0 }).needs).toContain("put `.hf-soft-blur-in` on an element in intro");
    });

    it("does not touch a component that brought markup", () => {
      expect(appliedAs({ ...soft, bare: false, places: [".x"] }, { ".x": 0 }).words).not.toContain("brought no element");
    });
  });
});

describe("codeParts", () => {
  it("splits a sentence at its backticks", () => {
    expect(codeParts("put `.a` and `.b` here")).toEqual([
      { text: "put ", code: false },
      { text: ".a", code: true },
      { text: " and ", code: false },
      { text: ".b", code: true },
      { text: " here", code: false },
    ]);
    expect(codeParts("no code")).toEqual([{ text: "no code", code: false }]);
  });
});

describe("elementsCarrying", () => {
  const scene = `<template id="s"><div data-composition-id="s" class="stage" data-duration="3">
    <h1 class="title hf-soft-blur-in">Hello</h1>
    <p class='hf-soft-blur-in'>Again</p>
    <p class="hf-soft-blur-in-not">Another class</p>
    <p id="hero">Id</p>
    <!-- <p class="hf-soft-blur-in">commented</p> -->
  </div>
  <style>.hf-soft-blur-in { opacity: 0 }</style>
  <script>document.querySelectorAll(".hf-soft-blur-in"); el.innerHTML = '<i class="hf-soft-blur-in"></i>';</script></template>`;

  it("counts the elements of the markup that carry a class, whole token by whole token", () => {
    expect(elementsCarrying(scene, ".hf-soft-blur-in")).toBe(2);
    expect(elementsCarrying(scene, ".title")).toBe(1);
    expect(elementsCarrying(scene, ".stage")).toBe(1);
  });

  it("counts an id as an id and not a class", () => {
    expect(elementsCarrying(scene, "#hero")).toBe(1);
    expect(elementsCarrying(scene, "#title")).toBe(0);
    expect(elementsCarrying(scene, ".hero")).toBe(0);
  });

  it("does not take a rule, a call, a comment or a string in a script for an element", () => {
    expect(elementsCarrying(`<style>.a{}</style><script>x('<b class="a">')</script><!-- <i class="a"> -->`, ".a")).toBe(0);
  });

  it("keys the answer by selector", () => {
    expect(heldBy(scene, [".title", ".missing", "#hero"])).toEqual({ ".title": 1, ".missing": 0, "#hero": 1 });
  });

  it("reads an attribute value with a > in it without losing the tag", () => {
    expect(elementsCarrying(`<div data-x="a>b" class="k"></div>`, ".k")).toBe(1);
  });
});

describe("what a scene says of the registry (HomeStudio#124)", () => {
  const titles = titlesOf([
    { name: "canopy-part-title", title: "Canopy Part Title" },
    { name: "soft-blur-in", title: "Soft Blur In" },
  ]);
  const handMade: { slot: string; copy: { title: null }; block?: string; components?: string[] } = { slot: "title-card", copy: { title: null } };

  it("reads a block's scene by the block's title, and by its name where the registry is not read or does not hold it", () => {
    expect(sceneLabel({ slot: "canopy-part-title", copy: { title: null }, block: "canopy-part-title" }, titles)).toBe("Canopy Part Title");
    expect(sceneLabel({ slot: "canopy-part-title", copy: { title: null }, block: "canopy-part-title" })).toBe("canopy-part-title");
    expect(sceneLabel({ slot: "a", copy: { title: null }, block: "gone-from-registry" }, titles)).toBe("gone-from-registry");
  });

  it("keeps the title the owner gave a scene over the block's", () => {
    expect(sceneLabel({ slot: "a", copy: { title: " Chapter one " }, block: "canopy-part-title" }, titles)).toBe("Chapter one");
  });

  it("reads a hand-made scene exactly as before: its copy's title, else its slot, with or without the registry", () => {
    expect(sceneLabel(handMade, titles)).toBe("title-card");
    expect(sceneLabel({ slot: "a", copy: { title: "Intro" } }, titles)).toBe("Intro");
    expect(blockMark(handMade, titles)).toBeNull();
    expect(madeOfSaid(handMade, titles)).toBeNull();
    expect(fromRegistry(handMade)).toBe(false);
  });

  it("marks a block's clip with one line that names the components too, and a component alone marks nothing", () => {
    expect(blockMark({ block: "canopy-part-title" }, titles)).toBe("Block Canopy Part Title, from HyperFrames' registry");
    expect(blockMark({ block: "canopy-part-title", components: ["soft-blur-in", "unknown-one"] }, titles)).toBe("Block Canopy Part Title, from HyperFrames' registry, with Soft Blur In, unknown-one");
    expect(blockMark({ components: ["soft-blur-in"] }, titles)).toBeNull();
  });

  it("heads a block's settings with its title, what it came from and its components; a component alone has no title", () => {
    expect(madeOfSaid({ block: "canopy-part-title", components: ["soft-blur-in"] }, titles)).toEqual({
      title: "Canopy Part Title",
      from: "the block canopy-part-title of HyperFrames' registry",
      components: [{ name: "soft-blur-in", title: "Soft Blur In" }],
    });
    expect(madeOfSaid({ components: ["soft-blur-in"] }, titles)).toEqual({ title: null, from: null, components: [{ name: "soft-blur-in", title: "Soft Blur In" }] });
    expect(componentsSaid({}, titles)).toEqual([]);
  });
});

describe("what a block's drop came to, and the overlays on the timeline (HomeStudio#145)", () => {
  const titles = titlesOf([
    { name: "follow-badge", title: "Follow Badge" },
    { name: "lt-clean-bar", title: "Lower Third" },
  ]);
  const mounted = (over: string, start: number, seconds: number) => ({ item: { name: "follow-badge" }, mounted: { slot: `${over}-over`, over, start, seconds } });

  it("says a mount in the words of a mount and a scene in the words of a scene, and never one as the other", () => {
    // Over the scene it covers, counted from that scene and not from the cut: the sentence #145 asked for.
    expect(putSaid(mounted("gp-intro", 5, 9), titles)).toEqual({ words: "Follow Badge is over gp-intro, 5 s in, for 9 s.", instead: true });
    // A block that became a scene of its own is on the cut at a second, which is a different thing said differently.
    expect(putSaid({ item: { name: "follow-badge" }, scene: { slot: "follow-badge", at: 12, seconds: 4.5 } }, titles)).toEqual({
      words: "Follow Badge is in the video at 12 s, 4.5 s of its own.",
      instead: false,
    });
    // An install with no second placed nothing, so there is nothing to say.
    expect(putSaid({ item: { name: "follow-badge" } }, titles)).toBeNull();
  });

  it("offers 'put it on its own' only for a mount, since a scene of its own is already the plainest thing it could do", () => {
    expect(putSaid(mounted("gp-intro", 0, 4.5), titles)!.instead).toBe(true);
    expect(putSaid({ item: { name: "follow-badge" }, scene: { slot: "follow-badge", at: 0, seconds: 4.5 } }, titles)!.instead).toBe(false);
  });

  it("says a name where the registry has no title for it, as every other word about the registry does", () => {
    expect(putSaid(mounted("gp-intro", 1, 2))!.words).toBe("follow-badge is over gp-intro, 1 s in, for 2 s.");
    expect(overlayLabel({ block: "lt-clean-bar" }, titles)).toBe("Lower Third");
    expect(overlayLabel({ block: "unknown-one" }, titles)).toBe("unknown-one");
  });

  it("says when the scene ended first, so a 2 s badge of 9 s is not found out in the player", () => {
    expect(mountCutShort({ seconds: 2 }, { duration: 9 })).toBe("Its own 9 s did not fit: the scene ends first, so it plays 2 s.");
    // It played its whole length: nothing was lost, so nothing is said.
    expect(mountCutShort({ seconds: 4.5 }, { duration: 4.5 })).toBeNull();
    expect(mountCutShort({ seconds: 4.5 }, {})).toBeNull();
  });

  it("puts every overlay on the cut's own seconds, at any depth, a holder's start added and an overlay's offset last", () => {
    const scenes = [
      { slot: "a", start: 0, seconds: 10, overlays: [{ slot: "a-over", block: "follow-badge", at: 5, seconds: 4 }] },
      {
        slot: "holder",
        start: 10,
        seconds: 8,
        // A scene inside a holder counts its start from the holder, so the holder's 10 s is added on the way down.
        scenes: [{ slot: "inner", start: 3, seconds: 5, overlays: [{ slot: "inner-over", block: "lt-clean-bar", at: 1, seconds: 2 }] }],
      },
    ] as unknown as Parameters<typeof overlaysOf>[0];
    expect(overlaysOf(scenes)).toEqual([
      { slot: "a-over", block: "follow-badge", at: 5, seconds: 4, over: "a", start: 5 },
      { slot: "inner-over", block: "lt-clean-bar", at: 1, seconds: 2, over: "inner", start: 14 },
    ]);
    expect(overlaysOf([])).toEqual([]);
  });

  it("reads a scene with only an overlay as one of the registry's, so the titles are read for it", () => {
    expect(fromRegistry({ overlays: [{ block: "follow-badge" }] })).toBe(true);
    expect(fromRegistry({})).toBe(false);
  });
});
