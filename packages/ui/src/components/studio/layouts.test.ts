import { describe, expect, it } from "vitest";
import { PROJECT_KINDS } from "@homestudio/contract/api";
import { LAYOUTS, lanesFor, layoutById, layoutForKind, pickLayout, rememberLayout, SHOW_LAYOUT, storedLayout } from "./layouts";

describe("layouts", () => {
  it("opens by kind", () => {
    expect([layoutForKind("show"), layoutForKind("tutorial"), layoutForKind("trailer"), layoutForKind("blank"), layoutForKind(undefined)]).toEqual(["words", "full", "full", "full", "full"]);
  });
  it("the owner's own choice wins over the project's, which wins over the kind's", () => {
    expect(pickLayout("full", "steps", "show")).toBe("full");
    expect(pickLayout(null, "steps", "show")).toBe("steps");
    expect(pickLayout("nonsense", null, "show")).toBe("words");
  });
  it("words first keeps the video, Voice, Captions and Cuts, and everything inside a scene", () => {
    const all = ["scenes", "tracks", "audio", "captions", "cuts", "motion", "blocks"].map((id) => ({ id }));
    const words = layoutById("words")!;
    expect(lanesFor(all, words, false).map((l) => l.id)).toEqual(["scenes", "tracks", "audio", "captions", "cuts"]);
    expect(lanesFor(all, words, true)).toHaveLength(7);
    expect(lanesFor(all, layoutById("full")!, false)).toHaveLength(7);
    expect(LAYOUTS.map((l) => l.id)).toEqual(["words", "steps", "full"]);
  });
  it("a simple show has its video, audio, captions and cuts, without the prep's Tracks lane", () => {
    const all = ["scenes", "tracks", "audio", "captions", "cuts", "motion", "blocks"].map((id) => ({ id }));
    expect(lanesFor(all, SHOW_LAYOUT, false).map((l) => l.id)).toEqual(["scenes", "audio", "captions", "cuts"]);
  });
  it("every layout has the video row, so every kind opens with it (854)", () => {
    const all = ["scenes", "tracks", "audio", "captions", "cuts", "motion", "blocks"].map((id) => ({ id }));
    for (const layout of [...LAYOUTS, SHOW_LAYOUT]) expect(lanesFor(all, layout, false).map((l) => l.id), layout.id).toContain("scenes");
    for (const kind of [...PROJECT_KINDS, undefined]) expect(lanesFor(all, layoutById(layoutForKind(kind))!, false).map((l) => l.id), String(kind)).toContain("scenes");
  });
  it("remembers the switch for the composition and its project", () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    rememberLayout("cut-1", "gig", "steps");
    expect(storedLayout("cut-1", "gig")).toEqual({ own: "steps", ofProject: "steps" });
    expect(storedLayout("cut-2", "gig")).toEqual({ own: null, ofProject: "steps" });
  });
});
