import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Layers, Plus, Video } from "lucide-react";
import type { CompositionDetail, CompositionShot, CueElement } from "@homestudio/contract/api";
import { joined } from "@homestudio/contract/hand-edits";
import { placedLeaves } from "@homestudio/contract/scenes";
import { cameraWords } from "@homestudio/runtime/camera-track";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { sceneAt, trackOfScenes, type CameraScene } from "./camera";
import { kindLook, packRows, type KindLook } from "./kinds";
import { ItemMenu, type MenuItem } from "./studio-toolbar";
import { useSnapPoints, useStudioDnd } from "./timeline-dnd";
import { cueWords, trimmedOut } from "./composition-helpers";
import { BlendSlope } from "./blend-slope";
import type { SceneLevel } from "./scene-level";
import { cueKey } from "./selection";
import { TrackLabel, type TrackCue } from "./tracks";
import { anchorWords } from "./words";
import type { KeyBinding } from "./use-studio-keys";
import type { LaneHost } from "./lanes/host";
import { RowSwitches } from "./row-switches";

/**
 * The composition studio's timeline lanes, described once and placed by `LaneStack` instead of by hand.
 * A lane says whether it's drawn at all (`visible`) and whether it has anything on it (`empty`); an empty
 * one that can be started from here folds into one quiet "+ Add" row at the bottom, the rest aren't drawn.
 * Text & effects and Camera make one Overlays group: shut (the default) it's one row of what's on them,
 * coloured by kind; open, each lane with all its editing.
 */

/** What a lane's rules read: the composition, its cues, and how the timeline is looked at. */
export interface LaneContext {
  detail: CompositionDetail;
  /** The cues on the timeline (the Camera lane's keyframes aren't among them). */
  cues: readonly TrackCue[];
  /** A scene has been gone into. */
  focus: boolean;
  /** "Show animation" is on. */
  animation: boolean;
  /** "Moments" is on: every scene's moments at once. */
  moments: boolean;
  /** A sound is being dragged over the page, so the Audio lane is drawn to take it. */
  soundOffered: boolean;
  /** "Show sound" inside a scene: the audio tracks and captions, which belong to the whole composition, drawn there too. */
  sound: boolean;
  /** How many cuts the source has, ranges and promoted (348); unsaid is none. */
  cuts?: number;
  /** Line kinds present in this composition's placed lines (`GET …/script/lines`). */
  lineKinds?: ReadonlySet<string>;
  /** What the page owns and lanes read. */
  host?: LaneHost;
}

/** What starting an empty lane does, from the "+ Add" row. */
export interface LaneAdd {
  label: string;
  hint: string;
  run: () => void;
}

export type LaneGroup = "scenes" | "tracks" | "overlays" | "audio" | "words" | "comments" | "advanced";

/** Placed shape of a lane on the timeline. */
export interface Lane {
  id: string;
  group: LaneGroup;
  label: string;
  /** Under the ruler with the pictures, staying while the rest scroll. */
  pinned?: boolean;
  height?: number;
  /** Drawn at all: Comment mode for "comments", scene focus or "Show animation" for "advanced". */
  visible: (ctx: LaneContext) => boolean;
  /** Nothing on it: folds into the "+ Add" row, or isn't drawn if it can't be started from there. */
  empty: (ctx: LaneContext) => boolean;
  render: (ctx: LaneContext) => ReactNode;
  /** How to start it while it's empty. */
  add?: LaneAdd;
}

/** One definition of a lane in one file, plugged into the timeline via `registerLane`. */
export interface LaneDef {
  id: string;
  group: LaneGroup;
  label: string;
  pinned?: boolean;
  height: number;
  visible: (ctx: LaneContext) => boolean;
  empty: (ctx: LaneContext) => boolean;
  Rows: React.FC<{ ctx: LaneContext }>;
  add?: (ctx: LaneContext) => LaneAdd | null;
  Inspector?: React.FC<{ ctx: LaneContext }>;
  keys?: KeyBinding[];
}

export type StudioLaneId = string;

// ---- registry

const registry: LaneDef[] = [];

/** Registers a lane definition in registration order. Re-registering replaces in-place. */
export function registerLane(def: LaneDef): void {
  const i = registry.findIndex((l) => l.id === def.id);
  if (i >= 0) registry[i] = def;
  else registry.push(def);
}

/** Unregisters a lane definition by id. */
export function unregisterLane(id: string): void {
  const i = registry.findIndex((l) => l.id === id);
  if (i >= 0) registry.splice(i, 1);
}

/** The registered lane definitions, in registration order. */
export function registeredLanes(): readonly LaneDef[] {
  return registry;
}

/** Clears all registered lanes (primarily for test isolation). */
export function clearRegisteredLanes(): void {
  registry.length = 0;
}

// ---- the rules, pure

/** Where each lane goes: under the ruler, in the rows, folded into "+ Add", or nowhere. In registration order. */
export function placeLanes(lanes: readonly (Lane | LaneDef)[], ctx: LaneContext): { pinned: Lane[]; body: Lane[]; folded: Lane[] } {
  const out = { pinned: [] as Lane[], body: [] as Lane[], folded: [] as Lane[] };
  for (const item of lanes) {
    if (!item.visible(ctx)) continue;
    const addAction = typeof item.add === "function" ? item.add(ctx) ?? undefined : item.add;
    const render = "Rows" in item ? ((c: LaneContext) => <item.Rows ctx={c} />) : item.render;
    const placed: Lane = {
      id: item.id,
      group: item.group,
      label: item.label,
      pinned: item.pinned,
      height: item.height,
      visible: item.visible,
      empty: item.empty,
      render,
      add: addAction,
    };
    if (item.empty(ctx)) {
      if (placed.add) out.folded.push(placed);
      continue;
    }
    (placed.pinned ? out.pinned : out.body).push(placed);
  }
  return out;
}

/** Lanes next to each other in the same group, together: an Overlays group is drawn as one. */
export function groupRuns(lanes: readonly Lane[]): { group: Lane["group"]; lanes: Lane[] }[] {
  const runs: { group: Lane["group"]; lanes: Lane[] }[] = [];
  for (const lane of lanes) {
    const last = runs[runs.length - 1];
    if (last && last.group === lane.group) last.lanes.push(lane);
    else runs.push({ group: lane.group, lanes: [lane] });
  }
  return runs;
}

/** Any scene has a camera keyframe: the scenes that play footage keep them, at any depth. */
export const hasCamera = (detail: CompositionDetail): boolean => placedLeaves(detail.shotsInOrder).some((s) => s.camera.length > 0);

/** Whether any scene, at any depth, has a block of the registry laid over it (HomeStudio#144): what puts the Blocks row on the timeline. */
export const hasOverlays = (detail: CompositionDetail): boolean => placedLeaves(detail.shotsInOrder).some((s) => !!s.overlays?.length);

/** A cue element's blend in seconds (`data-blend`); an old cue says none. */
export function blendOf(e: Pick<CueElement, "props">): number | undefined {
  const raw = e.props.blend;
  const v = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : undefined;
}

/**
 * The cues of `scenes` and of the scenes inside them, on the composition's axis in frames: what the Text & effects lane and
 * the Overlays show. A camera track's keyframes are the Camera lane's, and a cue trimmed out of its scene (hidden, or past its
 * end) is kept, not shown. The pieces of a text that runs over cuts are one, by its first piece's name. `badge` names the format a cue has its own box in.
 */
export function sceneCues(scenes: readonly CompositionShot[], fps: number, badge?: (e: CueElement) => string | undefined): TrackCue[] {
  const pieces = placedLeaves(scenes)
    .flatMap((s) => s.elements.filter((e) => e.props.camera === undefined && !trimmedOut(e, s)).map((e) => ({ s, e, from: s.start + e.start, to: s.start + Math.min(s.seconds, e.start + e.duration), pieceOf: e.pieceOf })))
    .map((p, i) => ({ ...p, i }));
  return joined(pieces)
    .sort(([a], [b]) => a!.i - b!.i)
    .map((text) => {
      const [{ s, e, from }, last] = [text[0]!, text.at(-1)!];
      const held = [e.anchor, last.e.anchorEnd].filter((x) => !!x);
      return {
        key: cueKey(s.slot, e.id),
        kind: e.kind,
        label: cueWords(e),
        from: Math.round(from * fps),
        to: Math.round(last.to * fps),
        badge: badge?.(e),
        blend: blendOf(e),
        anchored: held.length ? { words: held.map((x) => anchorWords(x)).join(" to "), off: held.some((x) => x.flag) } : undefined,
      };
    });
}

/**
 * The Overlays' blocks at a level (T2.1): `cues` (the level's, `sceneCues`) and the camera keyframes of the leaves under it.
 * A keyframe keeps its place on the whole Camera lane, which the lane and its inspector pick it by.
 */
export function levelBlocks(detail: CompositionDetail, level: SceneLevel, cues: readonly TrackCue[], fps: number): OverlayBlock[] {
  const blocks = overlayBlocks(cues, placedLeaves(detail.shotsInOrder), fps);
  if (level.path.length === 0) return blocks;
  const from = Math.round(level.from * fps);
  const to = Math.round(level.to * fps);
  return blocks.filter((b) => b.camera === undefined || (b.from >= from && b.from < to));
}

/** Whether any scene, at any depth, plays a library recording: what can have track bands under it (prep-recipes#161). */
export const hasRecordings = (detail: CompositionDetail): boolean => placedLeaves(detail.shotsInOrder).some((s) => !!s.recording);

/** The advanced lanes (motion, a scene's insides) are drawn inside a scene, or with "Show animation" on. */
export const showsAdvanced = (ctx: Pick<LaneContext, "focus" | "animation">): boolean => ctx.focus || ctx.animation;

/**
 * The lanes of the whole composition that aren't about one scene (its sound, its captions): drawn outside
 * a scene; inside one only with "Show sound" on, or while a sound is dragged in to put on a track.
 */
export const showsWhole = (ctx: Pick<LaneContext, "focus" | "sound" | "soundOffered">): boolean => !ctx.focus || ctx.sound || ctx.soundOffered;

/** What falls in the scene gone into, frames of the axis (all of it with none gone into): its cues and camera keys, not its neighbours'. */
export function inFocus<T extends { from: number; to: number }>(items: readonly T[], focus: { from: number; to: number } | null): T[] {
  return focus ? items.filter((x) => x.to > focus.from && x.from < focus.to) : [...items];
}

/** A block of the Overlays row: a cue, or a camera keyframe held until the next or its scene's end. Frames of the axis. */
export interface OverlayBlock {
  key: string;
  kind: string;
  label: string;
  from: number;
  to: number;
  /** A camera keyframe's place on the Camera lane. */
  camera?: number;
  /** Its blend in seconds, when it says one. */
  blend?: number;
}

/** The cues and the camera keyframes merged, in start order. */
export function overlayBlocks(cues: readonly TrackCue[], scenes: readonly (CameraScene & { elements?: readonly CueElement[] })[], fps: number): OverlayBlock[] {
  const track = trackOfScenes(scenes);
  const keys = track.map((a, i): OverlayBlock => {
    const scene = sceneAt(scenes, a.t);
    const end = scene ? scene.start + scene.seconds : a.t;
    const next = track[i + 1];
    const until = next && next.t < end ? next.t : end;
    const from = Math.round(a.t * fps);
    const el = scene?.elements?.find((e) => e.props.camera !== undefined && e.props.hidden === undefined && Math.abs(scene.start + e.start - a.t) < 0.002);
    return { key: `camera#${i}`, kind: "camera", label: cameraWords(a), from, to: Math.max(from + 1, Math.round(until * fps)), camera: i, blend: el && blendOf(el) };
  });
  const blocks = [...cues.map((c): OverlayBlock => ({ key: c.key, kind: c.kind, label: c.label, from: c.from, to: c.to, blend: c.blend })), ...keys];
  return blocks.sort((p, q) => p.from - q.from);
}

const CAMERA: KindLook = { label: "Camera", color: "var(--chart-4)", icon: Video };
/** How a block looks: its cue's kind, or the Camera lane's own colour for a keyframe. */
export const blockLook = (kind: string): KindLook => (kind === "camera" ? CAMERA : kindLook(kind));

// ---- remembered switches

/** A switch remembered in this browser; one that can't be read or written is just not remembered. */
export function useStoredFlag(key: string, initial = false): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? initial : v === "1";
    } catch {
      return initial;
    }
  });
  const set = (next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      // Not remembered.
    }
  };
  return [on, set];
}

// ---- drawing them

/** What the Overlays row shows while shut, and what a click on one of its blocks does. */
export interface OverlaysSummary {
  blocks: OverlayBlock[];
  isPicked: (b: OverlayBlock) => boolean;
  /** `more`: picked with ⇧ or ⌘. */
  onPick: (b: OverlayBlock, more: boolean) => void;
  /** What a right-click on a block offers. */
  menu?: (b: OverlayBlock) => MenuItem[] | null;
}

/** The lanes of one part of the timeline: `pinned` under the ruler, else the rows under them, Overlays as one group and "+ Add" last. */
export function LaneStack({ lanes, ctx, where, overlays }: { lanes: readonly (Lane | LaneDef)[]; ctx: LaneContext; where: "pinned" | "body"; overlays?: OverlaysSummary }) {
  const placed = placeLanes(lanes, ctx);
  if (where === "pinned") return placed.pinned.map((l) => <Fragment key={l.id}>{l.render(ctx)}</Fragment>);
  return (
    <>
      {groupRuns(placed.body).map((run) =>
        run.group === "tracks" ? (
          <TracksGroup key={`tracks:${ctx.detail.name}`} lanes={run.lanes} ctx={ctx} />
        ) : run.group === "overlays" && overlays ? (
          <OverlaysGroup key={`overlays:${run.lanes[0]!.id}`} lanes={run.lanes} ctx={ctx} summary={overlays} />
        ) : (
          run.lanes.map((l) => <Fragment key={l.id}>{l.render(ctx)}</Fragment>)
        ),
      )}
      {placed.folded.length > 0 && <AddRow lanes={placed.folded} />}
    </>
  );
}

const OPEN_KEY = "homestudio.studio.overlays-open";

/** Text & effects and Camera as one group (shadcn Collapsible): one read-only row shut, each lane open. */
function OverlaysGroup({ lanes, ctx, summary }: { lanes: Lane[]; ctx: LaneContext; summary: OverlaysSummary }) {
  const [open, setOpen] = useStoredFlag(OPEN_KEY, false);
  const names = lanes.map((l) => l.label).join(" and ");
  const trigger = (
    <CollapsibleTrigger asChild>
      <button
        type="button"
        className="flex h-full w-full items-center gap-1.5 px-3 text-left text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        title={open ? `Show ${names} as one row` : `Open ${names}, each on its own row to edit`}
      >
        {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
        <Layers className="size-3.5 shrink-0" />
        <span className="truncate">Overlays</span>
        {!open && <span className="tc ml-auto text-[12px] text-muted-foreground">{summary.blocks.length}</span>}
      </button>
    </CollapsibleTrigger>
  );
  // Shut, the text row's eye and lock stand beside the group's name; open, on the row itself.
  const label =
    !open && lanes.some((l) => l.id === "text") ? (
      <div className="flex h-full items-center pr-2">
        {trigger}
        <RowSwitches row="text" />
      </div>
    ) : (
      trigger
    );
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <div data-lane-group="overlays">
        {open ? <Row h={22} label={trigger} className="bg-card/40" /> : <OverlaysRow label={label} summary={summary} />}
        <CollapsibleContent>
          {lanes.map((l) => (
            <Fragment key={l.id}>{l.render(ctx)}</Fragment>
          ))}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

/** Blocks and the recording's track bands as one group: one bare "Tracks" row shut (the default, remembered per composition), each lane open. */
function TracksGroup({ lanes, ctx }: { lanes: Lane[]; ctx: LaneContext }) {
  const [open, setOpen] = useStoredFlag(`homestudio.studio.tracks-open:${ctx.detail.name}`, false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <div data-lane-group="tracks">
        <Row
          h={22}
          className="bg-card/40"
          label={
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex h-full w-full items-center gap-1.5 px-3 text-left text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                title="Tracks"
              >
                {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
                <span className="truncate">Tracks</span>
              </button>
            </CollapsibleTrigger>
          }
        />
        <CollapsibleContent>
          {lanes.map((l) => (
            <Fragment key={l.id}>{l.render(ctx)}</Fragment>
          ))}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

const ROW_H = 30;

/** The Overlays shut: every cue and camera keyframe on one row, overlapping ones in thinner strips. Read-only; a click picks. */
function OverlaysRow({ label, summary }: { label: ReactNode; summary: OverlaysSummary }) {
  const { blocks, isPicked, onPick, menu } = summary;
  // Their edges are still where a drag snaps to, with the lanes shut.
  const edges = useMemo(() => blocks.flatMap((b) => [b.from, b.to]), [blocks]);
  useSnapPoints("overlays", edges);
  const strips = useMemo(() => packRows(blocks, (b) => b), [blocks]);
  const stripH = Math.max(4, Math.floor((ROW_H - 6) / Math.max(1, strips.length)));
  // Only the blocks in view (a screen either side), and the picked ones wherever they are.
  const a = useAxis();
  const span = useViewSpan();
  const shown = strips.map((strip) => (span.to === Infinity ? strip : strip.filter((b) => inSpan(a, span, b.from, b.to) || isPicked(b))));
  return (
    <Row h={ROW_H} label={label} group="Overlays">
      {shown.map((strip, i) =>
        strip.map((b) => <OverlayButton key={b.key} block={b} on={isPicked(b)} top={3 + i * stripH} height={stripH - 1} showLabel={stripH >= 14} onPick={onPick} menu={menu} />),
      )}
    </Row>
  );
}

/** One block of the shut Overlays row: drawn again only when it's picked or let go, or the axis moves. */
const OverlayButton = memo(function OverlayButton({
  block: b,
  on,
  top,
  height,
  showLabel,
  onPick,
  menu,
}: {
  block: OverlayBlock;
  on: boolean;
  top: number;
  height: number;
  showLabel: boolean;
  onPick: OverlaysSummary["onPick"];
  menu: OverlaysSummary["menu"];
}) {
  const a = useAxis();
  const { justDragged } = useStudioDnd();
  const look = blockLook(b.kind);
  const Icon = look.icon;
  const left = a.x(b.from);
  return (
    <ItemMenu items={menu && (() => menu(b))}>
      <button
        type="button"
        aria-pressed={on}
        data-overlay-block={b.key}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => !justDragged() && onPick(b, e.shiftKey || e.metaKey || e.ctrlKey)}
        title={`${look.label}${b.label ? `: ${b.label}` : ""}`}
        className={cn(
          "absolute flex items-center gap-1 overflow-hidden rounded-[4px] px-1 text-[12px] font-medium text-black/85 outline-none transition-[filter]",
          on ? "z-10 ring-2 ring-foreground ring-offset-1 ring-offset-background" : "hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring",
        )}
        style={{ left, width: Math.max(6, a.x(b.to) - left), top, height, background: look.color }}
      >
        {b.blend !== undefined && <BlendSlope seconds={b.blend} max={b.blend} pxPerSecond={a.pxPerFrame * a.fps} height={height} color="rgb(0 0 0 / 0.75)" title={`Blends in over ${b.blend}s from the last one`} />}
        {showLabel && (
          <>
            <Icon className="size-3 shrink-0 opacity-75" />
            <span className="truncate">{b.label || look.label}</span>
          </>
        )}
      </button>
    </ItemMenu>
  );
});

/** The empty lanes, folded: one quiet row, each a button that starts it. */
function AddRow({ lanes }: { lanes: Lane[] }) {
  const a = useAxis();
  return (
    <Row h={26} className="border-b-0" label={<TrackLabel icon={Plus} hint="Lanes with nothing on them yet">Add</TrackLabel>}>
      <div className="sticky flex h-full w-max items-center gap-1 px-2 text-[12px] text-muted-foreground" style={{ left: a.gutter }}>
        {lanes.map((l, i) => (
          <Fragment key={l.id}>
            {i > 0 && <span className="text-muted-foreground">·</span>}
            <button type="button" onClick={l.add!.run} title={l.add!.hint} data-add-lane={l.id} className="rounded px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              {l.add!.label}
            </button>
          </Fragment>
        ))}
      </div>
    </Row>
  );
}

/** A sound file dragged over the page from outside it: true while it's over, false a moment after it leaves or drops. */
export function useFilesOver(watch: boolean): boolean {
  const [over, setOver] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!watch) return setOver(false);
    const stop = () => {
      if (timer.current) clearTimeout(timer.current);
      setOver(false);
    };
    const on = (e: DragEvent) => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
      setOver(true);
      if (timer.current) clearTimeout(timer.current);
      // dragover comes every few dozen ms while it's over the page; when it stops, it's gone.
      timer.current = setTimeout(() => setOver(false), 400);
    };
    window.addEventListener("dragover", on);
    window.addEventListener("drop", stop);
    window.addEventListener("dragend", stop);
    return () => {
      window.removeEventListener("dragover", on);
      window.removeEventListener("drop", stop);
      window.removeEventListener("dragend", stop);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [watch]);
  return over;
}
