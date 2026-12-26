import { useRef, useState, type DragEvent, type FC, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Images } from "lucide-react";
import { api } from "@/lib/api";
import type { CompositionDetail, SetSceneJoint } from "@homestudio/contract/api";
import type { HandEdit } from "@homestudio/contract/hand-edits";
import { placedLeaves } from "@homestudio/contract/scenes";
import { liveValue, type SettableValue } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { droppedSecond, HYPERFRAMES_BLOCK_DRAG } from "@/lib/hyperframes";
import { useAxis } from "../../recipe-editor/timeline";
import { COMPOSITION_DRAG } from "../library";
import { ClipRow, type ClipEdge, type TrackClip, useStable } from "../tracks";
import { r3 } from "../composition-helpers";
import { sceneLevel } from "../scene-level";
import { useStudio } from "../studio-context";
import { type CarryHand, landingPlace, LIFT, useCarry, useStudioDnd } from "../timeline-dnd";
import { useClipEdges } from "./clip-edges";
import { useLaneHost } from "./host";
import { rowBox, rowsAt, type RowsAt, rowUnder } from "./upper-rows";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

function ScenesDrop({
  locked,
  seconds,
  onComposition,
  onFiles,
  onBlock,
  children,
}: {
  /** An imported finished video takes nothing in: a drop on it says so. */
  locked: (() => void) | null;
  seconds: number;
  onComposition: (composition: string) => void;
  onFiles: (files: File[]) => void;
  onBlock: (block: string, second: number) => void;
  children: ReactNode;
}) {
  const a = useAxis();
  const box = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState<{ words: string; at: number | null } | null>(null);
  const secondAt = (clientX: number) => droppedSecond(a.frameAt(clientX, (box.current?.getBoundingClientRect().left ?? 0) + a.gutter), a.fps, seconds);
  const carried = (e: DragEvent) => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    return types.includes(HYPERFRAMES_BLOCK_DRAG) ? "block" : types.includes(COMPOSITION_DRAG) ? "composition" : types.includes("Files") ? "files" : null;
  };
  return (
    <div
      ref={box}
      data-main-row
      className={cn("relative", over && "outline-dashed outline-2 -outline-offset-2 outline-primary/70")}
      onDragOver={(e) => {
        const what = carried(e);
        if (!what) return;
        e.preventDefault();
        if (locked) return;
        e.dataTransfer.dropEffect = "copy";
        const at = what === "block" ? secondAt(e.clientX) : null;
        setOver({ words: at === null ? "Let go to put it in at the end" : `Let go to put the block in at ${at.toFixed(2)} s`, at });
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => {
        const what = carried(e);
        if (!what) return;
        e.preventDefault();
        setOver(null);
        if (locked) return locked();
        if (what === "block") return onBlock(e.dataTransfer.getData(HYPERFRAMES_BLOCK_DRAG), secondAt(e.clientX));
        if (what === "composition") return onComposition(e.dataTransfer.getData(COMPOSITION_DRAG));
        onFiles([...e.dataTransfer.files]);
      }}
    >
      {children}
      {over?.at !== null && over !== null && <div aria-hidden className="pointer-events-none absolute inset-y-0 z-[17] w-0.5 bg-primary" style={{ left: a.gutter + a.x(Math.round(over.at * a.fps)) - 1 }} />}
      {over && (
        <p role="status" className="pointer-events-none absolute inset-x-0 top-0 z-20 truncate bg-primary/15 px-3 py-0.5 text-[12px] text-foreground">
          {over.words}
        </p>
      )}
    </div>
  );
}

/** Held over the rows above. */
interface Up {
  /** How far it went, in frames, and the row asked for. */
  by: number;
  row: number;
  edit: HandEdit;
  refused: boolean;
  /** Where everything not held is drawn. */
  looks: string;
}

export const ScenesRows: FC<{ ctx: LaneContext }> = () => {
  const { name, detail, edit, run, fps, locked } = useStudio();
  const host = useLaneHost();
  const {
    clips = [],
    level = { path: [], scenes: [], holder: null, from: 0, to: 0 },
    pick,
    scenePicks,
    sceneMenu,
    bringIn,
    moveEdit,
    drawEdit,
    showTrial,
    enterScene,
  } = host;

  // A clip carried along, the picked ones with it: the rows are drawn as letting go here would leave them, by the edit that
  // would be sent, and what is held goes with the hand. Only another landing place draws them again. Over the rows above it is
  // lifted: its row opens, this one closes up, and it is drawn at the moment it would start there.
  const { setCarry, snapMove, holdPoints } = useStudioDnd();
  const held = useRef<{ clips: readonly TrackClip[]; grabbed: number; slots: ReadonlySet<string>; under: ReadonlySet<string>; sounds: ReadonlySet<string>; to: number | null; at: SettableValue<{ frame: number; y: number; row?: number }>; rows: RowsAt; up: Up | null } | null>(null);
  const land = (to: number | null) => {
    const h = held.current!;
    const { key, from: home } = h.clips[h.grabbed]!;
    const made = to === null ? null : (moveEdit?.(key, to) ?? null);
    const drawn = made && (drawEdit?.(made) ?? null);
    h.to = to;
    showTrial?.(drawn);
    const starts = drawn ? sceneLevel(drawn, level.path).scenes.flatMap((s) => (h.slots.has(s.slot) ? [{ slot: s.slot, from: Math.round(s.start * fps) }] : [])) : [];
    const from = starts.find((s) => s.slot === key)?.from ?? home;
    // Refused there: no line, and letting go says why.
    const line = made && !drawn ? null : starts.length ? Math.min(...starts.map((s) => s.from)) : home;
    setCarry({ clips: h.under, sounds: h.sounds, from, line, at: h.at });
    return from;
  };
  const letGo = () => {
    if (held.current?.up) settle();
    held.current = null;
    showTrial?.(null);
    setCarry(null);
  };
  const settle = () => {
    holdPoints(false);
    snapMove([], 0, 1, true);
  };
  /** Over the rows above, in the one under the hand: drawn where the rules have it land there. */
  const goUp = (h: NonNullable<typeof held.current>, row: number, hand: CarryHand) => {
    const theirs = h.clips.filter((c) => h.slots.has(c.key));
    const { key, from: home } = h.clips[h.grabbed]!;
    const first = Math.min(...theirs.map((c) => c.from));
    const lift = (start: number): HandEdit => ({ do: "lift", slots: theirs.map((c) => c.key), row, at: r3(start / fps) });
    if (!h.up) {
      // The edges it snaps to are those of the main row closed up, whichever moment it goes to.
      flushSync(() => showTrial?.(drawEdit?.(lift(first)) ?? null));
      holdPoints(true);
    }
    const by = Math.max(-first, snapMove(theirs.flatMap((c) => [c.from, c.to]), hand.by, hand.pxPerFrame, hand.free));
    const edit = lift(first + by);
    const was = h.up;
    if (was && was.by === by && was.row === row) return was.refused ? h.at.set({ frame: home + by, y: LIFT, row: hand.dy }) : undefined;
    const drawn = drawEdit?.(edit) ?? null;
    const lands = drawn?.above?.find((s) => s.slot === key);
    // What a new moment alone moves is only what is held, which goes by its style: the rows are drawn again when another clip does too.
    const looks = lands ? [lands.row, ...drawn!.above!.flatMap((s) => (h.slots.has(s.slot) ? [] : [s.slot, s.start, s.row]))].join() : "";
    h.up = { by, row, edit, refused: !drawn, looks };
    if (was?.looks !== looks) {
      flushSync(() => showTrial?.(drawn));
      const slots = lands ? h.slots : h.under;
      const linked = (drawn ?? detail).audio.clips.flatMap((c) => (c.clip && slots.has(c.clip) ? [c.id] : []));
      setCarry({ clips: slots, sounds: new Set(linked), from: lands ? Math.round(lands.start * fps) : home, line: null, refused: !drawn, at: h.at });
    }
    if (lands) h.at.set({ frame: Math.round(lands.start * fps), y: 0, row: (rowBox(lands.row)?.top ?? 0) - (rowBox(0)?.top ?? 0) });
    else h.at.set({ frame: home + by, y: LIFT, row: hand.dy });
  };
  /** Where the hand is: the row it is over, and the place there. */
  const follow = (h: NonNullable<typeof held.current>, hand: CarryHand) => {
    // Inside a scene there are no rows above.
    const row = hand.away || level.path.length ? 0 : rowUnder(h.rows, hand.y, h.up?.row ?? 0);
    if (row) return goUp(h, row, hand);
    // Over the drawer it would only be mentioned: the others close up again.
    const to = hand.away ? null : placeOf(h, hand);
    h.at.set({ frame: h.clips[h.grabbed]!.from + hand.by, y: LIFT });
    if (!h.up && to === h.to) return;
    if (h.up) settle();
    h.up = null;
    land(to);
  };
  /** Where the hand has them land now. A clip is drawn 2 px short of its end, so its middle on screen is a pixel early. */
  const placeOf = (h: NonNullable<typeof held.current>, hand: { frame: number; pxPerFrame: number }) => landingPlace(h.clips, h.slots, h.grabbed, hand.frame, 2 / hand.pxPerFrame);
  useCarry("clip", {
    lift: (id) => {
      const grabbed = clips.findIndex((c) => `clip:${c.key}` === id);
      if (grabbed < 0) return false;
      const key = clips[grabbed]!.key;
      const picked = new Set([...scenePicks, ...(pick?.kind === "scene" ? [pick.slot] : [])]);
      const slots = new Set(picked.has(key) ? clips.flatMap((c) => (picked.has(c.key) ? [c.key] : [])) : [key]);
      const under = new Set([...slots, ...placedLeaves(detail.shotsInOrder).flatMap((l) => (l.path?.some((p) => slots.has(p)) ? [...l.path, l.slot] : []))]);
      // The clips above that start over them go along (the rules').
      for (const s of detail.above ?? []) if (under.has(s.over)) under.add(s.slot);
      // An older edit's sounds are linked by its first change (the rules'): any move says which are.
      const other = clips.findIndex((c) => !slots.has(c.key));
      const made = other < 0 ? null : (moveEdit?.(key, other) ?? null);
      const linked: CompositionDetail = (made && drawEdit?.(made)) || detail;
      const sounds = new Set(linked.audio.clips.flatMap((c) => (c.clip && under.has(c.clip) ? [c.id] : [])));
      held.current = { clips, grabbed, slots, under, sounds, to: null, at: liveValue({ frame: clips[grabbed]!.from, y: LIFT }), rows: rowsAt(), up: null };
      land(null);
      return true;
    },
    move: (hand) => held.current && follow(held.current, hand),
    step: (by) => {
      const h = held.current;
      if (!h) return;
      const others = h.clips.flatMap((c, i) => (h.slots.has(c.key) ? [] : [i]));
      const stops = [...others.filter((i) => i < h.grabbed), null, ...others.filter((i) => i > h.grabbed)];
      const next = stops.indexOf(h.to) + by;
      if (next < 0 || next >= stops.length) return;
      h.at.set({ frame: land(stops[next]!), y: LIFT });
      const key = h.clips[h.grabbed]!.key;
      requestAnimationFrame(() => document.querySelector(`[data-clip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    },
    drop: (hand) => {
      const h = held.current;
      if (!h) return;
      if (hand) follow(h, hand);
      const made = h.up ? h.up.edit : h.to === null ? null : (moveEdit?.(h.clips[h.grabbed]!.key, h.to) ?? null);
      if (made) void edit(made);
      letGo();
    },
    back: letGo,
  });

  const { pickClip, retrimClip, retrimClipHead, tryEdge: tryEnd } = useClipEdges();

  /** Where a clip starts, moved: the one before it ends there. */
  const startMove = (c: TrackClip, from: number) => {
    const before = level.scenes[level.scenes.findIndex((x) => x.slot === c.key) - 1];
    return before && { slot: before.slot, edit: { do: "trimEnd", slot: before.slot, seconds: r3(Math.max(1 / fps, from / fps - before.start)) } satisfies HandEdit };
  };

  const moveClipStart = useStable((c: TrackClip, from: number) => {
    const move = startMove(c, from);
    if (!move) return;
    if (locked) return locked();
    // Held to a word, it lets go of it first.
    if (level.scenes.find((x) => x.slot === c.key)!.anchor) void run(() => api.setAnchor(name, { slot: c.key, word: null }));
    return edit(move.edit);
  });

  // An edge as it's dragged: the whole timeline drawn as it would be let go there, by the edit that would be sent.
  const { tryTrim } = host;
  const tryEdge = useStable((c: TrackClip, edge: ClipEdge, frame: number | null) => {
    if (edge !== "start" || frame === null || !tryTrim) return tryEnd(c, edge, frame);
    const move = startMove(c, frame);
    return !!move && tryTrim(frame === c.from ? null : move.edit, { slot: move.slot, end: "tail" });
  });

  const setJoint = useStable((c: TrackClip, change: SetSceneJoint) => run(() => api.setSceneJoint(name, c.key, change)));
  const enterClip = useStable((c: TrackClip) => enterScene?.(c.key));

  return (
    <ScenesDrop
      locked={locked}
      seconds={detail.seconds}
      onComposition={(inner) => void run(() => api.addComposition(name, inner, level?.holder?.slot))}
      onFiles={(files) => void bringIn?.bring(files, null, true)}
      onBlock={(block, second) => void run(async () => (await api.installHyperframesItem(name, block, second)).composition)}
    >
      <ClipRow
        clips={clips}
        selected={pick?.kind === "scene" ? pick.slot : null}
        picked={scenePicks}
        icon={Images}
        title="Scenes"
        onEnter={enterClip}
        menu={sceneMenu}
        onPick={pickClip}
        movable={!!moveEdit}
        onRetrim={retrimClip}
        onMoveStart={moveClipStart}
        onRetrimHead={retrimClipHead}
        onTry={tryTrim && tryEdge}
        onJoint={detail.source ? undefined : setJoint}
      />
      {(bringIn?.busy || bringIn?.said) && (
        <p role="status" className="pointer-events-none absolute inset-x-0 bottom-0 z-20 truncate bg-background/85 px-3 py-0.5 text-[12px] text-muted-foreground">
          {bringIn.busy ?? bringIn.said}
        </p>
      )}
    </ScenesDrop>
  );
};

export const scenesLaneDef: LaneDef = {
  id: "scenes",
  group: "scenes",
  label: "Scenes",
  pinned: true,
  height: 48,
  visible: () => true,
  empty: () => false,
  Rows: ScenesRows,
};

registerLane(scenesLaneDef);
