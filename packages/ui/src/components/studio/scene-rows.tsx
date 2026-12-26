import { memo, useMemo } from "react";
import { Sparkles } from "lucide-react";
import type { CompositionDetail, CompositionShot, Footage } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { useAxis } from "../recipe-editor/timeline";
import { statusOf } from "@/lib/films";
import { useCaseRuns } from "./case-runs";
import { footageOf, type Run } from "./composition-helpers";
import { MomentLane } from "./moment-lane";
import { momentsOf, paletteOf, targetOf } from "./moments";
import { useSceneCase, useSceneEvents, type SceneCase } from "./scene-case";
import { TickRow } from "./tracks";

/**
 * The picked scene's own rows on the composition's timeline: the moments its case's settings set (a
 * hop, a shot, the face-off) and its schedule's actions, as diamonds to drag, copy and paste, which
 * is the same edit as typing them in its Recipe panel; and what its footage's data track says happened. A setting is a second of the clip,
 * so it's drawn where the clip plays it in the scene.
 */
export const PickedSceneRows = memo(function PickedSceneRows({
  detail,
  scene,
  footage,
  run,
  seek,
  fps,
}: {
  detail: CompositionDetail;
  scene: CompositionShot;
  footage: Footage | undefined;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
  seek: (frame: number) => void;
  fps: number;
}) {
  const state = useSceneCase(detail, scene, footage, run);
  const c = state.state === "ready" ? state.scene : null;
  const happened = useSceneEvents(detail.name, scene.slot, footage?.producer ?? scene.producer, c?.recipe ?? null);
  const offset = happened.data?.clipOffset ?? 0;
  // How fast the scene plays its clip (HomeStudio#102): a clip second is (it − offset) ÷ rate into the scene.
  const rate = happened.data?.rate || scene.rate || 1;
  // A clip second's frame on the composition's axis, and back.
  const toFrame = (sec: number) => Math.round((scene.start + (sec - offset) / rate) * fps);
  const layout = c?.layout;
  const ticks = useMemo(
    () => happened.events.filter((e) => e.second >= 0 && e.second <= scene.seconds).map((e) => ({ frame: Math.round((scene.start + e.second) * fps), label: e.label, color: layout?.lane(e.subject)?.color, minor: e.minor })),
    [happened.events, scene.seconds, scene.start, fps, layout],
  );
  return (
    <>
      {c && <MomentsRow c={c} title={scene.slot} sceneStart={scene.start} sceneSeconds={scene.seconds} offset={offset} rate={rate} fps={fps} seek={seek} />}
      {ticks.length > 0 && <TickRow ticks={ticks} icon={Sparkles} title={`What happened · ${scene.slot}`} onSeek={seek} />}
    </>
  );
});

/**
 * Every scene's moments at once, one row each, on the composition's own axis: what the cut does end to end,
 * without picking each scene in turn. Off until it is asked for (the Moments button), because each row reads its
 * scene's case. The scene picked already has this row of its own, so it isn't drawn twice.
 */
export const AllMomentsRows = memo(function AllMomentsRows({ detail, picked, run, seek, fps }: { detail: CompositionDetail; picked: string | null; run: Run; seek: (frame: number) => void; fps: number }) {
  return (
    <>
      {placedLeaves(detail.shotsInOrder)
        .filter((s) => s.slot !== picked)
        .map((s) => (
          <SceneMoments key={s.slot} detail={detail} scene={s} run={run} seek={seek} fps={fps} />
        ))}
    </>
  );
});

/** One scene's moments row, reading its own case: a scene with none draws nothing. */
function SceneMoments({ detail, scene, run, seek, fps }: { detail: CompositionDetail; scene: CompositionShot; run: Run; seek: (frame: number) => void; fps: number }) {
  const footage = footageOf(detail, scene);
  const state = useSceneCase(detail, scene, footage, run);
  const c = state.state === "ready" ? state.scene : null;
  const happened = useSceneEvents(detail.name, scene.slot, footage?.producer ?? scene.producer, c?.recipe ?? null);
  const offset = happened.data?.clipOffset ?? 0;
  const rate = happened.data?.rate || scene.rate || 1;
  if (!c) return null;
  return <MomentsRow c={c} title={scene.slot} sceneStart={scene.start} sceneSeconds={scene.seconds} offset={offset} rate={rate} fps={fps} seek={seek} />;
}

function MomentsRow({ c, title, sceneStart, sceneSeconds, offset, rate, fps, seek }: { c: SceneCase; title: string; sceneStart: number; sceneSeconds: number; offset: number; rate: number; fps: number; seek: (frame: number) => void }) {
  const a = useAxis();
  const { last } = useCaseRuns(c.producer, c.ref);
  const toFrame = (sec: number) => Math.round((sceneStart + (sec - offset) / rate) * fps);
  const inScene = (sec: number) => (sec - offset) / rate >= -1e-6 && (sec - offset) / rate <= sceneSeconds + 1e-6;
  // `c` is made again each render; what it's made of isn't, so the moments are read again only when that changes.
  const { layout, specs, valueTypes, values, changed, entries } = c;
  const moments = useMemo(
    () =>
      // Each action as the case's last verify or film left it.
      momentsOf(layout, specs, valueTypes, values, changed, (s) => layout.words(s, values, entries).label)
        .map((m) => {
          const ran = m.kind === "action" && m.action ? statusOf(last, m.param, m.index, m.action) : undefined;
          return ran ? { ...m, status: ran.status, ...(ran.words ? { label: ran.words, title: `${ran.words} · ${m.title}` } : {}) } : m;
        })
        .filter((m) => (m.sec - offset) / rate >= -1e-6 && (m.sec - offset) / rate <= sceneSeconds + 1e-6),
    [layout, specs, valueTypes, values, changed, entries, last, offset, rate, sceneSeconds],
  );
  // A recipe with keys or a schedule shows the row even with none in the scene yet, to drop one on.
  if (moments.length === 0 && paletteOf(c.layout, c.specs, c.valueTypes, c.values, (s) => s.name, c.entries).length === 0) return null;
  return (
    <MomentLane
      rowId={`scene:${title}`}
      title={`Highlights · ${title}`}
      hint="The highlights its recipe's settings set, and each action of its schedule. Drag to move (⌥ to copy), ⇧ click or drag across to pick several, ⌘C ⌘V to repeat them at the playhead, ⌫ to take out. The footage changes once the case is saved and recorded again"
      moments={moments}
      values={c.values}
      target={targetOf(c.specs, c.valueTypes, c.values, c.entries)}
      write={c.setAll}
      frameOf={toFrame}
      secOf={(frame) => (frame / a.fps - sceneStart) * rate + offset}
      holds={inScene}
      seek={(sec) => seek(toFrame(sec))}
      minSec={offset}
    />
  );
}
