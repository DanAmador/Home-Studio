import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioWaveform, Bookmark, ChevronDown, ChevronRight, Clapperboard, ScanFace, Users, Zap, type LucideIcon } from "lucide-react";
import type { CompositionDetail, CutBits, Recording } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { evaluateCurve, evaluateNamed, patchLabel, resolveParams, type Curve, type EvalTrack, type Segment, type Span, type Track } from "@homestudio/contract/tracks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useElementWidth } from "@/hooks/useElementWidth";
import { ask } from "@/lib/dialogs";
import { api, ApiError, explain, retryReach, type CurveBytes, type ListedTrack, type TrackEditPatch, type TracksListing } from "@/lib/api";
import { devlogsHref } from "@/lib/library";
import { cn } from "@/lib/utils";
import { Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import {
  barPatch,
  barValue,
  barWords,
  type Band,
  bandsOf,
  blocksIn,
  channelId,
  curvePath,
  dragEdge,
  edgePatch,
  evalTrackOf,
  freeName,
  isBits,
  isSpeakers,
  labelColor,
  labelName,
  labelPatch,
  needsOf,
  onCut,
  openByDefault,
  personWords,
  type Place,
  piecesOf,
  presenceOf,
  recordingsOf,
  shortName,
  voiceRecording,
  speakerLookup,
  spansPath,
  stepState,
  titlePatch,
  trackSet,
  visibleCols,
  type Bar,
  type CurveOption,
  type Piece,
} from "./bands";
import { useStoredFlag } from "./lanes";
import { ItemMenu } from "./studio-toolbar";
import { useStudio } from "./studio-context";
import { trackUndos } from "./track-undo";
import { useLanded, useStable } from "./tracks";
import type { VoiceWord } from "./words";

/**
 * A recording's tracks as thin bands under its clip on the timeline, and the same in the library's preview (prep-recipes#161).
 * A curve band draws a channel, or a saved query's curve with its bar: drag the bar and the query is read again in the page on
 * every move, its spans drawn over the curve, nothing fetched; let go and the recording's own value is kept. A segments band
 * draws bits, topics or whatever a module cut the recording into: drag an edge, double-click to retitle. The speakers band is
 * a speakers module's segments, one colour per speaker (the transcript's too), double-click to rename the speaker. A bit (a
 * sections module's segment) can be made a short of its own from its clapperboard or its right-click menu. The people band
 * is a regions track: a lane per person, when they have a box. Events tracks and the saved queries shown on a lane draw
 * their spans. Every band of a cut scene is drawn piece by piece through where each piece plays the recording (168), and a
 * step of the prep that is queued, running or stale says so on its band while what exists is drawn. Bands start folded but
 * for curves with a bar and segments.
 */

/** Open heights; a folded band is `FOLDED` high and draws the same, smaller, with nothing to drag. */
const H = { curve: 34, segments: 20, events: 14, query: 14, people: 14, person: 10 } as const;
const FOLDED = 12;

const NO_SPANS: Span[] = [];

/** Where a band is drawn: its places (the pieces of the recording on screen), the part of the plot in view, and how to go to a second of the recording. */
interface Surface {
  places: Place[];
  view: { from: number; to: number };
  seek?: (place: Place, second: number) => void;
  say: (words: string) => void;
}

/** How a band's row is put on the page: the timeline's `Row`, or the preview's own. */
type Frame = (row: { key: string; label: ReactNode; h: number; body: ReactNode; name: string }) => ReactNode;

// ---- reading -------------------------------------------------------------------------------------------------------

/** A recording's tracks listed, its bands, and its prep as the library says it (the step states the bands show). */
function useRecordingTracks(recording: string) {
  const listing = useQuery({ queryKey: ["tracks", recording], queryFn: () => api.recordingTracks(recording), staleTime: 30_000, retry: retryReach });
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach, staleTime: 30_000 });
  const prep = useMemo(() => library.data?.folders.flatMap((f) => f.recordings).find((r) => r.path === recording)?.prep ?? null, [library.data, recording]);
  const bands = useMemo(() => (listing.data ? bandsOf(listing.data) : []), [listing.data]);
  return { listing: listing.data, bands, prep };
}

/** A body is read again only when its hash moves: a curve by its own, the other tracks by theirs and the owner's edits. */
const channelKey = (rec: string, l: TracksListing, id: string, label: string) => ["track-body", rec, id, "curve", label, l.read[id] ?? ""] as const;
const bodyKey = (rec: string, l: TracksListing, id: string) => ["track-body", rec, id, l.read[id] ?? "", l.read.edits ?? ""] as const;

function useChannel(rec: string, listing: TracksListing, id: string, label: string | null) {
  return useQuery({ queryKey: channelKey(rec, listing, id, label ?? ""), queryFn: () => api.trackCurve(rec, id, label!), enabled: label !== null, staleTime: Infinity, retry: retryReach });
}

function useBody(rec: string, listing: TracksListing, id: string) {
  return useQuery({ queryKey: bodyKey(rec, listing, id), queryFn: () => api.recordingTrack(rec, id), staleTime: Infinity, retry: retryReach });
}

/** The set a bar's query is read on in the page: the channels and tracks it reads, fetched once each (the drag fetches nothing). */
function useBarSet(rec: string, listing: TracksListing, bar: Bar | null) {
  const needs = useMemo(() => (bar ? needsOf(bar.curve, listing.queries, needsOf({ op: "ref", handle: bar.handle }, listing.queries)) : null), [bar, listing.queries]);
  // Each channel by its id on its track (an owner's name for one read as the id it names), as `trackSet` looks it up.
  const channels = useMemo(
    () =>
      needs
        ? [...needs.channels].flatMap(([id, labels]) => {
            const head = listing.tracks.find((t) => t.id === id);
            return head ? [...labels].flatMap((want) => (channelId(head, want) !== null ? [{ id, label: channelId(head, want)! }] : [])) : [];
          })
        : [],
    [needs, listing.tracks],
  );
  const tracks = useMemo(() => (needs ? [...needs.tracks].filter((id) => !needs.channels.has(id)) : []), [needs]);
  const channelReads = useQueries({ queries: channels.map(({ id, label }) => ({ queryKey: channelKey(rec, listing, id, label), queryFn: () => api.trackCurve(rec, id, label), staleTime: Infinity, retry: retryReach })) });
  const bodyReads = useQueries({ queries: tracks.map((id) => ({ queryKey: bodyKey(rec, listing, id), queryFn: () => api.recordingTrack(rec, id), staleTime: Infinity, retry: retryReach })) });
  const reads = [...channelReads, ...bodyReads];
  const failed = reads.find((q) => q.isError)?.error ?? null;
  const ready = reads.every((q) => q.data);
  const stamp = reads.map((q) => q.dataUpdatedAt).join(",");
  const set = useMemo(() => {
    if (!needs || !ready) return null;
    const byChannel = new Map<string, CurveBytes>();
    channels.forEach(({ id, label }, i) => {
      const got = channelReads[i]?.data;
      if (got) byChannel.set(`${id}\n${label}`, got);
    });
    const bodies = new Map<string, EvalTrack>();
    tracks.forEach((id, i) => {
      const t = bodyReads[i]?.data;
      const e = t ? evalTrackOf(t as unknown as Parameters<typeof evalTrackOf>[0]) : null;
      if (e) bodies.set(id, e);
    });
    return trackSet(listing, needs, byChannel, bodies);
    // The reads are new arrays each render: what they hold is said by their stamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needs, ready, stamp, listing]);
  return { set, failed };
}

/** An edit of a recording's tracks sent, and its listing (so its bodies) read again; a refusal is said, and answers null. */
function useTrackEdit(rec: string, say: (words: string) => void) {
  const queryClient = useQueryClient();
  return useStable(async (patch: TrackEditPatch) => {
    try {
      const edits = await api.editTracks(rec, patch);
      trackUndos.made(rec, patchLabel(patch));
      await queryClient.invalidateQueries({ queryKey: ["tracks", rec] });
      return edits;
    } catch (error) {
      say(explain(error).detail);
      return null;
    }
  });
}

// ---- the timeline --------------------------------------------------------------------------------------------------

/** The bands of every recording the composition plays, under the clips: a recording with no tracks draws nothing. */
export const RecordingTracksLane = memo(function RecordingTracksLane({ detail, fps, kinds }: { detail: CompositionDetail; fps: number; kinds?: readonly string[] }) {
  const leaves = useMemo(() => placedLeaves(detail.shotsInOrder), [detail.shotsInOrder]);
  const recordings = useMemo(() => recordingsOf(leaves), [leaves]);
  return recordings.map((rec) => <TimelineBands key={rec} recording={rec} leaves={leaves} named={recordings.length > 1} fps={fps} kinds={kinds} />);
});

const TimelineBands = memo(function TimelineBands({ recording, leaves, named, fps, kinds }: { recording: string; leaves: ReturnType<typeof placedLeaves>; named: boolean; fps: number; kinds?: readonly string[] }) {
  const { listing, bands, prep } = useRecordingTracks(recording);
  const a = useAxis();
  const view = useViewSpan();
  const { seek, say } = useStudio();
  const pieces = useMemo(() => piecesOf(leaves, recording), [leaves, recording]);
  const byKey = useMemo(() => new Map<string, Piece>(pieces.map((p) => [p.key, p])), [pieces]);
  const places = useMemo(
    () =>
      pieces.map((p): Place => {
        const from = Math.round(p.start * fps);
        const to = Math.round((p.start + p.seconds) * fps);
        const left = a.x(from);
        return { key: p.key, left, width: Math.max(1, a.x(to) - left), from: p.from, to: p.to };
      }),
    [pieces, a, fps],
  );
  const shown = useMemo(() => places.filter((p) => view.to === Infinity || (p.left + p.width + 12 >= view.from && p.left - 12 <= view.to)), [places, view]);
  const go = useStable((place: Place, second: number) => {
    const p = byKey.get(place.key);
    if (p) seek(Math.round(onCut(p, Math.max(p.from, Math.min(p.to, second))) * fps));
  });
  const surface = useMemo<Surface>(() => ({ places: shown, view, seek: go, say }), [shown, view, go, say]);
  const stem = recording.slice(recording.lastIndexOf("/") + 1);
  const frame: Frame = ({ key, label, h, body, name }) => (
    <Row key={key} h={h} label={label} group={name} className="border-white/5">
      {body}
    </Row>
  );
  if (!listing || bands.length === 0) return null;
  const shownBands = kinds ? bands.filter((b) => kinds.includes(b.kind)) : bands;
  if (shownBands.length === 0) return null;
  return (
    <div data-recording-bands={recording}>
      {shownBands.map((b) => (
        <BandView key={b.key} band={b} recording={recording} listing={listing} prep={prep} surface={surface} frame={frame} prefix={named ? stem : null} />
      ))}
    </div>
  );
});

// ---- the library's preview -----------------------------------------------------------------------------------------

/** A recording's bands over its whole length, the library row's width: the same bands, the same edits (they are the recording's, never a composition's). */
export function RecordingTracksPreview({ recording }: { recording: string }) {
  const { listing, bands, prep } = useRecordingTracks(recording);
  const box = useRef<HTMLDivElement>(null);
  const width = useElementWidth(box);
  const [said, setSaid] = useState<string | null>(null);
  const LABEL_W = 76;
  const plotW = Math.max(0, width - LABEL_W);
  const surface = useMemo<Surface>(
    () => ({ places: listing && plotW > 0 ? [{ key: "all", left: 0, width: plotW, from: 0, to: listing.seconds }] : [], view: { from: 0, to: plotW }, say: setSaid }),
    [listing, plotW],
  );
  const frame: Frame = ({ key, label, h, body, name }) => (
    <div key={key} role="group" aria-label={name} className="flex border-t border-white/5 first:border-t-0" style={{ height: h }}>
      <div className="shrink-0 overflow-hidden" style={{ width: LABEL_W }}>
        {label}
      </div>
      <div className="relative min-w-0 flex-1 overflow-hidden">{body}</div>
    </div>
  );
  return (
    <div ref={box} data-tracks-preview={recording} className="overflow-hidden rounded bg-black/20">
      {!listing ? (
        <p className="px-1.5 py-1 text-[12px] text-muted-foreground">Reading what HomeStudio found…</p>
      ) : bands.length === 0 ? (
        <p className="px-1.5 py-1 text-[12px] text-muted-foreground">Nothing found yet: it isn't ready.</p>
      ) : (
        bands.map((b) => <BandView key={b.key} band={b} recording={recording} listing={listing} prep={prep} surface={surface} frame={frame} prefix={null} />)
      )}
      {said && <p className="px-1.5 py-0.5 text-[12px] text-destructive">{said}</p>}
    </div>
  );
}

/** Whether a library recording is worth a look at its tracks: its prep has a step past the built-in ones that ran or is on its way. */
export function hasTracks(r: Pick<Recording, "prep">): boolean {
  return !!r.prep?.steps.some((s) => !["probe", "audio", "peaks", "words"].includes(s.capability) && s.state !== "skipped" && s.state !== "unavailable");
}

// ---- one band -------------------------------------------------------------------------------------------------------

function BandView({ band, recording, listing, prep, surface, frame, prefix }: { band: Band; recording: string; listing: TracksListing; prep: Recording["prep"]; surface: Surface; frame: Frame; prefix: string | null }) {
  const [open, setOpen] = useStoredFlag(`homestudio.studio.band.${band.key}`, openByDefault(band));
  const props = { recording, listing, surface, frame, open, toggle: () => setOpen(!open), prefix };
  switch (band.kind) {
    case "curve":
      return <CurveBand {...props} band={band} chip={stepState(prep, band.track)} />;
    case "segments":
      return <SegmentsBand {...props} band={band} chip={stepState(prep, band.track)} />;
    case "events":
      return <EventsBand {...props} band={band} chip={stepState(prep, band.track)} />;
    case "query":
      return <QueryBand {...props} band={band} />;
    case "people":
      return <PeopleBand {...props} band={band} chip={stepState(prep, band.track)} />;
  }
}

interface BandProps {
  recording: string;
  listing: TracksListing;
  surface: Surface;
  frame: Frame;
  open: boolean;
  toggle: () => void;
  prefix: string | null;
  chip?: ReturnType<typeof stepState>;
}

/**
 * A band's label: fold it, what it is, how its step stands, and anything else it offers (a channel to show, lost edits).
 * What a bar reads now (its value, what it finds) is in the hint, on hover, not on the label.
 */
function BandLabel({ open, toggle, icon: Icon, name, chip, extra, hint, problem }: { open: boolean; toggle: () => void; icon: LucideIcon; name: string; chip?: ReturnType<typeof stepState>; extra?: ReactNode; hint: string; problem?: string | null }) {
  const row = (
    <div className={cn("flex min-w-0 items-center gap-1 pl-1 pr-1 text-muted-foreground", "h-full", open ? "text-[12px]" : "text-[12px] leading-none")} title={hint}>
      <button type="button" onClick={toggle} aria-expanded={open} aria-label={open ? `Fold ${name}` : `Open ${name}`} className="grid shrink-0 place-items-center rounded outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-2.5" />}
      </button>
      <Icon className={cn("shrink-0", open ? "size-3" : "size-2.5")} />
      <span className="min-w-0 truncate">{name}</span>
      {chip && (
        <span
          className={cn("tc ml-auto shrink-0 rounded px-1 text-[12px] leading-[12px]", chip.state === "failed" ? "text-red-300" : chip.state === "stale" ? "text-amber-300/90" : "text-sky-300/90")}
          title={chip.state === "stale" ? "What this step reads changed since it ran: what it made is drawn until it runs again" : chip.state === "failed" ? "This step failed: what it made before is drawn" : "This step is on its way: what it made before is drawn"}
        >
          {chip.words}
        </span>
      )}
      {problem && (
        <span className="tc ml-auto shrink-0 rounded px-1 text-[12px] leading-[12px] text-red-300" title={problem}>
          can't read
        </span>
      )}
      {open && extra}
    </div>
  );
  return row;
}

/** Each place on screen, its visible columns worked out: what every band draws into. */
function Places({ surface, h, children }: { surface: Surface; h: number; children: (place: Place, cols: { c0: number; c1: number }) => ReactNode }) {
  return surface.places.map((place) => {
    const cols = visibleCols(place, surface.view);
    if (!cols) return null;
    return (
      <div key={place.key} className="absolute top-0 overflow-hidden border-x border-white/[0.06]" style={{ left: place.left, width: place.width, height: h }}>
        {children(place, cols)}
      </div>
    );
  });
}

const named = (prefix: string | null, name: string) => (prefix ? `${prefix} · ${name}` : name);

// ---- a curve, and a bar on it ----------------------------------------------------------------------------------------

function CurveBand({ band, recording, listing, surface, frame, open, toggle, prefix, chip }: BandProps & { band: Extract<Band, { kind: "curve" }> }) {
  const [picked, setPicked] = useState<string>(band.options[0]?.id ?? "");
  const option: CurveOption | undefined = band.options.find((o) => o.id === picked) ?? band.options[0];
  const bar = option && "bar" in option ? option.bar : null;
  const channel = useChannel(recording, listing, band.track.id, option && "channel" in option ? option.channel : null);
  const { set, failed } = useBarSet(recording, listing, bar);
  const query = bar ? listing.queries.find((q) => q.handle === bar.handle) : undefined;
  const saved = bar && query ? resolveParams(query, listing.params)[bar.param] : undefined;
  const [live, setLive] = useState<number | null>(null);
  const pending = useRef<number | null>(null);
  const frameAsked = useRef(0);
  const landed = useLanded(() => setLive(null), [saved]);
  const edit = useTrackEdit(recording, surface.say);
  useEffect(() => () => cancelAnimationFrame(frameAsked.current), []);

  // The bar's curve read once per set; the query read again for each bar value, in the page.
  const barCurve = useMemo((): Curve | { error: string } | null => {
    if (!bar || !set) return null;
    try {
      return evaluateCurve(bar.curve, set);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [bar, set]);
  const value = live ?? saved ?? bar?.min ?? 0;
  const spans = useMemo((): Span[] | { error: string } => {
    if (!bar || !set) return NO_SPANS;
    try {
      const r = evaluateNamed(bar.handle, set, live !== null ? { [bar.param]: live } : undefined).result;
      return Array.isArray(r) ? r : NO_SPANS;
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [bar, set, live]);

  const h = open ? H.curve : FOLDED;
  const values = bar ? (barCurve && "values" in barCurve ? barCurve : null) : channel.data ? { hop: channel.data.hop, start: channel.data.start, values: channel.data.bytes } : null;
  const scale = bar ? 1 : 1 / 255;
  const problem = (barCurve && "error" in barCurve ? barCurve.error : null) ?? ("error" in spans ? spans.error : null) ?? (failed ? explain(failed).detail : null) ?? (channel.isError ? explain(channel.error).detail : null);
  const shownSpans = Array.isArray(spans) ? spans : NO_SPANS;
  // The bar's value and what it finds, always said: counting until its query has been read.
  const reads = barWords(value, set && Array.isArray(spans) ? spans.length : null);

  // The bar dragged: the value under the pointer, read once a frame, the query evaluated on it; let go, the recording keeps it.
  const grab = (place: Place) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (!bar || !open) return;
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      landed.cancel();
      pending.current = value;
      setLive(value);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (!bar || pending.current === null) return;
      const top = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().top;
      pending.current = barValue(e.clientY - top, h, bar);
      if (!frameAsked.current)
        frameAsked.current = requestAnimationFrame(() => {
          frameAsked.current = 0;
          if (pending.current !== null) setLive(pending.current);
        });
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if (!bar || pending.current === null) return;
      e.stopPropagation();
      cancelAnimationFrame(frameAsked.current);
      frameAsked.current = 0;
      const v = pending.current;
      pending.current = null;
      setLive(v);
      if (saved !== undefined && Math.abs(v - saved) < 1e-6) return landed.hold(undefined);
      landed.hold(edit(barPatch(bar, v)));
    },
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    "data-place": place.key,
  });

  const label = (
    <BandLabel
      open={open}
      toggle={toggle}
      icon={AudioWaveform}
      name={named(prefix, bar ? option!.label : (option?.label ?? band.track.id))}
      chip={chip}
      problem={problem}
      hint={`${bar ? `${option!.label} · ${reads}. ` : ""}${band.track.id}: a curve found while getting ready${bar ? `. ${bar.label}: drag its line to set its ${bar.param}; the spans it finds show as it moves, and letting go keeps it on this recording` : ""}`}
      extra={
        band.options.length > 1 ? (
          <select
            value={option?.id}
            onChange={(e) => setPicked(e.target.value)}
            aria-label="What the curve band shows"
            className="tc ml-auto h-4 max-w-[64px] shrink-0 rounded border border-white/10 bg-transparent px-0.5 text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {band.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        ) : null
      }
    />
  );
  const color = "var(--chart-2)";
  const by = (1 - value) * h;
  const body = (
    <Places surface={surface} h={h}>
      {(place, { c0, c1 }) => (
        <>
          <svg className="pointer-events-none absolute left-0 top-0" width={place.width} height={h} aria-hidden>
            {bar && shownSpans.length > 0 && <path d={spansPath(shownSpans, place, c0, c1, 0, h)} fill={color} opacity={0.18} />}
            {values && <CurvePath values={values.values} scale={scale} hop={values.hop} start={values.start} width={place.width} from={place.from} to={place.to} c0={c0} c1={c1} h={h} color={color} />}
            {bar && <line x1={c0} x2={c1} y1={by} y2={by} stroke="white" strokeOpacity={live !== null ? 0.95 : 0.55} strokeWidth={1} strokeDasharray={live !== null ? undefined : "3 2"} />}
          </svg>
          {bar && open && (
            <span {...grab(place)} className="absolute z-10 h-2 -translate-y-1/2 cursor-ns-resize touch-none" style={{ top: by, left: c0, width: c1 - c0 }} title={`${bar.label}: ${bar.param} ${value.toFixed(2)}, drag up or down`} />
          )}
        </>
      )}
    </Places>
  );
  return frame({ key: band.key, label, h, body, name: option?.label ?? band.track.id });
}

/** A curve's columns as one path, made again only when what it shows changes (not as the bar over it is dragged). */
const CurvePath = memo(function CurvePath({ values, scale, hop, start, width, from, to, c0, c1, h, color }: { values: ArrayLike<number>; scale: number; hop: number; start: number; width: number; from: number; to: number; c0: number; c1: number; h: number; color: string }) {
  const d = useMemo(() => curvePath(values, scale, { hop, start }, { width, from, to }, c0, c1, h), [values, scale, hop, start, width, from, to, c0, c1, h]);
  return <path d={d} stroke={color} strokeWidth={1.4} opacity={0.9} fill="none" />;
});

// ---- segments and speakers -------------------------------------------------------------------------------------------

type LaidSegment = Segment & { by?: "module" | "owner"; edited?: string[] };

function SegmentsBand({ band, recording, listing, surface, frame, open, toggle, prefix, chip }: BandProps & { band: Extract<Band, { kind: "segments" }> }) {
  const t = band.track;
  const body$ = useBody(recording, listing, t.id);
  const segments = useMemo(() => ((body$.data as (Track & { kind: "segments" }) | undefined)?.segments ?? []) as LaidSegment[], [body$.data]);
  const byId = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);
  const edit = useTrackEdit(recording, surface.say);
  const queryClient = useQueryClient();
  const [live, setLive] = useState<{ id: string; edge: "start" | "end"; t: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; place: string } | null>(null);
  // A bit being made a short: its form opens under it, in the place it was asked from.
  const bits = !band.speakers && isBits(t);
  const [short, setShort] = useState<{ id: string; place: string } | null>(null);
  const grab = useRef<{ x0: number; t0: number; perPx: number; moved: boolean } | null>(null);
  const landed = useLanded(() => setLive(null), [segments]);
  const h = open ? H.segments : FOLDED;
  const lost = t.lost?.length ?? 0;
  const forget = async () => {
    if (!(await ask(`Let go of ${lost} edit${lost === 1 ? "" : "s"} on ${t.id} that getting ready again couldn't find?`, "Let go"))) return;
    try {
      await api.forgetLostTrackEdits(recording);
      await queryClient.invalidateQueries({ queryKey: ["tracks", recording] });
    } catch (error) {
      surface.say(explain(error).detail);
    }
  };

  // A segment's edge dragged, in seconds of the recording; `shown` is the block as drawn (moved while it's dragged), the edit is made on the segment as read.
  const edge = (shown: LaidSegment, which: "start" | "end", place: Place) => {
    const s = byId.get(shown.id) ?? shown;
    return {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        landed.cancel();
        grab.current = { x0: e.clientX, t0: s[which], perPx: (place.to - place.from) / Math.max(1, place.width), moved: false };
        setLive({ id: s.id, edge: which, t: s[which] });
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        const g = grab.current;
        if (!g) return;
        g.moved = true;
        setLive({ id: s.id, edge: which, t: dragEdge(s, which, g.t0 + (e.clientX - g.x0) * g.perPx, listing.seconds) });
      },
      onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
        e.stopPropagation();
        const g = grab.current;
        grab.current = null;
        const l = live;
        if (!g || !l || !g.moved || Math.abs(l.t - s[which]) < 0.0005) return setLive(null);
        landed.hold(edit(edgePatch(t.id, s.id, which, l.t)));
      },
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
      // From the keyboard: ← → a tenth of a second of the recording, ⇧ a whole one.
      role: "separator",
      tabIndex: 0,
      "aria-orientation": "vertical" as const,
      "aria-valuemin": 0,
      "aria-valuemax": listing.seconds > 0 ? listing.seconds : s.end,
      "aria-valuenow": s[which],
      "aria-valuetext": `${s[which].toFixed(2)} seconds`,
      onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey) return;
        e.stopPropagation();
        e.preventDefault();
        const at = dragEdge(s, which, s[which] + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 0.1), listing.seconds);
        if (at !== s[which]) void edit(edgePatch(t.id, s.id, which, at));
      },
    };
  };

  const nameOf = (s: LaidSegment) => (band.speakers ? labelName(t, s.label) : (s.title ?? labelName(t, s.label)));
  const label = (
    <BandLabel
      open={open}
      toggle={toggle}
      icon={band.speakers ? Users : Bookmark}
      name={named(prefix, `${band.speakers ? "Speakers" : t.id}${live ? ` · ${live.edge === "start" ? "starts" : "ends"} ${live.t.toFixed(2)}s` : ""}`)}
      chip={chip}
      hint={band.speakers ? "Who speaks when, as the speakers module heard it: double-click a turn to name its speaker, drag an edge to move it" : `${t.id}: what getting ready cut the recording into. Drag an edge to move it, double-click to retitle; your edits are kept apart and survive getting ready again${bits ? ". Its clapperboard, or a right-click, makes a part a composition of its own" : ""}`}
      extra={
        lost > 0 ? (
          <button type="button" onClick={() => void forget()} className="tc ml-auto shrink-0 rounded px-1 text-[12px] leading-[12px] text-amber-300/90 hover:bg-white/10" title="Let go of edits that were lost">
            {lost} lost
          </button>
        ) : null
      }
    />
  );
  const body = (
    <Places surface={surface} h={h}>
      {(place, { c0, c1 }) =>
        blocksIn(segments.map((s) => (live?.id === s.id ? { ...s, [live.edge]: live.t } : s)), place, c0, c1).map(({ span: s, x, w, cutStart, cutEnd }) => {
          const color = labelColor(t.labels, s.label);
          const text = nameOf(s);
          if (renaming?.id === s.id && renaming.place === place.key)
            return (
              <Rename
                key={s.id}
                x={x}
                w={w}
                h={h}
                initial={band.speakers ? labelName(t, s.label) : (s.title ?? "")}
                placeholder={band.speakers ? s.label : "Title"}
                onDone={(v) => {
                  setRenaming(null);
                  if (v === null) return;
                  if (band.speakers) {
                    if (v.trim() !== labelName(t, s.label)) void edit(labelPatch(t.id, s.label, v));
                  } else if (v.trim() !== (s.title ?? "")) void edit(titlePatch(t.id, s.id, v));
                }}
              />
            );
          const makeShort = () => setShort({ id: s.id, place: place.key });
          // The name, the clapperboard and the two edges side by side: a control may hold no other.
          const block = (
            <span key={s.id} data-segment={s.id} className={cn("group/seg absolute", !open && "pointer-events-none")} style={{ left: x, width: w, top: 2, height: h - 4 }}>
              <span
                role="button"
                tabIndex={open ? 0 : -1}
                aria-label={`${text}, ${s.start.toFixed(1)} to ${s.end.toFixed(1)} seconds`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  surface.seek?.(place, s.start);
                }}
                // Enter or Space goes to where it starts, F2 renames it, as a click and a double-click do.
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " " && e.key !== "F2") return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key !== "F2") surface.seek?.(place, s.start);
                  else if (open) setRenaming({ id: s.id, place: place.key });
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (open) setRenaming({ id: s.id, place: place.key });
                }}
                className={cn(
                  "size-full overflow-hidden rounded-[3px] border-l px-1 text-[12px] text-black/85 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground",
                  open ? "cursor-pointer" : "pointer-events-none",
                  live?.id === s.id && "ring-1 ring-amber-300",
                  s.by === "owner" || s.edited?.length ? "border-white/80" : "border-black/30",
                )}
                style={{ background: `color-mix(in oklch, ${color} ${open ? 70 : 55}%, transparent)`, lineHeight: `${h - 4}px` }}
                title={[text, `${s.start.toFixed(2)}–${s.end.toFixed(2)} s of the recording`, s.edited?.length ? `you changed its ${s.edited.join(", ")}` : null, s.by === "owner" ? "you drew it" : null, open ? (band.speakers ? "double-click to name the speaker" : "double-click to retitle, drag an edge to move it") : null, bits ? "right-click to make it a composition of its own" : null].filter(Boolean).join(" · ")}
              >
                {open && w >= 28 ? text : null}
              </span>
              {bits && open && w >= 40 && (
                <button
                  type="button"
                  data-make-short={s.id}
                  aria-label={`Make a short of ${text}`}
                  title={`Make a short of ${text}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    makeShort();
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className="absolute inset-y-0 right-1.5 z-[1] grid w-3.5 place-items-center rounded-sm bg-black/25 text-white opacity-70 outline-none hover:bg-black/50 hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-white"
                >
                  <Clapperboard className="size-2.5" />
                </button>
              )}
              {open && w >= 10 && (
                <>
                  {!cutStart && <span {...edge(s, "start", place)} aria-label={`Move where ${text} starts (drag, or ← → a tenth of a second, ⇧ a second)`} className="absolute inset-y-0 left-0 w-1 cursor-ew-resize touch-none opacity-0 outline-none hover:bg-amber-300 hover:opacity-100 focus-visible:bg-amber-300 focus-visible:opacity-100 group-hover/seg:bg-white/60 group-hover/seg:opacity-70" />}
                  {!cutEnd && <span {...edge(s, "end", place)} aria-label={`Move where ${text} ends (drag, or ← → a tenth of a second, ⇧ a second)`} className="absolute inset-y-0 right-0 w-1 cursor-ew-resize touch-none opacity-0 outline-none hover:bg-amber-300 hover:opacity-100 focus-visible:bg-amber-300 focus-visible:opacity-100 group-hover/seg:bg-white/60 group-hover/seg:opacity-70" />}
                </>
              )}
            </span>
          );
          if (!bits) return block;
          return (
            <Fragment key={s.id}>
              <ItemMenu items={() => [{ id: "short", label: "Make a clip of it…", icon: Clapperboard, run: makeShort }]}>{block}</ItemMenu>
              {short?.id === s.id && short.place === place.key && <MakeShort recording={recording} track={t.id} segment={s} title={text} x={x} w={w} h={h} onClose={() => setShort(null)} />}
            </Fragment>
          );
        })
      }
    </Places>
  );
  return frame({ key: band.key, label, h, body, name: band.speakers ? "Speakers" : t.id });
}

/** The look a short is dressed in: none, or a brand kit's by its id. */
const NO_LOOK = "";

/**
 * A bit made a short (prep-recipes#164): a new composition of that one segment, named for its title (`-2`, `-3` on when the
 * name is taken), dressed in a brand kit's look when one is picked (the store's one kit is picked to start with). Made, the
 * studio opens it; the recording and every composition there is are left as they are.
 */
function MakeShort({ recording, track, segment, title, x, w, h, onClose }: { recording: string; track: string; segment: Segment; title: string; x: number; w: number; h: number; onClose: () => void }) {
  const queryClient = useQueryClient();
  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, retry: retryReach });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach });
  const kits = brands.data?.brands ?? [];
  const [name, setName] = useState(() => shortName(segment.title ?? title));
  const [look, setLook] = useState<string | null>(null);
  // Until one is picked: the store's one kit, else no look.
  const chosen = look ?? (kits.length === 1 ? kits[0]!.id : NO_LOOK);
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const taken = useMemo(() => new Set((compositions.data ?? []).map((c) => c.name)), [compositions.data]);
  const wanted = shortName(name);
  const free = freeName(wanted, taken);

  const make = async () => {
    setMaking(true);
    setProblem(null);
    const request = (as: string): CutBits => ({ name: as, track, segments: [segment.id], title: segment.title ?? title, ...(chosen ? { look: { brand: chosen } } : {}) });
    let as = free;
    try {
      for (;;) {
        try {
          const answer = await api.cutBits(recording, request(as));
          await queryClient.invalidateQueries({ queryKey: ["compositions"] });
          onClose();
          window.location.hash = devlogsHref(answer.composition);
          return;
        } catch (error) {
          // A 409 is a taken name only when the list now has it (another 409 is the prep's, said as it is): the next free one, then.
          if (!(error instanceof ApiError && error.status === 409)) throw error;
          const now = new Set((await queryClient.fetchQuery({ queryKey: ["compositions"], queryFn: api.compositions, staleTime: 0 })).map((c) => c.name));
          if (!now.has(as)) throw error;
          as = freeName(wanted, now);
        }
      }
    } catch (error) {
      setProblem(explain(error).detail);
      setMaking(false);
    }
  };

  return (
    <Popover open onOpenChange={(o) => !o && !making && onClose()}>
      <PopoverAnchor asChild>
        <span aria-hidden className="pointer-events-none absolute" style={{ left: x, width: w, top: 0, height: h }} />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-64 gap-2 p-2.5"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <p className="text-xs font-medium">Make a clip of “{title}”</p>
        <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
          Name
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !making && wanted && void make()}
            onFocus={(e) => e.currentTarget.select()} className="h-7 text-[12px]" aria-describedby="make-short-as" />
          <span id="make-short-as" className="text-[12px]">
            {wanted ? (free === name ? "A new composition by this name." : `Made as ${free}${free !== wanted ? `: ${wanted} is taken` : ""}.`) : "Lowercase letters, digits and dashes."}
          </span>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
          Look
          <select
            value={chosen}
            onChange={(e) => setLook(e.target.value)}
            disabled={brands.isPending}
            className="h-7 rounded-md border border-input bg-transparent px-1.5 text-[12px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value={NO_LOOK}>No look</option>
            {kits.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
          {brands.isError && <span className="text-[12px] text-destructive">{explain(brands.error).detail}</span>}
        </label>
        {problem && <p className="text-xs text-destructive">{problem}</p>}
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="ghost" className="h-7" onClick={onClose} disabled={making}>
            Cancel
          </Button>
          <Button size="sm" className="h-7" disabled={making || !wanted} onClick={() => void make()} title="Make a composition of this bit">
            <Clapperboard className="size-3.5" />
            {making ? "Making it…" : "Make the clip"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A name typed in place: Enter or leaving keeps it, Escape doesn't (`null`). */
function Rename({ x, w, h, initial, placeholder, onDone }: { x: number; w: number; h: number; initial: string; placeholder: string; onDone: (v: string | null) => void }) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <Input
      autoFocus
      value={text}
      placeholder={placeholder}
      aria-label="Name"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(text);
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={() => finish(text)}
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute z-30 rounded-sm px-1 py-0 text-[12px] md:text-[12px]"
      style={{ left: x, top: 0, width: Math.max(w, 110), height: h }}
    />
  );
}

// ---- people ----------------------------------------------------------------------------------------------------------

/**
 * Who is on screen when: a regions track (people.bytetrack's boxes, P1…) as a lane per person, a block wherever they have a
 * box. Its own row shows them all stacked thin; open, a row per person under it, named as the owner named them (`P1 · Ben`).
 * Read only: a person is named where the Camera lane's Who picker names them.
 */
function PeopleBand({ band, recording, listing, surface, frame, open, toggle, prefix, chip }: BandProps & { band: Extract<Band, { kind: "people" }> }) {
  const t = band.track;
  const body$ = useBody(recording, listing, t.id);
  const people = useMemo(() => {
    const data = (body$.data as (Track & { kind: "regions" }) | undefined)?.data;
    return data ? presenceOf(data, t.labels) : [];
  }, [body$.data, t.labels]);
  const seen = people.filter((p) => p.spans.length > 0);
  const total = Math.max(1e-9, listing.seconds);
  const share = (seconds: number) => `${Math.round((seconds / total) * 100)}%`;
  const h = open ? H.people : FOLDED;
  const lane = seen.length ? (h - 2) / seen.length : 0;
  const label = (
    <BandLabel
      open={open}
      toggle={toggle}
      icon={ScanFace}
      name={named(prefix, `People · ${body$.data ? seen.length : "…"}`)}
      chip={chip}
      problem={body$.isError ? explain(body$.error).detail : null}
      hint={`${t.id}: who is on screen when, as the ${t.made?.module ?? "people"} module tracked them${seen.length ? `: ${seen.map((p) => `${personWords(t, p.label)} ${share(p.seconds)}`).join(", ")}` : ""}. Open it for a row per person`}
    />
  );
  // Every person's lane stacked in the band's own row, one path each.
  const body = (
    <Places surface={surface} h={h}>
      {(place, { c0, c1 }) => (
        <svg className="pointer-events-none absolute left-0 top-0" width={place.width} height={h} aria-hidden>
          {seen.map((p, i) => (
            <path key={p.label} d={spansPath(p.spans, place, c0, c1, +(1 + i * lane).toFixed(2), Math.max(1, +(lane - (seen.length > 1 ? 0.5 : 0)).toFixed(2)))} fill={labelColor(t.labels, p.label)} opacity={0.8} />
          ))}
        </svg>
      )}
    </Places>
  );
  const rows = [frame({ key: band.key, label, h, body, name: "People" })];
  if (open)
    for (const p of seen) {
      const words = personWords(t, p.label);
      const color = labelColor(t.labels, p.label);
      rows.push(
        frame({
          key: `${band.key}:${p.label}`,
          h: H.person,
          name: words,
          label: (
            <div className="flex h-full min-w-0 items-center gap-1 pl-[18px] pr-1 text-[12px] leading-none text-muted-foreground" title={`${words}: on screen ${Math.round(p.seconds)} s, ${share(p.seconds)} of the recording`}>
              <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
              <span className="tc min-w-0 truncate">{words}</span>
            </div>
          ),
          body: (
            <Places surface={surface} h={H.person}>
              {(place, { c0, c1 }) => (
                <svg className="pointer-events-none absolute left-0 top-0" width={place.width} height={H.person} aria-hidden>
                  <path d={spansPath(p.spans, place, c0, c1, 2, H.person - 4)} fill={color} opacity={0.8} />
                </svg>
              )}
            </Places>
          ),
        }),
      );
    }
  return rows;
}

// ---- events, and a saved query's spans -------------------------------------------------------------------------------

function EventsBand({ band, recording, listing, surface, frame, open, toggle, prefix, chip }: BandProps & { band: Extract<Band, { kind: "events" }> }) {
  const t = band.track;
  const body$ = useBody(recording, listing, t.id);
  const byLabel = useMemo(() => {
    const events = (body$.data as (Track & { kind: "events" }) | undefined)?.events ?? [];
    const out = new Map<string, Span[]>();
    for (const e of events) (out.get(e.label) ?? out.set(e.label, []).get(e.label)!).push(e);
    return out;
  }, [body$.data]);
  const h = open ? H.events : FOLDED;
  const label = <BandLabel open={open} toggle={toggle} icon={Zap} name={named(prefix, t.id)} chip={chip} hint={`${t.id}: events found while getting ready, ${[...byLabel.keys()].map((l) => labelName(t, l)).join(", ") || "none"}`} />;
  const body = (
    <Places surface={surface} h={h}>
      {(place, { c0, c1 }) => (
        <svg className="pointer-events-none absolute left-0 top-0" width={place.width} height={h} aria-hidden>
          {[...byLabel].map(([l, spans]) => (
            <path key={l} d={spansPath(spans, place, c0, c1, 2, h - 4)} fill={labelColor(t.labels, l)} opacity={0.8} />
          ))}
        </svg>
      )}
    </Places>
  );
  return frame({ key: band.key, label, h, body, name: t.id });
}

function QueryBand({ band, recording, listing, surface, frame, open, toggle, prefix }: BandProps & { band: Extract<Band, { kind: "query" }> }) {
  const answer = useQuery({
    queryKey: ["track-body", recording, "query", band.handle, JSON.stringify(listing.read), JSON.stringify(listing.params[band.handle] ?? {})],
    queryFn: () => api.queryTracks(recording, { handle: band.handle }),
    staleTime: Infinity,
    retry: retryReach,
  });
  const h = open ? H.query : FOLDED;
  const spans = answer.data?.spans ?? NO_SPANS;
  const label = (
    <BandLabel
      open={open}
      toggle={toggle}
      icon={Zap}
      name={named(prefix, band.label)}
      problem={answer.isError ? explain(answer.error).detail : null}
      hint={`@${band.handle}: a saved query's spans, read now${answer.data ? `: ${answer.data.count}` : ""}`}
    />
  );
  const body = (
    <Places surface={surface} h={h}>
      {(place, { c0, c1 }) => (
        <svg className="pointer-events-none absolute left-0 top-0" width={place.width} height={h} aria-hidden>
          <path d={spansPath(spans, place, c0, c1, 2, h - 4)} fill="var(--chart-3)" opacity={0.8} />
        </svg>
      )}
    </Places>
  );
  return frame({ key: band.key, label, h, body, name: band.label });
}

// ---- who said each word, for the transcript ----------------------------------------------------------------------------

/** A word's speaker as the transcript shows it: the label, the owner's name for it and its colour, the speakers band's. */
export interface WordSpeaker {
  label: string;
  name: string;
  color: string;
}

/**
 * Who said each voice word, where a voice is a recording's and the recording has a speakers track: the speakers segments it
 * overlaps most in the voice file's own seconds (which are the recording's), by the reader's rule, coloured as the speakers
 * band colours them. Null when no voice has two or more speakers to tell apart.
 */
export function useVoiceSpeakers(detail: CompositionDetail, words: readonly VoiceWord[]): (WordSpeaker | null)[] | null {
  const leaves = useMemo(() => placedLeaves(detail.shotsInOrder), [detail.shotsInOrder]);
  const library = useQuery({ queryKey: ["library"], queryFn: () => api.library(), retry: retryReach, staleTime: 30_000 });
  const files = useMemo(() => [...new Set(words.map((w) => w.file))], [words]);
  const recordingOf = useMemo(() => {
    const all = library.data?.folders.flatMap((f) => f.recordings.map((r) => r.path)) ?? [];
    return new Map(files.flatMap((f) => {
      const rec = voiceRecording(f, detail.audio?.clips ?? [], leaves, all);
      return rec ? [[f, rec] as const] : [];
    }));
  }, [files, leaves, library.data, detail.audio?.clips]);
  const recs = useMemo(() => [...new Set(recordingOf.values())], [recordingOf]);
  const listings = useQueries({ queries: recs.map((rec) => ({ queryKey: ["tracks", rec], queryFn: () => api.recordingTracks(rec), staleTime: 30_000, retry: retryReach })) });
  const speakerTracks = recs.map((rec, i) => {
    const l = listings[i]?.data;
    const t = l?.tracks.find(isSpeakers);
    return l && t ? { rec, listing: l, track: t } : null;
  });
  const bodies = useQueries({
    queries: speakerTracks.flatMap((s) => (s ? [{ queryKey: bodyKey(s.rec, s.listing, s.track.id), queryFn: () => api.recordingTrack(s.rec, s.track.id), staleTime: Infinity, retry: retryReach }] : [])),
  });
  const stamp = [...listings, ...bodies].map((q) => q.dataUpdatedAt).join(",");
  return useMemo(() => {
    const lookups = new Map<string, { track: ListedTrack; at: (start: number, end: number) => string }>();
    let k = 0;
    for (const s of speakerTracks) {
      if (!s) continue;
      const body = bodies[k++]?.data as (Track & { kind: "segments" }) | undefined;
      if (body && s.track.labels.filter((l) => l !== "room").length >= 2) lookups.set(s.rec, { track: s.track, at: speakerLookup(body.segments) });
    }
    if (lookups.size === 0) return null;
    return words.map((w) => {
      const rec = recordingOf.get(w.file);
      const look = rec ? lookups.get(rec) : undefined;
      if (!look) return null;
      const label = look.at(w.fileStart, w.fileEnd);
      return { label, name: labelName(look.track, label), color: labelColor(look.track.labels, label) };
    });
    // The reads are new arrays each render: what they hold is said by their stamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, words, recordingOf]);
}
