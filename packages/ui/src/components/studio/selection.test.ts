import { describe, expect, it } from "vitest";
import { allPicks, cueKey, itemOf, NO_MORE, type Pick, pickAlso, readPick, slotOf, splitCueKey, toggleMore, writePick } from "./selection";

/** What's picked, as the address keeps it, and the picks a ⇧ or ⌘ click adds to or takes from. Pure. */

describe("a pick in the address", () => {
  const picks: Exclude<Pick, null>[] = [
    { kind: "scene", slot: "intro" },
    { kind: "cue", slot: "intro", id: "intro-zoom-1" },
    { kind: "audio", id: "a1-2" },
    { kind: "track", n: 2 },
    { kind: "comment", id: "c7" },
    { kind: "item", lane: "cuts", id: "r1" },
    { kind: "item", lane: "camera", id: "3" },
    { kind: "item", lane: "cuts", id: "a:b:c" },
  ];

  it("reads back as it was written, whatever its kind", () => {
    for (const p of picks) expect(readPick(writePick(p))).toEqual(p);
  });

  it("keeps a cue id that holds colons", () => {
    expect(readPick("cue:intro:hf:title:2")).toEqual({ kind: "cue", slot: "intro", id: "hf:title:2" });
  });

  it("is nothing when the address holds none, or something it can't read", () => {
    expect(writePick(null)).toBeNull();
    expect(readPick(null)).toBeNull();
    expect(readPick("cue:intro")).toBeNull();
    expect(readPick("track:0")).toBeNull();
    expect(readPick("lane:3")).toBeNull();
  });

  it("names its scene when it's a scene or a cue", () => {
    expect(slotOf({ kind: "cue", slot: "outro", id: "x" })).toBe("outro");
    expect(slotOf({ kind: "scene", slot: "outro" })).toBe("outro");
    expect(slotOf({ kind: "audio", id: "a" })).toBeNull();
    expect(slotOf(null)).toBeNull();
  });

  it("keys a cue by its scene and id, and back", () => {
    expect(splitCueKey(cueKey("intro", "hf:title"))).toEqual({ slot: "intro", id: "hf:title" });
  });
});

describe("a ⇧ or ⌘ click", () => {
  it("adds the clicked one to the lead pick, and leads with it", () => {
    const { picks, lead } = toggleMore(new Set(), "a", "b");
    expect([...picks]).toEqual(["a", "b"]);
    expect(lead).toBe("b");
  });

  it("takes a picked one out, the first left leading", () => {
    const { picks, lead } = toggleMore(new Set(["a", "b"]), "b", "b");
    expect([...picks]).toEqual(["a"]);
    expect(lead).toBe("a");
  });

  it("never leaves nothing picked", () => {
    const { picks, lead } = toggleMore(new Set(), "a", "a");
    expect([...picks]).toEqual(["a"]);
    expect(lead).toBe("a");
  });

  it("starts from the click alone when nothing leads", () => {
    const { picks, lead } = toggleMore(new Set(), null, "c");
    expect([...picks]).toEqual(["c"]);
    expect(lead).toBe("c");
  });
});

describe("an item of a lane", () => {
  it("is kept as item:<lane>:<id>, ids with colons whole", () => {
    expect(writePick({ kind: "item", lane: "cuts", id: "r1" })).toBe("item:cuts:r1");
    expect(readPick("item:cuts:a:b")).toEqual({ kind: "item", lane: "cuts", id: "a:b" });
    expect(readPick("item:cuts")).toBeNull();
  });
  it("answers only for its own lane", () => {
    const p: Pick = { kind: "item", lane: "camera", id: "2" };
    expect(itemOf(p, "camera")).toBe("2");
    expect(itemOf(p, "cuts")).toBeNull();
    expect(itemOf({ kind: "scene", slot: "x" }, "camera")).toBeNull();
    expect(itemOf(null, "cuts")).toBeNull();
  });
});

describe("picking things of more than one kind", () => {
  const scene = { kind: "scene", slot: "a" } as const;
  const sound = { kind: "audio", id: "music" } as const;
  const cue = { kind: "cue", slot: "b", id: "cap:1" } as const;
  it("keeps the one picked before when a ⇧ click adds one of another kind", () => {
    const first = pickAlso(scene, NO_MORE, sound);
    const both = pickAlso(first.lead, first.more, cue);
    expect(both.lead).toEqual(cue);
    expect(allPicks(both.lead, both.more)).toEqual([cue, scene, sound]);
    const without = pickAlso(both.lead, both.more, sound);
    expect(allPicks(without.lead, without.more)).toEqual([cue, scene]);
  });
  it("lets go of a comment or a track picked first", () => {
    const { lead, more } = pickAlso({ kind: "track", n: 1 }, NO_MORE, sound);
    expect(allPicks(lead, more)).toEqual([sound]);
  });
});
