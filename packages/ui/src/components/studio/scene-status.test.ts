import { describe, expect, it } from "vitest";
import type { CompositionShot } from "@homestudio/contract/api";
import { missingFootage, missingSceneAt, missingScenes, sceneAtTime, sceneStatus } from "./scene-status";

/** One level for a scene's footage, worst first, and every line of its tooltip. */

describe("a scene's status", () => {
  it("is ok, with no issue, when all is fine", () => {
    expect(sceneStatus({})).toEqual({ level: "ok", lines: [] });
  });

  it("is bad when the footage is missing", () => {
    const s = sceneStatus({ missing: true });
    expect(s.level).toBe("bad");
    expect(s.lines[0]).toMatch(/missing/);
  });

  it("is bad when it holds over a second, warn under", () => {
    expect(sceneStatus({ hold: 1.5 }).level).toBe("bad");
    expect(sceneStatus({ hold: 1 }).level).toBe("warn");
    expect(sceneStatus({ hold: 0.4 }).lines[0]).toMatch(/0\.4 s/);
    expect(sceneStatus({ hold: 0 }).level).toBe("ok");
  });

  it("is warn for changed marks and for outdated footage", () => {
    expect(sceneStatus({ marksChanged: true }).level).toBe("warn");
    const s = sceneStatus({ outdated: "its recipe's file changed" });
    expect(s.level).toBe("warn");
    expect(s.lines[0]).toBe("Footage is outdated: its recipe's file changed");
    expect(sceneStatus({ outdated: "" }).lines).toEqual(["Footage is outdated"]);
    expect(sceneStatus({ outdated: null }).level).toBe("ok");
  });

  it("is busy while filming, with its %", () => {
    expect(sceneStatus({ filming: { percent: 41.6 } })).toEqual({ level: "busy", lines: ["Filming 42%"] });
    expect(sceneStatus({ filming: {} }).lines).toEqual(["Filming"]);
  });

  it("doesn't call footage missing while it films", () => {
    expect(sceneStatus({ missing: true, filming: { percent: 10 } })).toEqual({ level: "busy", lines: ["Filming 10%"] });
  });

  it("ranks the worst first and lists every issue", () => {
    const s = sceneStatus({ missing: true, marksChanged: true, hold: 2, outdated: "", filming: null });
    expect(s.level).toBe("bad");
    expect(s.lines).toHaveLength(4);
    expect(s.lines[0]).toMatch(/missing/);
    expect(s.lines[1]).toMatch(/holds/);
    expect(s.lines[2]).toMatch(/Marks changed/);
  });

  it("says the recipe and the framing as facts, after the issues, without raising the level", () => {
    expect(sceneStatus({ recipe: "login", framedIn: "9:16" })).toEqual({ level: "ok", lines: ["Made from recipe login", "Framed apart in 9:16"] });
    const s = sceneStatus({ recipe: "login", marksChanged: true });
    expect(s.level).toBe("warn");
    expect(s.lines).toEqual(["Marks changed since they were copied in as text and effects", "Made from recipe login"]);
  });
});

describe("missingFootage", () => {
  it("returns null when every footage item is present or the list is empty", () => {
    expect(missingFootage([])).toBeNull();
    expect(missingFootage([{ shot: "a", producer: "acme", present: true, case: { experiment: "e", case: "a" } }], 3)).toBeNull();
  });

  it("counts missing clips, total scenes, filmable cases, and distinct producers", () => {
    const list = [
      { shot: "take-4-clip-1", producer: "acme", present: false, case: { experiment: "motor", case: "clip-1" } },
      { shot: "take-4-clip-2", producer: "acme", present: false, case: null },
      { shot: "take-4-clip-3", producer: "arcade", present: true, case: { experiment: "clips", case: "clip-3" } },
    ];
    expect(missingFootage(list, 9)).toEqual({
      missing: 2,
      of: 9,
      filmable: 1,
      producers: ["acme"],
    });
    expect(missingFootage(list)).toEqual({
      missing: 2,
      of: 3,
      filmable: 1,
      producers: ["acme"],
    });
  });
});

describe("sceneAtTime, missingScenes, and missingSceneAt", () => {
  const leaf = (slot: string, start: number, seconds: number): CompositionShot =>
    ({
      slot,
      producer: "acme",
      shot: `motor/${slot}`,
      start,
      seconds,
      head: 0,
      rate: 1,
      elements: [],
      camera: [],
      variables: [],
    }) as unknown as CompositionShot;

  const shots = [leaf("mt-title", 0, 3.5), leaf("take-4-clip-1", 3.5, 20.7), leaf("mt-end", 24.2, 3.5)];
  const detail = {
    source: undefined,
    shotsInOrder: shots,
    footage: [{ shot: "take-4-clip-1", producer: "acme", present: false }],
  };

  it("finds the leaf scene at a time and lists missing scenes", () => {
    expect(sceneAtTime(shots, 1)?.slot).toBe("mt-title");
    expect(sceneAtTime(shots, 10)?.slot).toBe("take-4-clip-1");
    expect(sceneAtTime(shots, 27.7)?.slot).toBe("mt-end");
    expect(sceneAtTime(shots, 30)).toBeNull();
    expect(missingScenes(detail).map((s) => s.slot)).toEqual(["take-4-clip-1"]);
    expect(missingSceneAt(detail, 1)).toBeNull();
    expect(missingSceneAt(detail, 10)?.slot).toBe("take-4-clip-1");
  });
});
