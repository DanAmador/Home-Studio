import { existsSync } from "node:fs";
import { glob } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { EventRule, RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import type { WebProvider, WebRecipe } from "@homestudio/contract/browser";

export const DEFAULT_RECIPES = "homestudio/*.recipe.ts";
/** A web producer's recorder (HomeStudio#95), unless its config names another: `record.ts` in the folder of its recipes' glob. */
export const recorderOf = (recipes = DEFAULT_RECIPES) => path.join(path.dirname(recipes), "record.ts");
/** A web producer's provider, unless its config names another: `provider.ts` in the folder of its recipes' glob. */
export const providerOf = (recipes = DEFAULT_RECIPES) => path.join(path.dirname(recipes), "provider.ts");
/** A recipe's name, and so a recording's: lowercase letters and digits with single dashes. */
export const RECIPE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** The producer's tsconfig, relative to its path, whose `paths` its recipes resolve through. */
export const DEFAULT_TSCONFIG = "tsconfig.json";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRecipe = WebRecipe<any, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyProvider = WebProvider<any>;

/** One recipe module: its name (the file's, without `.recipe.ts`), and what its default export is, or why it can't be used. */
export type RecipeModule =
  | { name: string; file: string; ok: true; recipe: AnyRecipe }
  | { name: string; file: string; ok: false; why: string };

/**
 * Every web shot's beats, notes, actions and camera actions filmed into the picture (HomeStudio#98), as
 * data-track events: what the camera was told at that frame, and each action where it lands, shown by its words and named in its id by its verb and who
 * (`action:click:testid:details#1`), so a mark keeps to it when its words change.
 */
export const CAMERA_EVENTS: EventRule[] = [
  { kind: "beat", label: "beat", icon: "flag", columns: "beat", when: "says" },
  { kind: "note", label: "note", icon: "sticky-note", columns: "note", when: "says", minor: true },
  { kind: "action", label: "action", icon: "mouse-pointer-click", columns: "action", when: "says", key: "action_key" },
  { kind: "camera", label: "camera", icon: "video", columns: "camera", when: "says", key: "camera_key" },
];

/** `graph-scene.recipe.ts` is `graph-scene`. */
export const recipeName = (file: string) => path.basename(file).replace(/\.recipe\.[cm]?[jt]sx?$/, "").replace(/\.[cm]?[jt]sx?$/, "");

/**
 * Imports each of a web producer's recipe modules with a plain `import()`. It runs in the
 * recipes' own process (`child.ts`), where tsx is registered process-wide with the producer's
 * tsconfig, so a recipe's imports resolve as they do in its repo, a CommonJS one included.
 */
export async function loadRecipes(root: string, pattern = DEFAULT_RECIPES): Promise<RecipeModule[]> {
  const files: string[] = [];
  for await (const file of glob(pattern, { cwd: root })) files.push(path.resolve(root, file));
  files.sort();
  return Promise.all(files.map((file) => loadRecipe(file)));
}

async function loadRecipe(file: string): Promise<RecipeModule> {
  const name = recipeName(file);
  try {
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    // A CommonJS module's exports come back as `default`, so its own default export is `default.default`.
    let recipe = mod.default as AnyRecipe | { default?: unknown } | undefined;
    if (recipe && !("film" in recipe) && "default" in recipe) recipe = recipe.default as AnyRecipe;
    const why = whyNotRecipe(recipe);
    return why ? { name, file, ok: false, why } : { name, file, ok: true, recipe: recipe as AnyRecipe };
  } catch (error) {
    return { name, file, ok: false, why: `${path.basename(file)} doesn't import: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function whyNotRecipe(recipe: unknown): string | null {
  if (typeof recipe !== "object" || recipe === null) return "Its module has no default export: export default { … } satisfies WebRecipe.";
  const r = recipe as Record<string, unknown>;
  if (typeof r.about !== "string") return "Its default export has no `about`.";
  if (r.stage !== undefined && typeof r.stage !== "function") return "Its default export's `stage` isn't a function `stage(page, context)`.";
  if (typeof r.film !== "function") return "Its default export has no `film(camera, context)`.";
  return null;
}

/**
 * The producer's provider, imported in the recipes' own process like a recipe: its module's default
 * export, or why it can't be used. None when the file isn't there.
 */
export async function loadProvider(file: string): Promise<{ ok: true; provider: AnyProvider } | { ok: false; why: string } | null> {
  if (!existsSync(file)) return null;
  try {
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    // A CommonJS module's exports come back as `default`, so its own default export is `default.default`.
    let found = mod.default as Record<string, unknown> | undefined;
    if (found && !("verbs" in found || "places" in found || "vocabulary" in found || "fixtures" in found) && "default" in found) found = found.default as Record<string, unknown>;
    if (typeof found !== "object" || found === null) return { ok: false, why: `${path.basename(file)} has no default export: export default { … } satisfies WebProvider.` };
    return { ok: true, provider: found as AnyProvider };
  } catch (error) {
    return { ok: false, why: `${path.basename(file)} doesn't import: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** What `describe` says of one recipe: its parameters as written, and the camera's beats and notes as events. */
export function toRecipeSpec(name: string, recipe: AnyRecipe): RecipeSpec {
  return {
    name,
    about: recipe.about,
    // It films in its own headless browser: no display to keep awake, no scene to open.
    needs: { ui: false, stage: null },
    parameters: recipe.parameters ?? [],
    ...(recipe.rules?.length ? { rules: recipe.rules } : {}),
    events: CAMERA_EVENTS,
  };
}

/** The value types every recipe declares, once each by name. */
export function valueTypesOf(recipes: AnyRecipe[]): ValueTypeSpec[] {
  const byName = new Map<string, ValueTypeSpec>();
  for (const r of recipes) for (const t of r.valueTypes ?? []) if (!byName.has(t.name)) byName.set(t.name, t);
  return [...byName.values()];
}
