import { describe, expect, it } from "vitest";
import type { ShotSummary } from "@homestudio/contract/api";
import { cover, spec } from "./__fixtures__/cover";
import { changedFrom, defaultsOf, differing, fromManifest, keyFlags, matchesRecipe, momentFlags, newestShotOf, normalise, onFilmLanded, recipeMedia, recipeNameOfShot, sortKeys, type ReadText } from "./model";

/** A producer's older names for its recipes, as its recipes declare them. */
const aliases = { "shape-cards": "shape", "shooting-range": "range" };
/** A producer module's reader of older text forms, as small as these tests need: lists joined by '+', a weapon with its cards. */
const readText: ReadText = (s, text) => {
  const kind = s.type.kind;
  if (kind === "tuning") return text.trim() === "" ? {} : undefined;
  if (kind !== "entries" && kind !== "choices" && kind !== "values") return undefined;
  const parts = text.split("+").filter(Boolean);
  if (kind !== "values") return parts;
  return parts.map((p) => {
    const m = /^(\w+)(?:\{cards:([\w+]+)\})?$/.exec(p);
    return m ? { item: m[1], ...(m[2] ? { cards: m[2].split("+") } : {}) } : { item: p };
  });
};

function shot(overrides: Partial<ShotSummary>): ShotSummary {
  return {
    id: "test-shot-1",
    producer: "arcade",
    name: "test-shot-1",
    group: null,
    case: null,
    take: null,
    clip: null,
    review: "new",
    media: "clip",
    hasData: true,
    hasManifest: true,
    recipe: null,
    recipeLabel: null,
    label: null,
    result: null,
    width: 1920,
    height: 1080,
    fps: 30,
    frames: 270,
    durationSeconds: 9,
    commit: "abc",
    filmedAt: "2026-10-02T22:45:40.943Z",
    sizeBytes: 1000,
    values: null,
    health: [],
    ...overrides,
  };
}

describe("recipeNameOfShot", () => {
  it("reads an older manifest's script path as the recipe's name, through the producer's aliases", () => {
    expect(recipeNameOfShot("Assets/Scripts/Editor/Cli/Shots/Recipes/ShapeCards.cs", aliases)).toBe("shape");
    expect(recipeNameOfShot("Assets/Scripts/Editor/Cli/Shots/Recipes/ShootingRange.cs", aliases)).toBe("range");
    expect(recipeNameOfShot("Assets/Scripts/Editor/Cli/Shots/Recipes/Cover.cs", aliases)).toBe("cover");
    expect(recipeNameOfShot("Assets/Scripts/Editor/Cli/Shots/Recipes/StandJumpSwing.cs", aliases)).toBe("stand-jump-swing");
  });

  it("keeps a plain name, and without aliases kebab-cases the script", () => {
    expect(recipeNameOfShot(null)).toBeNull();
    expect(recipeNameOfShot("shape")).toBe("shape");
    expect(recipeNameOfShot("Recipes/ShapeCards.cs")).toBe("shape-cards");
  });
});

describe("newestShotOf", () => {
  it("is the recipe's newest clip by when it was filmed, and null for a recipe never filmed", () => {
    const shots = [
      shot({ id: "range-old", recipe: "range", filmedAt: "2026-10-01T10:00:00.000Z" }),
      shot({ id: "range-new", recipe: "range", filmedAt: "2026-10-03T10:00:00.000Z" }),
      shot({ id: "cover-newest", recipe: "cover", filmedAt: "2026-10-05T10:00:00.000Z" }),
      shot({ id: "range-still", recipe: "range", media: "still", filmedAt: "2026-10-06T10:00:00.000Z" }),
    ];
    expect(newestShotOf(shots, "range")?.id).toBe("range-new");
    expect(newestShotOf(shots, "board")).toBeNull();
  });
});

describe("matchesRecipe", () => {
  it("goes by the manifest's recipe", () => {
    const s = shot({ id: "shape-20261003-004529", recipe: "Assets/Scripts/Editor/Cli/Shots/Recipes/ShapeCards.cs" });
    expect(matchesRecipe(s, "shape", [], aliases)).toBe(true);
    expect(matchesRecipe(s, "board", [], aliases)).toBe(false);
  });

  it("trusts the manifest over a name that only looks like the recipe's", () => {
    expect(matchesRecipe(shot({ id: "cover-hd", recipe: "range" }), "cover")).toBe(false);
  });

  it("goes by the experiment a shot sits in", () => {
    const s = shot({ id: "turn-height/character-height-1.6", group: "turn-height", recipe: "Assets/Scripts/Editor/Cli/Shots/Recipes/TurnInPlace.cs" });
    const experiments = [{ id: "turn-height", recipe: "turn" }];
    expect(matchesRecipe(s, "turn", experiments)).toBe(true);
    expect(matchesRecipe(s, "range", experiments)).toBe(false);
  });

  it("falls back on the shot's name when nothing says its recipe", () => {
    expect(matchesRecipe(shot({ id: "shape-20261003-004529" }), "shape")).toBe(true);
    expect(matchesRecipe(shot({ id: "shapes" }), "shape")).toBe(false);
    expect(matchesRecipe(shot({ id: "cover-untried/a", group: "cover-untried" }), "cover")).toBe(true);
  });

  it("leaves out shots without a clip", () => {
    expect(matchesRecipe(shot({ id: "shape-still", media: "still", recipe: "shape" }), "shape")).toBe(false);
  });

  it("takes a still recipe's stills, and only those", () => {
    const ui = { "ui-shot-command": "ui" };
    const still = shot({ id: "concept-forge/forge-circuit", group: "concept-forge", media: "still", recipe: "Assets/Scripts/Editor/Cli/UiShot/UiShotCommand.cs" });
    expect(matchesRecipe(still, "ui", [], ui, "still")).toBe(true);
    expect(matchesRecipe(still, "ui", [], ui)).toBe(false);
    expect(matchesRecipe(shot({ id: "a-clip", recipe: "ui" }), "ui", [], {}, "still")).toBe(false);
  });
});

describe("recipeMedia", () => {
  it("is still when every shot whose manifest names the recipe is one, and clip otherwise or with none", () => {
    const ui = { "ui-shot-command": "ui" };
    const stills = [shot({ id: "s1", media: "still", recipe: "Recipes/UiShotCommand.cs" }), shot({ id: "s2", media: "still", recipe: "Recipes/UiShotCommand.cs" })];
    expect(recipeMedia(stills, "ui", ui)).toBe("still");
    expect(recipeMedia([...stills, shot({ id: "c", recipe: "Recipes/UiShotCommand.cs" })], "ui", ui)).toBe("clip");
    expect(recipeMedia([shot({ id: "shape-still", media: "still", recipe: "shape" }), shot({ id: "shape-1", recipe: "shape" })], "shape")).toBe("clip");
    expect(recipeMedia([], "ui", ui)).toBe("clip");
    expect(newestShotOf(stills, "ui", [], ui)?.id).toBe("s1");
  });
});

describe("values", () => {
  it("read an older manifest's text forms through the producer's hints", () => {
    expect(normalise(spec("hiddenRight"), "7.5+7.8")).toEqual([7.5, 7.8]);
    expect(normalise(spec("hiddenRight"), "")).toEqual([]);
    expect(normalise(spec("fat"), "Barrel+Barrel", readText)).toEqual(["Barrel", "Barrel"]);
    expect(normalise(spec("explosive"), "fat+hidden", readText)).toEqual(["fat", "hidden"]);
    expect(normalise(spec("fatHolds"), "Revolver", readText)).toEqual([{ item: "Revolver" }]);
    expect(normalise(spec("fatDrop"), "30")).toBe(30);
    expect(normalise(spec("tuning"), "", readText)).toEqual({});
  });

  it("read JSON as it is, and what they can't read as nothing, so the default holds", () => {
    expect(normalise(spec("fatHolds"), [{ item: "Bat", cards: ["Yank"] }])).toEqual([{ item: "Bat", cards: ["Yank"] }]);
    expect(normalise(spec("fatHolds"), "Revolver")).toBeUndefined();
    expect(normalise(spec("fatDrop"), "high")).toBeUndefined();
    expect(normalise(spec("fatDrop"), null)).toBeUndefined();
  });

  it("land keys on whole frames, one per frame, in order", () => {
    expect(sortKeys([7.8, 7.5, 7.51])).toEqual([7.5, 7.8]);
  });

  it("leave the defaults out of what check and a film are sent", () => {
    const defaults = defaultsOf(cover.parameters, readText);
    expect(changedFrom(cover.parameters, defaults, defaults)).toEqual({});
    const edited = { ...defaults, fatRight: [3.567], explosive: ["hidden", "fat"], fatDrop: 12 };
    expect(changedFrom(cover.parameters, edited, defaults)).toEqual({ fatRight: [3.567], fatDrop: 12 });
  });

  it("read a shot's parameters over the defaults, and say which differ", () => {
    const defaults = defaultsOf(cover.parameters, readText);
    const filmed = fromManifest(cover.parameters, defaults, { fatHolds: "Bat{cards:Yank}", hiddenRight: "7.5", nonsense: 1 }, readText);
    expect(filmed.fatHolds).toEqual([{ item: "Bat", cards: ["Yank"] }]);
    expect(differing(cover.parameters, filmed, defaults)).toEqual(["fatHolds", "hiddenRight"]);
  });
});

describe("flags", () => {
  it("put a problem on the keys whose value it quotes, or on the whole row", () => {
    const flags = keyFlags([7.5, 7.8], [{ code: "invalid_parameter", parameter: "hiddenRight", message: "hiddenRight: 7.8 is too soon after 7.5" }], 10);
    expect([...flags.keys()].sort()).toEqual([0, 1]);
    const row = keyFlags([7.5], [{ code: "invalid_parameter", parameter: "hiddenRight", message: "the hidden shooter holds nothing" }], 10);
    expect(row.get(-1)?.[0]?.source).toBe("check");
  });

  it("say when a key is outside the clip, which check doesn't", () => {
    const flags = keyFlags([-1, 4, 12], [], 10);
    expect(flags.get(0)?.[0]).toMatchObject({ source: "clip" });
    expect(flags.has(1)).toBe(false);
    expect(flags.get(2)?.[0]?.message).toMatch(/after the clip ends/);
    expect(keyFlags([12], [], null).size).toBe(0);
    expect(momentFlags(11, [], 10)).toEqual([expect.objectContaining({ source: "clip" })]);
  });
});

describe("onFilmLanded", () => {
  const defaults = defaultsOf(cover.parameters, readText);
  const sent = { ...defaults, fatRight: [3.5] };

  it("opens the new shot when nothing was edited since Film was pressed", () => {
    expect(onFilmLanded(cover.parameters, { ...sent, explosive: ["hidden", "fat"] }, sent)).toBe("open");
  });

  it("only offers it when something was, so the later edits stay on the page", () => {
    expect(onFilmLanded(cover.parameters, { ...sent, fatRight: [3.5, 4] }, sent)).toBe("offer");
  });
});
