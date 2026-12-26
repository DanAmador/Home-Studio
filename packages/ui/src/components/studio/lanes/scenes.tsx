import { useRef, useState, type DragEvent, type FC, type ReactNode } from "react";
import { Images } from "lucide-react";
import { api } from "@/lib/api";
import type { SetSceneJoint } from "@homestudio/contract/api";
import type { HandEdit } from "@homestudio/contract/hand-edits";
import { cn } from "@/lib/utils";
import { droppedSecond, HYPERFRAMES_BLOCK_DRAG } from "@/lib/hyperframes";
import { useAxis } from "../../recipe-editor/timeline";
import { COMPOSITION_DRAG } from "../library";
import { ClipRow, type ClipEdge, type TrackClip, useStable } from "../tracks";
import { r3 } from "../composition-helpers";
import { slotOf, toggleMore, writePick } from "../selection";
import { useStudio } from "../studio-context";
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
    reorder,
    enterScene,
  } = host;

  const reorderClip = useStable((c: TrackClip, to: number) => reorder?.(c.key, to));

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
        onReorder={reorder && reorderClip}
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
