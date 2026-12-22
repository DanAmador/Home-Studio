import { describe, expect, it } from "vitest";
import type { ParameterSpec, RecipeSpec } from "@homestudio/contract";
import type { DataColumn } from "@homestudio/contract/api";
import { cover, undeclared } from "./__fixtures__/cover";
import { genericHints, hintsFor, type RecipeHints } from "./hints";
import { buildLayout, sentence } from "./layout";

const names = (specs: ParameterSpec[]) => specs.map((s) => s.name);
const col = (name: string, type: DataColumn["type"] = "number", constant = false): DataColumn => ({ name, type, min: 0, max: 1, constant });

describe("the generic layout, for a producer with no hints", () => {
  const layout = buildLayout(undeclared, genericHints);

  it("is a lane for the recipe's own parameters and one for what every recipe takes", () => {
    expect(layout.lanes.map((l) => [l.id, l.title])).toEqual([
      ["parameters", "Parameters"],
      ["universal", "Every recipe takes"],
    ]);
    expect(layout.global).toBe("parameters");
    expect(layout.laneOf("size")).toBe("universal");
    expect(layout.laneOf("not-a-parameter")).toBe("parameters");
  });

  it("makes keys of `times` only, and treats every plain number as a property", () => {
    const own = layout.lane("parameters")!;
    expect(names(own.keys)).toEqual(["fatRight", "bulkyRight", "fatJump", "hiddenRight"]);
    expect(own.moments).toEqual([]);
    expect(own.length).toBeNull();
    expect(names(own.props)).toContain("hiddenAims");
    expect(names(own.props)).toContain("seconds");
    expect(layout.kindOf(undeclared.parameters[0]!)).toBe("prop");
  });

  it("calls a parameter by its name in words, and keeps the name in the tooltip", () => {
    const w = layout.words(undeclared.parameters.find((s) => s.name === "hiddenAims")!, {}, null);
    expect(w.label).toBe("Hidden aims");
    expect(w.hint).toContain("Parameter: hiddenAims");
    expect(sentence("crownAt")).toBe("Crown at");
  });

  it("draws every data column under the first lane, its first changing number as the strip's line", () => {
    const columns = [col("frame"), col("t"), col("fatDamage"), col("tick", "number", true), col("fatGrounded", "boolean"), col("regions", "object")];
    expect(names(layout.columnsOf("parameters", columns) as unknown as ParameterSpec[])).toEqual(["fatDamage", "tick", "fatGrounded", "regions"]);
    expect(layout.columnsOf("universal", columns)).toEqual([]);
    const view = layout.result("parameters", { columns, rows: [], events: [] })!;
    expect(view.line).toBe("fatDamage");
    expect(view.rows.map((r) => (r.kind === "column" ? r.column : r.kind))).toEqual(["fatDamage", "tick", "fatGrounded"]);
    expect(layout.result("universal", { columns, rows: [], events: [] })).toBeNull();
  });

  it("puts a problem on its parameter's lane, and one that names none on the global lane", () => {
    const problems = [
      { code: "invalid_parameter" as const, parameter: "size", message: "bad size" },
      { code: "invalid_parameter" as const, parameter: null, message: "a rule" },
      { code: "invalid_parameter" as const, parameter: "nonsense", message: "no such parameter" },
    ];
    expect(layout.problemsOf("universal", problems).map((p) => p.message)).toEqual(["bad size"]);
    expect(layout.problemsOf("parameters", problems).map((p) => p.message)).toEqual(["a rule", "no such parameter"]);
  });
});

describe("the contract first", () => {
  const recipe: RecipeSpec = {
    name: "web",
    about: "",
    needs: { ui: true, stage: null },
    parameters: [
      { name: "clickAt", type: { kind: "number", unit: "s" } },
      { name: "scrollAt", type: { kind: "number" }, title: "Scroll", ...({ track: "page", time: true, column: "scrolling" } as object) },
      { name: "viewport", type: { kind: "size" }, ...({ track: "camera" } as object) },
      { name: "theme", type: { kind: "choice", options: [{ id: "dark" }] } },
    ],
  };
  const layout = buildLayout(recipe, genericHints);

  it("reads a number in seconds, or one marked a time, as a moment", () => {
    expect(names(layout.lane("parameters")!.moments)).toEqual(["clickAt"]);
    expect(names(layout.lane("page")!.moments)).toEqual(["scrollAt"]);
  });

  it("puts a parameter on the lane its `track` names, drawn after the hints' own", () => {
    expect(layout.lanes.map((l) => l.id)).toEqual(["parameters", "page", "camera"]);
    expect(layout.lane("camera")!.title).toBe("Camera");
    expect(layout.laneOf("viewport")).toBe("camera");
  });

  it("takes a parameter's title over the hints' words, and its `column` as its echo", () => {
    const scroll = recipe.parameters[1]!;
    const hints: RecipeHints = { ...genericHints, words: () => ({ label: "From the hints" }) };
    expect(buildLayout(recipe, hints).words(scroll, {}, null).label).toBe("Scroll");
    expect(buildLayout(recipe, hints).words(recipe.parameters[0]!, {}, null).label).toBe("From the hints");
    expect(layout.echo(scroll, [col("scrolling", "boolean")])).toMatchObject({ column: "scrolling", when: true });
    expect(layout.echo(scroll, [col("scrolling")])).toBeNull();
  });
});

describe("a game's layout of cover", () => {
  const layout = buildLayout(cover, hintsFor("arcade", cover));
  const lane = (id: string) => layout.lane(id)!;

  it("is a lane per body, then the stage and the camera", () => {
    expect(layout.lanes.map((l) => l.id)).toEqual(["fat", "bulky", "hidden", "stage", "camera"]);
    expect(layout.global).toBe("stage");
  });

  it("puts each time on its body's lane, and the stage's moments on the stage as guides", () => {
    expect(names(lane("fat").keys)).toEqual(["fatRight", "fatJump"]);
    expect(names(lane("hidden").moments)).toEqual(["hiddenAims"]);
    expect(names(lane("stage").moments)).toEqual(["faceOff", "holdUntil"]);
    expect(names(layout.guides)).toEqual(["faceOff", "holdUntil"]);
    expect(lane("stage").length?.name).toBe("seconds");
  });

  it("keeps heights and framing as properties, not times", () => {
    expect(names(lane("fat").props)).toEqual(["fat", "fatColour", "fatHolds", "fatDrop"]);
    expect(names(lane("camera").props)).toEqual(["pitch", "size"]);
  });

  it("shows `explosive`, which names bodies, as a switch on each of them and on no lane's list", () => {
    expect(names(lane("fat").switches)).toEqual(["explosive"]);
    expect(names(lane("bulky").switches)).toEqual(["explosive"]);
    expect(lane("stage").switches).toEqual([]);
    expect(names(lane("stage").props)).not.toContain("explosive");
  });
});
