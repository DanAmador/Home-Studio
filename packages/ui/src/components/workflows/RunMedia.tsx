import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useShows } from "./shows";
import type { CompositionSummary, WorkflowItem, WorkflowRun, WorkflowValue } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, retryReach } from "@/lib/api";
import { barsPath, binPeaks, landings, layoutWords, rulerLabel, ticks, type Landing, type SceneTimes, type StripWord } from "./run-media";
import { recordingUrl } from "./run-view";

type Comps = readonly CompositionSummary[];
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === "string" && x ? x : null);
const secs = (t: number) => `${t.toFixed(2)} s`;

/** Pixels a second on the words strip, the seconds shown either side of the cut, and the rows' heights. */
const PX = 80;
const PAD = 2;
const RULER = 16;
const LABEL = 14;
const BOX = 14;
const WAVE = 56;

/** Where a library recording's file plays: its own composition (named by its file) when listed, else any; the files route reads `refs/library/…`. */
// ponytail: borrows a composition's files route, as RunValue's players do; a recording route of its own would need an engine change.
export const playerComposition = (recording: string, compositions: Comps): string | null => {
  const stem = recording.slice(recording.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  return (compositions.find((c) => c.name === stem) ?? compositions[0])?.name ?? null;
};

/**
 * A words value (inspects-runs 461) on the sound it was heard in: the recording's waveform over the cut and two seconds either side, each
 * word a box at its start–end with its text above (left out where crowded; hover says the word and its times), a word that moved shown
 * where it was as a dashed box, the recording's saved stretches (laughs and other reactions) shaded, a ruler in the cut's own seconds,
 * and a play button and playhead playing that stretch; a click on the strip moves the playhead there.
 */
export function WordsStrip({ value, compositions }: { value: WorkflowValue; compositions: Comps }) {
  const d = value.data ?? {};
  const recording = str(d.recording);
  const from = num(d.from);
  const to = num(d.to);
  const words = useMemo(() => (Array.isArray(d.words) ? (d.words as StripWord[]) : []), [d.words]);
  if (!recording || from === null || to === null) return <p className="text-xs text-muted-foreground">These words name no recording or span to lay them on.</p>;
  return <Strip recording={recording} from={from} to={to} words={words} heard={d.heard === true} compositions={compositions} />;
}

function Strip({ recording, from, to, words, heard, compositions }: { recording: string; from: number; to: number; words: StripWord[]; heard: boolean; compositions: Comps }) {
  const view = { from: from - PAD, to: to + PAD };
  const width = Math.round((view.to - view.from) * PX);
  const x = (t: number) => (t - view.from) * PX;
  const peaks = useQuery({ queryKey: ["peaks", recording], queryFn: () => api.recordingPeaks(recording), retry: false, staleTime: Infinity });
  const tracks = useQuery({ queryKey: ["tracks", recording], queryFn: () => api.recordingTracks(recording), retry: retryReach, staleTime: 30_000 });
  const spanQueries = (tracks.data?.queries ?? []).filter((q) => q.returns === "spans");
  const spans = useQueries({
    queries: spanQueries.map((q) => ({ queryKey: ["track-query", recording, q.handle], queryFn: () => api.queryTracks(recording, { handle: q.handle }), retry: false, staleTime: 60_000 })),
  });
  const bands = spanQueries.flatMap((q, i) => (spans[i]?.data?.spans ?? []).filter((s) => s.end > view.from && s.start < view.to).map((s) => ({ ...s, label: q.label ?? q.handle })));
  const bins = useMemo(() => (peaks.data ? binPeaks(peaks.data.peaks, peaks.data.perSecond, view.from, view.to, Math.round(width / 3)) : null), [peaks.data, view.from, view.to, width]);
  const boxes = useMemo(() => layoutWords(words, view.from, view.to, PX), [words, view.from, view.to]);
  const comp = playerComposition(recording, compositions);

  const audio = useRef<HTMLAudioElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(from);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const a = audio.current;
      if (!a) return;
      setT(a.currentTime);
      const s = scroller.current;
      const px = x(a.currentTime);
      if (s && (px < s.scrollLeft || px > s.scrollLeft + s.clientWidth - 24)) s.scrollLeft = px - 24;
      if (a.currentTime >= view.to) a.pause();
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);
  const seek = (s: number) => {
    const clamped = Math.min(view.to, Math.max(view.from, s));
    if (audio.current) audio.current.currentTime = clamped;
    setT(clamped);
  };
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    if (a.currentTime < view.from || a.currentTime >= view.to - 0.05) a.currentTime = from;
    void a.play();
  };
  const height = RULER + 2 * LABEL + BOX + WAVE;
  const top = { label: RULER, box: RULER + 2 * LABEL, wave: RULER + 2 * LABEL + BOX };
  const moved = words.some((w) => w.was);
  const reactions = [...new Set(bands.map((b) => b.label))];

  return (
    <div className="space-y-1.5" aria-label="The words on the sound">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" onClick={toggle} disabled={!comp} aria-label={playing ? "Pause the sound" : "Play the sound"}>
          {playing ? "Pause" : "Play"}
        </Button>
        <span className="tc text-[12px] text-muted-foreground">
          {secs(t - from)} of {secs(to - from)} · 0 s is the cut's start
        </span>
      </div>
      <div ref={scroller} className="overflow-x-auto rounded-md border bg-background/60">
        <div
          className="relative cursor-crosshair select-none"
          style={{ width, height }}
          onClick={(e) => seek(view.from + (e.clientX - e.currentTarget.getBoundingClientRect().left) / PX)}
          role="presentation"
        >
          {bands.map((b, i) => (
            <div key={i} className="absolute bg-sky-400/20" style={{ left: x(b.start), width: (b.end - b.start) * PX, top: top.label, bottom: 0 }} title={`${b.label}: ${secs(b.start - from)} to ${secs(b.end - from)}`}>
              <span className="tc absolute bottom-0.5 left-1 text-[12px] text-sky-700 dark:text-sky-300">{b.label}</span>
            </div>
          ))}
          {ticks(view.from - from, view.to - from, PX).map((tc) => (
            <div key={tc} className="absolute top-0 h-full border-l border-border/60" style={{ left: x(tc + from) }}>
              <span className="tc absolute top-0 left-0.5 text-[12px] text-muted-foreground">{rulerLabel(tc)}</span>
            </div>
          ))}
          {bins && (
            <svg className="absolute left-0 text-primary/70" style={{ top: top.wave, width, height: WAVE }} viewBox={`0 0 ${bins.length} ${WAVE}`} preserveAspectRatio="none" aria-hidden>
              <path d={barsPath(bins, WAVE)} stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
            </svg>
          )}
          {!bins && <span className="tc absolute left-2 text-[12px] text-muted-foreground" style={{ top: top.wave + 20 }}>{peaks.isPending ? "Reading its sound…" : "This recording has no waveform."}</span>}
          {boxes.map((b) => {
            const title = `${b.text} · ${secs(b.start - from)} to ${secs(b.end - from)}${b.was ? ` · the transcriber had it at ${secs(b.was[0] - from)} to ${secs(b.was[1] - from)}` : ""}`;
            return [
              b.wasX !== undefined && <div key={`${b.id}-was`} className="absolute rounded-sm border border-dashed border-destructive/80" style={{ left: b.wasX, width: b.wasW, top: top.box, height: BOX + WAVE }} title={title} />,
              <div key={b.id} className="absolute rounded-sm border border-primary/70 bg-primary/25" style={{ left: b.x, width: b.w, top: top.box, height: BOX }} title={title} />,
              b.row !== null && (
                <span key={`${b.id}-t`} className="absolute text-[12px] leading-[14px] whitespace-nowrap" style={{ left: b.x, top: top.label + b.row * LABEL }} title={title}>
                  {b.text}
                </span>
              ),
            ];
          })}
          {[[view.from, from], [to, view.to]].map(([a, b]) => (
            <div key={a} className="pointer-events-none absolute bg-background/55" style={{ left: x(a!), width: (b! - a!) * PX, top: RULER, bottom: 0 }} />
          ))}
          <div className="pointer-events-none absolute top-0 h-full w-px bg-destructive" style={{ left: x(t) }} aria-hidden />
        </div>
      </div>
      <p className="text-[12px] text-muted-foreground">
        Each box is a word where it is laid{heard ? ": each line's first word starts where its voice is heard" : ""}.{moved ? " A dashed box is where the transcriber had a word that moved." : ""}
        {reactions.length > 0 ? ` Shaded: ${reactions.join(", ")}.` : ""} Dimmed: outside the cut.
      </p>
      {comp && (
        <audio
          ref={audio}
          src={recordingUrl(comp, recording)}
          preload="metadata"
          className="hidden"
          onLoadedMetadata={(e) => {
            e.currentTarget.currentTime = from;
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onSeeked={(e) => setT(e.currentTarget.currentTime)}
        />
      )}
    </div>
  );
}

/** A frame of `src` at each of `times`, grabbed by seeking a hidden video and drawing it small; null where a frame can't be had. */
async function grabFrames(src: string, times: number[], width = 120): Promise<(string | null)[]> {
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  v.playsInline = true;
  const wait = (event: "loadeddata" | "seeked") =>
    new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        v.removeEventListener(event, yes);
        v.removeEventListener("error", no);
        resolve(ok);
      };
      const yes = () => done(true);
      const no = () => done(false);
      const timer = setTimeout(no, 10_000);
      v.addEventListener(event, yes);
      v.addEventListener("error", no);
    });
  const loaded = wait("loadeddata");
  v.src = src;
  const out: (string | null)[] = [];
  if (!(await loaded)) return times.map(() => null);
  for (const t of times) {
    const seeked = wait("seeked");
    v.currentTime = Math.max(0, Math.min(t + 0.05, v.duration - 0.05));
    if (!(await seeked) || !v.videoWidth) {
      out.push(null);
      continue;
    }
    const c = document.createElement("canvas");
    c.width = width;
    c.height = Math.round((width * v.videoHeight) / v.videoWidth);
    c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
    out.push(c.toDataURL("image/jpeg", 0.8));
  }
  v.removeAttribute("src");
  v.load();
  return out;
}

/** The value of a port: its one value, or a list's first. */
const first = (v: WorkflowValue | WorkflowValue[] | undefined): WorkflowValue | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

/**
 * The shots of a plan item (inspects-runs 461) as a strip of frames, one where each shot lands over the cut: grabbed from the run's draft of
 * the same item when there is one (at the landing's second of the cut), else from the scene's picture; each says when, its kind and who.
 */
export function ShotFrames({ run, item, compositions }: { run: WorkflowRun; item: WorkflowItem; compositions: Comps }) {
  const cut = first(item.inputs?.cut) ?? first(item.outputs?.cut);
  const source = str(cut?.data?.source);
  const from = num(cut?.data?.from);
  const to = num(cut?.data?.to);
  const detail = useQuery({ queryKey: ["composition", source], queryFn: () => api.composition(source!), enabled: !!source, retry: retryReach, staleTime: 30_000 });
  const scenes: SceneTimes[] = from === null || to === null ? [] : (detail.data?.shotsInOrder ?? []).filter((s) => s.recording && s.start < to && s.start + s.seconds > from);
  const recordings = [...new Set(scenes.map((s) => s.recording!))];
  const tracks = useQueries({ queries: recordings.map((rec) => ({ queryKey: ["track", rec, "shots"], queryFn: () => api.recordingTrack(rec, "shots"), retry: false, staleTime: 10_000 })) });
  const shots: Landing[] =
    from === null || to === null
      ? []
      : scenes.flatMap((s) => {
          const track = tracks[recordings.indexOf(s.recording!)]?.data;
          return track?.kind === "segments" ? landings(s, track.segments, { from, to }) : [];
        });

  const shows = useShows();
  // The draft of the same item key, as the draft step made it.
  const draftStep = run.nodes.find((s) => shows(s) === "render" && s.params?.quality === "draft");
  const draft = first(run.items.find((i) => i.node === draftStep?.id && i.key === item.key)?.outputs?.render);
  const draftId = draft && str(draft.data?.composition) ? [str(draft.data?.composition), str(draft.data?.format), draft.id].filter(Boolean).join("/") : null;
  const exp = useQuery({ queryKey: ["exports", "one", draftId], queryFn: () => api.exportOf(draftId!), enabled: !!draftId, retry: false });
  const draftFile = exp.data?.state === "done" ? exp.data.file : null;
  const comp = source ?? compositions[0]?.name ?? null;
  // One source for every frame: the draft when it is there; else the picture (a run of one scene's recording, as a cut is).
  const src = draftFile ?? (shots[0] && comp ? recordingUrl(comp, shots[0].recording) : null);
  const times = draftFile ? shots.map((s) => s.at) : shots.map((s) => s.picture);
  const key = `${src}|${times.join(",")}`;
  const [frames, setFrames] = useState<{ key: string; frames: (string | null)[] } | null>(null);
  const settled = !detail.isLoading && !tracks.some((q) => q.isLoading) && !exp.isLoading;
  useEffect(() => {
    if (!src || times.length === 0 || !settled) return;
    let gone = false;
    void grabFrames(src, times).then((f) => !gone && setFrames({ key, frames: f }));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, settled]);

  if (!cut || from === null || to === null) return null;
  return (
    <section className="space-y-2" aria-label="The shots">
      <p className="legend">The shots, as they land</p>
      {shots.length === 0 ? (
        <p className="text-xs text-muted-foreground">{detail.isLoading || tracks.some((q) => q.isLoading) ? "Reading the shots…" : "No shots planned over this cut."}</p>
      ) : (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {shots.map((s, i) => {
              const f = frames?.key === key ? frames.frames[i] : undefined;
              return (
                <figure key={i} className="w-24 shrink-0 space-y-0.5" title={s.why ? `Why: ${s.why}` : undefined}>
                  {f ? <img src={f} alt={`The frame at ${secs(s.at)}`} className="w-full rounded-sm bg-black" /> : <div className="grid aspect-[9/16] w-full place-items-center rounded-sm bg-muted text-[12px] text-muted-foreground">{f === null ? "no frame" : "…"}</div>}
                  <figcaption className="tc text-[12px] leading-tight">
                    {secs(s.at)} · {s.kind}
                    <span className="block text-muted-foreground">{s.people.join(", ") || "nobody named"}</span>
                  </figcaption>
                </figure>
              );
            })}
          </div>
          <p className="text-[12px] text-muted-foreground">{draftFile ? "Frames from this run's draft, at each shot's start in the cut." : "Frames from the scene's picture: this run has no draft of it."}</p>
        </>
      )}
    </section>
  );
}
