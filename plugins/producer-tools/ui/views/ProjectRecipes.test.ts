import { describe, expect, it } from "vitest";
import type { RecipeSpec } from "@homestudio/contract";
import type { ShotList } from "@homestudio/contract/api";
import { projectTabOf, projectHref } from "@/lib/route";
import "../index";
import { shotsOfRecipe } from "./ProjectRecipes";

const recipe = { name: "cover", about: "", needs: {}, parameters: [] } as unknown as RecipeSpec;
const shot = (id: string, recipeName: string | null, filmedAt: string) => ({ id, producer: "p", name: id, group: null, case: null, take: null, clip: null, recipe: recipeName, filmedAt, media: "clip" }) as never;

describe("a project's Recipes tab", () => {
  it("is a tab the address can open", () => {
    expect(projectTabOf(new URLSearchParams("tab=recipes"))).toBe("recipes");
    expect(projectHref("Acme", "recipes")).toBe("#/:compositions?project=Acme&tab=recipes");
  });
  it("lists a recipe's shots newest first and leaves other recipes' shots out", () => {
    const list = { shots: [shot("old", "cover", "2026-01-01"), shot("other", "range", "2026-03-01"), shot("new", "cover", "2026-02-01")], experiments: [] } as unknown as ShotList;
    expect(shotsOfRecipe("p", recipe, list).map((s) => s.id)).toEqual(["new", "old"]);
    expect(shotsOfRecipe("p", recipe, undefined)).toEqual([]);
  });
});
