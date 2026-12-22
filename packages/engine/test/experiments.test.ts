import { describe, expect, it } from "vitest";
import { axesOf, caseOf, expandExperiment, ExperimentError, MAX_COMBINATIONS, parseExperiment, slug } from "../src/experiments";

describe("slug", () => {
  it("writes a value as a shot's folder name can hold it", () => {
    expect(slug("characterHeight")).toBe("character-height");
    expect(slug(1.6)).toBe("1-6");
    expect(slug("Bat")).toBe("bat");
    expect([slug(""), slug(null), slug([])]).toEqual(["none", "none", "none"]);
    expect(slug({ item: "Bat" })).toBe("item-bat");
    expect(slug(true)).toBe("true");
  });
});

describe("expandExperiment", () => {
  const plain = { title: "", subtitle: "", glyphs: [], cycle: false };

  it("films each case over the fixed parameters, named after the case", () => {
    const combos = expandExperiment({
      recipe: "cover",
      fixed: plain,
      cases: [
        { name: "a-home-run", set: { bulkyHolds: [{ item: "Bat", cards: ["LeadCore", "Featherweight"] }] } },
        { name: "c-yanked-off", set: { explosive: [], hiddenRight: [7.5], cycle: true } },
      ],
    });
    expect(combos).toEqual([
      { name: "a-home-run", values: { bulkyHolds: [{ item: "Bat", cards: ["LeadCore", "Featherweight"] }] }, parameters: { ...plain, bulkyHolds: [{ item: "Bat", cards: ["LeadCore", "Featherweight"] }] } },
      // A case's own value wins over the fixed one.
      { name: "c-yanked-off", values: { explosive: [], hiddenRight: [7.5], cycle: true }, parameters: { ...plain, explosive: [], hiddenRight: [7.5], cycle: true } },
    ]);
  });

  it("films every point of a grid, a map-valued axis varying one knob of its parameter", () => {
    const combos = expandExperiment({ recipe: "turn", fixed: { seconds: 2, tuning: { muscleTone: 1 } }, axes: { tuning: { characterHeight: [1.6, 2.1] }, loadout: ["", "Bat"] } });
    expect(combos.map((c) => c.name)).toEqual([
      "character-height-1-6-loadout-none",
      "character-height-1-6-loadout-bat",
      "character-height-2-1-loadout-none",
      "character-height-2-1-loadout-bat",
    ]);
    expect(combos[1]).toEqual({
      name: "character-height-1-6-loadout-bat",
      values: { characterHeight: 1.6, loadout: "Bat" },
      parameters: { seconds: 2, tuning: { muscleTone: 1, characterHeight: 1.6 }, loadout: "Bat" },
    });
  });

  it("crosses every case with the grid", () => {
    const combos = expandExperiment({ recipe: "cover", cases: [{ name: "a", set: { fatDrop: 12 } }, { name: "b", set: {} }], axes: { apart: [1, 2] } });
    expect(combos.map((c) => c.name)).toEqual(["a-apart-1", "a-apart-2", "b-apart-1", "b-apart-2"]);
    expect(combos[0]).toEqual({ name: "a-apart-1", values: { fatDrop: 12, apart: 1 }, parameters: { fatDrop: 12, apart: 1 } });
  });

  const fails = (experiment: Parameters<typeof expandExperiment>[0]) => {
    try {
      expandExperiment(experiment);
    } catch (error) {
      expect(error).toBeInstanceOf(ExperimentError);
      return error as ExperimentError;
    }
    throw new Error("expected it to refuse");
  };

  it("refuses what would film nothing, or a name a shot's folder can't take, naming each", () => {
    expect(fails({ recipe: "cover", cases: [] }).message).toMatch(/nothing to film/i);
    expect(fails({ recipe: "cover", axes: { apart: [] } }).problems).toEqual([expect.stringContaining("apart")]);
    expect(fails({ recipe: "cover", cases: [{ name: "Home Run", set: {} }, { name: "ok", set: {} }] }).problems).toEqual([expect.stringContaining('"Home Run"')]);
    expect(fails({ recipe: "cover", cases: [{ name: "a", set: {} }, { name: "a", set: {} }] }).problems).toEqual([expect.stringContaining('"a"')]);
    // 1.5 and 1-5 make the same name.
    expect(fails({ recipe: "cover", axes: { apart: [1.5, "1-5"] } }).problems).toEqual([expect.stringContaining("apart-1-5")]);
    const many = Array.from({ length: MAX_COMBINATIONS + 1 }, (_, i) => i);
    expect(fails({ recipe: "cover", axes: { apart: many } }).message).toMatch(String(MAX_COMBINATIONS));
    // A typo'd grid of a billion points is refused by counting, before any point is built.
    const thousand = Array.from({ length: 1000 }, (_, i) => i);
    expect(fails({ recipe: "cover", axes: { a: thousand, b: thousand, c: thousand } }).message).toMatch("1000000000");
  });

  it("refuses two axes of one name, so one never films over the other", () => {
    // A knob's name goes into the shot's name, so two parameters' knobs of one name can't both be an axis.
    expect(fails({ recipe: "turn", axes: { tuning: { x: [1] }, other: { x: [2] } } }).problems).toEqual(['The axis "x" is in both tuning and other.']);
    expect(fails({ recipe: "turn", axes: { x: [1], tuning: { x: [2] } } }).problems).toEqual(['The axis "x" is in both x and tuning.']);
  });

  it("refuses a case with no name, crossed with a grid or not", () => {
    expect(fails({ recipe: "cover", cases: [{ name: "", set: {} }, { name: "ok", set: {} }] }).problems).toEqual(["Case 1 has no name."]);
    expect(fails({ recipe: "cover", cases: [{ name: "ok", set: {} }, { name: "", set: {} }], axes: { apart: [1] } }).problems).toEqual(["Case 2 has no name."]);
  });

  it("refuses a case that sets what an axis varies, which the grid would silently overwrite", () => {
    expect(fails({ recipe: "cover", cases: [{ name: "a", set: { apart: 3 } }], axes: { apart: [1, 2] } }).problems).toEqual(['The case "a" sets "apart", which the axis "apart" varies.']);
    expect(fails({ recipe: "turn", cases: [{ name: "a", set: { tuning: { characterHeight: 3 } } }], axes: { tuning: { characterHeight: [1, 2] } } }).problems).toEqual([
      'The case "a" sets "tuning", which the axis "characterHeight" varies.',
    ]);
    // A case setting another knob of the same parameter is fine: the grid's knob joins it.
    const combos = expandExperiment({ recipe: "turn", cases: [{ name: "a", set: { tuning: { muscleTone: 2 } } }], axes: { tuning: { characterHeight: [1, 2] } } });
    expect(combos.map((c) => c.parameters)).toEqual([{ tuning: { muscleTone: 2, characterHeight: 1 } }, { tuning: { muscleTone: 2, characterHeight: 2 } }]);
  });
});

describe("an axis over a knob inside a step", () => {
  const fails = (experiment: Parameters<typeof expandExperiment>[0]) => {
    try {
      expandExperiment(experiment);
    } catch (error) {
      expect(error).toBeInstanceOf(ExperimentError);
      return error as ExperimentError;
    }
    throw new Error("expected it to refuse");
  };
  const vortex = { step: "Vortex", at: "lands", knobs: { "1.radius": 6, "1.seconds": 2 } };
  const blast = { step: "Blast", knobs: { "0.0.radius": 3 } };
  const weapon = () => ({ item: "Bat", cards: ["LeadCore"], build: [vortex, blast] });

  it("films each value with just that knob changed", () => {
    const combos = expandExperiment({ recipe: "cover", fixed: { seconds: 4, fatHolds: [weapon()] }, axes: { "fatHolds[0].build[0].knobs.1.radius": [4, 8] } });
    expect(combos.map((c) => c.name)).toEqual(["fat-holds-0-build-0-knobs-1-radius-4", "fat-holds-0-build-0-knobs-1-radius-8"]);
    expect(combos[1]).toEqual({
      name: "fat-holds-0-build-0-knobs-1-radius-8",
      values: { "fatHolds[0].build[0].knobs.1.radius": 8 },
      parameters: {
        seconds: 4,
        fatHolds: [{ item: "Bat", cards: ["LeadCore"], build: [{ step: "Vortex", at: "lands", knobs: { "1.radius": 8, "1.seconds": 2 } }, { step: "Blast", knobs: { "0.0.radius": 3 } }] }],
      },
    });
  });

  it("leaves the fixed parameters and every other case as they were", () => {
    const fixed = { fatHolds: [weapon(), weapon()] };
    const before = structuredClone(fixed);
    const combos = expandExperiment({ recipe: "cover", fixed, axes: { "fatHolds[1].build[0].knobs.1.radius": [4, 8], "fatHolds[1].build[1].knobs.0.0.radius": [1, 2] } });
    expect(fixed).toEqual(before);
    expect(combos.map((c) => c.parameters.fatHolds)).toEqual(
      [
        [4, 1],
        [4, 2],
        [8, 1],
        [8, 2],
      ].map(([r, b]) => [weapon(), { ...weapon(), build: [{ ...vortex, knobs: { "1.radius": r, "1.seconds": 2 } }, { ...blast, knobs: { "0.0.radius": b } }] }]),
    );
    // Writing into one case's parameters reaches no other case, nor the experiment.
    const knobsOf = (c: (typeof combos)[number]) => ((c.parameters.fatHolds as ReturnType<typeof weapon>[])[1]!.build[0]!.knobs as Record<string, unknown>);
    knobsOf(combos[0]!)["1.seconds"] = 99;
    expect(knobsOf(combos[1]!)["1.seconds"]).toBe(2);
    expect(fixed).toEqual(before);
  });

  it("refuses a path that doesn't reach a knob, saying which part of it fails", () => {
    const refused = (key: string, fixed: Record<string, unknown> = { fatHolds: [weapon()] }) => {
      try {
        expandExperiment({ recipe: "cover", fixed, axes: { [key]: [1] } });
      } catch (error) {
        expect(error).toBeInstanceOf(ExperimentError);
        return (error as ExperimentError).problems;
      }
      throw new Error("expected it to refuse");
    };
    const cant = (key: string, why: string) => [`The axis "${key}" can't be reached: ${why}.`];
    expect(refused("fatHolds[0].build[2].knobs.1.radius")).toEqual(cant("fatHolds[0].build[2].knobs.1.radius", "fatHolds[0].build has 2 entries, none at [2]"));
    expect(refused("fatHolds[1].build[0].knobs.1.radius")).toEqual(cant("fatHolds[1].build[0].knobs.1.radius", "fatHolds has 1 entry, none at [1]"));
    expect(refused("fatHolds[0].build[0].knobs.1.speed")).toEqual(cant("fatHolds[0].build[0].knobs.1.speed", 'fatHolds[0].build[0].knobs has no knob "1.speed"; it has "1.radius", "1.seconds"'));
    expect(refused("fatHolds[0].bulid[0].knobs.1.radius")).toEqual(cant("fatHolds[0].bulid[0].knobs.1.radius", 'fatHolds[0] has no "bulid"; it has "item", "cards", "build"'));
    expect(refused("fatHolds[0].build.knobs.1.radius")).toEqual(cant("fatHolds[0].build.knobs.1.radius", 'fatHolds[0].build is a list, not an object, so it has no "knobs"'));
    expect(refused("fatHolds[0].item[0]")).toEqual(cant("fatHolds[0].item[0]", "fatHolds[0].item is a string, not a list, so it has no [0]"));
    expect(refused("fatHolds[0].build[0].knobs.1.radius", {})).toEqual(cant("fatHolds[0].build[0].knobs.1.radius", 'the experiment doesn\'t set "fatHolds"'));
    expect(refused("fatHolds[x].knobs")).toEqual(['The axis "fatHolds[x].knobs" isn\'t a path HomeStudio reads: "[x].knobs" is neither an [index] nor a .key.']);
    expect(refused("fatHolds[0].knobs.")).toEqual(['The axis "fatHolds[0].knobs." isn\'t a path HomeStudio reads: it ends at "knobs" with no knob id.']);
  });

  it("reaches a path in each case's own parameters, and refuses a case that sets the knob it varies", () => {
    const cases = [
      { name: "a", set: { fatHolds: [weapon()] } },
      { name: "b", set: { fatHolds: [{ item: "Bat" }] } },
    ];
    expect(fails({ recipe: "cover", cases, axes: { "fatHolds[0].build[0].knobs.1.radius": [4] } }).problems).toEqual([
      'The case "a" sets "fatHolds[0].build[0].knobs.1.radius", which the axis "fatHolds[0].build[0].knobs.1.radius" varies.',
      'The axis "fatHolds[0].build[0].knobs.1.radius" can\'t be reached in the case "b": fatHolds[0] has no "build"; it has "item".',
    ]);
    // A case that sets another weapon over the fixed one is varied in its own weapon.
    const combos = expandExperiment({ recipe: "cover", fixed: { fatHolds: [weapon()] }, cases: [{ name: "a", set: {} }, { name: "c", set: { seconds: 2 } }], axes: { "fatHolds[0].build[1].knobs.0.0.radius": [5] } });
    expect(combos.map((c) => [c.name, (c.parameters.fatHolds as ReturnType<typeof weapon>[])[0]!.build[1]])).toEqual([
      ["a-fat-holds-0-build-1-knobs-0-0-radius-5", { step: "Blast", knobs: { "0.0.radius": 5 } }],
      ["c-fat-holds-0-build-1-knobs-0-0-radius-5", { step: "Blast", knobs: { "0.0.radius": 5 } }],
    ]);
  });

  it("takes a path's values as a list only", () => {
    expect(fails({ recipe: "cover", fixed: { fatHolds: [weapon()] }, axes: { "fatHolds[0].build[0].knobs": { "1.radius": [4] } } }).problems).toEqual([
      'The axis "fatHolds[0].build[0].knobs" is a path, so its values are a list.',
    ]);
  });
});

describe("parseExperiment", () => {
  it("takes an experiment the schema accepts and says plainly what's wrong with one it doesn't", () => {
    expect(parseExperiment({ recipe: "cover", cases: [{ name: "a", set: {} }] })).toEqual({ recipe: "cover", cases: [{ name: "a", set: {} }] });
    expect(() => parseExperiment([])).toThrow(/JSON object/);
    expect(() => parseExperiment({ recipe: "cover" })).toThrow(/cases, axes, or both/);
    expect(() => parseExperiment({ recipe: "cover", cases: [{ name: "a" }] })).toThrow(ExperimentError);
    expect(() => parseExperiment({ recipe: "cover", cases: [], extra: 1 })).toThrow(ExperimentError);
  });

  it("names the fault in the branch the experiment's shape picks, not in the one it lacks", () => {
    expect(() => parseExperiment({ recipe: "r", axes: { a: 5 } })).toThrow(/\/axes\/a/);
    expect(() => parseExperiment({ recipe: 3, axes: { a: [1] } })).toThrow(/\/recipe/);
    expect(() => parseExperiment({ recipe: "r", cases: [{ name: "a" }] })).toThrow(/\/cases\/0/);
    expect(() => parseExperiment({ recipe: "r", cases: [{ name: "a", set: {} }], axes: { a: 5 } })).toThrow(/\/axes\/a/);
  });
});

describe("axesOf", () => {
  it("lists a grid's axes, one per knob of a map-valued parameter", () => {
    expect(axesOf({ tuning: { characterHeight: [1, 2] }, loadout: ["", "Bat"] })).toEqual([
      { name: "characterHeight", parameter: "tuning", knob: "characterHeight", values: [1, 2] },
      { name: "loadout", parameter: "loadout", knob: null, values: ["", "Bat"] },
    ]);
  });

  it("lists an axis written as a path under its parameter, named as written", () => {
    expect(axesOf({ "fatHolds[0].build[0].knobs.1.radius": [4, 8], "hold.knobs.launchers.speed": [2] })).toEqual([
      { name: "fatHolds[0].build[0].knobs.1.radius", parameter: "fatHolds", knob: null, path: [0, "build", 0, "knobs", "1.radius"], values: [4, 8] },
      { name: "hold.knobs.launchers.speed", parameter: "hold", knob: null, path: ["knobs", "launchers.speed"], values: [2] },
    ]);
  });
});

describe("caseOf", () => {
  const defined = new Set(["a-home-run", "take-2"]);
  it("reads a case filmed again as that case, and anything else as itself", () => {
    expect(caseOf("a-home-run", defined, new Set())).toBe("a-home-run");
    expect(caseOf("a-home-run-2", defined, new Set())).toBe("a-home-run");
    expect(caseOf("a-home-run-12", defined, new Set())).toBe("a-home-run");
    // A defined case whose own name ends in a number stays itself.
    expect(caseOf("take-2", defined, new Set())).toBe("take-2");
    // Without a definition, a sibling's name is the case.
    expect(caseOf("b-volatile-bat-2", new Set(), new Set(["b-volatile-bat", "b-volatile-bat-2"]))).toBe("b-volatile-bat");
    expect(caseOf("apart-1", new Set(), new Set(["apart-1"]))).toBe("apart-1");
    expect(caseOf("x-1", defined, new Set(["x"]))).toBe("x-1");
  });
});
