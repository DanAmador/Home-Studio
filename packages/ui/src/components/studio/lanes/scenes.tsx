import { useMemo, useRef, useState, type DragEvent, type FC, type ReactNode } from "react";
import { Images } from "lucide-react";
import { api } from "@/lib/api";
import type { SetSceneJoint } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { cn } from "@/lib/utils";
import { droppedSecond, HYPERFRAMES_BLOCK_DRAG } from "@/lib/hyperframes";
import { useAxis } from "../../recipe-editor/timeline";
import { COMPOSITION_DRAG } from "../library";
import { clipsInOrder, orderAfterMove } from "@homestudio/contract/hand-edits";
import { ClipRow, type TrackClip, useLanded, useStable } from "../tracks";
import { r3 } from "../composition-helpers";
import { slotOf, toggleMore, writePick } from "../selection";
import { useStudio } from "../studio-context";
import { useLaneHost } from "./host";
import { registerLane, type LaneContext, type LaneDef } from "../lanes";

function ScenesDrop({
  editable,
  seconds,
  onComposition,
  onFiles,
  onBlock,
  children,
}: {
  editable: boolean;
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
        const what = editable ? carried(e) : null;
        if (!what) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        const at = what === "block" ? secondAt(e.clientX) : null;
        setOver({ words: at === null ? "Let go to put it in at the end" : `Let go to put the block in at ${at.toFixed(2)} s`, at });
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(e) => {
        const what = editable ? carried(e) : null;
        if (!what) return;
        e.preventDefault();
        setOver(null);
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
  const { name, detail, run, fps, say: setSaid } = useStudio();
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
    onWord,
    enterScene,
  } = host;

  const [movedOrder, setMovedOrder] = useState<string[] | null>(null);
  const orderKey = clips.map((c) => c.key).join("\n");
  const landedOrder = useLanded(() => setMovedOrder(null), [orderKey]);

  const reorderClip = useStable((c: TrackClip, to: number) => {
    if (!reorder) return;
    const picked = new Set([...scenePicks, ...(pick?.kind === "scene" ? [pick.slot] : [])]);
    const order = clips.map((x) => x.key);
    const next = detail.source ? null : orderAfterMove(order, c.key, to, picked);
    const result: unknown = reorder(c.key, to);
    if (!next) return;
    setMovedOrder(next);
    landedOrder.hold(result instanceof Promise ? result : new Promise((r) => setTimeout(r, 2500, true)));
  });

  const shownClips = useMemo(() => (movedOrder ? clipsInOrder(clips, movedOrder) : clips), [clips, movedOrder]);

  const retrimClip = useStable((c: TrackClip, to: number) => {
    const i = level.scenes.findIndex((x) => x.slot === c.key);
    const next = level.path.length === 0 ? level.scenes[i + 1] : undefined;
    const hit = onWord ? onWord(to) : null;
    if (hit && next) return run(() => api.setAnchor(name, { slot: next.slot, word: hit.word, edge: hit.edge }));
    return run(() => api.setSceneLength(name, c.key, (to - c.from) / fps));
  });

  const moveClipStart = useStable((c: TrackClip, from: number) => {
    const i = level.scenes.findIndex((x) => x.slot === c.key);
    const before = level.scenes[i - 1];
    if (!before) return;
    const hit = level.path.length === 0 && onWord ? onWord(from) : null;
    if (hit) return run(() => api.setAnchor(name, { slot: c.key, word: hit.word, edge: hit.edge }));
    if (!detail.source)
      return (async () => {
        if (level.scenes[i]!.anchor && !(await run(() => api.setAnchor(name, { slot: c.key, word: null })))) return null;
        return run(() => api.setSceneLength(name, before.slot, r3(Math.max(1 / fps, from / fps - before.start))));
      })();
    setSaid("A brought-in composition's scenes keep their lengths: let the edge go on a word to hold it there");
  });

  const retrimClipHead = useStable((c: TrackClip, from: number) => {
    if (host.retrimClipHead) return host.retrimClipHead(c, from);
    const s = level.scenes.find((x) => x.slot === c.key);
    if (!s) return;
    const first = s.scenes ? (placedLeaves(detail.shotsInOrder).find((l) => l.path?.includes(s.slot)) ?? s) : s;
    return run(() => api.setHead(name, s.slot, r3(Math.max(0, first.head + ((from - c.from) / fps) * (first.rate || 1)))));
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
      editable={!detail.source}
      seconds={detail.seconds}
      onComposition={(inner) => void run(() => api.addComposition(name, inner, level?.holder?.slot))}
      onFiles={(files) => void bringIn?.bring(files, null, true)}
      onBlock={(block, second) => void run(async () => (await api.installHyperframesItem(name, block, second)).composition)}
    >
      <ClipRow
        clips={shownClips}
        selected={slotOf(pick)}
        picked={scenePicks}
        icon={Images}
        title="Scenes"
        onEnter={enterClip}
        menu={sceneMenu}
        onPick={pickClip}
        onReorder={detail.source || !reorder ? undefined : reorderClip}
        onRetrim={retrimClip}
        onMoveStart={moveClipStart}
        onRetrimHead={detail.source ? undefined : retrimClipHead}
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
