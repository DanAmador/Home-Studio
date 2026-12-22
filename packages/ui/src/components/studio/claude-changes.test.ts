import { describe, expect, it } from "vitest";
import type { CompositionDetail, ConversationEntry } from "@homestudio/contract/api";
import { changeTarget, isPlan, turnsOf, type ChangeEntry } from "./claude-changes";

const detail = {
  seconds: 10,
  shotsInOrder: [
    { slot: "a", start: 0, seconds: 4, elements: [] },
    { slot: "b", start: 4, seconds: 6, elements: [{ id: "b-zoom", start: 1 }] },
  ],
} as unknown as CompositionDetail;
const change = (more: Partial<ChangeEntry>): ChangeEntry => ({ kind: "change", at: "t", tool: "set_cue", subject: "cue b-zoom", ...more });

describe("a change chip", () => {
  it("seeks to the change's time and picks its cue", () => {
    expect(changeTarget(change({ slot: "b", cue: "b-zoom", time: 5 }), detail, 30)).toEqual({ frame: 150, pick: { kind: "cue", slot: "b", id: "b-zoom" }, block: ['[data-cue="b:b-zoom"], [data-overlay-block="b:b-zoom"]', '[data-clip="b"]'] });
  });
  it("seeks to the scene's start and picks the scene without a time, or when its cue is gone", () => {
    expect(changeTarget(change({ slot: "b" }), detail, 30)).toMatchObject({ frame: 120, pick: { kind: "scene", slot: "b" }, block: ['[data-clip="b"]'] });
    expect(changeTarget(change({ slot: "b", cue: "gone", time: 6 }), detail, 30)).toMatchObject({ frame: 180, pick: { kind: "scene", slot: "b" } });
  });
  it("only seeks for a change of the whole composition, and does nothing for one with no place", () => {
    expect(changeTarget(change({ time: 2 }), detail, 30)).toEqual({ frame: 60, pick: null, block: [] });
    expect(changeTarget(change({ slot: "removed" }), detail, 30)).toEqual({ frame: null, pick: null, block: [] });
    expect(changeTarget(change({ time: 99 }), detail, 30).frame).toBe(300);
  });
});

describe("a change at depth", () => {
  const grouped = {
    seconds: 40,
    shotsInOrder: [
      { slot: "a", start: 0, seconds: 20, elements: [] },
      { slot: "round3", start: 20, seconds: 20, elements: [], scenes: [{ slot: "round3-a", start: 0, seconds: 8, elements: [] }, { slot: "round3-b", start: 8, seconds: 12, elements: [{ id: "cap", start: 1 }] }] },
    ],
  } as unknown as CompositionDetail;
  it("is listed under the scene inside the group: its frame, its pick and its clip", () => {
    expect(changeTarget(change({ slot: "round3-b" }), grouped, 30)).toMatchObject({ frame: 840, pick: { kind: "scene", slot: "round3-b" }, block: ['[data-clip="round3-b"]'] });
    expect(changeTarget(change({ slot: "round3-b", cue: "cap" }), grouped, 30)).toMatchObject({ pick: { kind: "cue", slot: "round3-b", id: "cap" } });
  });
});

describe("turns", () => {
  it("group each message with what followed it, numbered as the engine numbers them", () => {
    const e = (kind: string, more = {}) => ({ kind, at: "t", ...more }) as unknown as ConversationEntry;
    const turns = turnsOf([e("user", { text: "a" }), e("text"), e("end"), e("user", { text: "b" }), e("change"), e("end")]);
    expect(turns.map((t) => [t.n, t.entries.map((x) => x.kind)])).toEqual([
      [1, ["user", "text", "end"]],
      [2, ["user", "change", "end"]],
    ]);
  });
  it("tell a numbered plan from an answer", () => {
    expect(isPlan("Here's the plan:\n1. Cut the intro\n2. Move the demo first\nSay go.")).toBe(true);
    expect(isPlan("I added 1 caption.")).toBe(false);
  });
});
