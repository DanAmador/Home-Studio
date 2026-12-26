import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CatalogEntry, ParameterSpec, RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import type { CaseRef, CompositionDetail, CompositionShot, DataColumn, Footage, SceneData, ShotList } from "@homestudio/contract/api";
import { ApiError, api, retryReach } from "@/lib/api";
import { hrefTo, recipesHref } from "@/lib/route";
import { hintsFor } from "../recipe-editor/hints";
import { buildLayout, type Layout } from "../recipe-editor/layout";
import { defaultsOf, differing, fromManifest, recipeNameOfShot, type ReadText, type Values } from "../recipe-editor/model";
import type { RecipeHints } from "../recipe-editor/hints";
import { footageOf } from "./composition-helpers";
import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { caseValues, fromVariable, toVariable, withCaseValues } from "./variables";
import { useHeldEdits } from "./held-edits";
import { heldPatch, variableChange } from "./scene-edits";

/**
 * A scene's case, as the studio edits it: its recipe and the values the case films with, and the values
 * edited since. A scene's own footage keeps its edits as its HyperFrames variables, in the composition (its
 * case's values are written there when it's added, or at its first edit); footage inside an authored scene,
 * and any scene of a brought-in project, keeps only the settings that differ from the case in this browser (`held-edits.ts`). Either way a reload keeps them (spec Goal 16), and the
 * inspector and the timeline edit the same values. Film again writes them into the case and films it.
 */

export interface SceneCase {
  producer: string;
  ref: CaseRef;
  recipe: RecipeSpec;
  valueTypes: ValueTypeSpec[];
  entries: CatalogEntry[] | null;
  catalogError: string | null;
  hints: RecipeHints;
  layout: Layout;
  specs: ParameterSpec[];
  defaults: Values;
  /** What the case films with now: what the footage was filmed with. */
  base: Values;
  /** What's on the page: the case's values with the edits held since. */
  values: Values;
  /** The parameters edited since, by name. */
  changed: string[];
  /** Its settings are the scene's HyperFrames variables (written when it was added, or at its first edit). */
  linked: boolean;
  /** Its edits are held in this browser instead: footage inside an authored scene, or a scene of a brought-in project. */
  inBrowser: boolean;
  /** Its newest shot in the recipe, or the recipe's page. */
  href: string | null;
  newest: string | null;
  set: (name: string, value: unknown) => void;
  /** Several settings at once, as one edit (moments moved across rows together). */
  setAll: (patch: Values) => void;
  putBack: () => Promise<void>;
  /** Film again: writes the edits into the case and films it again; says what happened. */
  save: (refilm: () => Promise<unknown>) => Promise<string>;
}

export type SceneCaseState = { state: "none"; why: string } | { state: "loading" } | { state: "error"; why: string } | { state: "ready"; scene: SceneCase };

export function useSceneCase(
  detail: CompositionDetail,
  scene: CompositionShot | undefined,
  footage: Footage | undefined,
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>,
  /**
   * Footage inside an authored scene (`data-case`) rather than the scene's own: its edits are held in this browser
   * under `held` (never as the scene's variables), and its recipe is the one its case's experiment names.
   */
  inside?: { held: string; recipe: string | null },
): SceneCaseState {
  const queryClient = useQueryClient();
  const producer = footage?.producer ?? scene?.producer ?? "";
  const ref = footage?.case ?? null;
  const shots = useQuery({ queryKey: ["shots", producer], queryFn: () => api.shots(producer), retry: retryReach, staleTime: 30_000, enabled: !!ref });
  const recipeName = inside?.recipe ?? (ref ? shots.data?.experiments.find((e) => e.id === ref.experiment)?.recipe : null) ?? scene?.recipe ?? null;
  const saved = useQuery({ queryKey: ["experiments", producer, recipeName], queryFn: () => api.experiments(producer, recipeName!), enabled: !!ref && !!recipeName, retry: retryReach, staleTime: SCENE_STALE });
  const recipes = useQuery({ queryKey: ["recipes", producer], queryFn: () => api.recipes(producer), retry: retryReach, staleTime: 60_000, enabled: !!ref });
  const catalog = useQuery({ queryKey: ["catalog", producer], queryFn: () => api.catalog(producer), retry: retryReach, staleTime: 5 * 60_000, enabled: !!ref });

  const exp = ref ? saved.data?.find((e) => e.name === ref.experiment)?.experiment : undefined;
  const recipe = recipes.data?.recipes.find((r) => r.name === recipeName);
  const entries = catalog.data?.entries ?? null;
  const hints = useMemo(() => (recipe ? hintsFor(producer, recipe) : null), [producer, recipe]);
  const layout = useMemo(() => (recipe && hints ? buildLayout(recipe, hints) : null), [recipe, hints]);
  const specs = useMemo(() => recipe?.parameters ?? [], [recipe]);
  const readText = useMemo<ReadText | undefined>(() => (hints?.readText ? (spec, text) => hints.readText!(spec, text, entries) : undefined), [hints, entries]);
  const defaults = useMemo(() => defaultsOf(specs, readText), [specs, readText]);
  const raw = useMemo(() => (exp && ref ? caseValues(exp, ref.case) : {}), [exp, ref]);
  const rawKey = JSON.stringify(raw);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const base = useMemo(() => fromManifest(specs, defaults, raw, readText), [specs, defaults, rawKey, readText]);
  // Footage inside an authored scene, and any scene of a brought-in project (never linked: its scenes are its producer's), hold their edits
  // in this browser until it's filmed; a scene's own footage keeps them as its variables.
  const inBrowser = !!inside || !!detail.source;
  const linked = !inBrowser && !!scene && (scene.variables.length > 0 || specs.some((s) => s.name in scene.values));
  const [stored, store] = useHeldEdits(inBrowser && scene && ref ? `${detail.name}/${scene.slot}/${inside ? `${inside.held}/` : ""}${ref.experiment}/${ref.case}` : null);
  // Only the settings that differ from the case are held, so a case changed elsewhere shows through the rest.
  const draft = useMemo(() => (stored ? { ...base, ...stored } : undefined), [stored, base]);
  const setDraft = (next: Values | undefined) => store(next && heldPatch(specs, next, base));
  const fromScene = useMemo(() => {
    if (!scene) return base;
    const byName = new Map(specs.map((s) => [s.name, s]));
    const own = Object.fromEntries(Object.entries(scene.values).flatMap(([k, v]) => (byName.has(k) ? [[k, fromVariable(byName.get(k)!, v)]] : [])));
    return fromManifest(specs, base, own, readText);
  }, [specs, scene, base, readText]);
  const values = inBrowser ? (draft ?? base) : linked ? fromScene : base;
  const changed = useMemo(() => differing(specs, values, base), [specs, values, base]);

  if (!scene || !footage) return { state: "none", why: "Its footage isn't one HomeStudio knows." };
  if (!ref) return { state: "none", why: "Footage only: no case of a recipe films it, so it can't be changed or recorded again. Save its case from the composition's Footage." };
  if (saved.isError || recipes.isError) return { state: "error", why: "The recipe or its case didn't load. Is the producer's Editor open?" };
  if (!exp || !recipe || !recipes.data || !layout || !hints) return { state: "loading" };

  const specOf = (name: string) => specs.find((s) => s.name === name)!;
  const takes = (shots.data?.shots ?? []).filter((s) => s.group === ref.experiment && s.case === ref.case).sort((a, b) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? ""));
  /** The scene's settings written as its variables, one change (`variableChange`): the first time links it. */
  const write = (patch: Values) => void run(() => api.setVariables(detail.name, { slot: scene.slot, ...variableChange(specs, raw, patch, entries, linked) }));
  const sceneCase: SceneCase = {
    producer,
    ref,
    recipe,
    valueTypes: recipes.data.valueTypes,
    entries,
    catalogError: catalog.isError ? "The catalog didn't load." : null,
    hints,
    layout,
    specs,
    defaults,
    base,
    values,
    changed,
    linked,
    inBrowser,
    newest: takes[0]?.id ?? null,
    href: takes[0] ? hrefTo(producer, takes[0].id) : recipesHref(producer, recipe.name),
    set: (name, value) => (inBrowser ? setDraft({ ...values, [name]: value }) : write({ [name]: value })),
    setAll: (patch) => (inBrowser ? setDraft({ ...values, ...patch }) : write(patch)),
    putBack: async () => {
      if (inBrowser) return setDraft(undefined);
      if (!linked || changed.length === 0) return;
      await run(() => api.setVariables(detail.name, { slot: scene.slot, values: Object.fromEntries(changed.map((n) => [n, toVariable(specOf(n), base[n])])) }));
    },
    save: async (refilm) => {
      const edits = Object.fromEntries(changed.map((n) => [n, values[n]]));
      const answer = await api.saveExperiment({ producer, name: ref.experiment, experiment: withCaseValues(exp, ref.case, edits) });
      const mine = answer.cases.find((c) => c.name === ref.case || c.name.endsWith(`/${ref.case}`));
      const refused = [...answer.problems, ...(mine?.check && !mine.check.ok ? mine.check.problems.map((p) => p.message) : [])];
      await queryClient.invalidateQueries({ queryKey: ["experiments", producer, recipe.name] });
      if (refused.length) return `Saved, but check refuses it: ${refused.join(" ")} Not filmed.`;
      setDraft(undefined);
      await refilm();
      return `Case ${ref.case} saved; recording it again.`;
    },
  };
  return { state: "ready", scene: sceneCase };
}

// ---- a scene's data: its summary at once, its rows only for what reads them

/**
 * What a scene's footage recorded but its rows (`GET …/data?slim=1`): how it plays against its clip,
 * its columns, its recipe and settings, how many rows there are and the names its rows measure.
 */
export type SceneSummary = Omit<SceneData, "rows"> & { rowCount: number; regions: string[] };

/** A scene's rows by column (`GET …/data/rows`): `frames`, and a list for each column asked for. */
interface SceneRowColumns {
  frames: number[];
  columns: Record<string, unknown[]>;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api/${path}`);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let code: string | null = null;
    try {
      const body = (await res.json()) as { message?: string; error?: string };
      message = body.message ?? message;
      code = body.error ?? null;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message, code);
  }
  return (await res.json()) as T;
}

const dataPath = (name: string, slot: string) => `compositions/${encodeURIComponent(name)}/scenes/${encodeURIComponent(slot)}/data`;
/** Long, because what was read is dropped when the scene's footage, head or speed change (`useScenePrefetch`), not on a clock. */
const SCENE_STALE = 5 * 60_000;

/** Every consumer's query for a scene's summary, so a pick, a hover's prefetch and the camera lane share one entry. */
export const sceneSummaryQuery = (name: string, slot: string) => ({
  queryKey: ["scene-data", name, slot] as const,
  queryFn: () => getJson<SceneSummary>(`${dataPath(name, slot)}?slim=1`),
  staleTime: SCENE_STALE,
  retry: retryReach,
});

/** A scene's summary: the part its panels show, without the rows. */
export function useSceneSummary(name: string, slot: string | null | undefined) {
  return useQuery({ ...sceneSummaryQuery(name, slot ?? ""), enabled: !!slot });
}

/** `rows` as the objects a recipe's hints read: each row's frame and the named columns it has a value in. */
export function rowsFrom(data: SceneRowColumns): Record<string, unknown>[] {
  const names = Object.keys(data.columns);
  return data.frames.map((frame, i) => {
    const row: Record<string, unknown> = { frame };
    for (const n of names) {
      const v = data.columns[n]![i];
      if (v !== null && v !== undefined) row[n] = v;
    }
    return row;
  });
}

/** The columns a rule's `columns` names (an exact name, or one `*` standing for a subject). */
const named = (pattern: string, columns: DataColumn[]) => {
  const star = pattern.indexOf("*");
  if (star < 0) return columns.filter((c) => c.name === pattern);
  const before = pattern.slice(0, star);
  const after = pattern.slice(star + 1);
  return columns.filter((c) => c.name.length > before.length + after.length && c.name.startsWith(before) && c.name.endsWith(after));
};

/**
 * What a recipe's events read of a scene's rows, so only that is fetched: the columns its declared rules
 * match (a constant one is nothing happening, unless it says words) and the one a rule keys on, or
 * every column when its events aren't declared (a producer module's own reading). `presence`: all the
 * declared rules read of an object column is which keys it has. Null when it has no events.
 */
export function eventColumns(recipe: RecipeSpec, hints: RecipeHints, columns: DataColumn[]): { names: string[]; presence: boolean } | null {
  if (!hints.events) return null;
  const rules = recipe.events;
  if (!rules?.length) return { names: columns.map((c) => c.name).filter((n) => n !== "frame"), presence: false };
  const names = new Set<string>();
  let presence = true;
  for (const rule of rules) {
    for (const c of named(rule.columns, columns)) {
      if (c.constant && rule.when !== "says") continue;
      names.add(c.name);
      if (c.type === "object" && rule.when !== "appears" && rule.when !== "leaves") presence = false;
    }
    if (rule.key) names.add(rule.key);
  }
  return { names: [...names].sort(), presence };
}

/** The query for the rows of a scene that a recipe's events read. */
export const sceneEventRowsQuery = (name: string, slot: string, want: { names: string[]; presence: boolean }) => ({
  queryKey: ["scene-rows", name, slot, want.names.join(","), want.presence] as const,
  queryFn: async () => {
    const params = new URLSearchParams({ columns: want.names.join(",") });
    if (want.presence) params.set("presence", "1");
    return rowsFrom(await getJson<SceneRowColumns>(`${dataPath(name, slot)}/rows?${params}`));
  },
  staleTime: SCENE_STALE,
  retry: retryReach,
});

/** The recipe a scene's footage names, among a producer's, by the names it answers to. */
export function recipeOfSummary(producer: string, summary: SceneSummary | undefined, recipes: RecipeSpec[] | undefined): RecipeSpec | null {
  if (!summary?.recipe || !recipes) return null;
  return recipes.find((r) => recipeNameOfShot(summary.recipe, hintsFor(producer, r).recipeAliases) === r.name) ?? null;
}

const NO_EVENTS: { second: number; label: string; subject: string; minor: boolean }[] = [];

/** What a scene's footage recorded, and what its recipe's hints say happened in it, in scene seconds. */
export function useSceneEvents(name: string, slot: string | null, producer: string, recipe: RecipeSpec | null) {
  const data = useSceneSummary(name, slot);
  const recipes = useQuery({ queryKey: ["recipes", producer], queryFn: () => api.recipes(producer), retry: retryReach, staleTime: 60_000, enabled: !!slot && !recipe });
  const d: SceneSummary | undefined = data.data;
  // The scene's recipe: its case's, else the one its footage's manifest names.
  const spec = recipe ?? recipeOfSummary(producer, d, recipes.data?.recipes);
  const hints = useMemo(() => (spec ? hintsFor(producer, spec) : null), [producer, spec]);
  // Its rows come after the summary, and only the columns its events read: nothing on the panel waits for them.
  const want = useMemo(() => (d && spec && hints ? eventColumns(spec, hints, d.columns) : null), [d, spec, hints]);
  const rows = useQuery({ ...sceneEventRowsQuery(name, slot ?? "", want ?? { names: [], presence: false }), enabled: !!slot && !!want });
  return useMemo(() => {
    if (!d || !spec || !hints) return { data: d ?? null, recipe: spec, events: NO_EVENTS };
    if (!hints.events || !rows.data) return { data: d, recipe: spec, events: NO_EVENTS };
    const events = hints.events(rows.data as never, d.columns);
    const kinds = hints.eventKinds ?? {};
    return {
      data: d,
      recipe: spec,
      events: events.map((e) => ({ second: (e.frame / d.fps - d.clipOffset) / (d.rate || 1), label: `${kinds[e.kind]?.label ?? e.kind} · ${e.subject}${e.of > 1 ? ` ${e.nth}/${e.of}` : ""}`, subject: e.subject, minor: !!e.minor })),
    };
  }, [d, spec, hints, rows.data]);
}

// ---- having it ready before it's picked

/** The name of the recipe a case's experiment films with, from its producer's shots. */
const recipeNameOf = (shots: ShotList | undefined, ref: CaseRef | null, scene: CompositionShot) => (ref ? shots?.experiments.find((e) => e.id === ref.experiment)?.recipe : null) ?? scene.recipe ?? null;

/**
 * Warms what picking a scene asks for: its summary and its producer's shots, recipes, catalog and
 * case's experiment (what its panel is made of), then the rows its events read. Each is the query
 * its panel makes, with the same key, so a pick finds them cached. Never rejects.
 */
export async function prefetchScene(client: QueryClient, detail: CompositionDetail, scene: CompositionShot): Promise<void> {
  try {
    const footage = footageOf(detail, scene);
    const producer = footage?.producer ?? scene.producer ?? "";
    const ref = footage?.case ?? null;
    const [summary, recipes, shots] = await Promise.all([
      client.fetchQuery(sceneSummaryQuery(detail.name, scene.slot)),
      producer ? client.fetchQuery({ queryKey: ["recipes", producer], queryFn: () => api.recipes(producer), staleTime: 60_000 }) : undefined,
      ref && producer ? client.fetchQuery({ queryKey: ["shots", producer], queryFn: () => api.shots(producer), staleTime: 30_000 }) : undefined,
    ]);
    if (ref && producer) {
      const recipeName = recipeNameOf(shots, ref, scene);
      void client.prefetchQuery({ queryKey: ["catalog", producer], queryFn: () => api.catalog(producer), staleTime: 5 * 60_000 });
      if (recipeName) void client.prefetchQuery({ queryKey: ["experiments", producer, recipeName], queryFn: () => api.experiments(producer, recipeName), staleTime: SCENE_STALE });
    }
    const spec = recipeOfSummary(producer, summary, recipes?.recipes);
    const want = spec ? eventColumns(spec, hintsFor(producer, spec), summary.columns) : null;
    if (want) await client.prefetchQuery(sceneEventRowsQuery(detail.name, scene.slot, want));
  } catch {
    /* a prefetch that failed is the pick's own fetch to make */
  }
}

/** The part of a scene that its summary and rows were read from: when one changes, what was read of it is stale. */
const readFrom = (s: CompositionShot, d?: CompositionDetail) => {
  const f = d ? footageOf(d, s) : undefined;
  return `${s.shot}|${s.head}|${s.rate}|${s.filmedAt ?? ""}|${f?.present ?? ""}|${f?.case?.experiment ?? ""}/${f?.case?.case ?? ""}`;
};

/**
 * Keeps a composition's scenes ready: once the page is idle each scene's data is prefetched in turn,
 * the one the pointer comes over (a clip on the timeline) at once, and what was read of a scene is
 * dropped when its footage, head or speed changes.
 */
export function useScenePrefetch(detail: CompositionDetail | undefined): void {
  const client = useQueryClient();
  const latest = useRef(detail);
  latest.current = detail;
  const name = detail?.name;
  // What plays footage, at any depth: a holding scene has no data of its own to read.
  const scenes = detail ? placedLeaves(detail.shotsInOrder) : undefined;
  const readKeys = useMemo(() => scenes?.map((s) => `${s.slot}|${readFrom(s, detail)}`).join("\n") ?? "", [scenes]);

  const seen = useRef<{ name: string; keys: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!name || !scenes) return;
    const keys = new Map(scenes.map((s) => [s.slot, readFrom(s, detail)]));
    const before = seen.current?.name === name ? seen.current.keys : null;
    seen.current = { name, keys };
    if (!before) return;
    for (const [slot, key] of keys) {
      if (before.get(slot) !== undefined && before.get(slot) !== key) {
        void client.invalidateQueries({ queryKey: ["scene-data", name, slot] });
        void client.invalidateQueries({ queryKey: ["scene-rows", name, slot] });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, readKeys, client]);

  useEffect(() => {
    if (!name) return;
    let stopped = false;
    let timer: number | undefined;
    let handle: number | undefined;
    const idle = (work: () => void) => {
      if (typeof window.requestIdleCallback === "function") handle = window.requestIdleCallback(work, { timeout: 2_000 });
      else timer = window.setTimeout(work, 200);
    };
    const queue = [...(latest.current ? placedLeaves(latest.current.shotsInOrder) : [])];
    const next = () => {
      if (stopped) return;
      const scene = queue.shift();
      const current = latest.current;
      if (!scene || !current) return;
      idle(() => {
        if (stopped) return;
        void prefetchScene(client, current, scene).then(next);
      });
    };
    // A beat after the page comes up, so what's on screen is read first.
    timer = window.setTimeout(next, 1_000);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (handle !== undefined && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, client]);

  useEffect(() => {
    if (!name) return;
    let last = "";
    const over = (e: PointerEvent) => {
      const clip = (e.target as Element | null)?.closest?.("[data-clip]");
      const slot = clip?.getAttribute("data-clip");
      const current = latest.current;
      if (!slot || slot === last || !current) return;
      last = slot;
      const scene = sceneOf(current.shotsInOrder, slot);
      if (scene && !scene.scenes) void prefetchScene(client, current, scene);
    };
    document.addEventListener("pointerover", over, { passive: true });
    return () => document.removeEventListener("pointerover", over);
  }, [name, client]);
}
