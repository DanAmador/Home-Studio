import { describe, expect, it } from "vitest";
import type { AudioTrack, CompositionAudio, ScriptMoment } from "@homestudio/contract/api";
import { collapseAll, DEFAULT_VIEW, expandAll, isOpen, KINDS, readView, resetFilters, setFollow, setOpen, shownCount, shows, soloSource, sourceOf, sourcesOf, toggleKind, toggleSource, writeView } from "./script-view";

const track = (n: number, label: string, voice: boolean): AudioTrack => ({ n, id: `track-a${n}`, label, volume: 1, muted: false, solo: false, hidden: false, voice, duck: !voice });
const audio = { tracks: [track(1, "Voice", true), track(2, "The Slow Shuffle", false), track(3, "Mic", true)], clips: [], files: [] } as CompositionAudio;
const sentenceOn = (t: string): ScriptMoment => ({ id: `s-${t}`, at: 1, kind: "sentence", slot: "a", path: ["a"], source: { kind: "audio", track: t, clip: "c" }, text: "hi", ref: {} });
const footage: ScriptMoment = { id: "f", at: 1, kind: "action", slot: "a", path: ["a"], source: { kind: "footage" }, text: "click", ref: {} };

describe("the Script's sources and filters (C.1)", () => {
  it("lists every track by label, then footage and marks, and comments only in Comment mode", () => {
    const sources = sourcesOf(audio, false);
    expect(sources.map((s) => s.label)).toEqual(["Voice", "The Slow Shuffle", "Mic", "Footage", "Marks"]);
    expect(sourcesOf(audio, true).at(-1)!.label).toBe("Comments");
    expect(new Set(sources.map((s) => s.color)).size).toBeGreaterThan(3);
  });

  it("names a line's source", () => {
    expect(sourceOf(sentenceOn("track-a2"))).toBe("audio:track-a2");
    expect(sourceOf(footage)).toBe("footage");
  });

  it("solos one source in a click, and resets", () => {
    const sources = sourcesOf(audio, false);
    const solo = soloSource(DEFAULT_VIEW, "audio:track-a2", sources.map((s) => s.key));
    expect(shownCount(solo, sources)).toEqual({ shown: 1, of: 5 });
    expect(shows(solo)(sentenceOn("track-a1"))).toBe(false);
    expect(shows(solo)(sentenceOn("track-a2"))).toBe(true);
    expect(shownCount(resetFilters(solo), sources)).toEqual({ shown: 5, of: 5 });
    // Soloing the one alone shows everything again.
    expect(soloSource(solo, "audio:track-a2", sources.map((s) => s.key)).hiddenSources).toEqual([]);
  });

  it("hides a source or a kind by a toggle, and shows it by another", () => {
    expect(shows(toggleKind(DEFAULT_VIEW, "sentence"))(sentenceOn("track-a1"))).toBe(false);
    const off = toggleSource(DEFAULT_VIEW, "footage");
    expect(shows(off)(footage)).toBe(false);
    expect(shows(toggleSource(off, "footage"))(footage)).toBe(true);
  });

  it("keeps the view per composition, and reads a damaged one as the default", () => {
    const solo = soloSource(DEFAULT_VIEW, "audio:track-a2", sourcesOf(audio, false).map((s) => s.key));
    const kept = new Map<string, string>();
    writeView({ setItem: (k, v) => void kept.set(k, v) }, "cut", solo);
    expect(readView({ getItem: (k) => kept.get(k) ?? null }, "cut")).toEqual(solo);
    expect(readView({ getItem: () => "{nope" }, "cut")).toEqual(DEFAULT_VIEW);
    expect(readView({ getItem: () => null }, "other")).toEqual(DEFAULT_VIEW);
  });
});

describe("folding and follow mode (C.3)", () => {
  const all = ["a", "g", "g1", "g2"];
  const playing = ["g", "g2"];
  const open = (v: typeof DEFAULT_VIEW) => all.filter((s) => isOpen(v, s, playing));

  it("opens the scenes on the playing path and folds the others", () => {
    expect(open(DEFAULT_VIEW)).toEqual(["g", "g2"]);
  });
  it("lets a header opened by hand stay open while playing moves", () => {
    const v = setOpen(DEFAULT_VIEW, "a", true);
    expect(isOpen(v, "a", ["g", "g1"])).toBe(true);
    expect(isOpen(setOpen(v, "a", false), "a", ["a"])).toBe(false);
  });
  it("collapses and expands all, and follow brings the playing path back", () => {
    expect(open(collapseAll(DEFAULT_VIEW, all))).toEqual([]);
    expect(open(expandAll(DEFAULT_VIEW, all))).toEqual(all);
    expect(open(setFollow(collapseAll(DEFAULT_VIEW, all), true))).toEqual(["g", "g2"]);
  });
  it("opens every header with follow off and nothing set by hand", () => {
    expect(open(setFollow(DEFAULT_VIEW, false))).toEqual(all);
  });

  it("includes step in KINDS and toggles/reads step filters", () => {
    expect(KINDS).toContain("step");
    const step: ScriptMoment = { id: "st", at: 0, kind: "step", slot: "a", path: ["a"], source: { kind: "footage" }, text: "Step 1", ref: {} };
    const hidden = toggleKind(DEFAULT_VIEW, "step");
    expect(shows(hidden)(step)).toBe(false);
    expect(shows(hidden)(footage)).toBe(true);
    const kept = new Map<string, string>();
    writeView({ setItem: (k, v) => void kept.set(k, v) }, "tut", hidden);
    expect(readView({ getItem: (k) => kept.get(k) ?? null }, "tut").hiddenKinds).toEqual(["step"]);
  });
});
