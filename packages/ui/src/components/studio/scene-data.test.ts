import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecipeSpec } from "@homestudio/contract";
import type { CompositionDetail, CompositionShot, DataColumn } from "@homestudio/contract/api";
import { hintsFor } from "../recipe-editor/hints";
import { eventColumns, prefetchScene, recipeOfSummary, rowsFrom, type SceneSummary } from "./scene-case";

const col = (name: string, type: DataColumn["type"], constant = false): DataColumn => ({ name, type, min: null, max: null, constant });
const columns = [col("frame", "number"), col("tick", "number"), col("bruteDamage", "number"), col("bruteRight", "boolean"), col("bruteLeft", "boolean", true), col("regions", "object"), col("camera", "text"), col("camera_key", "text")];
const recipe = {
  name: "rooftop",
  parameters: [],
  events: [
    { kind: "hit", label: "hit", columns: "*Damage", when: "rises", detail: "+{by}", by: 0.5 },
    { kind: "push", label: "presses", columns: "*Right", when: "on" },
    { kind: "push", label: "presses", columns: "*Left", when: "on" },
    { kind: "exit", label: "leaves", columns: "regions", when: "leaves" },
    { kind: "camera", label: "camera", columns: "camera", when: "says", key: "camera_key" },
  ],
} as unknown as RecipeSpec;

describe("what a recipe's events read of a scene's rows", () => {
  it("names the columns its rules match and the one they key on, as keys of an object column when that's all they read", () => {
    const want = eventColumns(recipe, hintsFor("p", recipe), columns);
    // The constant bruteLeft is nothing happening; tick is read by no rule.
    expect(want).toEqual({ names: ["bruteDamage", "bruteRight", "camera", "camera_key", "regions"], presence: true });
  });

  it("asks for the object column whole when a rule reads more of it than its keys", () => {
    const rules = [{ kind: "x", label: "x", columns: "regions", when: "rises" }, ...recipe.events!.slice(0, 1)];
    const spec = { ...recipe, events: rules } as unknown as RecipeSpec;
    expect(eventColumns(spec, hintsFor("p", spec), columns)?.presence).toBe(false);
  });

  it("asks for nothing when a recipe has no events, and for every column when its producer's hints read them", () => {
    const bare = { name: "bare", parameters: [] } as unknown as RecipeSpec;
    expect(eventColumns(bare, hintsFor("p", bare), columns)).toBeNull();
    expect(eventColumns(bare, { ...hintsFor("p", bare), events: () => [] }, columns)).toEqual({ names: columns.map((c) => c.name).filter((n) => n !== "frame"), presence: false });
  });
});

describe("rowsFrom", () => {
  it("makes each row of its frame and the columns it has a value in", () => {
    expect(rowsFrom({ frames: [0, 1, 2], columns: { a: [1, null, 3], b: [false, true, false] } })).toEqual([
      { frame: 0, a: 1, b: false },
      { frame: 1, b: true },
      { frame: 2, a: 3, b: false },
    ]);
  });
});

describe("the recipe a scene's footage names", () => {
  it("is found by its name or one it answers to, once recipes are in", () => {
    const summary = { recipe: "rooftop" } as SceneSummary;
    expect(recipeOfSummary("p", summary, undefined)).toBeNull();
    expect(recipeOfSummary("p", summary, [recipe])?.name).toBe("rooftop");
    expect(recipeOfSummary("p", { recipe: null } as SceneSummary, [recipe])).toBeNull();
  });
});

describe("prefetchScene", () => {
  const calls: string[] = [];
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        calls.push(input);
        const body = input.includes("/data/rows")
          ? { frames: [0, 1], columns: { bruteDamage: [0, 1] } }
          : input.includes("/data?slim=1")
            ? { slot: "round1", shot: "r1", fps: 30, clipOffset: 0, rate: 1, rowCount: 2, regions: [], columns, recipe: "rooftop", parameters: null }
            : input.startsWith("/api/recipes")
              ? { recipes: [recipe], valueTypes: {} }
              : input.startsWith("/api/shots")
                ? { shots: [], experiments: [{ id: "e", recipe: "rooftop" }] }
                : input.startsWith("/api/catalog")
                  ? { entries: [] }
                  : [];
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const scene = { slot: "round1", shot: "r1", producer: "p", recipe: "rooftop", head: 0, rate: 1 } as unknown as CompositionShot;
  const detail = { name: "pt", shotsInOrder: [scene], footage: [{ shot: "round1", producer: "p", case: { experiment: "e", case: "c" } }] } as unknown as CompositionDetail;

  it("fills the summary, the producer's recipes and shots and the rows its events read, under the keys the panels use", async () => {
    const client = new QueryClient();
    await prefetchScene(client, detail, scene);
    expect(client.getQueryData(["scene-data", "pt", "round1"])).toMatchObject({ clipOffset: 0, rowCount: 2 });
    expect(client.getQueryData(["recipes", "p"])).toBeDefined();
    expect(client.getQueryData(["shots", "p"])).toBeDefined();
    const rows = client.getQueryData(["scene-rows", "pt", "round1", "bruteDamage,bruteRight,camera,camera_key,regions", true]);
    expect(rows).toEqual([
      { frame: 0, bruteDamage: 0 },
      { frame: 1, bruteDamage: 1 },
    ]);
    // The rows request names the columns and asks for presence, and no request carries a whole data track.
    const asked = calls.find((c) => c.includes("/data/rows"))!;
    expect(asked).toContain("columns=bruteDamage%2CbruteRight%2Ccamera%2Ccamera_key%2Cregions");
    expect(asked).toContain("presence=1");
    expect(calls.filter((c) => /\/data(\?|$)/.test(c) && !c.includes("slim=1"))).toEqual([]);
  });

  it("asks for nothing again while what it read is fresh", async () => {
    const client = new QueryClient();
    await prefetchScene(client, detail, scene);
    const before = calls.length;
    await prefetchScene(client, detail, scene);
    expect(calls.length).toBe(before);
  });

  it("never rejects when the engine can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    await expect(prefetchScene(new QueryClient(), detail, scene)).resolves.toBeUndefined();
  });
});
