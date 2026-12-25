import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompositionSummary, ShowsAs } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { cn } from "@/lib/utils";
import { barsPath, binPeaks, compositionToPicture, isSound, labelHue, laneOf, LANES, pictureToComposition, rawWords, renderOf, rulerLabel, ticks, transcriptLines, turns, type Lane, type LineWord, type SceneTimes } from "./run-media";
import { recordingUrl } from "./run-view";
import { playerComposition } from "./RunMedia";

type Comps = readonly CompositionSummary[];

/** What the inspector shows: a cut of a composition (its seconds), or a whole recording (its own). */
export type InspectSpan = { kind: "cut"; source: string; cut: string | null; from: number; to: number } | { kind: "recording"; recording: string };

const ROW: Record<Lane | "ruler", number> = { ruler: 16, sound: 44, words: 30, who: 14, shots: 16, camera: 16 };
const LANE_WORD: Record<Lane, string> = { sound: "Sound", words: "Words", who: "Who said", shots: "Shots", camera: "Camera" };
const clock = (s: number) => {
  const m = Math.floor(Math.max(0, s) / 60);
  return `${m}:${(Math.max(0, s) - m * 60).toFixed(1).padStart(4, "0")}`;
};

interface Word {
  id: string;
  text: string;
  start: number;
  end: number;
  was?: [number, number];
}

/**
 * One timeline for any step on a cut or a recording (inspects-runs 475, 477): the draft (else the camera at that range, else the sound) beside
 * the transcript, and lanes below on the same playhead, zoomed to the whole span: the sound with its saved stretches (laughs) shaded, the
 * words (a moved first word solid where its voice starts, dashed where the transcriber had it), who said each, the planned shots and the
 * camera's keys. The step's own lane is lit, the lanes made before it greyed, the ones made after it left out. A word clicked seeks there.
 * It reads the store as it is now, not as the step left it.
 */
export function TimelineInspector({ span, shows, compositions }: { span: InspectSpan; shows: ShowsAs | null; compositions: Comps }) {
  const client = useQueryClient();
  const cut = span.kind === "cut" ? span : null;
  const source = cut?.source ?? null;

  // The voice and its words: a cut's through the voice-words read (heard, with the transcriber's times kept), a recording's from its transcript.
  const voiceWords = useQuery({ queryKey: ["voice-words", source, cut?.from, cut?.to], queryFn: () => api.voiceWords(source!, { from: cut!.from, to: cut!.to, heard: true }), enabled: !!cut, retry: false, staleTime: 30_000 });
  const scene0 = voiceWords.data?.scenes[0] ?? null;
  const voice = span.kind === "recording" ? span.recording : (scene0?.recording ?? null);
  const shift = scene0?.shift ?? 0;
  const rate = scene0?.rate ?? 1;
  // A second of the voice's recording on the timeline (at 1, one shift).
  const inShow = useCallback((s: number) => shift + s / rate, [shift, rate]);
  const tracks = useQuery({ queryKey: ["tracks", voice], queryFn: () => api.recordingTracks(voice!), enabled: !!voice, retry: retryReach, staleTime: 30_000 });
  const wordsTrack = tracks.data?.tracks.find((t) => t.kind === "words");
  const transcript = useQuery({ queryKey: ["track", voice, wordsTrack?.id], queryFn: () => api.recordingTrack(voice!, wordsTrack!.id), enabled: span.kind === "recording" && !!wordsTrack, retry: retryReach, staleTime: 60_000 });
  const who = useQuery({ queryKey: ["track", voice, "who-said"], queryFn: () => api.recordingTrack(voice!, "who-said"), enabled: !!voice && !!tracks.data?.tracks.some((t) => t.id === "who-said"), retry: false, staleTime: 30_000 });
  const peaks = useQuery({ queryKey: ["peaks", voice], queryFn: () => api.recordingPeaks(voice!), enabled: !!voice, retry: false, staleTime: Infinity });
  const spanQueries = (tracks.data?.queries ?? []).filter((q) => q.returns === "spans");
  const spans = useQueries({ queries: spanQueries.map((q) => ({ queryKey: ["track-query", voice, q.handle], queryFn: () => api.queryTracks(voice!, { handle: q.handle }), retry: false, staleTime: 60_000 })) });

  // The picture: a cut's newest render, else the camera scene under its start; a recording's own file when it is a video.
  const detail = useQuery({ queryKey: ["composition", source], queryFn: () => api.composition(source!), enabled: !!source, retry: retryReach, staleTime: 30_000 });
  const exports = useQuery({ queryKey: ["exports", "of", source], queryFn: () => api.exports({ composition: source!, limit: "500" }), enabled: !!source, retry: retryReach, staleTime: 10_000, refetchInterval: (q) => (q.state.data?.exports.some((e) => e.state === "queued" || e.state === "rendering") ? 4000 : false) });
  const draft = cut ? renderOf(exports.data?.exports ?? [], { cut: cut.cut, from: cut.from, to: cut.to }) : { done: null, making: null };
  const scenes = useMemo(() => (detail.data?.shotsInOrder ?? []) as (SceneTimes & { recording?: string | null; camera?: { t: number; size?: string; do?: string }[] })[], [detail.data]);
  const camScene = cut ? (scenes.find((s) => s.recording && !isSound(s.recording) && s.start <= cut.from + 1e-3 && s.start + s.seconds > cut.from) ?? null) : null;
  const shotsTrack = useQuery({ queryKey: ["track", camScene?.recording, "shots"], queryFn: () => api.recordingTrack(camScene!.recording!, "shots"), enabled: !!camScene?.recording, retry: false, staleTime: 10_000 });

  const seconds = span.kind === "recording" ? (peaks.data?.seconds ?? tracks.data?.seconds ?? 0) : 0;
  const view = cut ? { from: cut.from - 1, to: cut.to + 1 } : { from: 0, to: Math.max(1, seconds) };
  const inside = cut ? { from: cut.from, to: cut.to } : view;

  // The words on the timeline's seconds.
  const words: Word[] = useMemo(() => {
    if (cut) return (scene0?.words ?? []).map((w) => ({ ...w, start: inShow(w.start), end: inShow(w.end), ...(w.was ? { was: [inShow(w.was[0]), inShow(w.was[1])] as [number, number] } : {}) }));
    const t = transcript.data;
    return t?.kind === "words" ? t.transcript.words.map((w) => ({ id: w.id, text: w.text, start: w.start, end: w.end })) : [];
  }, [cut, scene0, inShow, transcript.data]);
  // A words step shows the words as transcribed; every later step as heard.
  const raw = rawWords(shows, span.kind);
  const placed = useMemo(() => (raw ? words.map((w) => (w.was ? { ...w, start: w.was[0], end: w.was[1], was: undefined } : w)) : words), [raw, words]);
  const whoTrack = who.data?.kind === "segments" ? who.data : null;
  const whoOf = useMemo(() => new Map((whoTrack?.segments ?? []).map((s) => [String(s.attrs?.word ?? ""), s.label] as const)), [whoTrack]);
  const labels = useMemo(() => [...new Set((whoTrack?.segments ?? []).map((s) => s.label))].sort(), [whoTrack]);
  const nameOf = (label: string) => whoTrack?.names.find((n) => n.id === label)?.name || label;
  const whoTurns = useMemo(() => turns((whoTrack?.segments ?? []).filter((s) => inShow(s.end) > view.from && inShow(s.start) < view.to).map((s) => ({ label: s.label, start: inShow(s.start), end: inShow(s.end) }))), [whoTrack, inShow, view.from, view.to]);
  const shots = useMemo(() => {
    const t = shotsTrack.data;
    if (!camScene || t?.kind !== "segments") return [];
    return t.segments.map((s) => ({ ...s, start: pictureToComposition(camScene, s.start), end: pictureToComposition(camScene, s.end) })).filter((s) => s.end > view.from && s.start < view.to);
  }, [shotsTrack.data, camScene, view.from, view.to]);
  const keys = useMemo(() => scenes.flatMap((s) => (s.camera ?? []).map((k) => ({ ...k, at: s.start + k.t }))).filter((k) => k.at >= view.from && k.at <= view.to), [scenes, view.from, view.to]);
  const bands = spanQueries.flatMap((q, i) => (spans[i]?.data?.spans ?? []).map((s) => ({ start: inShow(s.start), end: inShow(s.end), label: q.label ?? q.handle })).filter((s) => s.end > view.from && s.start < view.to));

  // The clock: the element that plays, and its seconds as the timeline's.
  const draftFile = draft.done?.file ?? null;
  const play: { src: string; video: boolean; toT: (e: number) => number; toE: (t: number) => number } | null = useMemo(() => {
    if (cut && draftFile) return { src: draftFile, video: true, toT: (e) => cut.from + e, toE: (t) => t - cut.from };
    if (cut && camScene?.recording && source) return { src: recordingUrl(source, camScene.recording), video: true, toT: (e) => pictureToComposition(camScene, e), toE: (t) => compositionToPicture(camScene, t) };
    const comp = voice ? (source ?? playerComposition(voice, compositions)) : null;
    if (voice && comp) return { src: recordingUrl(comp, voice), video: !isSound(voice), toT: inShow, toE: (t) => (t - shift) * rate };
    return null;
  }, [cut, draftFile, camScene, source, voice, compositions, inShow, shift, rate]);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [t, setT] = useState(inside.from);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(600);
  const [scroll, setScroll] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFit(el.clientWidth));
    ro.observe(el);
    setFit(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const width = Math.max(200, Math.floor(fit) * zoom - (zoom === 1 ? 2 : 0));
  const pps = width / (view.to - view.from);
  const x = (s: number) => (s - view.from) * pps;
  // Zooming keeps the playhead in the middle of what shows.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, x(t) - el.clientWidth / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const m = media.current;
      if (!m || !play) return;
      const now = play.toT(m.currentTime);
      setT(now);
      const s = scroller.current;
      if (s && zoom > 1) {
        const px = x(now);
        if (px < s.scrollLeft || px > s.scrollLeft + s.clientWidth - 24) s.scrollLeft = px - 24;
      }
      if (now >= inside.to) m.pause();
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, play, zoom]);
  const seek = (s: number) => {
    const c = Math.min(view.to, Math.max(view.from, s));
    setT(c);
    if (media.current && play) media.current.currentTime = Math.max(0, play.toE(c));
  };
  const toggle = () => {
    const m = media.current;
    if (!m || !play) return;
    if (!m.paused) return m.pause();
    if (t < inside.from || t >= inside.to - 0.05) seek(inside.from);
    void m.play();
  };

  const make = useMutation({
    mutationFn: async (): Promise<unknown> => api.renderCutRange(source!, cut!.cut!, { quality: "draft" }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["exports", "of", source] }),
  });

  // Lanes: up to the step's own, which is lit; the ones before it greyed.
  const lit = laneOf(shows);
  // A recording on its own has no shots or camera keys: those belong to a composition's scenes.
  const shown = LANES.filter((l) => (!lit || LANES.indexOf(l) <= LANES.indexOf(lit)) && (cut || (l !== "shots" && l !== "camera")));
  const tops: Partial<Record<Lane, number>> = {};
  let y = ROW.ruler;
  for (const l of shown) {
    tops[l] = y;
    y += ROW[l] + 4;
  }
  const height = y;
  const bins = useMemo(() => (peaks.data ? binPeaks(peaks.data.peaks, peaks.data.perSecond, view.from - shift, view.to - shift, Math.max(10, Math.round(width / 3))) : null), [peaks.data, view.from, view.to, shift, width]);
  const visible = { from: view.from + scroll / pps, to: view.from + (scroll + fit) / pps };
  const current = placed.find((w) => t >= w.start && t < w.end) ?? null;
  const moved = !raw && placed.some((w) => w.was);

  // The transcript: the span's lines, or a recording's around the playhead.
  const lineWords: LineWord[] = useMemo(() => {
    const near = span.kind === "recording" ? placed.filter((w) => w.end > t - 60 && w.start < t + 90) : placed;
    return near.map((w) => ({ ...w, who: whoOf.get(w.id) ?? null }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placed, whoOf, span.kind, span.kind === "recording" ? Math.floor(t / 30) : 0]);
  const lines = useMemo(() => transcriptLines(lineWords), [lineWords]);
  const textBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = textBox.current;
    const el = box?.querySelector<HTMLElement>("[data-now]");
    if (!box || !el) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 24) box.scrollTop = top - 24;
  }, [current?.id]);

  const loading = voiceWords.isLoading || tracks.isLoading || detail.isLoading;
  const tall = !!draftFile && (draft.done?.height ?? 0) > (draft.done?.width ?? 0);

  return (
    <section className="space-y-3" aria-label="Timeline">
      <div className={cn("grid gap-3", play?.video ? "md:grid-cols-[auto_minmax(0,1fr)]" : "")}>
        {play?.video ? (
          <div className="space-y-1">
            <video
              ref={media}
              key={play.src}
              src={play.src}
              controls
              playsInline
              preload="metadata"
              className={cn("rounded-md bg-black", tall ? "mx-auto h-[min(340px,60vh)] w-auto" : "max-h-[340px] w-full md:w-[420px]")}
              onLoadedMetadata={(e) => {
                e.currentTarget.currentTime = Math.max(0, play.toE(inside.from));
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onSeeked={(e) => setT(play.toT(e.currentTarget.currentTime))}
            />
            <p className="tc text-[12px] text-muted-foreground">
              {draftFile ? `Its draft${draft.done?.format ? `, ${draft.done.format}` : ""}` : camScene ? "The camera at this range, as filmed: no draft yet" : "The recording"}
            </p>
            {cut?.cut && !draftFile && (draft.making ? <p className="tc text-[12px] text-primary">Making a draft{draft.making.progress ? ` · ${Math.round(draft.making.progress.percent)} %` : "…"}</p> : <Button size="xs" variant="outline" disabled={make.isPending} onClick={() => make.mutate()}>Make a draft</Button>)}
            {make.error && <p className="text-[12px] text-destructive">{explain(make.error).detail}</p>}
          </div>
        ) : (
          play && <audio ref={media} key={play.src} src={play.src} preload="metadata" className="hidden" onLoadedMetadata={(e) => { e.currentTarget.currentTime = Math.max(0, play.toE(inside.from)); }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={(e) => setT(play.toT(e.currentTarget.currentTime))} />
        )}
        <div className="min-w-0 space-y-1">
          <p className="legend">Transcript{span.kind === "recording" ? " · around the playhead" : ""}</p>
          <div ref={textBox} className="relative max-h-[340px] space-y-1.5 overflow-y-auto rounded-md border bg-background/40 p-2 text-[13px] leading-relaxed">
            {lines.length === 0 && <p className="text-xs text-muted-foreground">{loading || transcript.isLoading ? "Reading the words…" : "No words here."}</p>}
            {lines.map((line, i) => (
              <p key={`${line.words[0]!.id}-${i}`} className="flex gap-2">
                <span className="tc w-16 shrink-0 pt-0.5 text-[12px] text-muted-foreground" title={line.who ?? "nobody said"}>
                  {line.who && <span className="mr-1 inline-block size-2 rounded-full" style={{ background: `hsl(${labelHue(line.who, labels)} 70% 55%)` }} />}
                  {line.who && nameOf(line.who)}
                  <span className={cn(line.who && "block")}>{clock(line.words[0]!.start - inside.from)}</span>
                </span>
                <span className="min-w-0">
                  {line.words.map((w) => (
                    <button key={w.id} type="button" data-now={current?.id === w.id ? "" : undefined} onClick={() => seek(w.start + Math.min(0.05, (w.end - w.start) / 2))} className={cn("rounded-sm px-px text-left hover:bg-accent", current?.id === w.id && "bg-primary/30")} title={`${clock(w.start - inside.from)}`}>
                      {w.text}{" "}
                    </button>
                  ))}
                </span>
              </p>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" onClick={toggle} disabled={!play}>
          {playing ? "Pause" : "Play"}
        </Button>
        <span className="tc text-[12px] text-muted-foreground">
          {clock(t - inside.from)} of {clock(inside.to - inside.from)}
          {cut ? " · 0:00 is the cut's start" : ""}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Button size="xs" variant="ghost" onClick={() => setZoom((z) => Math.max(1, z / 2))} disabled={zoom <= 1} aria-label="Zoom out">−</Button>
          <span className="tc w-10 text-center text-[12px] text-muted-foreground">{zoom === 1 ? "whole" : `${zoom}×`}</span>
          <Button size="xs" variant="ghost" onClick={() => setZoom((z) => Math.min(span.kind === "recording" ? 256 : 16, z * 2))} aria-label="Zoom in">+</Button>
        </span>
      </div>

      <div className="flex">
        <div className="relative w-16 shrink-0" style={{ height }}>
          {shown.map((l) => (
            <span key={l} className={cn("tc absolute left-0 text-[12px] leading-[14px]", l === lit ? "font-medium text-primary" : "text-muted-foreground")} style={{ top: tops[l]! + ROW[l] / 2 - 7 }}>
              {LANE_WORD[l]}
            </span>
          ))}
        </div>
        <div ref={scroller} className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-background/60" onScroll={(e) => setScroll(e.currentTarget.scrollLeft)}>
          <div className="relative cursor-crosshair select-none" style={{ width, height }} onClick={(e) => seek(view.from + (e.clientX - e.currentTarget.getBoundingClientRect().left) / pps)} role="presentation">
            {ticks(view.from - inside.from, view.to - inside.from, pps, 56).map((tc) => (
              <div key={tc} className="absolute top-0 h-full border-l border-border/50" style={{ left: x(tc + inside.from) }}>
                <span className="tc absolute top-0 left-0.5 text-[12px] text-muted-foreground">{span.kind === "recording" ? clock(tc) : rulerLabel(tc)}</span>
              </div>
            ))}
            {shown.map((l) => (
              <div key={l} className={cn("absolute inset-x-0", l === lit ? "bg-primary/10 ring-1 ring-primary/40" : lit ? "opacity-45" : "")} style={{ top: tops[l]! - 2, height: ROW[l] + 4 }} />
            ))}
            {bands.map((b, i) => (
              <div key={i} className="absolute bg-sky-400/20" style={{ left: x(b.start), width: Math.max(1, (b.end - b.start) * pps), top: tops.sound, height: ROW.sound + (tops.words !== undefined ? ROW.words + 4 : 0) }} title={`${b.label}: ${clock(b.start - inside.from)} to ${clock(b.end - inside.from)}`}>
                {(b.end - b.start) * pps > 30 && <span className="tc absolute bottom-0.5 left-1 text-[12px] text-sky-700 dark:text-sky-300">{b.label}</span>}
              </div>
            ))}
            <div className={cn("absolute inset-x-0", lit && lit !== "sound" && "opacity-45")} style={{ top: tops.sound, height: ROW.sound }}>
              {bins ? (
                <svg className="absolute inset-0 text-primary/70" width={width} height={ROW.sound} viewBox={`0 0 ${bins.length} ${ROW.sound}`} preserveAspectRatio="none" aria-hidden>
                  <path d={barsPath(bins, ROW.sound)} stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                </svg>
              ) : (
                <span className="tc absolute top-3 left-2 text-[12px] text-muted-foreground">{peaks.isPending && voice ? "Reading its sound…" : "No waveform for this sound."}</span>
              )}
            </div>
            {tops.words !== undefined && (
              <div className={cn("absolute inset-x-0", lit && lit !== "words" && "opacity-45")} style={{ top: tops.words, height: ROW.words }}>
                <svg className="absolute inset-0" width={width} height={ROW.words} aria-hidden>
                  {moved && placed.filter((w) => w.was && Math.abs(w.was[0] - w.start) > 0.02).map((w) => <rect key={`${w.id}-was`} x={x(w.was![0])} y={14} width={Math.max(1, (w.was![1] - w.was![0]) * pps)} height={14} rx={2} fill="none" stroke="currentColor" strokeDasharray="3 2" className="text-destructive/80" />)}
                  <path d={placed.filter((w) => w.end > visible.from - 30 && w.start < visible.to + 30).map((w) => `M${x(w.start).toFixed(1)} 14h${Math.max(1, (w.end - w.start) * pps - 1).toFixed(1)}v14h-${Math.max(1, (w.end - w.start) * pps - 1).toFixed(1)}z`).join("")} className="fill-primary/30 stroke-primary/70" strokeWidth={0.8} />
                  {current && <rect x={x(current.start)} y={14} width={Math.max(1, (current.end - current.start) * pps)} height={14} className="fill-primary/70" />}
                </svg>
                {placed
                  .filter((w) => w.end > visible.from && w.start < visible.to && (w.end - w.start) * pps > w.text.length * 5.6 + 2)
                  .map((w) => (
                    <span key={w.id} className="pointer-events-none absolute top-[14px] truncate px-0.5 text-[12px] leading-[14px]" style={{ left: x(w.start), width: (w.end - w.start) * pps }} title={w.text}>
                      {w.text}
                    </span>
                  ))}
                {moved &&
                  placed
                    .filter((w) => w.was && Math.abs(w.was[0] - w.start) >= 0.05 && w.end > visible.from && w.start < visible.to)
                    .map((w) => (
                      <span key={`${w.id}-d`} className="tc pointer-events-none absolute top-0 text-[12px] leading-[12px] text-destructive" style={{ left: x(w.start) }} title={`${w.text}: the transcriber had it at ${clock(w.was![0] - inside.from)}`}>
                        {w.start > w.was![0] ? "+" : "−"}
                        {Math.abs(w.start - w.was![0]).toFixed(1)} s
                      </span>
                    ))}
              </div>
            )}
            {tops.who !== undefined && (
              <div className={cn("absolute inset-x-0", lit && lit !== "who" && "opacity-45")} style={{ top: tops.who, height: ROW.who }}>
                {whoTurns.map((s, i) => (
                  <div key={i} className="absolute h-full rounded-sm" style={{ left: x(s.start), width: Math.max(1, (s.end - s.start) * pps), background: `hsl(${labelHue(s.label, labels)} 70% 55% / 0.8)` }} title={`${nameOf(s.label)}: ${clock(s.start - inside.from)} to ${clock(s.end - inside.from)}`} />
                ))}
                {!whoTrack && <span className="tc absolute left-2 text-[12px] text-muted-foreground">{who.isLoading ? "Reading who said it…" : "Not worked out for this sound."}</span>}
              </div>
            )}
            {tops.shots !== undefined && (
              <div className={cn("absolute inset-x-0", lit && lit !== "shots" && "opacity-45")} style={{ top: tops.shots, height: ROW.shots }}>
                {shots.map((s) => (
                  <div key={s.id} className="absolute h-full overflow-hidden rounded-sm border border-amber-500/70 bg-amber-400/25 px-1 text-[12px] leading-[14px] whitespace-nowrap" style={{ left: x(s.start), width: Math.max(1, (s.end - s.start) * pps) }} title={`${s.label}${s.tags?.length ? ` · ${s.tags.join(", ")}` : ""}${s.title ? ` · ${s.title}` : ""}: ${clock(s.start - inside.from)} to ${clock(s.end - inside.from)}`}>
                    {s.label}
                    {s.tags?.length ? ` · ${s.tags.join(", ")}` : ""}
                  </div>
                ))}
                {shots.length === 0 && <span className="tc absolute left-2 text-[12px] text-muted-foreground">{camScene ? "No shots planned here." : "No camera picture here."}</span>}
              </div>
            )}
            {tops.camera !== undefined && (
              <div className={cn("absolute inset-x-0", lit && lit !== "camera" && "opacity-45")} style={{ top: tops.camera, height: ROW.camera }}>
                {keys.map((k, i) => (
                  <div key={i} className="absolute h-full" style={{ left: x(k.at) }} title={`${k.do ?? "key"}${k.size ? ` · ${k.size}` : ""} at ${clock(k.at - inside.from)}`}>
                    <span className="absolute top-0 h-full w-px bg-emerald-500" />
                    {(i === keys.length - 1 || (keys[i + 1]!.at - k.at) * pps > 40) && <span className="tc absolute top-0 left-1 text-[12px] leading-[14px] whitespace-nowrap text-emerald-700 dark:text-emerald-300">{k.size ?? k.do}</span>}
                  </div>
                ))}
                {keys.length === 0 && <span className="tc absolute left-2 text-[12px] text-muted-foreground">No camera keys here.</span>}
              </div>
            )}
            {cut && [[view.from, cut.from], [cut.to, view.to]].map(([a, b]) => <div key={a} className="pointer-events-none absolute bg-background/55" style={{ left: x(a!), width: (b! - a!) * pps, top: ROW.ruler, bottom: 0 }} />)}
            <div className="pointer-events-none absolute top-0 h-full w-px bg-destructive" style={{ left: x(t) }} aria-hidden />
          </div>
        </div>
      </div>
      <p className="text-[12px] text-muted-foreground">
        {lit ? `This step made the ${LANE_WORD[lit].toLowerCase()} lane (lit); the greyed lanes came before it. ` : ""}
        {moved ? "A first word moved to where its voice starts is solid, with how far; dashed is where the transcriber had it. " : ""}
        {bands.length > 0 ? `Shaded: ${[...new Set(bands.map((b) => b.label))].join(", ")}. ` : ""}
        {labels.length > 0 ? `Who said: ${labels.map(nameOf).join(", ")}. ` : ""}
        Click a word or the lanes to go there.
      </p>
    </section>
  );
}
