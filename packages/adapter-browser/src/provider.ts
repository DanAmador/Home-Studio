import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CatalogEntry, CatalogKind, Parameters, ParameterSpec, Start, ValueTypeSpec } from "@homestudio/contract";
import type { Place, ProviderCatalog } from "@homestudio/contract/browser";
import type { Page } from "playwright-core";
import { asExpression } from "./camera";
import { actionTypeOf, play, POINT_TYPE, type Action } from "./performance";
import type { AnyProvider, AnyRecipe } from "./recipes";

/**
 * What a web producer's provider adds to its recipes,
 * in the recipes' own process: every recipe starts at one of its places (a `start` parameter) and
 * takes its fixture's parameters, every schedule may name its verbs (`webAction` widened), the
 * catalog lists its places, verbs and entries, and the built-in `route` recipe films a schedule of
 * its verbs from any place with no recipe file.
 */

/** The parameter every recipe of a provider's producer starts by: a place and its params. */
export const START = "start";
const START_PARAMS = "startParams";

/** The `start` value type and its params', from the provider's places: a choice of place, and every place's params, each its own. */
export function startTypes(provider: AnyProvider): ValueTypeSpec[] {
  const places = provider.places ?? [];
  const params = new Map<string, ParameterSpec>();
  for (const place of places) {
    for (const p of place.params ?? []) {
      // Each place checks its own at film time; here none is required, since another place doesn't take it.
      const { required: _required, ...rest } = p;
      if (!params.has(p.name)) params.set(p.name, { ...rest, about: `${p.about ?? p.title ?? p.name} (${places.filter((q) => q.params?.some((x) => x.name === p.name)).map((q) => q.id).join(", ")})` });
    }
  }
  return [
    {
      name: START,
      title: "Start",
      about: "Where the film starts: one of the app's places, and the params its route takes that the fixture doesn't fill.",
      fields: [
        { name: "place", title: "Place", type: { kind: "choice", options: places.map((p) => ({ id: p.id, title: p.title })) }, required: true },
        { name: "params", title: "Params", type: { kind: "value", name: START_PARAMS } },
      ],
    },
    { name: START_PARAMS, title: "Place params", about: "A place's route params, by name.", fields: [...params.values()] },
  ];
}

const warned = new WeakSet<AnyProvider>();

/** Where a film or a recording starts when nothing names a place: the provider's `start` when it names one of its places, else its first place; none without places. */
export function defaultStart(provider: AnyProvider): Start | undefined {
  const places = provider.places ?? [];
  if (!places.length) return undefined;
  const own = provider.start;
  if (own && places.some((p) => p.id === own.place)) return own.params && Object.keys(own.params).length ? { place: own.place, params: { ...own.params } } : { place: own.place };
  if (own && !warned.has(provider)) {
    warned.add(provider);
    console.warn(`HomeStudio: the provider's start names no place of its own ("${own.place}"); its first place, ${places[0]!.id}, is the default.`);
  }
  return { place: places[0]!.id };
}

/** The provider's apps' origins by name, for the producer at `url`: its `apps`, or what its function of the url gives. */
export function appsOf(provider: AnyProvider, url: string): Record<string, string> {
  const apps = provider.apps;
  return typeof apps === "function" ? apps(url) : (apps ?? {});
}

/** Value types beside `own`, each unless `own` declares one of its name. */
const beside = (own: ValueTypeSpec[], more: readonly ValueTypeSpec[]) => [...own, ...more.filter((t) => !own.some((o) => o.name === t.name))];

/**
 * A recipe as a provider's producer has it: a `start` parameter when the provider has places (its
 * declared start by default, else its first place) and the fixture's parameters, each unless the
 * recipe declares one of that name; its `webAction` widened to the provider's verbs; the start's
 * value types and the provider's own beside its own.
 */
export function withProvider(recipe: AnyRecipe, provider: AnyProvider | null): AnyRecipe {
  if (!provider) return recipe;
  const own = recipe.parameters ?? [];
  const has = (name: string) => own.some((p) => p.name === name);
  const places = provider.places ?? [];
  const added: ParameterSpec[] = [];
  if (places.length && !has(START)) {
    added.push({ name: START, title: "Start", about: "Where the film starts: a place of the app, opened before the camera does.", type: { kind: "value", name: START }, default: defaultStart(provider) });
  }
  for (const p of provider.fixtures?.parameters ?? []) if (!has(p.name)) added.push(p);
  const action = actionTypeOf(provider);
  const valueTypes = (recipe.valueTypes ?? []).map((t) => (t.name === action.name ? action : t));
  const startTyped = places.length ? startTypes(provider).filter((t) => !valueTypes.some((v) => v.name === t.name)) : [];
  return { ...recipe, parameters: [...own, ...added], valueTypes: beside([...valueTypes, ...startTyped], provider.valueTypes ?? []) };
}

/**
 * A route filled in: a needed `:name` from `params`, else the fixture's field of that name (refused
 * when neither has it); an optional `:name?` from `params` only, dropped with its slash when they
 * don't name it, so a fixture's field never picks a tab or a folder nobody asked for.
 */
export function fillRoute(route: string, params: Record<string, unknown>, fixture: Record<string, unknown> = {}): string {
  const set = (v: unknown) => v !== undefined && v !== null && v !== "";
  return route.replace(/\/:([A-Za-z_][\w]*)(\?)?/g, (_, name: string, optional?: string) => {
    const v = set(params[name]) || optional ? params[name] : fixture[name];
    if (v === undefined || v === null || v === "") {
      if (optional) return "";
      throw new Error(`The route ${route} needs :${name}, which neither the start's params nor the fixture gave.`);
    }
    return `/${encodeURIComponent(String(v))}`;
  });
}

/** One of the provider's places, by id, or a refusal naming the ones it has. */
export function placeOf(provider: AnyProvider, id: string): Place<unknown> {
  const place = (provider.places ?? []).find((p) => p.id === id);
  if (!place) throw new Error(`There's no place "${id}"; the places are ${(provider.places ?? []).map((p) => p.id).join(", ") || "none"}.`);
  return place;
}

/** Where a start opens: its place's app's origin (else the producer's url), and its route filled from its params, then (a needed one) the fixture's fields. */
export function urlOf(provider: AnyProvider, start: Start, fixture: unknown, url: string): string {
  const place = placeOf(provider, start.place);
  const origin = (place.app ? appsOf(provider, url)[place.app] : undefined) ?? url;
  const fields = typeof fixture === "object" && fixture !== null ? (fixture as Record<string, unknown>) : {};
  return `${origin.replace(/\/+$/, "")}${fillRoute(place.route, start.params ?? {}, fields)}`;
}

/** Opens a start on `page` as its place opens it (a goto and the load, when it says nothing), on the running clock. */
export async function openStart(page: Page, provider: AnyProvider, start: Start, fixture: unknown, url: string): Promise<void> {
  const place = placeOf(provider, start.place);
  const at = urlOf(provider, start, fixture, url);
  if (place.open) await place.open(page, { fixture, params: start.params ?? {}, url: at });
  else await page.goto(at, { waitUntil: "load" });
}

/** A recipe's per-frame read with the provider's state before it, as one in-page source for the camera; null when neither has one. */
export function readSource(provider: AnyProvider | null, recipe: AnyRecipe): string | null {
  const sources = [provider?.state, recipe.read].filter((f): f is () => Record<string, unknown> => typeof f === "function").map((f) => f.toString());
  if (sources.length === 0) return null;
  if (sources.length === 1) return sources[0]!;
  return `async () => Object.assign({}, ${sources.map((s) => `await (${asExpression(s)})()`).join(", ")})`;
}

/** Where a producer keeps what its provider's catalog learned from a film's page: a file in its shots folder, beside the shots. */
export const LEARNED_FILE = ".catalog.json";
/** How long a film waits for its provider's catalog of the page, in ms; then the film goes on without it. */
export const LEARN_TIMEOUT_MS = 10_000;
/** How many fixtures' learned entries the file keeps, newest first. */
const LEARNED_KEPT = 20;

/** What a film's page added to the provider's catalog: when, by which recipe, for which fixture parameters (a sample). */
export interface Learned {
  at: string;
  recipe: string;
  /** The fixture's parameters it was learned for, by name. */
  parameters: Record<string, unknown>;
  kinds: Record<string, CatalogKind>;
  /** Only the entries the page added: none of what the provider offers without one. */
  entries: CatalogEntry[];
}

const entryKey = (e: Pick<CatalogEntry, "kind" | "id">) => `${e.kind}\u0000${e.id}`;

/** A catalog call that gives up after `ms`: a provider's slow or hung answer never holds a film. */
const within = <T>(ms: number, run: () => Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`it didn't answer in ${ms / 1000} s`)), ms);
    Promise.resolve()
      .then(run)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });

/** The fixture's parameters of `params`, by the provider's fixture parameters' names, set ones only. */
export function fixtureParamsOf(provider: AnyProvider, params: Parameters): Record<string, unknown> {
  return Object.fromEntries((provider.fixtures?.parameters ?? []).flatMap((p) => (params[p.name] === undefined || params[p.name] === null ? [] : [[p.name, params[p.name]]])));
}

/** The learned file's sets by fixture, or none when it isn't there or doesn't read. */
async function readLearned(file: string): Promise<Record<string, Learned>> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as { learned?: Record<string, Learned> };
    return typeof value.learned === "object" && value.learned !== null ? value.learned : {};
  } catch {
    return {};
  }
}

/** The last set a film's page added, or null when no film has added any. */
export async function lastLearned(file: string): Promise<Learned | null> {
  const sets = Object.values(await readLearned(file)).filter((l) => typeof l?.at === "string" && Array.isArray(l.entries));
  return sets.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

/**
 * During a film, once its stage is done: the provider's catalog asked of the live page, and what it
 * adds to what the provider offers without one kept in `file` under the film's fixture parameters,
 * replacing that fixture's last. Nothing is kept when the page adds nothing (a place that shows no
 * parts), so a film elsewhere never forgets a sample's parts. Never throws: a provider that fails or
 * hangs costs the film a warning and at most `timeoutMs`. Returns what it kept, or null.
 */
export async function learnCatalog(
  provider: AnyProvider,
  context: { url: string; page: Page; fixture?: unknown; params: Parameters; recipe: string },
  file: string,
  timeoutMs = LEARN_TIMEOUT_MS,
): Promise<Learned | null> {
  const catalog = provider.catalog;
  if (!catalog) return null;
  try {
    const { url, page, fixture, params, recipe } = context;
    const live = await within(timeoutMs, () => catalog.call(provider, { url, page, fixture, params }));
    const known = await within(timeoutMs, () => catalog.call(provider, { url }));
    const offered = new Set((known?.entries ?? []).map(entryKey));
    const added = (live?.entries ?? []).filter((e) => !offered.has(entryKey(e)));
    if (added.length === 0) return null;
    const parameters = fixtureParamsOf(provider, params);
    const learned: Learned = { at: new Date().toISOString(), recipe, parameters, kinds: { ...live.kinds }, entries: added };
    const sets = await readLearned(file);
    sets[JSON.stringify(Object.entries(parameters).sort(([a], [b]) => a.localeCompare(b)))] = learned;
    const kept = Object.fromEntries(Object.entries(sets).sort(([, a], [, b]) => String(b.at).localeCompare(String(a.at))).slice(0, LEARNED_KEPT));
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ learned: kept }, null, 2)}\n`);
    await rename(temporary, file);
    return learned;
  } catch (error) {
    console.warn(`HomeStudio: the provider's catalog of the film's page is left out: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * The provider's catalog: its places and verbs as entries of their own kinds, then its own entries,
 * then what a film's page last added (`learned`), each of those tagged `learned` and saying when and
 * for which fixture parameters in its facts' `learned`.
 */
export async function catalogOf(provider: AnyProvider, url: string, learned: Learned | null = null): Promise<{ kinds: Record<string, CatalogKind>; entries: CatalogEntry[]; hash: string }> {
  const own: ProviderCatalog = provider.catalog ? await provider.catalog({ url }) : { entries: [] };
  const kinds: Record<string, CatalogKind> = {
    ...(provider.places?.length ? { place: { title: "Place", nameBy: "id" } } : {}),
    ...(Object.keys(provider.verbs ?? {}).length ? { verb: { title: "Verb", nameBy: "id" } } : {}),
    ...own.kinds,
  };
  // A kind only a page showed (a product's parts) after the provider's own.
  for (const [kind, spec] of Object.entries(learned?.kinds ?? {})) kinds[kind] ??= spec;
  const entries: CatalogEntry[] = [
    ...(provider.places ?? []).map((p): CatalogEntry => ({
      kind: "place",
      id: p.id,
      title: p.title,
      text: p.about ?? null,
      tags: p.app ? [p.app] : [],
      facts: { route: p.route, ...(p.app ? { app: p.app } : {}), params: p.params ?? [] },
      picture: null,
    })),
    ...Object.entries(provider.verbs ?? {}).map(([id, v]): CatalogEntry => ({
      kind: "verb",
      id,
      title: v.title,
      text: v.about ?? null,
      tags: [v.kind ?? (v.settled ? "command" : "helper")],
      facts: { ...(v.who ? { who: v.who } : {}), fields: v.fields ?? [] },
      picture: null,
    })),
    ...own.entries,
  ];
  const offered = new Set(entries.map(entryKey));
  for (const e of learned?.entries ?? []) {
    if (offered.has(entryKey(e))) continue;
    entries.push({ ...e, tags: [...(e.tags ?? []).filter((t) => t !== "learned"), "learned"], facts: { ...e.facts, learned: { at: learned!.at, recipe: learned!.recipe, parameters: learned!.parameters } } });
  }
  const hash = createHash("sha1").update(JSON.stringify({ kinds, entries })).digest("hex").slice(0, 16);
  return { kinds, entries, hash };
}

/**
 * The built-in `route` recipe of a provider's producer: any place, opened as it opens, then a
 * schedule of the provider's verbs (and the house's) filmed, each an action on the data track. A new
 * video starts as a case of it; a recipe file is written only when a performance is kept. Its
 * `start` and the fixture's parameters are added as every recipe's are.
 */
export function routeRecipe(provider: AnyProvider): AnyRecipe {
  return {
    about: "Any place of the app, opened and filmed while a schedule of its verbs plays: a video with no recipe file yet.",
    parameters: [
      {
        name: "schedule",
        title: "Schedule",
        about: "What happens at the place, each action at its second of the shot: the app's verbs, or the house's pointer verbs on its words.",
        type: { kind: "values", name: "webAction" },
        default: [],
      },
    ],
    valueTypes: beside([actionTypeOf(provider), POINT_TYPE], provider.valueTypes ?? []),
    // No stage: the start's place is opened.
    film: (camera, { params, fixture }) => play(camera, { name: "route", schedule: [] }, provider, (params.schedule as Action[] | undefined) ?? [], { fixture }),
  } as AnyRecipe;
}
