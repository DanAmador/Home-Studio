import type { CatalogEntry, DescribeResponse, ParameterSpec, Start } from "@homestudio/contract";

/**
 * Where a recording starts and what its producer makes first: a web producer's provider offers places, each a catalog entry of kind
 * `place` whose facts name its route's params, and fixture parameters (a sample) that every recipe of
 * the producer takes. A producer without them offers neither, and Record asks only for a name.
 */

/** One place a recording can start at, as the catalog says it. */
export interface StartPlace {
  id: string;
  title: string;
  about: string | null;
  /** The params its route takes that the fixture doesn't fill (a product's tab). */
  params: ParameterSpec[];
}

/** The catalog kind of a provider's places. */
export const PLACE_KIND = "place";
/** The built-in recipe of a provider's producer: a place, the fixture's parameters and a schedule of verbs. */
const ROUTE = "route";
/** The route recipe's own parameters, past the fixture's. */
const ROUTE_OWN = new Set(["start", "schedule"]);

/** The producer's places, from its catalog; none for a producer without a provider. */
export function placesOf(entries: readonly CatalogEntry[] | null | undefined): StartPlace[] {
  return (entries ?? [])
    .filter((e) => e.kind === PLACE_KIND)
    .map((e) => ({ id: e.id, title: e.title, about: e.text, params: Array.isArray(e.facts.params) ? (e.facts.params as ParameterSpec[]) : [] }));
}

/**
 * The fixture's parameters as the producer describes them: those its built-in `route` recipe takes
 * past its place and its schedule, which every recipe of a provider's producer takes too. None
 * without a provider (no `route` recipe).
 */
export function fixtureParameters(described: Pick<DescribeResponse, "recipes"> | null | undefined): ParameterSpec[] {
  const route = described?.recipes.find((r) => r.name === ROUTE);
  return route ? route.parameters.filter((p) => !ROUTE_OWN.has(p.name)) : [];
}

/**
 * Where a recording starts until another place is picked: the producer's declared start (its
 * `route` recipe's `start` default, which is every recipe's) when it names one of `places`, else the
 * first place; null without places. Its params are the picked place's values before any edit.
 */
export function defaultStartOf(described: Pick<DescribeResponse, "recipes"> | null | undefined, places: readonly StartPlace[]): Start | null {
  const declared = described?.recipes.find((r) => r.name === ROUTE)?.parameters.find((p) => p.name === "start")?.default as Start | undefined;
  if (declared && typeof declared === "object" && places.some((p) => p.id === declared.place)) {
    const params = declared.params && typeof declared.params === "object" ? declared.params : {};
    return Object.keys(params).length ? { place: declared.place, params } : { place: declared.place };
  }
  return places[0] ? { place: places[0].id } : null;
}

/** Specs' defaults, by name: what a recording is sent before anything is changed. */
export function defaultsFor(specs: readonly ParameterSpec[]): Record<string, unknown> {
  return Object.fromEntries(specs.flatMap((s) => (s.default === undefined ? [] : [[s.name, s.default]])));
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** A start for the request: the place, and only the params of its own that are set. */
export function startOf(place: StartPlace, values: Record<string, unknown>): Start {
  const params = Object.fromEntries(place.params.flatMap((p) => (isEmpty(values[p.name]) ? [] : [[p.name, values[p.name]]])));
  return Object.keys(params).length ? { place: place.id, params } : { place: place.id };
}

/** The fixture's parameters for the request: those set, by name; none when it has none. */
export function fixtureValues(specs: readonly ParameterSpec[], values: Record<string, unknown>): Record<string, unknown> | null {
  const set = Object.fromEntries(specs.flatMap((s) => (isEmpty(values[s.name]) ? [] : [[s.name, values[s.name]]])));
  return Object.keys(set).length ? set : null;
}
