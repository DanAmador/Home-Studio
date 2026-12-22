import { describe, expect, it } from "vitest";
import type { RecipeSpec } from "@homestudio/contract";
import type { DataColumn } from "@homestudio/contract/api";
import { buildLayout } from "../layout";
import { hintsFor } from ".";

/** A web producer's recipe that HomeStudio has no hints for: everything it reads as comes from what it declares. */
const tour: RecipeSpec = {
  name: "explorer-tour",
  about: "A product's details, from its project in the explorer.",
  needs: { ui: false, stage: null },
  parameters: [
    { name: "seconds", type: { kind: "number" }, default: 8, title: "Clip ends", short: "Ends" },
    { name: "move", type: { kind: "number" }, default: 18, group: "pointer", title: "Frames per move" },
    { name: "clickAt", type: { kind: "number" }, default: 2, group: "pointer", role: "moment", title: "Clicks details", short: "Click" },
    { name: "zoom", type: { kind: "number" }, default: 1, group: "view" },
  ],
  groups: [
    { id: "page", title: "Page", short: "PG", about: "The whole shot" },
    { id: "pointer", title: "Pointer", about: "Where the pointer goes", sections: [{ title: "Timing", parameters: ["move"] }] },
    { id: "view", title: "View" },
  ],
  main: "page",
  length: "seconds",
  columns: [{ name: "pointerX", title: "Pointer across", group: "pointer" }],
};

const col = (name: string, type: DataColumn["type"]): DataColumn => ({ name, type, min: null, max: null, constant: false });

describe("a recipe's declared hints", () => {
  const hints = hintsFor("acme", tour);
  const layout = buildLayout(tour, hints);

  it("draw its groups as lanes, in its order, with what spans the shot on its main group", () => {
    expect(layout.lanes.map((l) => [l.id, l.title, l.short])).toEqual([
      ["page", "Page", "PG"],
      ["pointer", "Pointer", "POI"],
      ["view", "View", "VIE"],
    ]);
    expect(layout.global).toBe("page");
    expect(layout.length?.name).toBe("seconds");
    expect(layout.lane("pointer")!.moments.map((s) => s.name)).toEqual(["clickAt"]);
    expect(hints.sections!("pointer")).toEqual([{ title: "Timing", names: ["move"] }]);
  });

  it("word its parameters and columns as it says, and fall back to the name", () => {
    expect(layout.words(tour.parameters[2]!, {}, null)).toMatchObject({ label: "Clicks details", short: "Click" });
    expect(layout.words(tour.parameters[3]!, {}, null).label).toBe("Zoom");
    expect(layout.columnWords("pointerX")).toBe("Pointer across");
  });

  it("put a declared column on its group and the rest on the main group, never the clock or a shape", () => {
    const columns = [col("frame", "number"), col("pointerX", "number"), col("route", "text"), col("regions", "object")];
    expect(layout.columnsOf("pointer", columns).map((c) => c.name)).toEqual(["pointerX"]);
    expect(layout.columnsOf("page", columns).map((c) => c.name)).toEqual(["route"]);
    expect(layout.columnsOf("view", columns)).toEqual([]);
  });
});
