import { type Dispatch, type KeyboardEvent, memo, type MouseEvent, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { ChevronDown, ChevronRight, GripVertical, Link2, MessageSquarePlus, Scissors, Type, ZoomIn } from "lucide-react";
import type { ScriptMoment, TimeRange } from "@homestudio/contract/api";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useMakeCut, type MakeCut } from "./cuts-lane";
import { openLibrary } from "./library-events";
import type { Pick } from "./selection";
import { usePlayheadSelect, useStudio } from "./studio-context";
import { LazyBlock } from "./lazy-block";
import { ScriptFilterBar } from "./script-filter-bar";
import { PanelMenu } from "./panel-menu";
import { Button as Part, Notice } from "@/components/parts";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { TranscriptPanel } from "./transcript-panel";
import { type MenuItem, ItemMenu } from "./studio-toolbar";
import { captionsOf, captionsOnLines, clock, groupScript, leafGroups, lineAt, linesBetween, linesOf, type PlacedCaption, playingAt, type ScriptGroup, type ScriptScope, shownAt, spanOf, spansOf, toNext } from "./script-lines";
import { collapseAll, DEFAULT_VIEW, expandAll, filtered, isOpen, readView, resetFilters, type ScriptView, setOpen, shows, type SourceKey, sourceOf, sourcesOf, writeView } from "./script-view";

/**
 * The Script tab (T3.2), the left rail's first: the composition's moments (the sentences of every voice, the
 * beats and sections of the music, the actions and beats its footage recorded, its marks) grouped under their
 * scenes at every depth, the line under the playhead lit and followed while it plays. It follows where the studio
 * is: inside a scene it lists that level alone, times from its start. A click goes to a line, ⇧-click marks the
 * range from the line picked to this one (so ⌫ cuts it and the drawer's @range follows), ⌫ cuts the lines picked
 * (D-6: a moment with no length runs to the next one), a scene's header folds, and drags to reorder, and a
 * right-click offers the rest. Which sources and kinds show, solo, and what is folded are kept per composition.
 */

/** What a scene header dragged carries: its slot. */
const SCENE_DRAG = "application/x-homestudio-script-scene";
/** How long a scroll by hand keeps the list from following the playhead. */
const HANDS_OFF_MS = 4000;
/** A scene header's height: each depth's header sticks under the one above it. */
const HEAD = 28;

const LOOK: Record<ScriptMoment["kind"], { mark: string; color: string; label: string }> = {
  sentence: { mark: "“", color: "var(--foreground)", label: "said" },
  step: { mark: "▸", color: "var(--chart-4)", label: "step" },
  action: { mark: "◆", color: "var(--chart-1)", label: "action" },
  beat: { mark: "◆", color: "var(--chart-2)", label: "beat" },
  mark: { mark: "◆", color: "var(--chart-3)", label: "mark" },
  comment: { mark: "✎", color: "rgb(252 211 77)", label: "comment" },
};

/** The page's local storage, none when the browser refuses it (a private window, blocked site data). */
function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Every slot under a group, itself included. */
const slotsUnder = (g: ScriptGroup): string[] => [g.slot, ...g.groups.flatMap(slotsUnder)];

/** The slots open in a group's subtree, itself included, as one string, so a scene is drawn again only when its own subtree's folds change. */
const openedOf = (g: ScriptGroup, view: ScriptView, playing: readonly string[]): string => {
  const out: string[] = [];
  const walk = (x: ScriptGroup) => {
    if (isOpen(view, x.slot, playing)) out.push(x.slot);
    x.groups.forEach(walk);
  };
  walk(g);
  return out.join("\n");
};

/** The slots of `open` that are in a group's subtree, as one string. */
const openedUnder = (open: ReadonlySet<string>, g: ScriptGroup) => {
  const under = new Set(slotsUnder(g));
  return [...open].filter((s) => under.has(s)).join("\n");
};

/** The lines picked in a holding scene's scene `slot`, "" with none. */
const pickedUnder = (sub: Record<string, string> | null, slot: string) => (sub ? (sub[slot] ?? "") : "");

/** The lines picked under a group: its own ids joined, a holding scene's its scenes' as JSON by slot ("" with none). */
function pickedKeyOf(g: ScriptGroup, set: ReadonlySet<string>): string {
  if (g.groups.length === 0) return g.lines.filter((l) => set.has(l.id)).map((l) => l.id).join("\n");
  const sub: Record<string, string> = {};
  let any = false;
  for (const c of g.groups) {
    const k = pickedKeyOf(c, set);
    if (k) {
      sub[c.slot] = k;
      any = true;
    }
  }
  return any ? JSON.stringify(sub) : "";
}

export function ScriptTab({
  moments,
  failed,
  comments,
  scope,
  pick,
  setMarked,
  cut,
  reorder,
  askAbout,
  addAt,
  pickComment,
  makeCut,
  refilm,
}: {
  /** The Script's moments; undefined while it's read. */
  moments: ScriptMoment[] | undefined;
  failed: boolean;
  /** Comment mode is on: comments show as ✎ lines (D-2). */
  comments: boolean;
  /** The level the studio is inside, as the `in=` path names it: only its scenes are listed, and its start is where the times read from. Null on the whole composition. */
  scope: ScriptScope | null;
  /** What's picked on the page: a cue or a scene can be held to a line. */
  pick: Pick;
  setMarked: (r: TimeRange | null) => void;
  /** Takes a range out, picture and sound, as ⌫ on a marked range does. */
  cut: (r: TimeRange) => void;
  reorder: (slot: string, to: number) => void;
  /** "Ask Claude about this": the line as a chip of the message being written. */
  askAbout: (m: ScriptMoment) => void;
  /** A zoom or a caption added at `at` in the scene `slot`. */
  addAt: ((kind: "zoom" | "caption", at: number, slot: string) => void) | null;
  pickComment: (id: string) => void;
  makeCut?: MakeCut;
  /** Films missing scenes again from their cases. */
  refilm?: () => void;
}) {
  const { name, detail, run, busy, seek, fps, say, simpleShow } = useStudio();
  const contextMakeCut = useMakeCut();
  const editable = !detail.source;
  const effectiveMakeCut = editable ? (makeCut ?? contextMakeCut) : undefined;
  const spans = useMemo(() => spansOf(detail.shotsInOrder, moments ?? []), [detail.shotsInOrder, moments]);
  const sources = useMemo(() => sourcesOf(detail.audio, comments), [detail.audio, comments]);
  const colors = useMemo(() => new Map<SourceKey, string>(sources.map((s) => [s.key, s.color])), [sources]);
  // What's shown and what's folded: kept per composition, read once and written as it changes.
  const [stored, setView] = useState<ScriptView>(() => readView(storage() ?? { getItem: () => null }, name));
  // A comedian's show has no filter bar, so what was filtered here before shows again; what was folded by hand stays.
  const view = useMemo(() => (simpleShow ? { ...resetFilters(stored), follow: true } : stored), [simpleShow, stored]);
  useEffect(() => {
    const store = storage();
    if (store && stored !== DEFAULT_VIEW) writeView(store, name, stored);
  }, [stored, name]);
  // The filter is one function while the sources and kinds hidden are the same, so folding doesn't group the Script again.
  const { hiddenSources, hiddenKinds } = view;
  const show = useMemo(() => shows({ hiddenSources, hiddenKinds }), [hiddenSources, hiddenKinds]);
  const groups = useMemo(() => groupScript(moments ?? [], spans, { comments, scope, show }), [moments, spans, comments, scope, show]);
  const leaves = useMemo(() => leafGroups(groups), [groups]);
  const sceneCaptions = useMemo(() => captionsOf(detail.shotsInOrder), [detail.shotsInOrder]);
  const lineCaptions = useMemo(() => captionsOnLines(linesOf(groups), sceneCaptions), [groups, sceneCaptions]);
  const everySlot = useMemo(() => groups.flatMap(slotsUnder), [groups]);
  const origin = scope?.from ?? 0;
  // The line under the playhead, and the scenes playing: the Script is drawn again only when they change, not on every move of the playhead.
  const lit = usePlayheadSelect((t) => lineAt(groups, t, fps));
  const playingKey = usePlayheadSelect((t) => playingAt(groups, t, fps).join("\n"));
  const playing = useMemo(() => (playingKey ? playingKey.split("\n") : []), [playingKey]);
  const litLeaf = useMemo(() => (lit ? leaves.find((g) => g.lines.some((l) => l.id === lit)) : undefined), [leaves, lit]);
  // The lines picked, and the one a ⇧-click marks the range from; lines no longer in the Script drop out.
  const [picked, setPicked] = useState<string[]>([]);
  const [showLines, setShowLines] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [from, setFrom] = useState<string | null>(null);
  const [pendingCaptionLine, setPendingCaptionLine] = useState<string | null>(null);
  const byId = useMemo(() => new Map((moments ?? []).map((m) => [m.id, m])), [moments]);
  const pickedLines = picked.map((id) => byId.get(id)).filter((m): m is ScriptMoment => !!m);
  const [over, setOver] = useState<string | null>(null);
  const acts = useRef<LineActs | null>(null);

  // Following the playhead: the lit line is scrolled into view, unless the list was scrolled by hand just now.
  const scroller = useRef<HTMLDivElement>(null);
  // Each scene's lines are drawn only near the view: the heights they had as they left it, so the list's length stays.
  const [heights] = useState(() => new Map<string, number>());
  const handsOn = useRef(0);
  const byHand = () => (handsOn.current = Date.now());
  const litDepth = litLeaf?.depth ?? 0;
  useEffect(() => {
    const box = scroller.current;
    if (!lit || !box || Date.now() - handsOn.current < HANDS_OFF_MS) return;
    const el = box.querySelector<HTMLElement>(`[data-moment="${CSS.escape(lit)}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    // Under the sticky scene headers (one per depth) counts as out of view.
    const under = HEAD * (litDepth + 1);
    if (top >= box.scrollTop + under && top + el.offsetHeight <= box.scrollTop + box.clientHeight) return;
    const to = Math.max(0, top - box.clientHeight / 3);
    // A step to the next line glides; a jump across the Script (a seek) goes straight there.
    box.scrollTo({ top: to, behavior: Math.abs(to - box.scrollTop) > box.clientHeight * 2 ? "auto" : "smooth" });
  }, [lit, litDepth]);

  const go = (m: ScriptMoment) => seek(Math.round(m.at * fps));
  const click = (e: MouseEvent<HTMLButtonElement>, m: ScriptMoment) => {
    e.currentTarget.focus({ preventScroll: true });
    if (m.kind === "comment") {
      setPicked([]);
      go(m);
      pickComment(m.ref.comment ?? m.id);
      return;
    }
    if (e.shiftKey && from && byId.has(from)) {
      const lines = linesBetween(groups, from, m.id);
      setPicked(lines.map((l) => l.id));
      setMarked(spanOf(lines, groups));
      return;
    }
    setPicked([m.id]);
    setFrom(m.id);
    go(m);
  };
  const keyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if ((e.key === "Backspace" || e.key === "Delete") && !e.metaKey && !e.ctrlKey && !e.altKey && pickedLines.length > 0 && editable) {
      // Ours, not the page's: the page's ⌫ would cut the range a second time.
      e.preventDefault();
      e.stopPropagation();
      const span = spanOf(pickedLines, groups);
      if (!span) return;
      setPicked([]);
      cut(span);
      return;
    }
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && pickedLines.length === 1 && addAt) {
      const single = pickedLines[0]!;
      if (single.kind === "action" && !lineCaptions.get(single.id)) {
        e.preventDefault();
        e.stopPropagation();
        setPendingCaptionLine(single.id);
        addAt("caption", single.at, single.slot);
      }
    }
  };

  const hold = (m: ScriptMoment, slotOfLine: string): MenuItem | null => {
    if (!editable || m.kind === "comment") return null;
    if (pick?.kind === "cue")
      return {
        id: "hold",
        label: "Hold the picked text or effect to this line",
        icon: Link2,
        run: () => void run(() => api.setAnchor(name, { slot: pick.slot, id: pick.id, moment: m.id, edge: "start" })).then((d) => d && say(`Held ${pick.id} to ${m.text}`)),
      };
    if (pick?.kind === "scene") {
      // A scene's start holds only to a moment of a scene before it; the scenes that hold are the top level's, so a line at depth counts as its top scene's.
      const order = detail.shotsInOrder.map((s) => s.slot);
      const before = order.indexOf(m.path[0] ?? slotOfLine) < order.indexOf(pick.slot);
      return {
        id: "hold",
        label: before ? "Hold the picked scene to this line" : "Hold the picked scene to this line (one in a scene before it)",
        icon: Link2,
        disabled: !before,
        run: () => void run(() => api.setAnchor(name, { slot: pick.slot, moment: m.id })).then((d) => d && say(`${pick.slot} starts at ${m.text}`)),
      };
    }
    return null;
  };
  const makeCutFromLines = (lines: readonly ScriptMoment[], span: TimeRange) => {
    if (!effectiveMakeCut) return;
    const wordsList = lines.flatMap((l) => l.text.trim().split(/\s+/)).filter(Boolean);
    const title = wordsList.length > 0 ? `${wordsList.slice(0, 7).join(" ")}${wordsList.length > 7 ? "…" : ""}` : undefined;
    effectiveMakeCut({ from: span.start, to: span.end, ...(title ? { name: title } : {}) });
  };

  const menu = (m: ScriptMoment, slotOfLine: string): MenuItem[] => {
    const next = toNext(m, groups);
    const targetLines = pickedLines.some((x) => x.id === m.id) ? pickedLines : [m];
    const lineSpan = targetLines.some((l) => l.kind === "sentence") ? spanOf(targetLines, groups) : null;
    return [
      ...(effectiveMakeCut && m.kind !== "comment" && lineSpan && lineSpan.end - lineSpan.start >= 0.1
        ? [{ id: "make-cut", label: simpleShow ? "Make a clip of this" : "Make a clip", icon: Scissors, run: () => makeCutFromLines(targetLines, lineSpan) }]
        : []),
      ...(editable && m.kind !== "comment" ? [{ id: "cut", label: simpleShow ? "Delete to next line" : "Cut from here to the next line", icon: Scissors, danger: true, disabled: !next, run: () => next && cut(next) }] : []),
      ...[hold(m, slotOfLine)].filter((x): x is MenuItem => !!x),
      { id: "ask", label: "Ask Claude about this", icon: MessageSquarePlus, apart: true, run: () => askAbout(m) },
      ...(addAt && m.kind !== "comment"
        ? [
            { id: "zoom", label: "Zoom here", icon: ZoomIn, apart: true, run: () => addAt("zoom", m.at, slotOfLine) },
            { id: "caption", label: "Caption here", icon: Type, run: () => addAt("caption", m.at, slotOfLine) },
          ]
        : []),
    ];
  };

  // What a line does, read when it's used: a line is drawn again only when it's lit, picked or changes, not with the Script.
  useLayoutEffect(() => {
    acts.current = {
      click,
      menu,
      pickOn: (m) => !picked.includes(m.id) && m.kind !== "comment" && setPicked([m.id]),
      goTo: (start) => seek(Math.round(start * fps)),
      dropAt: (to, e) => {
        const slot = e.dataTransfer.getData(SCENE_DRAG);
        setOver(null);
        if (!slot) return;
        e.preventDefault();
        if (detail.shotsInOrder.findIndex((s) => s.slot === slot) !== to) reorder(slot, to);
      },
      setOver,
      fold: (slot, open) => setView((v) => setOpen(v, slot, open)),
      saveCaption: (caption, text) => void run(() => api.editElement(name, { slot: caption.slot, id: caption.id, words: [{ part: caption.part, text }] })),
      addCaptionAt: (m, slot) => {
        if (!addAt) return;
        setPendingCaptionLine(m.id);
        addAt("caption", m.at, slot);
      },
      seekAt: (at) => seek(Math.round(at * fps)),
      clearPendingCaption: () => setPendingCaptionLine(null),
    };
  });

  if (failed && !moments) return <p className="p-3 text-xs text-destructive">The Script didn't load.</p>;
  if (!moments) return <p className="p-3 text-xs text-muted-foreground">Reading the Script…</p>;

  // The lines picked, grouped by the scene they're in, so a scene's section is drawn again only when its own lines are picked.
  const pickedSet = picked.length > 0 ? new Set(picked) : null;
  const litPath = litLeaf ? litLeaf.path.join("\n") : "";

  // A composition with a voice: its words run as text above the lines, to pick, cut and correct.
  const voiced = detail.audio.clips.some((c) => detail.audio.tracks.find((t) => t.n === c.track)?.voice);
  // With a voice the words are the Script; its lines, and their filters, come out of the panel's ⋯ (comments are lines).
  const withLines = !voiced || showLines || comments;
  const missingFootage = detail.footage.some((f) => !f.present);
  // A comedian's show of one recording has nothing to fold: its lines, without the header over them.
  const bare = !!simpleShow && groups.length === 1 && groups[0]!.groups.length === 0;
  const noVisible = groups.every((g) => g.count === 0);
  const isFiltered = filtered(view);
  const pickedSentenceSpan = pickedLines.some((l) => l.kind === "sentence") ? spanOf(pickedLines, groups) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {voiced && (
        <PanelMenu label="More for Script">
          <DropdownMenuCheckboxItem checked={withLines} disabled={comments} onCheckedChange={setShowLines}>
            Show scenes and lines
          </DropdownMenuCheckboxItem>
          {!simpleShow && (
            <DropdownMenuCheckboxItem checked={withLines && showFilters} disabled={!withLines} onCheckedChange={setShowFilters}>
              Show filters
            </DropdownMenuCheckboxItem>
          )}
        </PanelMenu>
      )}
      {!voiced && !simpleShow && (
        <PanelMenu label="More for Script">
          <DropdownMenuCheckboxItem checked={showFilters} onCheckedChange={setShowFilters}>
            Show filters
          </DropdownMenuCheckboxItem>
        </PanelMenu>
      )}
      {voiced && (
        <div className={withLines ? "h-[45%] shrink-0 border-b border-white/5" : "min-h-0 flex-1"}>
          <TranscriptPanel detail={detail} onMakeCut={effectiveMakeCut} />
        </div>
      )}
      {!simpleShow && withLines && (showFilters || isFiltered) && <ScriptFilterBar
        sources={sources}
        view={view}
        setView={setView}
        comments={comments}
        collapse={() => setView((v) => collapseAll(v, everySlot))}
        expand={() => setView((v) => expandAll(v, everySlot))}
        folds={groups.some((g) => g.groups.length > 0) || groups.length > 1}
      />}
      <div ref={scroller} hidden={!withLines} className="min-h-0 flex-1 overflow-y-auto pb-6 [scrollbar-width:thin]" onWheel={byHand} onTouchMove={byHand} onKeyDown={keyDown} role="region" aria-label="Script">
        {groups.map((g, i) => (
          <SceneSection
            key={g.slot}
            g={g}
            i={i}
            origin={origin}
            editable={editable}
            over={over === g.slot}
            lit={litLeaf?.path.includes(g.slot) ? lit : null}
            litPath={litLeaf?.path.includes(g.slot) ? litPath : ""}
            pickedKey={pickedSet ? pickedKeyOf(g, pickedSet) : ""}
            bare={bare}
            opened={bare ? g.slot : openedOf(g, view, playing)}
            colors={colors}
            captions={lineCaptions}
            canAddCaption={!!addAt}
            pendingCaptionLine={pendingCaptionLine}
            acts={acts}
            root={scroller}
            heights={heights}
          />
        ))}
        {noVisible && (isFiltered ? <p className="px-3 py-2 text-[12px] text-muted-foreground">Nothing under these filters.</p> : <EmptyScript missingFootage={missingFootage && !simpleShow} voiced={voiced} refilm={refilm} />)}
        {busy && <p className="sr-only" role="status">Saving…</p>}
      </div>
      {effectiveMakeCut && pickedSentenceSpan && pickedSentenceSpan.end - pickedSentenceSpan.start >= 0.1 && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-card/40 px-3 py-1.5 text-xs">
          <span className="tc truncate text-[12px] text-muted-foreground">
            {pickedLines.length} {pickedLines.length === 1 ? "line" : "lines"} · {clock(pickedSentenceSpan.start - origin)}–{clock(pickedSentenceSpan.end - origin)}
          </span>
          <Button size="xs" variant="outline" onClick={() => makeCutFromLines(pickedLines, pickedSentenceSpan)} title={simpleShow ? "Make a clip from picked lines" : "Make a proposed clip from picked lines"}>
            <Scissors /> {simpleShow ? "Make a clip of this" : "Make a clip"}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * One scene's header and what's under it: its lines, or its scenes' sections. Drawn again only when its own
 * line is lit or picked, a fold in it changes, it's dropped on, or its moments change.
 */
function SceneSectionBody({
  g,
  i,
  origin,
  editable,
  over,
  lit,
  litPath,
  pickedKey,
  opened,
  colors,
  captions,
  canAddCaption,
  pendingCaptionLine,
  acts,
  root,
  heights,
  bare = false,
}: {
  g: ScriptGroup;
  i: number;
  /** Its lines without its header: the only scene of a comedian's show. */
  bare?: boolean;
  /** Where the times read from: the start of the level the Script is scoped to. */
  origin: number;
  editable: boolean;
  over: boolean;
  /** The lit line when it's in this scene, else null; `litPath` its scenes' slots, "" with none. */
  lit: string | null;
  litPath: string;
  /** The ids of the lines picked in this scene, or by slot for a holding scene (`pickedKeyOf`). */
  pickedKey: string;
  /** The slots open in this scene's subtree, itself included. */
  opened: string;
  colors: Map<SourceKey, string>;
  captions: ReadonlyMap<string, PlacedCaption>;
  canAddCaption: boolean;
  pendingCaptionLine: string | null;
  acts: RefObject<LineActs | null>;
  root: RefObject<HTMLElement | null>;
  heights: Map<string, number>;
}) {
  const openSet = useMemo(() => new Set(opened ? opened.split("\n") : []), [opened]);
  const open = openSet.has(g.slot);
  const litSlots = lit !== null ? litPath.split("\n") : [];
  const picked = g.groups.length === 0 && pickedKey ? new Set(pickedKey.split("\n")) : null;
  const subPicked = useMemo(() => (g.groups.length > 0 && pickedKey ? (JSON.parse(pickedKey) as Record<string, string>) : null), [g.groups.length, pickedKey]);
  // Only the top level's scenes reorder by a drag.
  const draggable = editable && g.path.length === 1;
  const holds = g.groups.length > 0;
  return (
    <section aria-label={`Scene ${g.title}`}>
      {!bare && <div
        draggable={draggable}
        onDragStart={(e) => {
          e.dataTransfer.setData(SCENE_DRAG, g.slot);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (!draggable || !e.dataTransfer.types.includes(SCENE_DRAG)) return;
          e.preventDefault();
          acts.current?.setOver(g.slot);
        }}
        onDragLeave={() => acts.current?.setOver((o) => (o === g.slot ? null : o))}
        onDrop={(e) => draggable && acts.current?.dropAt(i, e)}
        onClick={() => acts.current?.goTo(g.start)}
        title={draggable ? `${g.title}: drag to move the scene, click to go to its start` : g.title}
        style={{ top: g.depth * HEAD, zIndex: 20 - Math.min(g.depth, 9), height: HEAD, paddingLeft: 4 + g.depth * 8 }}
        className={cn("group/head sticky flex cursor-default items-center gap-1 border-b border-t border-white/5 bg-background/95 pr-2 text-[12px] font-medium backdrop-blur", over && "bg-primary/15 ring-1 ring-inset ring-primary/60")}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? "Fold" : "Open"} ${g.title}`}
          onClick={(e) => {
            e.stopPropagation();
            acts.current?.fold(g.slot, !open);
          }}
          className="shrink-0 rounded p-0.5 text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        {draggable && <GripVertical className="size-3 shrink-0 cursor-grab text-muted-foreground group-hover/head:text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate">{g.title}</span>
        <span className="tc shrink-0 text-[12px] font-normal text-muted-foreground/80" title={`${g.count} ${g.count === 1 ? "line" : "lines"}`}>
          {g.count}
        </span>
        <span className="tc shrink-0 text-[12px] font-normal text-muted-foreground">{clock(g.start - origin)}</span>
      </div>}
      {!open ? null : holds ? (
        g.groups.map((c, ci) => (
          <SceneSection
            key={c.slot}
            g={c}
            i={ci}
            origin={origin}
            editable={editable}
            over={false}
            lit={litSlots.includes(c.slot) ? lit : null}
            litPath={litSlots.includes(c.slot) ? litPath : ""}
            pickedKey={pickedUnder(subPicked, c.slot)}
            opened={openedUnder(openSet, c)}
            colors={colors}
            captions={captions}
            canAddCaption={canAddCaption}
            pendingCaptionLine={pendingCaptionLine}
            acts={acts}
            root={root}
            heights={heights}
          />
        ))
      ) : g.lines.length === 0 ? null : (
        <LazyBlock id={g.slot} root={root} heights={heights} eager={i < 3} estimate={g.lines.length * 27 + 4} keep={lit !== null || pickedKey !== ""}>
          <ul className="py-0.5">
            {g.lines.map((m) => (
              <ScriptLine
                key={m.id}
                m={m}
                slot={g.slot}
                origin={origin}
                color={colors.get(sourceOf(m))}
                on={m.id === lit}
                isPicked={!!picked?.has(m.id)}
                caption={captions.get(m.id)}
                canAddCaption={canAddCaption}
                autoFocusCaption={pendingCaptionLine === m.id}
                acts={acts}
              />
            ))}
          </ul>
        </LazyBlock>
      )}
    </section>
  );
}
const SceneSection = memo(SceneSectionBody);

/** What a line of the Script does, the Script's latest: a click, its right-click menu, and picking it as that opens. */
interface LineActs {
  click: (e: MouseEvent<HTMLButtonElement>, m: ScriptMoment) => void;
  menu: (m: ScriptMoment, slot: string) => MenuItem[];
  pickOn: (m: ScriptMoment) => void;
  /** A scene header: its click goes to the scene's start, a scene dropped on it moves to its place, and what it's dragged over is lit. */
  goTo: (start: number) => void;
  dropAt: (to: number, e: React.DragEvent) => void;
  setOver: Dispatch<SetStateAction<string | null>>;
  /** A header folded or opened by hand. */
  fold: (slot: string, open: boolean) => void;
  saveCaption: (caption: PlacedCaption, text: string) => void;
  addCaptionAt: (m: ScriptMoment, slot: string) => void;
  seekAt: (at: number) => void;
  clearPendingCaption: () => void;
}

/** One line of the Script: drawn again only when it's lit or picked, or the moment changes. Its left edge is its source's colour. */
const ScriptLine = memo(function ScriptLine({
  m,
  slot,
  origin,
  color,
  on,
  isPicked,
  caption,
  canAddCaption,
  autoFocusCaption,
  acts,
}: {
  m: ScriptMoment;
  slot: string;
  origin: number;
  color: string | undefined;
  on: boolean;
  isPicked: boolean;
  caption: PlacedCaption | undefined;
  canAddCaption: boolean;
  autoFocusCaption: boolean;
  acts: RefObject<LineActs | null>;
}) {
  const look = LOOK[m.kind];
  const when = clock(m.at - origin);
  const heading = m.kind === "step" || m.kind === "beat";
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <li>
      <ItemMenu items={() => acts.current?.menu(m, slot)}>
        <div
          data-moment={m.id}
          onContextMenu={() => acts.current?.pickOn(m)}
          style={on ? undefined : { borderLeftColor: color ?? "transparent" }}
          className={cn(
            "border-l-2 border-transparent transition-colors",
            heading && "mt-0.5 bg-white/[0.025]",
            on && "border-primary bg-primary/10",
            isPicked && "bg-accent text-accent-foreground",
          )}
        >
          <button
            type="button"
            aria-current={on ? "true" : undefined}
            aria-pressed={isPicked}
            onClick={(e) => acts.current?.click(e, m)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
              if (m.kind === "action" && !caption && canAddCaption) {
                e.preventDefault();
                e.stopPropagation();
                acts.current?.addCaptionAt(m, slot);
              } else if (caption && inputRef.current) {
                e.preventDefault();
                e.stopPropagation();
                inputRef.current.focus();
                inputRef.current.select();
              }
            }}
            title={`${look.label} at ${when}${m.end !== undefined ? ` to ${clock(m.end - origin)}` : ""}`}
            className={cn(
              "grid w-full grid-cols-[2.6rem_0.9rem_1fr] items-baseline gap-x-1 px-2 py-[3px] text-left text-[12px] leading-snug outline-none hover:bg-accent/60 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              m.kind === "comment" && "text-amber-200/90",
            )}
          >
            <span className={cn("tc text-[12px]", on ? "text-primary" : "text-muted-foreground")}>{when}</span>
            <span aria-hidden className="text-center text-[12px]" style={{ color: look.color }}>
              {look.mark}
            </span>
            <span className={cn("line-clamp-2 min-w-0 break-words", heading ? "font-medium text-foreground" : m.kind === "sentence" ? "text-foreground" : "text-foreground/85")}>
              {m.kind === "sentence" ? `${m.text}”` : m.text}
            </span>
          </button>
          {(caption || (m.kind === "action" && canAddCaption)) && (
            <div className="pb-1 pl-[3.85rem] pr-2">
              {caption ? (
                <CaptionInput
                  inputRef={inputRef}
                  caption={caption}
                  label={`Caption for ${m.text}`}
                  autoFocus={autoFocusCaption}
                  onFocus={() => {
                    acts.current?.seekAt(caption.start);
                    if (autoFocusCaption) acts.current?.clearPendingCaption();
                  }}
                  onSave={(text) => acts.current?.saveCaption(caption, text)}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => acts.current?.addCaptionAt(m, slot)}
                  title="Add a caption at this action"
                  className="rounded px-1 py-0.5 text-[12px] text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
                >
                  + caption
                </button>
              )}
            </div>
          )}
        </div>
      </ItemMenu>
    </li>
  );
});

/** Inline caption input on a Script line: Enter or blur saves, Escape reverts without saving. */
function CaptionInput({
  inputRef,
  caption,
  label,
  autoFocus,
  onFocus,
  onSave,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  caption: PlacedCaption;
  label: string;
  autoFocus: boolean;
  onFocus: () => void;
  onSave: (text: string) => void;
}) {
  const [draft, setDraft] = useState(caption.text);
  const lastSent = useRef(caption.text);
  useEffect(() => {
    setDraft(caption.text);
    lastSent.current = caption.text;
  }, [caption.text]);
  useEffect(() => {
    if (!autoFocus || !inputRef.current) return;
    inputRef.current.focus();
    inputRef.current.select();
  }, [autoFocus, inputRef]);
  const commit = () => {
    if (draft === lastSent.current) return;
    lastSent.current = draft;
    onSave(draft);
  };
  return (
    <Input
      ref={inputRef}
      value={draft}
      aria-label={label}
      placeholder="Caption text"
      onChange={(e) => setDraft(e.target.value)}
      onFocus={onFocus}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setDraft(caption.text);
          lastSent.current = caption.text;
          e.currentTarget.blur();
        }
      }}
      className="h-6 border-white/10 bg-white/[0.04] px-1.5 py-0 text-[12px] leading-tight text-foreground md:text-[12px]"
    />
  );
}

/** A Script with nothing in it: one line naming the next step for this composition. */
function EmptyScript({ missingFootage, voiced, refilm }: { missingFootage: boolean; voiced: boolean; refilm?: () => void }) {
  if (missingFootage) {
    return (
      <div className="p-3">
        {refilm ? <Notice title="Film the scenes to see their steps here." action={<Part onClick={refilm}>Film the scenes</Part>} /> : <p className="type-body">Film the scenes to see their steps here.</p>}
      </div>
    );
  }
  if (!voiced) {
    return (
      <div className="p-3">
        <Notice title="Add a voice to see its words here." action={<Part onClick={() => openLibrary("audio")}>Add a voice</Part>} />
      </div>
    );
  }
  return <p className="px-3 py-2.5 text-[12px] text-muted-foreground">Nothing in the Script yet.</p>;
}
