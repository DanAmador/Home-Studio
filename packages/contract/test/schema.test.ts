import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import { generate } from "../scripts/generate.mjs";
import type { Experiment } from "../src/generated";
import { parseShotLabel, parseShotResult, sanitizeShotManifest } from "../src/shot-result";

const schema = JSON.parse(
  readFileSync(new URL("../schema/homestudio.schema.json", import.meta.url), "utf8"),
);

const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
ajv.addSchema(schema);
const validator = (def: string) => ajv.compile({ $ref: `${schema.$id}#/$defs/${def}` });

describe("the schema", () => {
  it("compiles, and every definition can be validated against", () => {
    for (const def of Object.keys(schema.$defs)) expect(() => validator(def), def).not.toThrow();
  });

  it("generates the committed types, so drift fails here and not in a film", async () => {
    const committed = readFileSync(new URL("../src/generated.ts", import.meta.url), "utf8");
    expect(await generate()).toBe(committed);
  });
});

describe("the shot folder", () => {
  // Copied from a game's shots/ui-revolver/manifest.json (2026-10-01).
  const manifest = {
    recipe: "Assets/Scripts/Editor/Cli/UiShot/UiShotCommand.cs",
    parameters: { target: "item", item: "Revolver", size: "3840x2160" },
    commit: "55e463073437ddce00a893787f6233b73546ae83",
    fps: 30,
    width: 3840,
    height: 2160,
    frames: 1,
    filmedAt: "2026-10-01T21:40:11.672Z",
  };

  it("accepts a manifest a game wrote", () => {
    expect(validator("ShotManifest")(manifest)).toBe(true);
  });

  it("refuses a manifest without a commit", () => {
    const { commit: _commit, ...rest } = manifest;
    expect(validator("ShotManifest")(rest)).toBe(false);
  });

  it("accepts a manifest with a label and a result (worked, nothing or broke, with optional note)", () => {
    for (const status of ["worked", "nothing", "broke"] as const) {
      const withResult = { ...manifest, label: "Blast on Bat", result: { status, note: "knocked dummy 2.4 m" } };
      expect(validator("ShotManifest")(withResult), status).toBe(true);
      const sanitized = sanitizeShotManifest(withResult);
      expect(sanitized.label).toBe("Blast on Bat");
      expect(sanitized.result).toEqual({ status, note: "knocked dummy 2.4 m" });
      expect(sanitized.resultProblem).toBeNull();
    }
    expect(validator("ShotManifest")({ ...manifest, result: { status: "worked" } })).toBe(true);
    expect(parseShotLabel("  Blast on Bat  ")).toBe("Blast on Bat");
    expect(parseShotLabel("   ")).toBeNull();
  });

  it("drops an unknown result word at the door with a problem so the manifest still validates", () => {
    const unknownObj = { ...manifest, label: "Blast on Bat", result: { status: "exploded", note: "too fast" } };
    expect(validator("ShotManifest")(unknownObj)).toBe(false);
    const sanitized = sanitizeShotManifest(unknownObj);
    expect(sanitized.label).toBe("Blast on Bat");
    expect(sanitized.result).toBeNull();
    expect(sanitized.resultProblem).toMatch(/exploded/);
    expect(validator("ShotManifest")(sanitized.value)).toBe(true);

    const unknownWord = parseShotResult("maybe");
    expect(unknownWord.result).toBeNull();
    expect(unknownWord.problem).toMatch(/maybe/);
  });

  it("accepts a data track whose columns are the producer's own", () => {
    const rows = [
      { frame: 0, t: 0, fatDamage: 0, fatGrounded: false, regions: { p1: null } },
      { frame: 1, t: 0.033, fatDamage: 1.5, fatGrounded: true, regions: { p1: null } },
    ];
    expect(validator("DataTrack")(rows)).toBe(true);
    expect(validator("DataTrack")([{ t: 0 }])).toBe(false);
  });
});

describe("the operations", () => {
  const weapon = { kind: "value", name: "weapon" };

  it("describe: a recipe whose parameters draw from the catalog and from a value type", () => {
    const describe = {
      contract: 1,
      producer: "arcade",
      commit: null,
      valueTypes: [
        {
          name: "weapon",
          fields: [
            { name: "item", required: true, type: { kind: "entry", of: "item", tag: "holdable" } },
            { name: "cards", type: { kind: "entries", of: "weaponCard" } },
            { name: "round", type: { kind: "entry", of: "item", tag: "round" } },
            { name: "build", type: { kind: "steps", of: "buildStep" } },
          ],
        },
      ],
      recipes: [
        {
          name: "cover",
          about: "Two bodies drop in and shoot each other.",
          needs: { ui: false, stage: "Assets/Scenes/EditorOnly/Studio.unity" },
          rules: ["The hands across loadout and the holders are at most 2."],
          parameters: [
            { name: "bulkyHolds", type: { kind: "values", name: "weapon", max: 2 }, default: [] },
            { name: "explosive", type: { kind: "choices", options: [{ id: "fat" }, { id: "bulky" }] } },
            { name: "size", type: { kind: "size" }, default: "1920x1080", universal: true },
          ],
        },
      ],
    };
    expect(validator("DescribeResponse")(describe)).toBe(true);
    expect(validator("ParameterType")(weapon)).toBe(true);
    expect(validator("ParameterType")({ kind: "entries" })).toBe(false);
  });

  it("describe: a parameter's default is any JSON value, null included", () => {
    for (const value of [1.6, "Grenade", true, null, [], ["fat"], { characterHeight: 2.1 }]) {
      expect(validator("ParameterSpec")({ name: "p", type: { kind: "text" }, default: value }), JSON.stringify(value)).toBe(true);
    }
  });

  it("check: a refusal names the parameter and what would have been allowed", () => {
    const answer = {
      ok: false,
      problems: [
        {
          code: "invalid_parameter",
          parameter: "bulkyHolds",
          message: "Bat + Hitch: lands on shots, and this weapon makes none of them",
          allowed: ["LeadCore", "Featherweight"],
        },
      ],
    };
    expect(validator("CheckResponse")(answer)).toBe(true);
    expect(validator("CheckResponse")({ ok: false, problems: [{ ...answer.problems[0], code: "busy" }] })).toBe(false);
  });

  it("film: ends in a shot or a code, and a refusal is not a failure", () => {
    expect(validator("FilmOutcome")({ state: "refused", code: "busy" })).toBe(true);
    expect(validator("FilmOutcome")({ state: "refused", code: "in_play" })).toBe(false);
    expect(validator("FilmOutcome")({ state: "failed", code: "busy", problems: [] })).toBe(false);
    expect(validator("FilmOutcome")({ state: "failed", code: "timeout", problems: [] })).toBe(true);
    expect(validator("FilmProgress")({ phase: "recording", frames: { done: 12, total: 300 } })).toBe(true);
    expect(validator("FilmProgress")({ phase: "entering Play", frames: null })).toBe(true);
  });

  it("verify: a dry film keeps no shot, and says what each shot of the run reached; a failure may say it too, with a screenshot", () => {
    expect(validator("FilmRequest")({ recipe: "steps", parameters: {}, folder: "/tmp/v", dry: true })).toBe(true);
    const reached = [{ clip: { name: "pick-and-play" }, frames: 120, actions: [{ frame: 27, do: "click", who: "field:note", words: "Click field note", region: "field-note" }], beats: [{ name: "playing", frame: 90 }] }];
    expect(validator("FilmOutcome")({ state: "verified", reached })).toBe(true);
    expect(validator("FilmOutcome")({ state: "verified" })).toBe(false);
    expect(validator("FilmOutcome")({ state: "failed", code: "stage_failed", problems: [], reached, screenshot: "/tmp/v/failure.png" })).toBe(true);
    expect(validator("FilmOutcome")({ state: "failed", code: "unsupported", problems: [] })).toBe(true);
    expect(validator("RecipeSpec")({ name: "steps", about: "", needs: { ui: false, stage: null }, parameters: [], file: "performed/steps.recipe.ts" })).toBe(true);
  });

  it("status: ready, or a refusal code", () => {
    expect(validator("StatusResponse")({ ready: true, refusal: null, detail: null })).toBe(true);
    expect(validator("StatusResponse")({ ready: false, refusal: "busy", detail: null })).toBe(true);
    expect(validator("StatusResponse")({ ready: false, refusal: "in_play", detail: null })).toBe(false);
  });
});

describe("experiments", () => {
  it("accepts a game's own experiment file", () => {
    const file = {
      about: "A turn in place at three heights, bare-handed and holding a bat.",
      recipe: "turn",
      fixed: { seconds: 2 },
      axes: { tuning: { characterHeight: [1.6, 2.1, 2.6] }, loadout: ["", "Bat"] },
    };
    expect(validator("Experiment")(file)).toBe(true);
  });

  it("accepts cases, a grid, or cases crossed with a grid, but not neither", () => {
    const cases = [{ name: "home-run-bat", set: { bulkyHolds: [{ item: "Bat", cards: ["LeadCore"] }] } }];
    expect(validator("Experiment")({ recipe: "cover", cases })).toBe(true);
    expect(validator("Experiment")({ recipe: "cover", axes: { apart: [1, 2] } })).toBe(true);
    expect(validator("Experiment")({ recipe: "cover", cases, axes: { apart: [1, 2] } })).toBe(true);
    expect(validator("Experiment")({ recipe: "cover" })).toBe(false);
  });

  it("generates a type a caller can build an experiment with", () => {
    const experiment: Experiment = { recipe: "cover", fixed: { cycle: false }, cases: [{ name: "a", set: {} }], axes: { apart: [1, 2] } };
    expect(validator("Experiment")(experiment)).toBe(true);
  });
});
