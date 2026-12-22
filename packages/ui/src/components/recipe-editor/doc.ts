import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CatalogEntry, CatalogResponse, ParameterSpec, Problem, RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import type { ProducerSummary, ShotSummary } from "@homestudio/contract/api";
import { api, explain, retryReach } from "@/lib/api";
import { useLiveCheck, verdict, type CheckState, type Verdict } from "./check";
import { hintsFor } from "./hints";
import { buildLayout, type Layout } from "./layout";
import { changedFrom, defaultsOf, differing, fromManifest, matchesRecipe, recipeMedia, type ReadText, type Values } from "./model";

/**
 * The recipe on the page: its values and where they came from, the shots it filmed, the shot
 * compared, what is picked, and check's answer.
 */

export interface Selection {
  lane: string;
  /** A row of keys or a moment, when one is picked. */
  param: string | null;
  /** Which key of that row. */
  key: number | null;
}

/** What the property editors know of the producer's catalog: its entries once it has answered, or why it hasn't. */
export interface CatalogView {
  entries: CatalogEntry[] | null;
  unavailable: string | null;
}

export interface ShotGroup {
  /** The experiment, the take (`take:<name>`) a take's shots filmed outside one came from, or null for shots filmed on their own. */
  id: string | null;
  label: string;
  about: string | null;
  shots: ShotSummary[];
}

/** Another shot's values, drawn as dashed keys where they differ from the page's. */
export interface Ghost {
  id: string;
  label: string;
  color: string;
  values: Values;
}

export interface Doc {
  producer: ProducerSummary;
  recipe: RecipeSpec;
  specs: ParameterSpec[];
  valueTypes: ValueTypeSpec[];
  layout: Layout;
  catalog: CatalogView;

  values: Values;
  defaults: Values;
  /** Only what differs from the defaults: what check is asked and what a film is sent. */
  changed: Values;
  /** The clip's length in seconds, when the recipe has a parameter for it. */
  seconds: number | null;
  set: (name: string, value: unknown) => void;
  setKeys: (name: string, keys: number[]) => void;
  /** Back to where it started: the picked shot's value, or the default. */
  reset: (name: string) => void;
  resetAll: () => void;

  shots: ShotSummary[];
  groups: ShotGroup[];
  shotsLoading: boolean;
  shotId: string | null;
  selectShot: (id: string | null) => void;
  /** The parameters the picked shot was filmed with. */
  origin: Values | null;
  paramsByShot: Map<string, Values>;
  /** What each shot changed from the defaults. */
  diffByShot: Map<string, string[]>;
  compareId: string | null;
  setCompareId: (id: string | null) => void;
  ghosts: Ghost[];

  check: CheckState;
  verdict: Verdict;
  recheck: () => void;
  /** The last answer's problems, which may be for values since changed (`stale`). */
  problems: Problem[];
  stale: boolean;

  sel: Selection;
  select: (sel: Partial<Selection> & { lane: string }) => void;

  /** Horizontal zoom (1 fits the clip), and whether keys snap to the playhead and events as well as to frames. */
  ui: { zoom: number; snap: boolean };
  setUi: (patch: Partial<Doc["ui"]>) => void;
}

/** The page's shot is solid; the one compared is dashed in this colour, and the page's own as filmed in the first. */
export const GHOST_COLORS = ["var(--chart-3)", "var(--chart-2)"] as const;

const shortId = (id: string) => id.split("/").pop()!;

/** `shot`: the shot the page opens on; without one it opens on the newest filmed with nothing changed. */
export function useRecipeDoc(producer: ProducerSummary, recipe: RecipeSpec, valueTypes: ValueTypeSpec[], shot?: string): Doc {
  const queryClient = useQueryClient();
  const specs = recipe.parameters;
  const hints = useMemo(() => hintsFor(producer.id, recipe), [producer.id, recipe]);
  const layout = useMemo(() => buildLayout(recipe, hints), [recipe, hints]);

  const catalogQuery = useQuery({ queryKey: ["catalog", producer.id], queryFn: () => api.catalog(producer.id), staleTime: 60_000, retry: retryReach });
  const entries = catalogQuery.data?.entries ?? null;
  const catalog = useMemo<CatalogView>(() => {
    const failed = catalogQuery.isError && !entries ? explain(catalogQuery.error) : null;
    return { entries, unavailable: failed ? `${failed.title}. ${failed.detail}` : null };
  }, [entries, catalogQuery.isError, catalogQuery.error]);
  const readText = useMemo<ReadText | undefined>(() => (hints.readText ? (spec, text) => hints.readText!(spec, text, entries) : undefined), [hints, entries]);

  const defaults = useMemo(() => defaultsOf(specs, readText), [specs, readText]);
  const [values, setValues] = useState<Values>(() => defaultsOf(specs, readText));
  const [origin, setOrigin] = useState<Values | null>(null);
  const [shotId, setShotId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>({ lane: layout.lanes[0]?.id ?? "", param: null, key: null });
  const [ui, setUiState] = useState({ zoom: 1, snap: true });

  // ---- the recipe's shots ---------------------------------------------------------------------------------------------
  const shotsQuery = useQuery({ queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), staleTime: 5_000, retry: retryReach });
  const shots = useMemo(
    () =>
      (shotsQuery.data?.shots ?? [])
        .filter((s) => matchesRecipe(s, recipe.name, shotsQuery.data?.experiments, hints.recipeAliases, recipeMedia(shotsQuery.data?.shots ?? [], recipe.name, hints.recipeAliases)))
        .sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || (b.filmedAt ?? "").localeCompare(a.filmedAt ?? "") || a.id.localeCompare(b.id)),
    [shotsQuery.data, recipe.name, hints],
  );
  const groups = useMemo<ShotGroup[]>(() => {
    const by = new Map<string | null, ShotSummary[]>();
    // A take's shots filmed outside an experiment go together under their take.
    const keyOf = (s: ShotSummary) => s.group ?? (s.take !== null ? `take:${s.take}` : null);
    for (const s of shots) by.set(keyOf(s), [...(by.get(keyOf(s)) ?? []), s]);
    const experiments = shotsQuery.data?.experiments ?? [];
    return [...by.entries()]
      .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
      .map(([id, list]) =>
        id?.startsWith("take:")
          ? { id, label: `take ${id.slice(5)}`, about: "One run of the recipe: a shot per clip.", shots: list }
          : { id, label: id ?? "Filmed on their own", about: id ? (experiments.find((e) => e.id === id)?.about ?? null) : null, shots: list },
      );
  }, [shots, shotsQuery.data]);

  // Every shot's manifest, so the strip can say what each changed and a click loads at once. The shot page shares these.
  const details = useQueries({
    queries: shots.map((s) => ({ queryKey: ["shot", producer.id, s.id], queryFn: () => api.shot(producer.id, s.id), staleTime: 60_000, retry: retryReach })),
  });
  const detailsAt = details.map((d) => d.dataUpdatedAt).join(",");
  const paramsByShot = useMemo(() => {
    const m = new Map<string, Values>();
    shots.forEach((s, i) => {
      const p = details[i]?.data?.manifest?.parameters;
      if (p) m.set(s.id, fromManifest(specs, defaults, p, readText));
    });
    return m;
    // `details` is a new array every render; what it holds is what `detailsAt` says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shots, specs, defaults, readText, detailsAt]);
  const diffByShot = useMemo(() => new Map([...paramsByShot].map(([id, v]) => [id, differing(specs, v, defaults)])), [paramsByShot, specs, defaults]);

  // ---- editing --------------------------------------------------------------------------------------------------------
  const set = useCallback((name: string, value: unknown) => setValues((v) => ({ ...v, [name]: value })), []);
  // Sorted but not merged: a key dragged over another stays two keys until it is let go (the row merges them then).
  const setKeys = useCallback((name: string, keys: number[]) => setValues((v) => ({ ...v, [name]: [...keys].sort((a, b) => a - b) })), []);
  const reset = useCallback((name: string) => setValues((v) => ({ ...v, [name]: origin ? (origin[name] ?? defaults[name]) : defaults[name] })), [defaults, origin]);
  const resetAll = useCallback(() => setValues(origin ?? defaults), [defaults, origin]);

  // A picked shot's manifest loads its values. A later pick wins over one still loading.
  const ticket = useRef(0);
  const picked = useRef(false);
  const selectShot = useCallback(
    (id: string | null) => {
      picked.current = true;
      setShotId(id);
      setCompareId((c) => (c === id ? null : c));
      setSel((s) => ({ ...s, param: null, key: null }));
      const mine = ++ticket.current;
      if (!id) {
        setOrigin(null);
        setValues(defaults);
        return;
      }
      void (async () => {
        const [detail, cat] = await Promise.all([
          queryClient.fetchQuery({ queryKey: ["shot", producer.id, id], queryFn: () => api.shot(producer.id, id), staleTime: 60_000 }),
          queryClient.ensureQueryData<CatalogResponse>({ queryKey: ["catalog", producer.id], queryFn: () => api.catalog(producer.id), staleTime: 60_000 }).catch(() => null),
        ]);
        if (mine !== ticket.current) return;
        const read: ReadText | undefined = hints.readText ? (spec, text) => hints.readText!(spec, text, cat?.entries ?? null) : undefined;
        const loaded = fromManifest(specs, defaultsOf(specs, read), detail.manifest?.parameters ?? {}, read);
        setOrigin(loaded);
        setValues(loaded);
      })().catch(() => undefined);
    },
    [defaults, hints, producer.id, queryClient, specs],
  );

  // The page opens on a shot: the one asked for, else the newest filmed with nothing changed, or else the newest.
  useEffect(() => {
    if (picked.current) return;
    if (shot) return selectShot(shot);
    if (shots.length === 0) return;
    if (paramsByShot.size < shots.length && details.some((d) => d.isPending)) return;
    picked.current = true;
    const newest = [...shots].sort((a, b) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? ""));
    const plain = newest.find((s) => diffByShot.get(s.id)?.length === 0);
    selectShot((plain ?? newest[0])!.id);
  }, [shot, shots, paramsByShot, diffByShot, selectShot, details]);

  const changed = useMemo(() => changedFrom(specs, values, defaults), [specs, values, defaults]);
  const lengthValue = layout.length ? values[layout.length.name] : undefined;
  const seconds = typeof lengthValue === "number" && lengthValue > 0 ? lengthValue : null;

  // ---- check ----------------------------------------------------------------------------------------------------------
  const { check, key, again } = useLiveCheck(producer.id, recipe.name, changed);
  const judged = useMemo(() => verdict(check, key), [check, key]);
  const problems = check.result?.problems ?? [];
  // The answer shown is for other values, or is being asked again, or couldn't be asked this time.
  const stale = check.key !== key || check.status !== "done";

  // ---- ghosts: the shot as filmed, once edited, and the shot compared ---------------------------------------------------
  const ghosts = useMemo<Ghost[]>(() => {
    const out: Ghost[] = [];
    if (origin && shotId && differing(specs, origin, values).length > 0) out.push({ id: shotId, label: `${shortId(shotId)} as filmed`, color: GHOST_COLORS[0], values: origin });
    const other = compareId ? paramsByShot.get(compareId) : null;
    if (compareId && other) out.push({ id: compareId, label: shortId(compareId), color: GHOST_COLORS[1], values: other });
    return out;
  }, [origin, shotId, values, compareId, paramsByShot, specs]);

  const select = useCallback((s: Partial<Selection> & { lane: string }) => setSel({ param: null, key: null, ...s }), []);
  const setUi = useCallback((patch: Partial<Doc["ui"]>) => setUiState((u) => ({ ...u, ...patch })), []);

  return {
    producer,
    recipe,
    specs,
    valueTypes,
    layout,
    catalog,
    values,
    defaults,
    changed,
    seconds,
    set,
    setKeys,
    reset,
    resetAll,
    shots,
    groups,
    shotsLoading: shotsQuery.isPending,
    shotId,
    selectShot,
    origin,
    paramsByShot,
    diffByShot,
    compareId,
    setCompareId,
    ghosts,
    check,
    verdict: judged,
    recheck: again,
    problems,
    stale,
    sel,
    select,
    ui,
    setUi,
  };
}

