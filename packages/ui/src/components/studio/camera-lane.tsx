import { memo, useMemo } from "react";
import { Trash2, Video } from "lucide-react";
import type { CompositionDetail, CompositionShot, CueElement } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { SHOT_SIZES } from "@homestudio/runtime/camera";
import { CAMERA_ACTION, CAMERA_VERBS, cameraWords } from "@homestudio/runtime/camera-track";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { useFraming } from "@/components/composition/FramingPanel";
import { useSceneSummary } from "./scene-case";
import { fmtSec } from "../recipe-editor/model";
import { regionNames, sceneAt, scenesOfTrack, trackOfScenes, type LaneAction } from "./camera";
import { ChoiceField, EaseField, NumberBox, TargetField } from "./cue-inspector";
import { MomentLane } from "./moment-lane";
import { BlendSlope } from "./blend-slope";
import { blendOf } from "./lanes";
import { useAxis } from "../recipe-editor/timeline";
import type { Moment, Patch } from "./moments";
import { actionsOf, cameraSpecs, clipCameras, type Action, type ScheduleSpec } from "./schedule";
import { Panel } from "./shell";
import { anchorWords, type VoiceWord, wordAtFrame } from "./words";

/**
 * The Camera lane (HomeStudio#98): camera actions, each a keyframe the camera moves to and holds
 * until the next. On a composition it's every scene's camera track applied after, end to end, edited
 * like a schedule (drag, ⌥ drag to copy, ⌘C ⌘V, ⌫); each scene keeps its own as zoom cues that every
 * format re-fits by shot size. On a recipe that films its camera in the picture, it's that track.
 */

const COLOR = "var(--chart-4)";

/** The composition's camera track as a schedule the lane edits: frame or wide, any subject. */
const AFTER: ScheduleSpec = { spec: { name: "camera", title: "Camera", type: { kind: "values", name: CAMERA_ACTION.name } }, type: CAMERA_ACTION, verbs: [...CAMERA_VERBS], subjects: null };

const momentOf = (a: LaneAction | Action, index: number, param: string, held?: string): Moment => {
  const words = cameraWords(a as LaneAction);
  const label = held ? `${words} · ${held}` : words;
  return { id: `${param}#${index}`, param, kind: "action", index, sec: a.t, action: a as Action, color: COLOR, title: held ? `${words}, held to ${held}` : words, edited: false, label };
};

const CAMERA_TARGET = { keys: new Set<string>(), schedules: [AFTER] };

/** A lane action's keyframe element in its scene: the camera zoom cue starting where it does. */
export function keyframeOf(detail: Pick<CompositionDetail, "shotsInOrder">, t: number): { slot: string; element: CueElement } | null {
  const scene = sceneAt(placedLeaves(detail.shotsInOrder), t);
  const element = scene?.elements.find((e) => e.props.camera !== undefined && e.props.hidden === undefined && Math.abs(scene.start + e.start - t) < 0.002);
  return scene && element ? { slot: scene.slot, element } : null;
}

/** Every scene's camera track on one row of the composition's timeline. `onPicked` is told the lane index picked, or null. */
export const CameraLane = memo(function CameraLane({
  detail,
  fps,
  words,
  seek,
  run,
  onPicked,
}: {
  detail: CompositionDetail;
  fps: number;
  /** The voice's words (HomeStudio#106): a keyframe let go on a word's edge is held to it. */
  words: VoiceWord[];
  seek: (frame: number) => void;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
  onPicked: (index: number | null) => void;
}) {
  // The scenes that play footage keep the camera, at any depth.
  const scenes = placedLeaves(detail.shotsInOrder);
  // Read again when the scenes change, not for a pick elsewhere on the page.
  const track = useMemo(() => trackOfScenes(scenes), [scenes]);
  const moments = useMemo(
    () =>
      track.map((a, i) => {
        const anchor = keyframeOf({ shotsInOrder: scenes }, a.t)?.element.anchor;
        return momentOf(a, i, "camera", anchor ? anchorWords(anchor) : undefined);
      }),
    [track, scenes],
  );
  const values = useMemo(() => ({ camera: track }), [track]);
  const write = (patch: Patch) => {
    const next = actionsOf(patch.camera) as LaneAction[];
    const was = new Set(track.map((a) => Math.round(a.t * fps)));
    void writeTrack(detail, run, next).then(async (written) => {
      // A keyframe moved onto a word's edge is held to that word.
      for (const a of next) {
        const frame = Math.round(a.t * fps);
        const hit = was.has(frame) ? null : wordAtFrame(words, frame, fps);
        const key = hit && written ? keyframeOf(written, a.t) : null;
        if (hit && key) await run(() => api.setAnchor(detail.name, { slot: key.slot, id: key.element.id, word: hit.word, edge: hit.edge }));
      }
    });
  };
  return (
    <MomentLane
      rowId="camera"
      title="Camera"
      icon={Video}
      hint="Each scene's camera, applied after: frame a region at a shot size, or go wide; each holds until the next or its scene's end. Every format re-fits the size to its own shape. Drag to move (⌥ to copy), ⌘C ⌘V to repeat at the playhead, ⌫ to take out"
      moments={moments}
      values={values}
      target={CAMERA_TARGET}
      write={write}
      frameOf={(sec) => Math.round(sec * fps)}
      secOf={(frame) => frame / fps}
      seek={(sec) => seek(Math.round(sec * fps))}
      onPicked={(ids) => onPicked(ids.length === 1 ? Number(ids[0]!.split("#")[1]) : null)}
      extra={<CameraSlopes detail={detail} scenes={scenes} track={track} run={run} />}
      holdOf={(m, next) => {
        const scene = sceneAt(scenes, m.sec);
        const end = scene ? scene.start + scene.seconds : m.sec;
        return next && next.sec < end ? next.sec : end;
      }}
    />
  );
});

/** Each key's blend as a slope under its diamond, from the track's previous value; its edge sets `data-blend`. A key with no blend (an old one) has none. */
function CameraSlopes({ detail, scenes, track, run }: { detail: CompositionDetail; scenes: CompositionShot[]; track: LaneAction[]; run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null> }) {
  const a = useAxis();
  return (
    <>
      {track.map((k, i) => {
        const key = keyframeOf({ shotsInOrder: scenes }, k.t);
        const blend = key ? blendOf(key.element) : undefined;
        if (!key || blend === undefined) return null;
        const scene = sceneAt(scenes, k.t)!;
        return (
          <BlendSlope
            key={`blend:${i}`}
            seconds={blend}
            max={Math.max(0.1, scene.start + scene.seconds - k.t)}
            pxPerSecond={a.pxPerFrame * a.fps}
            left={a.x(Math.round(k.t * a.fps))}
            top={30}
            height={10}
            color="var(--chart-4)"
            title={`Blends in over ${blend}s from the last key; drag its edge to change it`}
            onCommit={(v) => run(() => api.editElement(detail.name, { slot: key.slot, id: key.element.id, props: { blend: String(v) } }))}
          />
        );
      })}
    </>
  );
}

/** The lane's track written back: each scene it changes gets its own, in turn. */
export async function writeTrack(detail: CompositionDetail, run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>, track: LaneAction[]): Promise<CompositionDetail | null> {
  let last: CompositionDetail | null = detail;
  for (const change of scenesOfTrack(placedLeaves(detail.shotsInOrder), track)) last = await run(() => api.setCamera(detail.name, change.slot, change.actions));
  return last;
}

/** A camera action at the playhead, in the scene under it: frame its first region (or all) medium, or wide. */
export function addCamera(detail: CompositionDetail, run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>, time: number, verb: "frame" | "wide", regions: (slot: string) => string[]): void {
  const scene = sceneAt(placedLeaves(detail.shotsInOrder), time);
  if (!scene) return;
  const t = Math.round(Math.max(0, Math.min(scene.seconds, time - scene.start)) * 1000) / 1000;
  const action = verb === "wide" ? { t, do: "wide" } : { t, do: "frame", who: regions(scene.slot)[0] ?? "all", size: "medium" as const };
  void run(() => api.setCamera(detail.name, scene.slot, [...scene.camera, action]));
}

/** The picked camera action, field by field: what it does, to what, at what size, how it moves there and whether it follows. */
export function CameraInspector({
  detail,
  index,
  regions,
  busy,
  run,
}: {
  detail: CompositionDetail;
  index: number;
  /** The regions a scene's shot records, by slot: what it can frame. */
  regions: (slot: string) => string[];
  busy: boolean;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
}) {
  const leaves = placedLeaves(detail.shotsInOrder);
  const track = trackOfScenes(leaves);
  const action = track[index];
  const scene = action ? sceneAt(leaves, action.t) : undefined;
  // What its scene's data track measures, beside what its framing names.
  const data = useSceneSummary(detail.name, scene?.slot);
  const framing = useFraming(detail.name);
  if (!action || !scene) return null;
  // A library recording's people are P1 and on: the owner's names for them are said beside, in the picker and the chips.
  const names = regionNames(framing.data, scene.slot);
  const measured = new Set<string>(regions(scene.slot));
  for (const name of data.data?.regions ?? []) measured.add(name);
  const known = [...measured];
  const set = (change: Partial<LaneAction>) => {
    const next = { ...action, ...change } as LaneAction;
    for (const k of Object.keys(change) as (keyof LaneAction)[]) if (change[k] === undefined) delete next[k];
    void writeTrack(detail, run, track.map((a, i) => (i === index ? next : a)));
  };
  const size = action.size;
  return (
    <div className="pb-6" data-keeps-moments>
      <Panel
        title={<>Camera · {cameraWords(action)}</>}
        action={
          <Button size="xs" variant="ghost" className="hover:text-destructive" disabled={busy} onClick={() => void writeTrack(detail, run, track.filter((_, i) => i !== index))} title="Take it out (⌫ on the lane)">
            <Trash2 className="size-3" /> Remove
          </Button>
        }
      >
        <p className="text-muted-foreground">
          In {scene.slot} at {fmtSec(action.t - scene.start)}; it holds until the next one or the scene's end. Applied after as a zoom: each format re-fits its shot size to its own shape.
        </p>
        <div className="space-y-1">
          <span className="legend">Do</span>
          <ChoiceField value={action.do} options={[...CAMERA_VERBS]} onCommit={(v) => set(v === "wide" ? { do: v, who: "", size: undefined } : { do: v, who: action.who || known[0] || "all", size: size ?? "medium" })} />
        </div>
        {action.do === "frame" && (
          <>
            <div className="space-y-1">
              <span className="legend">Frames</span>
              <TargetField value={action.who} regions={[...known, "all"]} join="+" names={names} onCommit={(v) => set({ who: v || "all" })} />
            </div>
            <div className="space-y-1">
              <span className="legend">Shot size</span>
              <ChoiceField value={typeof size === "string" ? size : ""} options={Object.keys(SHOT_SIZES)} onCommit={(v) => set({ size: v as LaneAction["size"] })} />
              <NumberBox label="Share of the frame its box fills" value={typeof size === "number" ? size : SHOT_SIZES[(size ?? "medium") as keyof typeof SHOT_SIZES]} step={0.05} min={0.05} max={1} onCommit={(v) => set({ size: v })} />
            </div>
            <label className="flex items-center justify-between gap-2">
              <span className="legend">Follows its subject</span>
              <Switch size="sm" checked={action.follow !== false} onCheckedChange={(c) => set({ follow: c ? undefined : false })} aria-label="Follows its subject" />
            </label>
          </>
        )}
        <NumberBox label="Blend" unit="seconds" value={action.blend ?? (action.move !== undefined ? Math.round((action.move / 30 / (scene.rate || 1)) * 1000) / 1000 : 0.4)} step={0.1} min={0} max={30} onCommit={(v) => set({ blend: Math.round(v * 1000) / 1000, move: undefined })} />
        <div className="space-y-1">
          <span className="legend">Ease</span>
          <EaseField value={action.ease ?? ""} onCommit={(v) => set({ ease: v || undefined })} />
        </div>
      </Panel>
    </div>
  );
}

/**
 * A recipe's camera track filmed in the picture (a view parameter of the producer's `cameraAction`):
 * its keyframes on a Camera row of the recipe's page, edited as its schedule's actions are, with the
 * verbs the producer films. Null for a recipe without one.
 */
export function FilmedCameraLane({
  rowId,
  specs,
  valueTypes,
  values,
  write,
  frameOf,
  secOf,
  seek,
  end,
}: {
  rowId: string;
  specs: Parameters<typeof cameraSpecs>[0];
  valueTypes: Parameters<typeof cameraSpecs>[1];
  values: Record<string, unknown>;
  write: (patch: Patch) => void;
  frameOf: (sec: number) => number;
  secOf: (frame: number) => number;
  seek: (sec: number) => void;
  /** The clip's end, in seconds: where the last keyframe's hold ends. */
  end: number;
}) {
  const tracks = clipCameras(cameraSpecs(specs, valueTypes), values);
  if (tracks.length === 0) return null;
  const moments = tracks.flatMap((s) => actionsOf(values[s.spec.name]).map((a, i) => momentOf(a, i, s.spec.name)));
  return (
    <MomentLane
      rowId={rowId}
      title="Camera · filmed"
      icon={Video}
      hint={`The camera the producer moves in the picture (${tracks[0]!.verbs.join(", ")}): each keyframe holds until the next. It's a view: recording it again moves only what's seen. Drag to move, ⌘C ⌘V to repeat, ⌫ to take out`}
      moments={moments}
      values={values}
      target={{ keys: new Set(), schedules: tracks }}
      write={write}
      frameOf={frameOf}
      secOf={secOf}
      seek={seek}
      holdOf={(m, next) => (next && next.param === m.param ? next.sec : end)}
    />
  );
}
