import { useMemo, useRef, useState, type FC } from "react";
import { flushSync } from "react-dom";
import type { HandEdit } from "@homestudio/contract/hand-edits";
import { ROWS } from "@homestudio/contract/scenes";
import { liveValue, type SettableValue } from "@/lib/live-value";
import { r3 } from "../composition-helpers";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";
import { useStudio } from "../studio-context";
import { type CarryHand, type HeldAt, LIFT, useCarry, useStudioDnd } from "../timeline-dnd";
import { ClipRow, clipHeight, type TrackClip } from "../tracks";
import { useClipEdges } from "./clip-edges";
import { useLaneHost } from "./host";
import { IncomingBlocks, rowsOf, useIncoming } from "./incoming";
import { clipRow } from "@homestudio/contract/rows";

/** Where the rows of clips are on screen, as they are when a clip is taken hold of: a row that opens meanwhile moves none from under the hand. */
export interface RowsAt {
  /** The top of the main row. */
  main: number;
  /** The rows above that have clips, the highest first. */
  above: { n: number; top: number; bottom: number }[];
}
const pinnedRows = () => document.querySelector("[data-main-row]")?.closest("[data-held-rows]") ?? document;
/** Where row `n` is on screen now, 0 being the main one; undefined when it isn't drawn. */
export const rowBox = (n: number) => pinnedRows().querySelector(n ? `[data-above-row="${n}"]` : "[data-main-row]")?.getBoundingClientRect();
export function rowsAt(): RowsAt {
  const above = [...pinnedRows().querySelectorAll<HTMLElement>("[data-above-row]")].map((el) => ({ n: Number(el.dataset.aboveRow), box: el.getBoundingClientRect() }));
  return { main: rowBox(0)?.top ?? Infinity, above: above.map(({ n, box }) => ({ n, top: box.top, bottom: box.bottom })) };
}
/** The row the hand is over at `y`: 0 the main one and all under it, over the highest a new one. The one that opened for it (`was`) is its for as long as it's in there. */
export function rowUnder(rows: RowsAt, y: number, was: number): number {
  const opened = was && !rows.above.some((r) => r.n === was) ? rowBox(was) : undefined;
  if (opened && y >= opened.top && y < opened.bottom) return was;
  if (y >= rows.main) return 0;
  const highest = rows.above[0];
  if (!highest || y < highest.top) return Math.min(ROWS, (highest?.n ?? 0) + 1);
  return (rows.above.find((r) => y < r.bottom) ?? rows.above.at(-1)!).n;
}

/** Where the hand has the clip it took hold of: the frame it starts at and its row, 0 the main one. */
interface Place {
  start: number;
  row: number;
}

interface Held extends Place {
  clip: TrackClip;
  /** Its row, and the lowest and highest of those of the clips held. */
  home: number;
  low: number;
  high: number;
  slots: ReadonlySet<string>;
  sounds: ReadonlySet<string>;
  /** The edges that snap: every clip's held. */
  edges: number[];
  /** When the first of them starts, in seconds. */
  first: number;
  refused: boolean;
  at: SettableValue<HeldAt>;
  rows: RowsAt;
  /** The main row's clips, where they were when it was taken. */
  main: readonly TrackClip[];
  /** Over the main row: how many of its clips are before the place it takes there. */
  down: number | null;
}

/**
 * The rows above the main one, the highest on top and only those that have clips. A clip there stays where it is put,
 * gaps and all, and one put on another goes a row up (`applyEdit`): carried, it is drawn where the rules have it land,
 * in a row there and then when that has none yet. Over the main row it takes a place there, the others making room.
 */
export const UpperRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, edit, fps, putIn } = useStudio();
  const incoming = useIncoming(putIn, rowsOf).join();
  const { clips: main = [], upper = [], pick, scenePicks, sceneMenu, drawEdit, showTrial, tryTrim } = useLaneHost();
  const { pickClip, retrimClip, retrimClipHead, tryEdge } = useClipEdges();
  // The row a carried clip would make, drawn while it's over it.
  const [making, setMaking] = useState<number | null>(null);
  // The rows of the clips held: drawn by them still while the trial has them in the main row.
  const [homes, setHomes] = useState<ReadonlyMap<string, number> | null>(null);
  const rows = useMemo(() => {
    const rowOf = new Map([...(homes ?? []), ...(detail.above?.map((s) => [s.slot, s.row] as const) ?? [])]);
    return [...new Set([...rowOf.values(), ...(making ? [making] : []), ...incoming.split(",").filter(Boolean).map(Number)])].sort((a, b) => b - a).map((n) => ({ n, clips: upper.filter((c) => rowOf.get(c.key) === n) }));
  }, [detail.above, upper, making, homes, incoming]);

  const { setCarry, snapMove, holdPoints } = useStudioDnd();
  const held = useRef<Held | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const lowered = (h: Held, down: number): HandEdit => {
    const next = h.main[down];
    return { do: "lower", slots: [...h.slots], ...(next ? { before: next.key } : { after: h.main.at(-1)!.key }) };
  };
  const moved = (h: Held, to: Place): HandEdit | null => {
    const by = to.start - h.clip.from;
    if (!by && to.row === h.home) return null;
    return { do: "moveAbove", slots: [...h.slots], ...(by && { at: r3(Math.max(0, h.first + by / fps)) }), ...(to.row !== h.home && { row: h.low + to.row - h.home }) };
  };
  const show = (h: Held) => setCarry({ clips: h.slots, sounds: h.sounds, from: h.clip.from, line: null, refused: h.refused, at: h.at });
  /** How far row `n` is from the clip's own on screen, made first when there is none. */
  const rowShift = (h: Held, n: number) => {
    const make = h.rows.above.some((r) => r.n === n) ? null : n;
    if (make !== making) flushSync(() => setMaking(make));
    return (rowBox(n)?.top ?? 0) - (rowBox(h.home)?.top ?? 0);
  };
  const mainHeight = () => clipHeight(rowBox(0)?.height ?? 0);
  /** Over the main row, `down` of its clips before it: that row drawn with it in, what is held going with the hand. */
  const goDown = (h: Held, down: number, start: number) => {
    if (h.down !== down) {
      const drawn = drawEdit?.(lowered(h, down)) ?? null;
      const lands = drawn?.shotsInOrder.filter((s) => h.slots.has(s.slot)).map((s) => ({ slot: s.slot, from: Math.round(s.start * fps) })) ?? [];
      if (h.down === null) snapMove([], 0, 1, true);
      Object.assign(h, { down, row: 0, refused: !drawn });
      flushSync(() => {
        setMaking(null);
        showTrial?.(drawn);
      });
      for (const el of box.current?.querySelectorAll<HTMLElement>("[data-above-row]") ?? []) el.style.setProperty("--to-main", `${(rowBox(0)?.top ?? 0) - el.getBoundingClientRect().top}px`);
      h.at.set({ frame: start, y: LIFT, h: mainHeight() });
      const from = lands.find((s) => s.slot === h.clip.key)?.from ?? h.clip.from;
      setCarry({ clips: h.slots, sounds: h.sounds, from, line: drawn ? Math.min(...lands.map((s) => s.from)) : null, refused: !drawn, at: h.at, toMain: true });
    }
    h.at.set({ frame: start, y: LIFT, h: mainHeight() });
  };
  const goUp = (h: Held) => {
    if (h.down === null) return;
    Object.assign(h, { down: null, refused: false });
    flushSync(() => showTrial?.(null));
    show(h);
  };
  const place = (h: Held, to: Place) => {
    if (to.start === h.start && to.row === h.row) return;
    Object.assign(h, to);
    const made = moved(h, to);
    const drawn = made && (drawEdit?.(made) ?? null);
    const lands = drawn?.above?.find((s) => s.slot === h.clip.key);
    h.at.set({ frame: lands ? Math.round(lands.start * fps) : to.start, y: 0, row: rowShift(h, lands?.row ?? to.row) });
    if (h.refused === (!!made && !drawn)) return;
    h.refused = !h.refused;
    show(h);
  };
  const follow = (h: Held, hand: CarryHand) => {
    // Over the drawer it would only be mentioned: it's back in its place, on no snap point.
    if (hand.away) {
      goUp(h);
      snapMove([], 0, 1, true);
      return place(h, { start: h.clip.from, row: h.home });
    }
    const over = rowUnder(h.rows, hand.y, h.row);
    if (!over) return goDown(h, h.main.filter((c) => (c.from + c.to) / 2 <= hand.frame).length, h.clip.from + hand.by);
    goUp(h);
    const by = snapMove(h.edges, hand.by, hand.pxPerFrame, hand.free);
    const row = Math.max(1 + h.home - h.low, Math.min(ROWS + h.home - h.high, over));
    place(h, { start: Math.max(h.clip.from - Math.round(h.first * fps), h.clip.from + by), row });
  };
  const letGo = () => {
    held.current = null;
    setMaking(null);
    setHomes(null);
    showTrial?.(null);
    setCarry(null);
    holdPoints(false);
    snapMove([], 0, 1, true);
  };
  useCarry("clip", {
    lift: (id) => {
      const clip = upper.find((c) => `clip:${c.key}` === id);
      if (!clip) return false;
      const picked = new Set([...scenePicks, ...(pick?.kind === "scene" ? [pick.slot] : [])]);
      const slots = new Set(picked.has(clip.key) ? upper.flatMap((c) => (picked.has(c.key) ? [c.key] : [])) : [clip.key]);
      const above = (detail.above ?? []).filter((s) => slots.has(s.slot));
      const at = above.map((s) => s.row);
      const first = Math.min(...above.map((s) => s.start));
      // An older edit's sounds are linked by its first change (the rules'): any move says which are.
      const linked = drawEdit?.({ do: "moveAbove", slots: [...slots], at: first }) ?? detail;
      const home = above.find((s) => s.slot === clip.key)!.row;
      held.current = {
        clip,
        start: clip.from,
        row: home,
        home,
        low: Math.min(...at),
        high: Math.max(...at),
        slots,
        sounds: new Set(linked.audio.clips.flatMap((c) => (c.clip && slots.has(c.clip) ? [c.id] : []))),
        edges: upper.flatMap((c) => (slots.has(c.key) ? [c.from, c.to] : [])),
        first,
        refused: false,
        at: liveValue({ frame: clip.from, y: 0 }),
        rows: rowsAt(),
        main,
        down: null,
      };
      setHomes(new Map(above.map((s) => [s.slot, s.row])));
      holdPoints(true);
      show(held.current);
      return true;
    },
    move: (hand) => held.current && follow(held.current, hand),
    step: (by) => held.current?.down === null && place(held.current, { start: Math.max(0, held.current.start + by), row: held.current.row }),
    drop: (hand) => {
      const h = held.current;
      if (!h) return;
      if (hand) follow(h, hand);
      const made = h.down === null ? moved(h, h) : lowered(h, h.down);
      if (made) void edit(made);
      letGo();
    },
    back: letGo,
  });

  return (
    <div ref={box}>
      {rows.map(({ n, clips }) => (
        <div key={n} data-above-row={n} className="relative">
          <ClipRow
            above
            clips={clips}
            selected={pick?.kind === "scene" ? pick.slot : null}
            picked={scenePicks}
            title={`Above ${n}`}
            row={clipRow(n)}
            locked={!!detail.rows?.locked?.includes(clipRow(n))}
            hidden={!!detail.rows?.hidden?.includes(clipRow(n))}
            menu={sceneMenu}
            onPick={pickClip}
            movable
            onRetrim={retrimClip}
            onRetrimHead={retrimClipHead}
            onTry={tryTrim && tryEdge}
          />
          <IncomingBlocks row={n} />
          {/* A row that opens for what is held. */}
          {clips.length === 0 && <div data-row-opens aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-[17] h-0.5 bg-primary" />}
        </div>
      ))}
    </div>
  );
};

export const upperRowsLaneDef: LaneDef = {
  id: "above",
  group: "scenes",
  label: "Rows above",
  pinned: true,
  height: 48,
  // They belong to the whole video: inside a scene there are none.
  visible: (ctx) => !ctx.focus,
  // With no clips above it draws nothing, and is there for the first one carried up.
  empty: () => false,
  Rows: UpperRows,
};

registerLane(upperRowsLaneDef);
