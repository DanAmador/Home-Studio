import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ImageOff, Play, Plus, Search, Shapes, Sparkles } from "lucide-react";
import type { CompositionDetail } from "@homestudio/contract/api";
import type { CatalogItem, CatalogKind } from "@homestudio/contract/catalog";
import { Input } from "@/components/ui/input";
import { api, explain, retryReach } from "@/lib/api";
import { HYPERFRAMES_BLOCK_DRAG, appliedAs, type AppliedSaid, codeParts, heldBy, lengthSaid, mountCutShort, previewOf, previewPlays, type PutSaid, putSaid, shapeAgainst, stillSaid, stillUrl, titlesOf, topTags, wantsStill } from "@/lib/hyperframes";
import { cn } from "@/lib/utils";
import type { Run } from "./composition-helpers";
import { onOpenLibrary, takeAskedItem } from "./library-events";

/**
 * HyperFrames' registry in the Media rail (HomeStudio#127), where the owner already goes to find something
 * to put on the cut: searched by words and by the tags the items carry, narrowed to its blocks or its
 * components, each playing its preview where the registry has one.
 *
 * A **block** goes on the cut: dragged onto the Scenes row it becomes a scene at the second it lands (so a
 * drop before the first scene is an intro, past the last an outro and between two a transition, and nothing
 * here needs a word for them), and + puts it at the playhead. A **component** is applied to a scene, which
 * is why its own way in is the toolbar that adds a cue; here it applies to the scene picked, and says so.
 * The registry's two words are the only words: *module* is the producer module and *catalog* is a producer's
 * catalog (CONTEXT.md), so neither is said of these.
 *
 * What the registry turned out to be, measured: only 215 of its 448 items carry a preview at all, of those
 * 37 have no poster and 68 no video, so a tile with nothing to show says so; a block whose shape is not the
 * composition's plays at its own size, pinned top left, until HomeStudio#131 fits it, and the tile says that
 * too; and 28 components are whole pages the engine refuses, whose refusal is shown under the item in the
 * engine's own words rather than swallowed.
 *
 * A component that went in is said under its item the same way (HomeStudio#139), as one of three things the owner
 * has to tell apart and `appliedAs` reads out of the engine's answer: running, in the scene and still needing
 * wiring by hand (its note shown whole, as the component wrote it), or in the scene with no element of its own to
 * aim at (which leads, with its note under it if it has one still to be done). Applied and inert is never the same green as applied and running.
 */

/** How many of the registry's tags the rail offers: enough to lead somewhere, few enough to read at a glance. */
const TAGS = 8;

export function HyperframesTab({ detail, run, at, picked }: {
  detail: CompositionDetail;
  run: Run;
  /** The second of the composition the playhead is on: where + puts a block. */
  at: () => number;
  /** The scene a component applies to: the picked one, and whether it is an authored scene (the only kind one can go into). */
  picked: { slot: string; authored: boolean } | null;
}) {
  const [q, setQ] = useState("");
  // Add ▾'s Component… asks for the components, before this list is on the page (`takeAskedItem`) or while it already is.
  const [kind, setKind] = useState<CatalogKind | null>(() => takeAskedItem());
  useEffect(() => onOpenLibrary((_tab, _media, item) => item && setKind(item)), []);
  const [tag, setTag] = useState<string | null>(null);
  const [said, setSaid] = useState<{ name: string; words: string } | null>(null);
  // A component that went in, said under it as the three things that can be true of it (`appliedAs`); a refusal stays in `said`.
  const [applied, setApplied] = useState<{ name: string; said: AppliedSaid } | null>(null);
  // A block that went on, said under it: on the cut as a scene, or over the scene playing there, with the way out (HomeStudio#145).
  const [put_, setPut] = useState<{ name: string; said: PutSaid; short: string | null } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const search = useQuery({
    queryKey: ["hyperframes-catalog", q.trim(), kind, tag],
    queryFn: () => api.hyperframesCatalog({ ...(q.trim() ? { q: q.trim() } : {}), ...(kind ? { type: kind } : {}), ...(tag ? { tag } : {}) }),
    retry: retryReach,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
  // The tags of what is on screen: what narrows this search further, not the whole registry's vocabulary.
  const tags = topTags(search.data?.items ?? [], TAGS);
  // The titles of what is on screen: a block is said by its title, as the Scenes row says one (HomeStudio#124).
  const titles = titlesOf(search.data?.items ?? []);
  const format = { width: detail.width, height: detail.height };
  const editable = !detail.source;

  /** Puts a block on the cut at the playhead, or applies a component to the picked scene; its refusal is said under the item. */
  const put = async (item: CatalogItem, alone?: boolean) => {
    const slot = picked?.slot;
    if (item.type === "component" && !slot) return;
    setSaid(null);
    setApplied(null);
    setPut(null);
    setWorking(item.name);
    try {
      const answer = item.type === "block" ? await api.installHyperframesItem(detail.name, item.name, at(), alone) : await api.applyHyperframesItem(detail.name, slot!, item.name);
      await run(async () => answer.composition);
      if ("wired" in answer) {
        // A bare component that names its classes: read the scene as it is now, to say which of them it already has an element for.
        const held = answer.bare && answer.places?.length ? await api.sceneHtml(detail.name, slot!).then((scene) => heldBy(scene.html, answer.places!), () => undefined) : undefined;
        setApplied({ name: item.name, said: appliedAs(answer, held) });
      } else {
        // What a block's drop came to, in the words of what happened: a scene of its own, or over the scene playing there.
        const words = putSaid(answer, titles);
        if (words) setPut({ name: item.name, said: words, short: answer.mounted ? mountCutShort(answer.mounted, item) : null });
      }
    } catch (error) {
      setSaid({ name: item.name, words: explain(error).detail });
    } finally {
      setWorking(null);
    }
  };

  /**
   * "Put it on its own" taken up after the mount, which is the way out offered on the same drop and not a question asked
   * first (HomeStudio#136): the mount is one change, so Undo takes it back whole, and the block goes on again with
   * `alone`. Two requests and one click; the install is not undone twice, since the second drop finds the block there.
   */
  const onItsOwn = async (item: CatalogItem) => {
    setWorking(item.name);
    try {
      await run(async () => (await api.undo(detail.name)).composition);
    } finally {
      setWorking(null);
    }
    await put(item, true);
  };

  return (
    <div className="space-y-2 p-2">
      <label className="relative block">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a block or a component" className="h-8 pl-7 text-xs md:text-xs" aria-label="Find a block or a component in HyperFrames' registry" />
      </label>
      <div role="radiogroup" aria-label="Blocks or components" className="flex rounded-md bg-well p-0.5">
        {([null, "block", "component"] as const).map((k) => (
          <button
            key={k ?? "both"}
            type="button"
            role="radio"
            aria-checked={kind === k}
            onClick={() => setKind(k)}
            className={cn("flex-1 rounded px-1 py-0.5 text-[10.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", kind === k ? "bg-accent text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
          >
            {k === null ? "Both" : k === "block" ? "Blocks" : "Components"}
          </button>
        ))}
      </div>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {tag && (
            <button type="button" onClick={() => setTag(null)} className="rounded-full border border-primary/60 bg-primary/15 px-1.5 py-0.5 text-[10px] text-foreground" aria-label={`Stop narrowing by ${tag}`}>
              {tag} ✕
            </button>
          )}
          {!tag &&
            tags.map((t) => (
              <button key={t.tag} type="button" onClick={() => setTag(t.tag)} className="rounded-full border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground" title={`${t.count} of them carry ${t.tag}`}>
                {t.tag}
              </button>
            ))}
        </div>
      )}
      {!search.data ? (
        <p className="p-1.5 text-xs text-muted-foreground">{search.isError ? explain(search.error).detail : "Reading HyperFrames' registry…"}</p>
      ) : (
        <>
          <p className="px-1.5 text-[10px] leading-snug text-muted-foreground">
            {search.data.items.length === 0 ? "No match" : `${search.data.items.length} of ${search.data.total}`}
          </p>
          <ul className="space-y-1">
            {search.data.items.map((item) => (
              <Item
                key={item.name}
                item={item}
                shape={shapeAgainst(item, format)}
                editable={editable}
                working={working === item.name}
                said={said?.name === item.name ? said.words : null}
                applied={applied?.name === item.name ? applied.said : null}
                put={put_?.name === item.name ? put_ : null}
                picked={picked}
                onPut={() => void put(item)}
                onItsOwn={() => void onItsOwn(item)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Item({ item, shape, editable, working, said, applied, put, picked, onPut, onItsOwn }: {
  item: CatalogItem;
  shape: ReturnType<typeof shapeAgainst>;
  editable: boolean;
  working: boolean;
  said: string | null;
  applied: AppliedSaid | null;
  /** What this block's drop came to, and whether "put it on its own" is worth offering (HomeStudio#145). */
  put: { said: PutSaid; short: string | null } | null;
  picked: { slot: string; authored: boolean } | null;
  onPut: () => void;
  onItsOwn: () => void;
}) {
  const block = item.type === "block";
  // A component can only go into an authored scene: the engine refuses one of HomeStudio's own (a shot's).
  const into = block ? null : picked?.authored ? picked.slot : null;
  const can = editable && !working && (block || !!into);
  const why = !editable
    ? "Not editable"
    : block
      ? "Add at playhead"
      : into
        ? `Apply to ${into}`
        : picked
          ? `${picked.slot} takes no component`
          : "Pick a scene";
  return (
    <li>
      <div
        draggable={block && editable}
        onDragStart={(e) => {
          e.dataTransfer.setData(HYPERFRAMES_BLOCK_DRAG, item.name);
          e.dataTransfer.effectAllowed = "copy";
        }}
        className={cn("group/item flex gap-2 rounded-lg border border-transparent p-1.5 transition-colors hover:bg-accent", block && editable && "cursor-grab")}
      >
        <Preview item={item} />
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {block ? <Shapes className="size-3 shrink-0 text-[var(--chart-1)]" /> : <Sparkles className="size-3 shrink-0 text-[var(--chart-5)]" />}
            <span className="truncate text-[12px] leading-tight" title={item.name}>
              {item.title || item.name}
            </span>
          </span>
          <span className="tc mt-0.5 block truncate text-[9.5px] leading-tight text-muted-foreground" title={shape?.why}>
            {[item.type, lengthSaid(item), shape?.words].filter(Boolean).join(" · ")}
          </span>
          <span className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground/80" title={item.description}>
            {item.description}
          </span>
        </div>
        <button
          type="button"
          disabled={!can}
          onClick={onPut}
          title={why}
          aria-label={block ? `Put block ${item.name} on the cut` : `Apply ${item.name} to ${into ?? "the picked scene"}`}
          className="mt-0.5 grid size-6 shrink-0 place-items-center self-start rounded-md border border-primary/40 text-primary transition-colors hover:bg-primary hover:text-primary-foreground disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-primary"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
      {said && (
        <p role="status" className="px-1.5 pb-1 text-[10.5px] leading-snug text-destructive">
          {said}
        </p>
      )}
      {applied && <AppliedNote applied={applied} />}
      {put && <PutNote put={put} working={working} onItsOwn={onItsOwn} />}
    </li>
  );
}

/**
 * What a block's drop came to, under its item where a component's is said (HomeStudio#145): green, because it worked,
 * and in the words of what happened — a scene of its own, or over the scene playing there, which is not the same thing
 * and is not said as if it were. A mount keeps **"Put it on its own instead"** beside it: the choice #136 said to offer
 * on the drop rather than ask before it, one click, Undo and the same block again on its own.
 */
function PutNote({ put, working, onItsOwn }: { put: { said: PutSaid; short: string | null }; working: boolean; onItsOwn: () => void }) {
  return (
    <div role="status" className="space-y-1 px-1.5 pb-1 text-[10.5px] leading-snug text-emerald-500">
      <p>{put.said.words}</p>
      {put.short && <p className="text-amber-300">{put.short}</p>}
      {put.said.instead && (
        <button
          type="button"
          onClick={onItsOwn}
          disabled={working}
          className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-white/30 hover:text-foreground disabled:opacity-40"
        >
          Put it on its own instead
        </button>
      )}
    </div>
  );
}

/** A sentence whose selectors are between backticks, with them set as code. */
function inCode(text: string) {
  return codeParts(text).map((part, i) => (part.code ? <code key={i} className="select-text rounded bg-well px-1 font-mono text-[10px] text-foreground">{part.text}</code> : part.text));
}

/**
 * A component that went in, said as the refusal is, under its item and in the engine's own words (HomeStudio#139): green
 * when it is running, amber when it is in the scene and does nothing yet, and then what it needs, the note itself whole
 * and not a warning that one exists.
 */
function AppliedNote({ applied }: { applied: AppliedSaid }) {
  const running = applied.state === "running";
  return (
    <div role="status" data-applied={applied.state} className={cn("space-y-1 px-1.5 pb-1 text-[10.5px] leading-snug", running ? "text-emerald-500" : "text-amber-300")}>
      <p>{inCode(applied.words)}</p>
      {applied.needs && <p>{inCode(applied.needs)}</p>}
      {applied.notes.map((note, i) => (
        <pre key={i} className="max-h-40 select-text overflow-auto whitespace-pre-wrap break-words rounded bg-well p-1.5 font-mono text-[10px] leading-snug text-foreground/90">
          {note}
        </pre>
      ))}
    </div>
  );
}

/**
 * The item's preview: its poster, its video played on a click, or, for the 233 items with neither, the plain word that the
 * registry has none. A block the registry has no poster of is given a picture by HomeStudio (HomeStudio#135) when its tile
 * is on screen, in the tile's place and said to be HomeStudio's, so it is not read as the registry's own preview.
 */
function Preview({ item }: { item: CatalogItem }) {
  return wantsStill(item) ? <Pictured item={item} /> : <Tile item={item} poster={previewOf(item).poster} said={null} />;
}

/** A tile for a block with no poster: asks the engine for one while it is on screen, and shows it when it is there. */
function Pictured({ item }: { item: CatalogItem }) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (!node || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver((seen) => setOnScreen(seen.some((s) => s.isIntersecting)), { rootMargin: "80px" });
    watch.observe(node);
    return () => watch.disconnect();
  }, [node]);
  // The engine takes them one at a time and drops what nobody asked about lately, so a tile asks again while it waits and stops when it scrolls away.
  const still = useQuery({
    queryKey: ["hyperframes-still", item.name],
    queryFn: () => api.hyperframesStill(item.name),
    enabled: onScreen,
    retry: false,
    staleTime: 5_000,
    refetchInterval: (q) => (q.state.data?.state === "making" ? 3_000 : false),
  });
  const state = still.data?.state;
  return (
    <span ref={setNode} className="shrink-0">
      <Tile item={item} poster={state === "ready" ? stillUrl(item.name) : null} said={stillSaid(state)} />
    </span>
  );
}

function Tile({ item, poster, said }: { item: CatalogItem; poster: string | null; said: string | null }) {
  const { video } = previewOf(item);
  const plays = previewPlays(item);
  const el = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const w = 52;
  const h = item.dimensions ? Math.min(60, Math.max(24, Math.round((w * item.dimensions.height) / item.dimensions.width))) : 30;
  if (!video && !poster) {
    return (
      <span className="grid shrink-0 place-items-center rounded bg-well text-muted-foreground/60" style={{ width: w, height: h }} title={said ?? "HyperFrames' registry has no preview of this one"}>
        <ImageOff className="size-3.5" />
      </span>
    );
  }
  if (!plays) {
    return <img src={poster!} alt="" loading="lazy" className="shrink-0 rounded bg-well object-cover" style={{ width: w, height: h }} title={said ?? "A picture of it: the registry has no preview that plays"} />;
  }
  return (
    <button
      type="button"
      className="group/play relative shrink-0 overflow-hidden rounded bg-well outline-none focus-visible:ring-2 focus-visible:ring-ring"
      style={{ width: w, height: h }}
      aria-label={on ? `Stop ${item.name}'s preview` : `Play ${item.name}'s preview`}
      onClick={() => {
        const v = el.current;
        if (!v) return;
        if (v.paused) void v.play().then(() => setOn(true)).catch(() => setOn(false));
        else {
          v.pause();
          setOn(false);
        }
      }}
    >
      <video ref={el} src={video!} {...(poster ? { poster } : {})} muted loop playsInline preload="none" className="size-full object-cover" onEnded={() => setOn(false)} />
      {!on && (
        <span className="absolute inset-0 grid place-items-center bg-black/35 text-white transition-colors group-hover/play:bg-black/15">
          <Play className="size-3" />
        </span>
      )}
    </button>
  );
}
