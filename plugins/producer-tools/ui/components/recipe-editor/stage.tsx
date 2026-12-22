import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DataRow, ParameterSpec, RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import type { ProducerSummary, ShotDetail, ShotSummary } from "@homestudio/contract/api";
import { api, retryReach } from "@/lib/api";
import { runsOfTrue } from "@/lib/track";
import { useRecipeDoc, type Doc } from "@/components/recipe-editor/doc";
import type { DataEvent, EventKind, Runs, ShotData } from "@/components/recipe-editor/hints";
import type { Layout } from "@/components/recipe-editor/layout";
import { spansOf, type MarkKind, type Span } from "./marks/model";
import { regionTracks, smoothAll, type Tracks } from "./marks/camera";
import { usePictureView } from "./marks/picture";
import { useShotMarks, type MarksApi } from "./marks/useShotMarks";
import { FPS, keyFlags, momentFlags, problemsFor, toFrame, type Flag } from "@/components/recipe-editor/model";
import { usePlayhead, type PlayerLike } from "./monitor";
import { pointsFor, type GhostKeys } from "./plots";
import type { PropCtx } from "@/components/recipe-editor/props";
import { useSavedValues } from "@/components/recipe-editor/vary/saved";
import type { Guide } from "@/components/recipe-editor/timeline";
import { resetViewForRecipe, setView } from "./view";

/** What every part of the page reads: the recipe, the shot on the page and its data, the playhead and the marks. */
export interface StageCtx {
  doc: Doc;
  layout: Layout;
  shot: ShotSummary | null;
  detail: ShotDetail | undefined;
  data: ShotData;
  eventKinds: Record<string, EventKind>;
  fps: number;
  clipFrames: number;
  /** The timeline's length: the clip's length, or the shot's, or the last key's, whichever is longest. */
  axisFrames: number;
  /** The clip's end, when the recipe says how long it is. */
  endFrame: number | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  player: PlayerLike;
  marks: MarksApi;
  spans: Map<string, Span>;
  /** The regions the shot recorded, eased, by name: what a mark can follow. */
  tracks: Tracks;
  picture: { videoStyle: CSSProperties | undefined; overlay: ReactNode };
  markTool: MarkKind;
  setMarkTool: (k: MarkKind) => void;
  snapTargets: number[] | undefined;
  guides: Guide[];
  propCtx: PropCtx;
  keyFlagsOf: (spec: ParameterSpec) => Map<number, Flag[]>;
  momentFlagsOf: (spec: ParameterSpec) => Flag[];
  echoOf: (spec: ParameterSpec) => { runs: [number, number][]; label: string } | null;
  ghostKeysOf: (param: string) => GhostKeys[];
  ghostMomentsOf: (param: string) => { id: string; color: string; label: string; value: number }[];
  /** What is wrong in a lane: what check said, and keys outside the clip. */
  issuesOf: (lane: string) => { check: number; clip: number };
  selectKey: (lane: string, param: string | null, key: number | null) => void;
  /** The shot compared: its data is drawn dashed over the page's. */
  compare: { shot: ShotSummary | null; rows: DataRow[] };
}

/** Where the playhead was, so picking another shot keeps the moment you were looking at. */
export interface Resume {
  frame: number;
  playing: boolean;
}

/** A shot's detail and data track, once it has one. */
function useShotData(producer: string, shot: ShotSummary | null) {
  const detail = useQuery({ queryKey: ["shot", producer, shot?.id], queryFn: () => api.shot(producer, shot!.id), enabled: !!shot, staleTime: 60_000, retry: retryReach });
  const hasTrack = !!shot && shot.hasData && (detail.data?.columns.length ?? 0) > 0;
  const data = useQuery({ queryKey: ["data", producer, shot?.id], queryFn: () => api.data(producer, shot!.id), enabled: hasTrack, retry: retryReach });
  return { detail: detail.data, rows: data.data, loaded: !!shot && detail.data !== undefined && (!hasTrack || data.data !== undefined) };
}

const NO_ROWS: DataRow[] = [];

/** Everything a shot of the recipe on the page needs: its clip and data, the playhead, its marks and the property editors. The studio's take page builds on it too. */
export function useStage(doc: Doc, resume: RefObject<Resume>): StageCtx {
  const { producer, values, layout } = doc;
  const hints = layout.hints;
  const shot = useMemo(() => doc.shots.find((s) => s.id === doc.shotId) ?? null, [doc.shots, doc.shotId]);
  const compareShot = useMemo(() => doc.shots.find((s) => s.id === doc.compareId) ?? null, [doc.shots, doc.compareId]);
  const own = useShotData(producer.id, shot);
  const other = useShotData(producer.id, compareShot);
  const rows = own.rows ?? NO_ROWS;
  const columns = useMemo(() => own.detail?.columns ?? [], [own.detail]);
  const compare = useMemo(() => ({ shot: compareShot, rows: other.rows ?? NO_ROWS }), [compareShot, other.rows]);

  const fps = shot?.fps ?? FPS;
  const clipFrames = shot?.frames ?? 1;
  const endFrame = doc.seconds !== null ? Math.round(doc.seconds * fps) : null;
  const lastKey = Math.max(0, ...doc.specs.flatMap((s) => (s.type.kind === "times" && Array.isArray(values[s.name]) ? (values[s.name] as number[]) : [])));
  const axisFrames = Math.max(endFrame ?? 0, shot?.frames ?? 0, lastKey > 0 ? toFrame(lastKey + 1, fps) : 0) || 10 * fps;

  const videoRef = useRef<HTMLVideoElement>(null);
  // A still has no clip to play: the playhead only moves, as with no shot.
  const player = usePlayhead(videoRef, shot?.media === "clip", fps, clipFrames, axisFrames);
  const { seek } = player;

  // ---- events and marks: a mark pinned to an event shows once the data track (its events) is in
  const events = useMemo<DataEvent[]>(() => (own.loaded && hints.events ? hints.events(rows, columns) : []), [own.loaded, hints, rows, columns]);
  const data = useMemo<ShotData>(() => ({ columns, rows, events }), [columns, rows, events]);
  const marks = useShotMarks(producer.id, shot?.id ?? null);
  const spans = useMemo(() => spansOf(marks.marks, events, clipFrames), [marks.marks, events, clipFrames]);
  // The regions the shot recorded, eased, for marks that follow one.
  const tracks = useMemo(() => smoothAll(regionTracks(rows, shot?.width ?? 0, shot?.height ?? 0)), [rows, shot?.width, shot?.height]);
  const picture = usePictureView({
    tracks,
    videoRef,
    aspect: shot?.width && shot.height ? shot.width / shot.height : 16 / 9,
    frame: player.frame,
    marks: marks.marks,
    spans,
    selectedId: marks.selectedId,
    aim: marks.aim,
    onChange: marks.update,
  });
  const [markTool, setMarkTool] = useState<MarkKind>("zoom");

  // ---- picking up where the last shot left the playhead
  const startAt = useRef<Resume>({ ...resume.current });
  useEffect(() => {
    const v = videoRef.current;
    const go = () => {
      if (startAt.current.frame > 0) seek(startAt.current.frame);
      if (startAt.current.playing) void v?.play();
    };
    if (!shot || shot.media !== "clip") return go();
    if (!v) return;
    if (v.readyState >= 1) go();
    else v.addEventListener("loadedmetadata", go, { once: true });
    return () => v.removeEventListener("loadedmetadata", go);
    // Once, when the stage starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    resume.current = { frame: player.frame, playing: player.playing };
  }, [resume, player.frame, player.playing]);

  // ---- the global lane's moments run through every lane, as guides
  const global = layout.lane(layout.global);
  const guides = useMemo<Guide[]>(
    () => layout.guides.map((s) => ({ frame: toFrame(Number(values[s.name] ?? 0), fps), label: layout.words(s, values, doc.catalog.entries).short, color: global?.color ?? "var(--primary)" })),
    [layout, values, fps, doc.catalog.entries, global],
  );
  const snapTargets = useMemo(
    () => (doc.ui.snap ? [player.frame, ...events.filter((e) => !e.minor).map((e) => e.frame), ...guides.map((g) => g.frame)] : undefined),
    [doc.ui.snap, player.frame, events, guides],
  );

  // ---- what check and the data track say about each row
  const keyFlagsOf = useCallback((spec: ParameterSpec) => keyFlags((values[spec.name] as number[] | undefined) ?? [], problemsFor(doc.problems, spec.name), doc.seconds), [values, doc.problems, doc.seconds]);
  const momentFlagsOf = useCallback((spec: ParameterSpec) => momentFlags(Number(values[spec.name] ?? 0), problemsFor(doc.problems, spec.name), doc.seconds), [values, doc.problems, doc.seconds]);
  const echoOf = useCallback(
    (spec: ParameterSpec) => {
      const runs: Runs | null = layout.echo(spec, columns);
      return runs ? { runs: runsOfTrue(pointsFor(rows, runs.column, !runs.when)), label: runs.label } : null;
    },
    [layout, columns, rows],
  );
  const ghostKeysOf = useCallback(
    (p: string): GhostKeys[] => doc.ghosts.flatMap((g) => (Array.isArray(g.values[p]) ? [{ id: g.id, color: g.color, label: g.label, keys: g.values[p] as number[] }] : [])),
    [doc.ghosts],
  );
  const ghostMomentsOf = useCallback(
    (p: string) => doc.ghosts.flatMap((g) => (typeof g.values[p] === "number" ? [{ id: g.id, color: g.color, label: g.label, value: g.values[p] as number }] : [])),
    [doc.ghosts],
  );
  const issuesOf = useCallback(
    (laneId: string) => {
      const lane = layout.lane(laneId);
      let clip = 0;
      for (const s of lane?.keys ?? []) for (const fl of keyFlagsOf(s).values()) clip += fl.filter((f) => f.source === "clip").length;
      for (const s of lane?.moments ?? []) clip += momentFlagsOf(s).filter((f) => f.source === "clip").length;
      return { check: layout.problemsOf(laneId, doc.problems).length, clip };
    },
    [layout, doc.problems, keyFlagsOf, momentFlagsOf],
  );

  const { select: selectMark } = marks;
  const selectKey = useCallback(
    (lane: string, param: string | null, key: number | null) => {
      doc.select({ lane, param, key });
      selectMark(null);
    },
    [doc, selectMark],
  );
  // Picking a mark lets go of the key, so Delete means one thing.
  const markPicked = marks.selectedId;
  useEffect(() => {
    if (markPicked) doc.select({ lane: doc.sel.lane });
    // Only when a mark is picked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markPicked]);

  const saved = useSavedValues(producer.id);
  const propCtx = useMemo<PropCtx>(() => ({ catalog: doc.catalog, valueTypes: doc.valueTypes, hints, saved }), [doc.catalog, doc.valueTypes, hints, saved]);

  return {
    doc,
    layout,
    shot,
    detail: own.detail,
    data,
    eventKinds: hints.eventKinds ?? {},
    fps,
    clipFrames,
    axisFrames,
    endFrame,
    videoRef,
    player,
    marks,
    spans,
    tracks,
    picture,
    markTool,
    setMarkTool,
    snapTargets,
    guides,
    propCtx,
    keyFlagsOf,
    momentFlagsOf,
    echoOf,
    ghostKeysOf,
    ghostMomentsOf,
    issuesOf,
    selectKey,
    compare,
  };
}

