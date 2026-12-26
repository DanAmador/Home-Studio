import { useRef, useState, type DragEvent, type FC, type ReactNode } from "react";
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
import { slotOf, toggleMore, writePick } from "../selection";
import { useStudio } from "../studio-context";
import { landingPlace, useCarry, useStudioDnd } from "../timeline-dnd";
import { useLaneHost } from "./host";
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

export const ScenesRows: FC<{ ctx: LaneContext }> = () => {
  const { name, detail, edit, run, fps, locked } = useStudio();
  const host = useLaneHost();
  const {
    clips = [],
    level = { path: [], scenes: [], holder: null, from: 0, to: 0 },
    pick,
    setPick,
    setSel,
    scenePicks,
    setScenePicks,
    sceneMenu,
    bringIn,
    moveEdit,
    drawEdit,
    showTrial,
    enterScene,
  } = host;

  // A clip carried along, the picked ones with it: the rows are drawn as letting go here would leave them, by the edit that
  // would be sent, and what is held goes with the hand. Only another landing place draws them again.
  const { setCarry } = useStudioDnd();
  const held = useRef<{ clips: readonly TrackClip[]; grabbed: number; slots: ReadonlySet<string>; under: ReadonlySet<string>; sounds: ReadonlySet<string>; to: number | null; at: SettableValue<{ frame: number; y: number }> } | null>(null);
  const LIFT = -3;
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
    held.current = null;
    showTrial?.(null);
    setCarry(null);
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
      // An older edit's sounds are linked by its first change (the rules'): any move says which are.
      const other = clips.findIndex((c) => !slots.has(c.key));
      const made = other < 0 ? null : (moveEdit?.(key, other) ?? null);
      const linked: CompositionDetail = (made && drawEdit?.(made)) || detail;
      const sounds = new Set(linked.audio.clips.flatMap((c) => (c.clip && under.has(c.clip) ? [c.id] : [])));
      held.current = { clips, grabbed, slots, under, sounds, to: null, at: liveValue({ frame: clips[grabbed]!.from, y: LIFT }) };
      land(null);
      return true;
    },
    move: (hand) => {
      const h = held.current;
      if (!h) return;
      h.at.set({ frame: h.clips[h.grabbed]!.from + hand.by, y: LIFT });
      // Over the drawer it would only be mentioned: the others close up again.
      const to = hand.away ? null : placeOf(h, hand);
      if (to !== h.to) land(to);
    },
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
      const to = hand ? placeOf(h, hand) : h.to;
      const made = to === null ? null : (moveEdit?.(h.clips[h.grabbed]!.key, to) ?? null);
      if (made) void edit(made);
      letGo();
    },
    back: letGo,
  });

  const endTrim = (c: TrackClip, to: number): HandEdit => ({ do: "trimEnd", slot: c.key, seconds: (to - c.from) / fps });
  const retrimClip = useStable((c: TrackClip, to: number) => edit(endTrim(c, to)));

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

  const retrimClipHead = useStable((c: TrackClip, from: number) => {
    const trim = host.headTrim?.(c, from);
    return trim ? edit(trim) : undefined;
  });

  // An edge as it's dragged: the whole timeline drawn as it would be let go there, by the edit that would be sent.
  const { tryTrim } = host;
  const tryEdge = useStable((c: TrackClip, edge: ClipEdge, frame: number | null) => {
    if (frame === null || !tryTrim) return tryTrim?.(null, null) ?? false;
    const same = frame === (edge === "tail" ? c.to : c.from);
    if (edge === "tail") return tryTrim(same ? null : endTrim(c, frame), { slot: c.key, end: "tail" });
    if (edge === "head") return tryTrim(same ? null : (host.headTrim?.(c, frame) ?? null), { slot: c.key, end: "head" });
    const move = startMove(c, frame);
    return !!move && tryTrim(same ? null : move.edit, { slot: move.slot, end: "tail" });
  });

  const setJoint = useStable((c: TrackClip, change: SetSceneJoint) => run(() => api.setSceneJoint(name, c.key, change)));
  const enterClip = useStable((c: TrackClip) => enterScene?.(c.key));

  const pickClip = useStable((c: TrackClip, more?: boolean) => {
    if (more) {
      const { picks, lead } = toggleMore(scenePicks, pick?.kind === "scene" ? pick.slot : null, c.key);
      setSel(writePick(lead ? { kind: "scene", slot: lead } : null));
      setScenePicks(picks);
      return;
    }
    setPick({ kind: "scene", slot: c.key });
  });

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
        selected={slotOf(pick)}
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
