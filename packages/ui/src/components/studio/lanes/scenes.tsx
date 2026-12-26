import { useRef, useState, type DragEvent, type FC, type ReactNode } from "react";
import { Images } from "lucide-react";
import { api } from "@/lib/api";
import type { SetSceneJoint } from "@homestudio/contract/api";
import { cn } from "@/lib/utils";
import { droppedSecond, HYPERFRAMES_BLOCK_DRAG } from "@/lib/hyperframes";
import { useAxis } from "../../recipe-editor/timeline";
import { COMPOSITION_DRAG } from "../library";
import { ClipRow, type TrackClip, useStable } from "../tracks";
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
  const { name, detail, edit, run, fps, say: setSaid } = useStudio();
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

  const retrimClip = useStable((c: TrackClip, to: number) => edit({ do: "trimEnd", slot: c.key, seconds: (to - c.from) / fps }));

  const moveClipStart = useStable((c: TrackClip, from: number) => {
    const i = level.scenes.findIndex((x) => x.slot === c.key);
    const before = level.scenes[i - 1];
    if (!before) return;
    if (detail.source) return setSaid("A brought-in composition's scenes keep their lengths");
    // Held to a word, it lets go of it first.
    if (level.scenes[i]!.anchor) void run(() => api.setAnchor(name, { slot: c.key, word: null }));
    return edit({ do: "trimEnd", slot: before.slot, seconds: r3(Math.max(1 / fps, from / fps - before.start)) });
  });

  const retrimClipHead = useStable((c: TrackClip, from: number) => host.retrimClipHead?.(c, from));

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
        clips={clips}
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
