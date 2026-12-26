import { Fragment, memo, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Diamond, Move, SquareMousePointer, Trash2 } from "lucide-react";
import type { CompositionDetail, CompositionShot } from "@homestudio/contract/api";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { fmtSec } from "../recipe-editor/model";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { useElementPicks } from "./element-editing";
import { flash, lanesOf, momentOf, movedValue, packed, probeScene, spanOf, stacked, type Moment, type MotionEntry, type SceneMotion } from "./motion";
import type { PlayerElement } from "./project-panels";
import { ItemMenu } from "./studio-toolbar";
import { TrackLabel, useStable } from "./tracks";
import { keysOf } from "./keys";

/** How long the player may take to register a scene's timeline before the rows stop waiting for it. */
const RETRIES = [0, 300, 1000, 2500, 5000];

const BAR = 5;
const GAP = 2;
/** The height of a part's name over its bars. */
const NAME = 11;

/**
 * The picked scene's motion on the composition's timeline, read from the player: a row of everything
 * it moves, and under it a lane per part of the scene with a bar per tween and per timed clip. A bar
 * takes the playhead to where it starts and picks what it moves, to edit in the inspector; a part's
 * name picks the part, and its right-click deletes it with what animates it. The tweens are edited in
 * the inspector, not here; the scene's labels are its moments, and one named like a seconds variable it
 * declares is a diamond to drag, which sets that variable on the scene (double-click puts it back).
 */
export const MotionRows = memo(function MotionRows({
  name,
  player,
  scene,
  fps,
  seek,
  run,
}: {
  name: string;
  player: PlayerElement | null;
  scene: CompositionShot;
  fps: number;
  seek: (frame: number) => void;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
}) {
  const motion = useSceneMotion(player, scene.slot);
  const picks = useElementPicks();
  const [open, setOpen] = useState(true);
  // Where a dropped moment is now, until the player that plays it there has been read.
  const [moved, setMoved] = useState<Record<string, number>>({});
  useEffect(() => setMoved((was) => (Object.keys(was).length ? {} : was)), [motion]);
  const inScene = useMemo(() => (motion?.entries ?? []).filter((e) => e.start <= scene.seconds + 1e-6), [motion, scene.seconds]);
  const lanes = useMemo(() => lanesOf(inScene), [inScene]);
  // What each row of parts holds, laid out once for the motion read, not for every render a pick makes.
  const rowsOf = useMemo(
    () =>
      stacked(lanes).map((row) => {
        const laid = row.map((lane) => ({ lane, rows: packed(lane.entries), span: spanOf(lane) }));
        return { laid, depth: Math.max(...laid.map((l) => l.rows.length)), names: row.map((l) => `#${l.id || scene.slot}`) };
      }),
    [lanes, scene.slot],
  );
  const toFrame = (sec: number) => Math.round((scene.start + sec) * fps);
  // The handlers the memoized bars and parts are given: the same each render, reading what's current.
  const pick = useStable((e: MotionEntry) => {
    seek(toFrame(e.start));
    if (picks) return picks.pick(scene.slot, e.target);
    const win = player?.iframeElement?.contentWindow;
    if (win) flash(win, scene.slot, e.target);
  });
  const pickPart = useStable((id: string, from: number) => {
    seek(from);
    picks?.pick(scene.slot, `#${CSS.escape(id)}`);
  });
  const deletePart = useStable((id: string) => picks?.removeAt?.(scene.slot, `#${CSS.escape(id)}`));
  if (!motion || inScene.length === 0) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <Row
        h={28}
        label={
          <button type="button" onClick={() => setOpen((o) => !o)} className="block size-full text-left" aria-expanded={open}>
            <TrackLabel icon={Move} hint="What the scene's script moves, read from its timeline as it plays: a bar per tween, and per timed clip. Press one to go there and see what it moves">
              <span className="inline-flex items-center gap-1">
                <Chevron className="size-3" /> Motion · {scene.slot} <span className="tc text-muted-foreground">{inScene.length}</span>
              </span>
            </TrackLabel>
          </button>
        }
      >
        <Bars entries={inScene} rows={1} start={scene.start} fps={fps} onPick={pick} />
        {motion.labels.filter((l) => l.at <= scene.seconds).map((l) => {
          const m = momentOf(l.name, scene.variables, scene.values);
          const at = moved[l.name] ?? l.at;
          const set = (value: number | null) => void run(() => api.setVariables(name, { slot: scene.slot, values: { [l.name]: value } }));
          return (
            <LabelMark
              key={l.name}
              name={l.name}
              moment={m}
              at={at}
              toFrame={toFrame}
              onSeek={seek}
              onMove={
                m &&
                ((delta) => {
                  const value = movedValue(m, delta);
                  if (value === m.value) return;
                  setMoved((x) => ({ ...x, [l.name]: at + (value - m.value) }));
                  set(value);
                })
              }
              onReset={m && m.value !== m.base ? () => set(null) : undefined}
            />
          );
        })}
      </Row>
      {open &&
        rowsOf.map(({ laid, depth, names }, r) => {
          return (
            <Row key={`${r}:${names.join(" ")}`} h={NAME + 4 + depth * (BAR + GAP) + 4} label={<div className="tc flex h-full items-center truncate pl-8 pr-3 text-[12px] text-muted-foreground" title={`What moves under ${names.join(", ")}`}>{names.join(" · ")}</div>}>
              {laid.map(({ lane, rows, span }, i) => (
                <Fragment key={`${i}:${lane.id}`}>
                  <Part
                    name={`#${lane.id || scene.slot}`}
                    id={lane.id}
                    from={toFrame(span.from)}
                    to={toFrame(span.to)}
                    picked={!!lane.id && picks?.pickedId === lane.id}
                    onPick={picks && lane.id ? pickPart : undefined}
                    onDelete={picks?.removeAt && lane.id ? deletePart : undefined}
                  />
                  <Bars entries={lane.entries} rows={rows} start={scene.start} fps={fps} onPick={pick} top={NAME + 4} />
                </Fragment>
              ))}
            </Row>
          );
        })}
    </>
  );
});

/**
 * One part of the scene in a row it may share: a faint band over the time it moves, its name at the band's start
 * (its bars follow it, a sibling).
 * The name picks the part on the picture (`onPick`) and its right-click deletes it (`onDelete`); picked, it's lit.
 */
const Part = memo(function Part({
  name,
  id,
  from,
  to,
  picked,
  onPick: pickPart,
  onDelete: deletePart,
}: {
  name: string;
  /** The part's id, which `onPick` (told too the frame it starts on) and `onDelete` are given. */
  id: string;
  from: number;
  to: number;
  picked?: boolean;
  onPick?: (id: string, from: number) => void;
  onDelete?: (id: string) => void;
}) {
  const a = useAxis();
  const onPick = pickPart && (() => pickPart(id, from));
  const onDelete = deletePart && (() => deletePart(id));
  const label = (
    <button
      type="button"
      disabled={!onPick}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onPick}
      title={onPick ? `Pick ${name} to edit it` : name}
      className={cn("tc pointer-events-auto absolute left-1 top-0 rounded-sm px-0.5 text-[12px] leading-[11px] outline-none", picked ? "bg-primary/25 text-primary" : "text-muted-foreground", onPick && "hover:text-foreground")}
    >
      {name}
    </button>
  );
  const items = [
    ...(onPick ? [{ id: "pick", label: `Edit ${name}`, icon: SquareMousePointer, run: onPick }] : []),
    ...(onDelete ? [{ id: "delete", label: `Delete ${name}`, icon: Trash2, keys: keysOf("delete"), danger: true, apart: true, run: onDelete }] : []),
  ];
  return (
    <div className={cn("pointer-events-none absolute inset-y-0.5 rounded-sm", picked ? "bg-primary/10 ring-1 ring-primary/50" : "bg-white/[0.03]")} style={{ left: a.x(from), width: Math.max(4, a.x(to) - a.x(from)) }}>
      <ItemMenu items={items}>{label}</ItemMenu>
    </div>
  );
});

/** Bars for entries: in one row, or in the rows `packed` laid out, from `top`. */
const Bars = memo(function Bars({ entries, rows, start, fps, onPick, top: from = 5 }: { entries: MotionEntry[]; rows: number | MotionEntry[][]; start: number; fps: number; onPick: (e: MotionEntry) => void; top?: number }) {
  const a = useAxis();
  const span = useViewSpan();
  const toFrame = (sec: number) => Math.round((start + sec) * fps);
  const laid = typeof rows === "number" ? [entries] : rows;
  return (
    <>
      {laid.flatMap((row, r) =>
        row.map((e, i) => {
          // Only the bars in view (a screen either side); the key is its place in its row, so scrolling doesn't draw the others again.
          if (span.to !== Infinity && !inSpan(a, span, toFrame(e.start), toFrame(e.start + e.duration))) return null;
          const x0 = a.x(toFrame(e.start));
          const w = Math.max(3, a.x(toFrame(e.start + e.duration)) - x0);
          const top = typeof rows === "number" ? 10 : from + r * (BAR + GAP);
          return (
            <button aria-label={`Pick ${e.target}`}
              key={`${r}:${i}`}
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={() => onPick(e)}
              title={`${e.target}${e.count > 1 ? ` +${e.count - 1}` : ""} · ${e.props.join(", ") || "set"} · ${fmtSec(e.start)}${e.duration > 0 ? `–${fmtSec(e.start + e.duration)}` : ""}`}
              className={cn("absolute rounded-[2px] opacity-80 outline-none transition-opacity hover:opacity-100 hover:ring-1 hover:ring-white/70", e.kind === "clip" ? "bg-chart-2" : "bg-chart-4")}
              style={{ left: x0, width: w, top, height: BAR }}
            />
          );
        }),
      )}
    </>
  );
});

/** A moment the scene's timeline names (a GSAP label): a diamond to drag when it's a seconds variable's, else a mark to go to. */
function LabelMark({
  name,
  moment,
  at,
  toFrame,
  onSeek,
  onMove,
  onReset,
}: {
  name: string;
  moment: Moment | null;
  at: number;
  toFrame: (sec: number) => number;
  onSeek: (frame: number) => void;
  onMove?: ((delta: number) => void) | null;
  onReset?: () => void;
}) {
  const a = useAxis();
  const [drag, setDrag] = useState<{ x0: number; delta: number } | null>(null);
  const live = at + (drag?.delta ?? 0);
  const edited = moment !== null && moment.value !== moment.base;
  const title = moment
    ? `${moment.title} · ${fmtSec(moment.value + (drag?.delta ?? 0))}${edited ? ` (was ${fmtSec(moment.base)})` : ""}`
    : `${name} · f${toFrame(at)}`;
  return (
    <button aria-label={moment ? moment.title : name}
      type="button"
      title={title}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (!onMove) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ x0: e.clientX, delta: 0 });
      }}
      onPointerMove={(e) => drag && setDrag({ ...drag, delta: (e.clientX - drag.x0) / a.pxPerFrame / a.fps })}
      onPointerUp={() => {
        if (drag && Math.abs(drag.delta) > 0.5 / a.fps) onMove?.(drag.delta);
        else onSeek(toFrame(at));
        setDrag(null);
      }}
      onDoubleClick={onReset}
      className={cn("absolute top-1/2 grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center outline-none", onMove && "cursor-ew-resize")}
      style={{ left: a.x(toFrame(live)), zIndex: 2 }}
    >
      <Diamond className={cn("size-3.5 transition-transform hover:scale-125", moment ? "fill-primary text-black/60" : "fill-muted-foreground text-muted-foreground", edited && "ring-2 ring-primary/40 rounded-sm", drag && "scale-125")} />
    </button>
  );
}

/** A scene's motion, read again from each player that takes over (every edit makes one); null until its timeline is there. */
function useSceneMotion(player: PlayerElement | null, slot: string): SceneMotion | null {
  const [motion, setMotion] = useState<SceneMotion | null>(null);
  useEffect(() => {
    const win = player?.iframeElement?.contentWindow;
    if (!win) return;
    let done = false;
    const timers = RETRIES.map((ms) =>
      setTimeout(() => {
        if (done) return;
        try {
          const read = probeScene(win, slot);
          if (read) {
            done = true;
            setMotion(read);
          }
        } catch {
          // A player gone, or a page that isn't ours to read: nothing to show.
        }
      }, ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [player, slot]);
  return motion;
}
