import { useMemo, useRef, useState, type FC } from "react";
import { flushSync } from "react-dom";
import { Layers } from "lucide-react";
import type { HandEdit } from "@homestudio/contract/hand-edits";
import { liveValue, type SettableValue } from "@/lib/live-value";
import { r3 } from "../composition-helpers";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";
import { useStudio } from "../studio-context";
import { type CarryHand, useCarry, useStudioDnd } from "../timeline-dnd";
import { ClipRow, type TrackClip } from "../tracks";
import { useClipEdges } from "./clip-edges";
import { useLaneHost } from "./host";

/** How many rows there are above the main one. */
const ROWS = 3;

/** Where the hand has the clip it took hold of: the frame it starts at and its row. */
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
  at: SettableValue<{ frame: number; y: number; row?: number }>;
}

/**
 * The rows above the main one, the highest on top and only those that have clips. A clip there stays where it is put,
 * gaps and all, and one put on another goes a row up (`applyEdit`): carried, it is drawn where the rules have it land,
 * in a row there and then when that has none yet.
 */
export const UpperRows: FC<{ ctx: LaneContext }> = () => {
  const { detail, edit, fps } = useStudio();
  const { upper = [], pick, scenePicks, sceneMenu, drawEdit, tryTrim } = useLaneHost();
  const { pickClip, retrimClip, retrimClipHead, tryEdge } = useClipEdges();
  // The row a carried clip would make, drawn while it's over it.
  const [making, setMaking] = useState<number | null>(null);
  const rows = useMemo(() => {
    const rowOf = new Map(detail.above?.map((s) => [s.slot, s.row]));
    return [...new Set([...rowOf.values(), ...(making ? [making] : [])])].sort((a, b) => b - a).map((n) => ({ n, clips: upper.filter((c) => rowOf.get(c.key) === n) }));
  }, [detail.above, upper, making]);

  const { setCarry, snapMove, holdPoints } = useStudioDnd();
  const held = useRef<Held | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const moved = (h: Held, to: Place): HandEdit | null => {
    const by = to.start - h.clip.from;
    if (!by && to.row === h.home) return null;
    return { do: "moveAbove", slots: [...h.slots], ...(by && { at: r3(Math.max(0, h.first + by / fps)) }), ...(to.row !== h.home && { row: h.low + to.row - h.home }) };
  };
  const show = (h: Held) => setCarry({ clips: h.slots, sounds: h.sounds, from: h.clip.from, line: null, refused: h.refused, at: h.at });
  const boxOf = (n: number) => box.current?.querySelector(`[data-above-row="${n}"]`)?.getBoundingClientRect();
  /** The rows that have clips, the highest first, where they are without the one being made: that one moves no row from under the hand. */
  const ownRows = () => {
    const made = making ? (boxOf(making)?.height ?? 0) : 0;
    return rows.flatMap(({ n }) => {
      const at = n !== making && boxOf(n);
      const up = making && n < making ? made : 0;
      return at ? [{ n, top: at.top - up, bottom: at.bottom - up }] : [];
    });
  };
  /** How far row `n` is from the clip's own on screen, made first when there is none. */
  const rowShift = (h: Held, n: number) => {
    const make = detail.above?.some((s) => s.row === n) ? null : n;
    if (make !== making) flushSync(() => setMaking(make));
    return (boxOf(n)?.top ?? 0) - (boxOf(h.home)?.top ?? 0);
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
      snapMove([], 0, 1, true);
      return place(h, { start: h.clip.from, row: h.home });
    }
    const by = snapMove(h.edges, hand.by, hand.pxPerFrame, hand.free);
    const own = ownRows();
    // Over the highest it goes to a new one; under the lowest it stays in that.
    const over = hand.y < (own[0]?.top ?? 0) ? own[0]!.n + 1 : (own.find((r) => hand.y < r.bottom) ?? own.at(-1))?.n;
    const row = Math.max(1 + h.home - h.low, Math.min(ROWS + h.home - h.high, over ?? h.home));
    place(h, { start: Math.max(h.clip.from - Math.round(h.first * fps), h.clip.from + by), row });
  };
  const letGo = () => {
    held.current = null;
    setMaking(null);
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
      };
      holdPoints(true);
      show(held.current);
      return true;
    },
    move: (hand) => held.current && follow(held.current, hand),
    step: (by) => held.current && place(held.current, { start: Math.max(0, held.current.start + by), row: held.current.row }),
    drop: (hand) => {
      const h = held.current;
      if (!h) return;
      if (hand) follow(h, hand);
      const made = moved(h, h);
      if (made) void edit(made);
      letGo();
    },
    back: letGo,
  });

  return (
    <div ref={box}>
      {rows.map(({ n, clips }) => (
        <div key={n} data-above-row={n}>
          <ClipRow
            above
            clips={clips}
            selected={pick?.kind === "scene" ? pick.slot : null}
            picked={scenePicks}
            icon={Layers}
            title={`Above ${n}`}
            menu={sceneMenu}
            onPick={pickClip}
            movable
            onRetrim={retrimClip}
            onRetrimHead={retrimClipHead}
            onTry={tryTrim && tryEdge}
          />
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
  empty: (ctx) => !ctx.detail.above?.length,
  Rows: UpperRows,
};

registerLane(upperRowsLaneDef);
