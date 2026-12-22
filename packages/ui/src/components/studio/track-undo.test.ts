import { describe, expect, it } from "vitest";
import { patchLabel } from "@homestudio/contract/tracks";
import { trackUndo } from "./track-undo";

describe("the page's mirror of the track edits Undo takes back", () => {
  it("takes the newest edit back first, brings it again with Redo, and forgets Redo when another edit is made", () => {
    const u = trackUndo();
    const seen: number[] = [];
    u.subscribe(() => seen.push(1));
    u.made("sets/club.mp4", patchLabel({ segments: { bits: { "bits-1": { end: 9 } } } }));
    u.made("sets/club.mp4", patchLabel({ labels: { speakers: { S1: { name: "Ben" } } } }));
    expect(u.get()).toEqual({ recording: "sets/club.mp4", done: ["a bit's edges", "a speaker's name"], undone: [] });
    u.undid();
    expect(u.get()).toMatchObject({ done: ["a bit's edges"], undone: ["a speaker's name"] });
    u.redid();
    expect(u.get()).toMatchObject({ done: ["a bit's edges", "a speaker's name"], undone: [] });
    u.undid();
    u.made("sets/club.mp4", "the bar");
    expect(u.get().undone).toEqual([]);
    expect(seen.length).toBe(6);
  });

  it("starts over on another recording, and lets go when the composition changes", () => {
    const u = trackUndo();
    u.made("sets/club.mp4", "the bar");
    u.made("sets/other.mp4", "a title");
    expect(u.get()).toEqual({ recording: "sets/other.mp4", done: ["a title"], undone: [] });
    u.clear();
    expect(u.get()).toEqual({ recording: null, done: [], undone: [] });
    u.undid();
    expect(u.get().done).toEqual([]);
  });
});
