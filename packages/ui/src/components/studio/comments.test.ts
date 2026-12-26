import { describe, expect, it } from "vitest";
import type { Comment, CompositionShot } from "@homestudio/contract/api";
import { barsOf, boxOfDrag, elementsIn, filterElements, hashParts, hashQuery, inLane, onPicture, openCount, spanFor, statusOf, statusWords } from "./comments";

const comment = (id: string, start: number, end: number, extra: Partial<Comment> = {}): Comment => ({ id, start, end, words: id, who: "owner", state: "open", at: "2026-10-09T10:00:00Z", thread: [], answeredBy: [], ...extra });

describe("the Comments lane", () => {
  it("lays comments on the axis in frames, overlapping ones in rows of their own, a moment at least a frame wide", () => {
    const rows = barsOf([comment("c1", 1, 3), comment("c2", 2, 4), comment("c3", 5, 5), comment("c4", 3, 3.5)], 30);
    expect(rows.map((r) => r.map((b) => b.comment.id))).toEqual([["c1", "c4", "c3"], ["c2"]]);
    const c3 = rows[0]!.find((b) => b.comment.id === "c3")!;
    expect(c3.to - c3.from).toBe(1);
    expect(rows[0]![0]).toMatchObject({ from: 30, to: 90 });
  });

  it("is empty with no comments", () => {
    expect(barsOf([], 30)).toEqual([]);
  });
});

describe("where a comment stands", () => {
  const said = (who: "owner" | "claude", at: string) => ({ who, words: "…", at });
  const answered = { thread: [said("claude", "2026-10-09T11:00:00Z")] };
  const pass = { startedAt: "2026-10-09T10:30:00Z" };
  it("is sent while the owner spoke last, worked on once a pass running took it, needing the owner once Claude answered", () => {
    expect(statusOf(comment("c1", 1, 2), null)).toBe("sent");
    expect(statusOf(comment("c1", 1, 2), pass)).toBe("working");
    expect(statusOf(comment("c1", 1, 2, { at: "2026-10-09T10:45:00Z" }), pass)).toBe("sent");
    expect(statusOf(comment("c1", 1, 2, answered), null)).toBe("attention");
    expect(statusOf(comment("c1", 1, 2, answered), pass)).toBe("attention");
    expect(statusOf(comment("c1", 1, 2, { ...answered, state: "resolved" }), null)).toBe("resolved");
  });

  it("goes back to the owner's word once the owner answers or changes it after Claude's answer", () => {
    expect(statusOf(comment("c1", 1, 2, { thread: [...answered.thread, said("owner", "2026-10-09T12:00:00Z")] }), null)).toBe("sent");
    expect(statusOf(comment("c1", 1, 2, { ...answered, editedAt: "2026-10-09T12:00:00Z" }), null)).toBe("sent");
    expect(statusOf(comment("c1", 1, 2, { ...answered, editedAt: "2026-10-09T10:45:00Z" }), null)).toBe("attention");
    // Answered again by a pass that started after: a pass started before the owner's word doesn't take it.
    expect(statusOf(comment("c1", 1, 2, { ...answered, editedAt: "2026-10-09T12:00:00Z" }), { startedAt: "2026-10-09T12:30:00Z" })).toBe("working");
    expect(statusOf(comment("c1", 1, 2, { ...answered, editedAt: "2026-10-09T12:00:00Z" }), { startedAt: "2026-10-09T11:30:00Z" })).toBe("sent");
  });
});

describe("a box drawn on the picture", () => {
  const picture = { width: 400, height: 200 };
  it("is shares of the picture, from whichever corner the drag started", () => {
    expect(boxOfDrag({ x: 300, y: 150 }, { x: 100, y: 50 }, picture)).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  });
  it("stays inside the picture when the drag leaves it", () => {
    expect(boxOfDrag({ x: 300, y: 100 }, { x: 500, y: 300 }, picture)).toEqual({ x: 0.75, y: 0.5, w: 0.25, h: 0.5 });
    expect(boxOfDrag({ x: -50, y: 0 }, { x: 40, y: 20 }, picture)).toEqual({ x: 0, y: 0, w: 0.1, h: 0.1 });
  });
  it("is nothing when it is only a click", () => {
    expect(boxOfDrag({ x: 100, y: 100 }, { x: 102, y: 101 }, picture)).toBeNull();
  });
});

describe("the boxes shown over the picture", () => {
  const boxed = { box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  it("are the open comments with a box whose span holds the playhead, and the picked one wherever it is", () => {
    const comments = [comment("c1", 1, 3, boxed), comment("c2", 1, 3), comment("c3", 5, 6, boxed), comment("c4", 1, 3, { ...boxed, state: "resolved" }), comment("c5", 8, 9, boxed)];
    expect(onPicture(comments, 2, "c5", true).map((c) => c.id)).toEqual(["c1", "c5"]);
    expect(onPicture(comments, 2, "c4", true).map((c) => c.id)).toEqual(["c1", "c4"]);
    expect(onPicture(comments, 4, null, true)).toEqual([]);
  });
  it("hold a comment at its end, where a moment's span is", () => {
    expect(onPicture([comment("c1", 2, 2, boxed)], 2, null, true)).toHaveLength(1);
    expect(onPicture([comment("c1", 2, 3, boxed)], 3, null, true)).toHaveLength(1);
  });
});

describe("the boxes with Comment mode off", () => {
  const boxed = { box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  const comments = [comment("c1", 1, 3, boxed), comment("c2", 1, 3, boxed)];
  it("are none, but the picked comment's", () => {
    expect(onPicture(comments, 2, null, false)).toEqual([]);
    expect(onPicture(comments, 2, "c2", false).map((c) => c.id)).toEqual(["c2"]);
  });
});

describe("Comment mode", () => {
  const comments = [comment("c1", 1, 2), comment("c2", 3, 4, { state: "resolved" }), comment("c3", 5, 6)];
  it("counts the open comments only", () => {
    expect(openCount(comments)).toBe(2);
    expect(openCount([])).toBe(0);
  });
  it("shows no comments in the lane while off, whatever else is set", () => {
    expect(inLane(comments, { mode: false, showResolved: true, picked: "c1" })).toEqual([]);
  });
  it("shows the open ones when on, and the resolved ones too with Show resolved", () => {
    expect(inLane(comments, { mode: true, showResolved: false, picked: null }).map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(inLane(comments, { mode: true, showResolved: true, picked: null }).map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
  });
  it("keeps the picked comment in the lane even once resolved", () => {
    expect(inLane(comments, { mode: true, showResolved: false, picked: "c2" }).map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
  });
});

describe("the span a new comment gets", () => {
  const scene = { start: 4, seconds: 3 };
  it("is a cue's, when one is picked", () => {
    expect(spanFor({ time: 5, total: 20, scene, cue: { start: 1, duration: 0.5 } })).toEqual({ start: 5, end: 5.5 });
  });
  it("is a scene's, when one is picked", () => {
    expect(spanFor({ time: 5, total: 20, scene })).toEqual({ start: 4, end: 7 });
  });
  it("is two seconds from the playhead otherwise, short of the end", () => {
    expect(spanFor({ time: 5, total: 20 })).toEqual({ start: 5, end: 7 });
    expect(spanFor({ time: 19.5, total: 20 })).toEqual({ start: 19.5, end: 20 });
  });
});

describe("a comment's #id", () => {
  const scenes = [
    { slot: "open", start: 0, seconds: 3.917, elements: [], sceneElements: [{ id: "open-t1", tag: "div", start: 1, duration: 2, text: "OVERDRIVE" }] },
    {
      slot: "round1",
      start: 3.917,
      seconds: 13.44,
      elements: [{ id: "round1-cap", start: 0.5, duration: 1, props: {}, words: [{ part: null, text: "Round one" }] }],
      sceneElements: [
        { id: "round1-t6", tag: "div", start: 2, duration: 3.28, text: "Throw." },
        { id: "round1-t7", tag: "div", start: 7.68, duration: 1.92, text: "damage" },
        { id: "round1-h10-brute", tag: "em", start: 5.76, duration: 7.68, text: "0%" },
      ],
    },
  ] as unknown as CompositionShot[];

  it("offers the elements on at some moment of the span, in composition seconds, with the scene's cues", () => {
    const got = elementsIn(scenes, { start: 5, end: 8 });
    expect(got.map((e) => e.id)).toEqual(["round1-t6", "round1-cap"]);
    expect(got[0]).toEqual({ slot: "round1", id: "round1-t6", tag: "div", start: 5.917, end: 9.197, text: "Throw." });
    expect(elementsIn(scenes, { start: 2.5, end: 10 }).map((e) => e.id)).toEqual(["open-t1", "round1-t6", "round1-h10-brute", "round1-cap"]);
    // A moment offers what is on at it.
    expect(elementsIn(scenes, { start: 12, end: 12 }).map((e) => e.id)).toEqual(["round1-t7", "round1-h10-brute"]);
  });

  it("is typed after a # that starts a word", () => {
    expect(hashQuery("make #round1-t", 14)).toEqual({ from: 5, query: "round1-t" });
    expect(hashQuery("#", 1)).toEqual({ from: 0, query: "" });
    expect(hashQuery("colour#ff0", 10)).toBeNull();
    expect(hashQuery("#round1 bigger", 14)).toBeNull();
  });

  it("filters by what was typed, ids beginning with it first", () => {
    const list = elementsIn(scenes, { start: 0, end: 20 });
    expect(filterElements(list, "-T").map((e) => e.id)).toEqual(["open-t1", "round1-t6", "round1-t7"]);
    expect(filterElements(list, "brute").map((e) => e.id)).toEqual(["round1-h10-brute"]);
  });

  it("shows in the words as a chip", () => {
    expect(hashParts("make #round1-t7 bigger, like #ff0")).toEqual([{ text: "make " }, { text: "#round1-t7", id: "round1-t7" }, { text: " bigger, like " }, { text: "#ff0", id: "ff0" }]);
    expect(hashParts("#a")).toEqual([{ text: "#a", id: "a" }]);
    expect(hashParts("no ids")).toEqual([{ text: "no ids" }]);
  });
});


it("comment status names the chosen assistant", () => {
  expect(statusWords("working", "your assistant")).toBe("Your assistant is working on it");
  expect(statusWords("attention", "your assistant")).toBe("Your assistant answered: needs your attention");
  expect(statusWords("working", "Claude")).toBe("Claude is working on it");
});
