import { createContext, memo, useContext, useEffect, useMemo, useState, type FC, type ReactNode } from "react";
import { LibraryFold, onOpenLibrary, takeAskedMedia, takeAskedTab } from "./library-events";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Film, FlaskConical, FolderOpen, Image as ImageIcon, type LucideIcon, Plus, Search } from "lucide-react";
import type { RecipeSpec } from "@homestudio/contract";
import type { ProducerSummary, ShotSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, mediaUrl, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { DEVLOGS, devlogsHref, devlogsOf } from "@/lib/library";
import { compositionsOf } from "@/lib/producers";
import { compositionsHref, hrefTo, recipesHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { noRecipes } from "@/lib/workers";
import { hintsFor } from "../recipe-editor/hints";
import { matchesRecipe, recipeMedia } from "../recipe-editor/model";
import { useOptionalPanelState, type PanelState } from "./panels/state";
import { useStable } from "./tracks";
import { Button as Part } from "@/components/parts";
import { PanelHeadSlot } from "./panel-menu";
import "./panels";

/**
 * The studio's left rail: the Script of the open composition (T3.2), then Media, everything it can be
 * made from (recipes, each with the shots it filmed grouped by the experiment they came from; the
 * recordings in the library; other compositions), then Text, Audio, Languages, and any panel registered
 * via `registerPanel`. Opening one keeps the same page; + puts it into the open composition.
 */

export type LibraryTab = string;
/** What Media shows: everything, or one list (a registered media section's id). */
export type MediaFilter = string;

/** What a panel's `visible` reads: the studio's panel state, or null where no composition is open (the take studio). */
export type PanelVisibility = (state: PanelState | null) => boolean;

/** One side-panel definition plugged into the studio's left rail via `registerPanel`. It renders itself from the studio's shared state (`useStudio()`, `usePanelState()`). */
export interface PanelDef {
  id: string;
  label: string;
  icon: LucideIcon;
  Panel: FC;
  visible?: PanelVisibility;
  order: number;
  /** A page can't hide it with a `null` node (Media: every studio has it). */
  pinned?: boolean;
}

/** What the library knows that its Media lists read, with `useLibraryView()`. */
export interface LibraryView {
  producer: ProducerSummary;
  open: Open;
  /** A devlog has no producer: no recipes of its own. */
  devlog: boolean;
  /** A composition is open (the panel state is provided): its recordings and registry belong in Media. */
  inStudio: boolean;
  /** Puts a shot into the open composition; absent when there's none to put it in. */
  onAddTake?: (shot: ShotSummary) => void;
  /** Puts a recipe of `producer` (the open one, or the scenes producer) into the open composition as a new scene, filmed from its defaults. */
  onAddRecipe?: (recipe: RecipeSpec, producer: string) => void;
  /** Puts another composition into the open one as a scene, by reference (HomeStudio#115). */
  onAddComposition?: (composition: string) => void;
  filter: MediaFilter;
  /** Shows one of Media's lists in place of the one on show. */
  show: (filter: MediaFilter) => void;
  /** A comedian's show is open (`Studio.simpleShow`): Media lists its videos only. */
  simpleShow?: boolean;
}

/** One list inside Media, plugged in via `registerMediaSection`; its label is its filter and, while Media shows all, its heading. */
export interface MediaSectionDef {
  id: string;
  label: string;
  /** What it's called on a comedian's show. */
  showLabel?: string;
  Section: FC;
  visible?: (view: LibraryView) => boolean;
  order: number;
}

const LibraryViewContext = createContext<LibraryView | null>(null);

export function useLibraryView(): LibraryView {
  const view = useContext(LibraryViewContext);
  if (!view) throw new Error("useLibraryView is read inside the library only");
  return view;
}

var panelRegistry: PanelDef[] | undefined;
var mediaRegistry: MediaSectionDef[] | undefined;

function getPanelRegistry(): PanelDef[] {
  if (!panelRegistry) panelRegistry = [];
  return panelRegistry;
}

function getMediaRegistry(): MediaSectionDef[] {
  if (!mediaRegistry) mediaRegistry = [];
  return mediaRegistry;
}

/** Registers a side-panel definition in `order` order. Re-registering an `id` replaces it. */
export function registerPanel(def: PanelDef): void {
  const list = getPanelRegistry();
  const idx = list.findIndex((p) => p.id === def.id);
  if (idx >= 0) list[idx] = def;
  else list.push(def);
  list.sort((a, b) => a.order - b.order);
}

/** Unregisters a side-panel definition by `id`. */
export function unregisterPanel(id: string): void {
  const list = getPanelRegistry();
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) list.splice(idx, 1);
}

/** Registered side-panel definitions, sorted by `order`. */
export function registeredPanels(): readonly PanelDef[] {
  return getPanelRegistry();
}

/** Registers one of Media's lists in `order` order. Re-registering an `id` replaces it. */
export function registerMediaSection(def: MediaSectionDef): void {
  const list = getMediaRegistry();
  const idx = list.findIndex((p) => p.id === def.id);
  if (idx >= 0) list[idx] = def;
  else list.push(def);
  list.sort((a, b) => a.order - b.order);
}

/** Unregisters one of Media's lists by `id`. */
export function unregisterMediaSection(id: string): void {
  const list = getMediaRegistry();
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) list.splice(idx, 1);
}

/** Registered Media lists sorted by `order`. */
export function registeredMediaSections(): readonly MediaSectionDef[] {
  return getMediaRegistry();
}

/**
 * Tab ids shown in the rail, sorted by `order`: each panel whose node is not `null` (a page may hand in
 * `nodes`, a panel set to `null` hiding its tab) and, where no node is handed in, whose `visible` says so for `state`.
 */
export function tabOrder(defs: readonly PanelDef[], nodes?: Record<string, ReactNode | null>, state: PanelState | null = null): LibraryTab[] {
  const entries: { id: string; order: number }[] = [];
  for (const def of defs) {
    const node = nodes?.[def.id];
    if (node === null && !def.pinned) continue;
    if (node === undefined && def.visible && !def.visible(state)) continue;
    entries.push({ id: def.id, order: def.order });
  }
  return entries.sort((a, b) => a.order - b.order).map((e) => e.id);
}

/** The Media list a studio opens on: the files. */
const FILES = "recordings";

/** The store's scenes producer, whose recipes film scenes (CONTEXT.md, "Recipe"): listed under Scenes on every producer's page. */
export const SCENES = "scenes";

export interface Open {
  composition?: string;
  recipe?: string;
  take?: string | null;
}

/** The rail's tabs, down its left edge: drawn again only when the tab changes, not each time the page draws the Library again. The one whose panel shows, pressed again, folds it away. */
const TabStrip = memo(function TabStrip({ ids, tab, onTab }: { ids: string; /** The panel that shows; none while it is folded. */ tab: LibraryTab | null; onTab: (t: LibraryTab) => void }) {
  const defs = registeredPanels();
  return (
    <div role="tablist" aria-label="Library" aria-orientation="vertical" className="flex w-[76px] shrink-0 flex-col gap-0.5 overflow-y-auto p-1.5 [scrollbar-width:none]">
      {ids
        .split(" ")
        .filter(Boolean)
        .map((id) => {
          const look = defs.find((d) => d.id === id);
          if (!look) return null;
          const { label, icon: Icon } = look;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              title={tab === id ? `Fold ${label} away` : label}
              onClick={() => onTab(id)}
              className={cn("flex min-h-12 flex-col items-center justify-center gap-1 rounded-md px-1 py-1.5 type-small outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", tab === id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              <Icon className="size-4" />
              {label}
            </button>
          );
        })}
    </div>
  );
});

export function Library({
  producer,
  open,
  nodes,
  onAddTake,
  onAddRecipe,
  onAddComposition,
  initialTab,
}: {
  producer: ProducerSummary;
  open: Open;
  /** Page-built content for a panel by id, for a page with no studio state to give panels (the take studio); a panel set to `null` hides its tab, and an omitted id renders `<def.Panel />`. */
  nodes?: Record<string, ReactNode | null>;
  /** Puts a shot into the open composition; absent when there's none to put it in. */
  onAddTake?: (shot: ShotSummary) => void;
  /** Puts a recipe of `producer` (the open one, or the scenes producer) into the open composition as a new scene, filmed from its defaults. */
  onAddRecipe?: (recipe: RecipeSpec, producer: string) => void;
  /** Puts another composition into the open one as a scene, by reference (HomeStudio#115). */
  onAddComposition?: (composition: string) => void;
  initialTab?: LibraryTab;
}) {
  // A devlog has no producer: no recipes of its own to add, so it opens on Media.
  const devlog = producer.id === DEVLOGS;
  const state = useOptionalPanelState();
  const inStudio = !!state;
  const defs = registeredPanels();
  const tabIds = tabOrder(defs, nodes, state);
  const [tab, setTab] = useState<LibraryTab>(() => takeAskedTab() ?? initialTab ?? (devlog && inStudio ? "media" : tabIds.includes("script") ? "script" : "media"));
  const [asked, setFilter] = useState<MediaFilter>(() => takeAskedMedia() ?? (inStudio ? FILES : "all"));
  // A comedian's show has its files only, whatever kind was asked for.
  const simpleShow = !!state?.simpleShow;
  const filter = simpleShow && inStudio ? FILES : asked;
  const view: LibraryView = { producer, open, devlog, inStudio, onAddTake, onAddRecipe, onAddComposition, filter, show: setFilter, simpleShow };
  const sections = registeredMediaSections().filter((s) => !s.visible || s.visible(view));
  // Media's other lists are reached from the files' ⋯, and lead back to them.
  const other = tab === "media" && inStudio && filter !== FILES ? sections.find((s) => s.id === filter) : undefined;
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  // Add ▾'s Footage…, Sound… and Component… open the library on their tab, and on one kind of Media (`openLibrary`).
  useEffect(() => {
    return onOpenLibrary((want, media) => {
      if (!tabIds.includes(want)) return;
      takeAskedTab();
      takeAskedMedia();
      setTab(want);
      // takeAskedItem is the registry list's own, read as it mounts; it is left for it.
      if (media && (media === "all" || sections.some((s) => s.id === media))) setFilter(media);
    });
  });
  const activeDef = defs.find((d) => d.id === tab);
  const fold = useContext(LibraryFold);
  const press = useStable((want: LibraryTab) => {
    if (fold.open && want === tab) return fold.setOpen(false);
    setTab(want);
    if (!fold.open) fold.setOpen(true);
  });
  return (
    <LibraryViewContext.Provider value={view}>
      <div className="flex h-full min-h-0">
        <TabStrip ids={tabIds.join(" ")} tab={fold.open ? tab : null} onTab={press} />
        {fold.open && (
          <div role="tabpanel" aria-label={activeDef?.label} className="flex min-w-0 flex-1 flex-col border-l">
            <div className="flex min-h-11 shrink-0 items-center gap-1 px-3 pt-2">
              {other && (
                <Part look="bare" className="-ml-2 size-8 p-0" onClick={() => setFilter(FILES)} aria-label="Back to the files" title="Back to the files">
                  <ChevronLeft className="size-4" />
                </Part>
              )}
              <h2 className="min-w-0 flex-1 truncate type-lead font-semibold">{other?.label ?? activeDef?.label}</h2>
              <div ref={setHeadSlot} />
            </div>
            <div className={cn("min-h-0 flex-1", tab === "script" ? "overflow-hidden" : "overflow-y-auto [scrollbar-width:thin]")}>
              <PanelHeadSlot.Provider value={headSlot}>
                {activeDef && tabIds.includes(activeDef.id) && (nodes?.[activeDef.id] != null ? nodes[activeDef.id] : <activeDef.Panel />)}
              </PanelHeadSlot.Provider>
            </div>
          </div>
        )}
      </div>
    </LibraryViewContext.Provider>
  );
}

/** Media's body: each registered list that applies, under its own heading while Media shows all of them. */
export function MediaBody() {
  const view = useLibraryView();
  const { filter } = view;
  const all = filter === "all";
  return (
    <>
      {registeredMediaSections()
        .filter((s) => (!s.visible || s.visible(view)) && (all || filter === s.id))
        .map((s) => (
          <MediaSection key={s.id} title={all ? ((view.simpleShow && s.showLabel) || s.label) : null}>
            <s.Section />
          </MediaSection>
        ))}
    </>
  );
}

/** One kind in Media: under its own heading while Media shows all of them. */
function MediaSection({ title, children }: { title: string | null; children: ReactNode }) {
  if (!title) return <>{children}</>;
  return (
    <section aria-label={title} className="border-b border-white/5 last:border-b-0 [&>div]:min-h-0">
      <h3 className="legend px-3 pb-0 pt-2.5">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Scene recipes: designed cards a recipe writes as HyperFrames HTML (a title, a chapter card), the open
 * producer's own and the store's scenes producer's, each added as a scene whose variables are set per use.
 */
export function SceneRecipes({ producer, open, onAddTake, onAddRecipe }: { producer: ProducerSummary; open: Open; onAddTake?: (shot: ShotSummary) => void; onAddRecipe?: (recipe: RecipeSpec, producer: string) => void }) {
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach, staleTime: 60_000 });
  const scenes = producer.id === SCENES ? null : (producers.data?.find((p) => p.id === SCENES) ?? null);
  return (
    <>
      {producer.id !== DEVLOGS && <Templates producer={producer} media="scene" quiet={!!scenes} open={open} onAddTake={onAddTake} onAddRecipe={onAddRecipe && ((r) => onAddRecipe(r, producer.id))} />}
      {scenes && <Templates producer={scenes} media="scene" open={open} onAddTake={onAddTake} onAddRecipe={onAddRecipe && ((r) => onAddRecipe(r, SCENES))} />}
      {producers.data && !scenes && producer.id !== SCENES && <p className="p-3 text-xs text-muted-foreground">No scenes producer: homestudio.config.json lists it as {"{ \"id\": \"scenes\", \"adapter\": \"command\", \"command\": [\"node\", \"producer.mjs\"] }"}.</p>}
    </>
  );
}

/** What a composition dragged from the library carries: its name (HomeStudio#115). */
export const COMPOSITION_DRAG = "application/x-homestudio-composition";

export function Projects({ producer, current, onAdd }: { producer: ProducerSummary; current: string | null; onAdd?: (composition: string) => void }) {
  const list = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  if (!list.data) return <p className="p-3 text-xs text-muted-foreground">{list.isError ? "The compositions didn't load." : "Reading the compositions…"}</p>;
  // The open producer's, and the open one even when its footage is another producer's.
  const mine = list.data.filter((c) => c.name === current || (producer.id === DEVLOGS ? devlogsOf([c]).length > 0 : compositionsOf([c], producer.id).length > 0));
  return (
    <ul className="space-y-1 p-2">
      {mine.length === 0 && <li className="p-1.5 text-xs text-muted-foreground">No {producer.id === DEVLOGS ? "composition of your recordings" : `composition of ${producer.name}’s`} yet.</li>}
      {mine.map((c) => (
        <li key={c.name} className="group/comp relative">
          <a
            href={producer.id === DEVLOGS ? devlogsHref(c.name) : compositionsHref(producer.id, c.name)}
            draggable={!!onAdd && c.name !== current}
            onDragStart={(e) => {
              e.dataTransfer.setData(COMPOSITION_DRAG, c.name);
              e.dataTransfer.effectAllowed = "copy";
            }}
            aria-current={c.name === current ? "page" : undefined}
            className={cn("flex items-center gap-2.5 rounded-lg border p-1.5 transition-colors", c.name === current ? "border-primary/60 bg-primary/10" : "border-transparent hover:bg-accent")}
          >
            <span className="grid shrink-0 place-items-center rounded bg-well text-muted-foreground" style={{ width: 44, height: Math.round(44 * Math.min(1.5, c.height / c.width)) }}>
              <Clapperboard className="size-3.5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[13px]">{c.name}</span>
              <span className="tc block text-[12px] text-muted-foreground">
                {c.shots} scenes · {Math.round(c.seconds)}s · {c.width}×{c.height}
              </span>
            </span>
          </a>
          {onAdd && c.name !== current && (
            <button
              type="button"
              onClick={() => onAdd(c.name)}
              className="absolute right-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded bg-primary text-primary-foreground opacity-0 shadow transition-opacity focus-visible:opacity-100 group-hover/comp:opacity-100"
              aria-label={`Add ${c.name} to this composition`}
              title="Add to this composition"
            >
              <Plus className="size-3.5" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

interface Group {
  /** The experiment, or the take (`take:<name>`) a take's shots filmed alone came from; null for shots on their own. */
  id: string | null;
  label: string;
  /** Whether its shots are one take's: one run of the recipe, one shot per clip. */
  take: boolean;
  shots: ShotSummary[];
}

export function Templates({
  producer,
  media,
  quiet,
  open,
  onAddTake,
  onAddRecipe,
}: {
  producer: ProducerSummary;
  /** Only its scene recipes, or only the others. */
  media?: "scene" | "footage";
  /** Nothing at all when it has none of them (no search, no word): another list says what there is. */
  quiet?: boolean;
  open: Open;
  onAddTake?: (shot: ShotSummary) => void;
  onAddRecipe?: (recipe: RecipeSpec) => void;
}) {
  const recipes = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), retry: retryReach, staleTime: 60_000 });
  const shots = useQuery({ queryKey: ["shots", producer.id], queryFn: () => api.shots(producer.id), retry: retryReach, staleTime: 5_000 });
  const [q, setQ] = useState("");
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});

  const byRecipe = useMemo(() => {
    const map = new Map<string, Group[]>();
    if (!recipes.data || !shots.data) return map;
    const experiments = shots.data.experiments.map((e) => ({ id: e.id, recipe: e.recipe }));
    for (const r of recipes.data.recipes) {
      const aliases = hintsFor(producer.id, r).recipeAliases;
      const media = recipeMedia(shots.data.shots, r.name, aliases);
      const filmed = shots.data.shots.filter((s) => matchesRecipe(s, r.name, experiments, aliases, media)).sort((a, b) => (b.filmedAt ?? "").localeCompare(a.filmedAt ?? ""));
      const groups = new Map<string | null, ShotSummary[]>();
      // A take's shots filmed outside an experiment go together under their take, not on their own.
      const keyOf = (t: ShotSummary) => t.group ?? (t.take !== null ? `take:${t.take}` : null);
      for (const t of filmed) groups.set(keyOf(t), [...(groups.get(keyOf(t)) ?? []), t]);
      map.set(
        r.name,
        [...groups]
          .map(([id, list]) => ({ id, label: id === null ? "On their own" : id.startsWith("take:") ? id.slice(5) : id, take: id?.startsWith("take:") ?? false, shots: list }))
          .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.label.localeCompare(b.label))),
      );
    }
    return map;
  }, [recipes.data, shots.data, producer.id]);

  if (!recipes.data)
    return quiet ? null : recipes.isError ? (
      <div className="space-y-2 p-3 text-xs text-muted-foreground">
        <p>{noRecipes(recipes.error, producer)}</p>
        <Button size="xs" variant="outline" disabled={recipes.isFetching} onClick={() => void recipes.refetch()}>
          {recipes.isFetching ? "Asking…" : "Try again"}
        </Button>
      </div>
    ) : (
      <p className="p-3 text-xs text-muted-foreground">Asking for the recipes…</p>
    );
  const needle = q.trim().toLowerCase();
  const kind = recipes.data.recipes.filter((r) => !media || (media === "scene") === (r.media === "scene"));
  const list = kind.filter((r) => !needle || r.name.includes(needle) || r.about.toLowerCase().includes(needle));
  if (quiet && kind.length === 0) return null;
  return (
    <div className="space-y-1 p-2">
      <label className="relative block">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a recipe" className="h-8 pl-7 text-xs md:text-xs" />
      </label>
      {list.map((r) => {
        const groups = byRecipe.get(r.name) ?? [];
        const count = groups.reduce((n, g) => n + g.shots.length, 0);
        const isOpen = r.name === open.recipe;
        const unfold = unfolded[r.name] ?? isOpen;
        return (
          <div key={r.name} className={cn("rounded-lg border", isOpen ? "border-primary/50 bg-primary/[0.06]" : "border-transparent")}>
            <div className="flex items-start gap-1 p-1.5">
              <button type="button" onClick={() => setUnfolded((u) => ({ ...u, [r.name]: !unfold }))} className="mt-0.5 grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground" aria-expanded={unfold} aria-label={`${unfold ? "Fold" : "Unfold"} ${r.name}'s shots`}>
                {unfold ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
              {onAddRecipe && (
                <button
                  type="button"
                  onClick={() => onAddRecipe(r)}
                  className="order-last mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-primary/40 text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                  aria-label={`Add ${r.name} as a scene`}
                  title="Add as a new scene"
                >
                  <Plus className="size-3.5" />
                </button>
              )}
              <a href={recipesHref(producer.id, r.name)} className="min-w-0 flex-1" title={r.about}>
                <span className="flex items-baseline gap-2">
                  <span className="font-display text-sm leading-none">{r.name}</span>
                  <span className="tc ml-auto text-[12px] text-muted-foreground">{count}</span>
                </span>
                <span className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted-foreground">{r.about}</span>
              </a>
            </div>
            {unfold && <Shots producer={producer} recipe={r} groups={groups} open={open} onAddTake={onAddTake} />}
          </div>
        );
      })}
    </div>
  );
}

function Shots({ producer, recipe, groups, open, onAddTake }: { producer: ProducerSummary; recipe: RecipeSpec; groups: Group[]; open: Open; onAddTake?: (shot: ShotSummary) => void }) {
  if (groups.length === 0) return <p className="px-3 pb-2 text-[12px] text-muted-foreground">Never filmed. Open it to film its first shot.</p>;
  return (
    <div className="space-y-2 px-1.5 pb-2">
      {groups.map((g) => (
        <div key={g.id ?? ""}>
          <p className="legend flex items-center gap-1 px-1 pb-1 normal-case tracking-normal">
            {g.take ? <Film className="size-3" /> : g.id ? <FlaskConical className="size-3" /> : <ImageIcon className="size-3" />}
            <span className="tc truncate text-[12px]" title={g.take ? `Take ${g.label}` : undefined}>
              {g.label}
            </span>
            <span className="tc ml-auto text-[12px]">{g.shots.length}</span>
          </p>
          <div className="grid grid-cols-2 gap-1">
            {g.shots.map((t) => (
              <ShotTile key={t.id} producer={producer} shot={t} on={t.id === open.take} onAdd={onAddTake && (t.media === "clip" || t.media === "scene") ? () => onAddTake(t) : undefined} recipe={recipe.name} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ShotTile({ producer, shot, on, onAdd, recipe }: { producer: ProducerSummary; shot: ShotSummary; on: boolean; onAdd?: () => void; recipe: string }) {
  return (
    <div className={cn("group/shot relative overflow-hidden rounded-md border bg-well", on ? "border-primary shadow-[0_0_0_1px_var(--primary)]" : "border-white/5 hover:border-white/20")}>
      <a href={hrefTo(producer.id, shot.id)} className="block" title={`${shot.id}${shot.filmedAt ? ` · ${relativeTime(shot.filmedAt)}` : ""}`} aria-label={`Open ${shot.name}`}>
        <img src={mediaUrl(shot.media === "still" ? "still" : "thumb", producer.id, shot.id, shot.filmedAt)} alt="" loading="lazy" className="aspect-video w-full object-cover opacity-90 transition-opacity group-hover/shot:opacity-100" />
        <span className="tc block truncate px-1 py-0.5 text-[12px] text-muted-foreground">{[shot.case, shot.clip].filter(Boolean).join(" · ") || shot.name}</span>
      </a>
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          className="absolute right-1 top-1 grid size-5 place-items-center rounded bg-primary text-primary-foreground opacity-0 shadow transition-opacity focus-visible:opacity-100 group-hover/shot:opacity-100"
          aria-label={`Add ${shot.name} to the composition`}
          title="Add to the end"
        >
          <Plus className="size-3.5" />
        </button>
      )}
    </div>
  );
}
