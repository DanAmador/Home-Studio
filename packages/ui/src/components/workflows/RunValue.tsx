import { Button } from "@/components/parts";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CompositionSummary, WorkflowValue, WorkflowValues } from "@homestudio/contract/api";
import { api, retryReach } from "@/lib/api";
import { cn } from "@/lib/utils";
import { opensValue } from "./graph";
import { isSound } from "./run-media";
import { CutPicture, VideoAt } from "./RunPicture";
import { playerComposition, WordsStrip } from "./RunMedia";
import { at, kindWords, rangeUrl, recordingUrl, valueLabel, wordsIn } from "./run-view";

type Comps = readonly CompositionSummary[];
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === "string" && x ? x : null);

/** Raw JSON behind a toggle: what the step really passed, for when the readable view isn't enough. */
export function ShowData({ data, label = "Show the data" }: { data: unknown; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button look="bare" className="-ml-3.5" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? "Hide the data" : label}
      </Button>
      {open && <pre className="mt-1 max-h-80 overflow-auto rounded-md border bg-background/70 p-2 type-small leading-snug whitespace-pre-wrap break-all">{JSON.stringify(data, null, 2)}</pre>}
    </div>
  );
}

/** An item's inputs or outputs, port by port. */
export function PortValues({ title, values, compositions, empty = "Nothing." }: { title: string; values: WorkflowValues | undefined; compositions: Comps; empty?: string }) {
  const ports = Object.entries(values ?? {});
  return (
    <section className="space-y-2">
      <p className="type-small font-semibold text-muted-foreground">{title}</p>
      {ports.length === 0 && <p className="type-small text-muted-foreground">{empty}</p>}
      {ports.map(([port, v]) => (
        <div key={port} className="space-y-1.5 rounded-lg border bg-background/40 p-2.5">
          <p className="type-small text-muted-foreground">
            {port}
            {Array.isArray(v) && v[0] ? ` · ${kindWords(v[0].kind, v.length)}` : ""}
          </p>
          {Array.isArray(v) ? <ValueList values={v} compositions={compositions} /> : <ValueCard value={v} compositions={compositions} />}
        </div>
      ))}
    </section>
  );
}

/** A list as a table, a row opening that value whole. */
function ValueList({ values, compositions }: { values: WorkflowValue[]; compositions: Comps }) {
  // A list of one opens it: a single words strip or video shows without a click.
  const [open, setOpen] = useState<number | null>(values.length === 1 ? 0 : null);
  if (values.length === 0) return <p className="type-small text-muted-foreground">None.</p>;
  return (
    <div className="space-y-1.5">
      <table className="w-full table-fixed type-small">
        <tbody>
          {values.map((v, i) => {
            const from = num(v.data?.from);
            const to = num(v.data?.to);
            const score = num(v.data?.score);
            return [
              <tr key={`r${i}`} className={cn("cursor-pointer border-t align-top first:border-t-0 hover:bg-accent/40", open === i && "bg-accent/40")} onClick={() => setOpen(open === i ? null : i)}>
                <td className="w-6 py-1 text-muted-foreground">{i + 1}</td>
                <td className="py-1 pr-2 break-words">
                  <Button look="bare" aria-expanded={open === i} className="h-auto p-0 text-left whitespace-normal text-foreground">
                    {valueLabel(v)}
                  </Button>
                </td>
                <td className="tc w-32 py-1 text-right text-muted-foreground">
                  {from !== null && to !== null ? `${at(from)}–${at(to)}` : v.kind}
                  {score !== null && <span className="block">score {score}</span>}
                </td>
              </tr>,
              open === i && (
                <tr key={`o${i}`}>
                  <td colSpan={3} className="pb-2">
                    <ValueCard value={v} compositions={compositions} />
                  </td>
                </tr>
              ),
            ];
          })}
        </tbody>
      </table>
      <ShowData data={values} label="Show the data of all" />
    </div>
  );
}

/** One value, readable by its kind, with its raw data behind a toggle. */
export function ValueCard({ value, compositions }: { value: WorkflowValue; compositions: Comps }) {
  const opens = opensValue(value, compositions);
  return (
    <div className="space-y-1.5">
      {value.kind === "bit" ? (
        <Unit value={value} compositions={compositions} />
      ) : value.kind === "cut" ? (
        <Cut value={value} />
      ) : value.kind === "approved" ? (
        <Approved value={value} />
      ) : value.kind === "composition" ? (
        <Composition value={value} compositions={compositions} />
      ) : value.kind === "offsets" ? (
        <Offsets value={value} />
      ) : value.kind === "stills" ? (
        <Stills value={value} />
      ) : value.kind === "recording" ? (
        <Recording value={value} compositions={compositions} />
      ) : value.kind === "render" ? (
        <Render value={value} />
      ) : value.kind === "words" ? (
        <WordsStrip value={value} compositions={compositions} />
      ) : value.kind === "text" ? (
        <p className="type-small">“{value.id}”</p>
      ) : value.kind === "tracks" ? (
        <Tracks value={value} />
      ) : (
        <p className="type-small break-words">{compositions.find((c) => c.name === value.id)?.title || valueLabel(value)}</p>
      )}
      {opens && (
        <a href={opens.href} className="block max-w-full truncate type-small text-primary underline-offset-4 hover:underline">
          {value.kind === "render" || value.kind === "stills" ? "Open in Exports" : "Open in the studio"}: {opens.label} →
        </a>
      )}
      <ShowData data={value} />
    </div>
  );
}

/** A recording's words, read once per recording through its words track (the same queries the Cuts board makes). */
function useWords(recording: string | null) {
  const tracks = useQuery({ queryKey: ["tracks", recording], queryFn: () => api.recordingTracks(recording!), enabled: !!recording, retry: retryReach, staleTime: 30_000 });
  const track = tracks.data?.tracks.find((t) => t.kind === "words");
  const words = useQuery({ queryKey: ["track", recording, track?.id], queryFn: () => api.recordingTrack(recording!, track!.id), enabled: !!recording && !!track, retry: retryReach, staleTime: 60_000 });
  const transcript = words.data?.kind === "words" ? words.data.transcript : null;
  return { words: transcript?.words ?? null, loading: tracks.isLoading || words.isLoading, none: tracks.isSuccess && !track };
}

/** A span of a file played: a sound file as sound, never a black video box (470). */
function RangeVideo({ src, from, to }: { src: string; from: number; to: number }) {
  return isSound(src) ? (
    <audio key={src} src={rangeUrl(src, from, to)} controls preload="metadata" className="w-full" aria-label={`Plays the sound from ${at(from)} to ${at(to)}`} />
  ) : (
    <video key={src} src={rangeUrl(src, from, to)} controls preload="metadata" playsInline className="max-h-72 w-full rounded-md bg-black" aria-label={`Plays ${at(from)} to ${at(to)}`} />
  );
}

/** A picked span of a recording: its title, why, its score and span, the words said in it, and it played. */
function Unit({ value, compositions }: { value: WorkflowValue; compositions: Comps }) {
  const d = value.data ?? {};
  const recording = str(d.recording);
  const from = num(d.from);
  const to = num(d.to);
  const start = num(d.start);
  const { words, loading, none } = useWords(recording && from !== null ? recording : null);
  const said = words && from !== null && to !== null ? wordsIn(words, from, to) : null;
  const comp = recording ? playerComposition(recording, compositions) : null;
  return (
    <div className="space-y-1.5">
      <p className="type-body font-medium break-words">{str(d.title) ?? value.id}</p>
      {str(d.reason) && <p className="type-small text-muted-foreground">Why: {str(d.reason)}</p>}
      <p className="type-small text-muted-foreground">
        {from !== null && to !== null && `${at(from)}–${at(to)}`}
        {start !== null && start !== from && ` · starts at ${at(start)}`}
        {num(d.score) !== null && ` · score ${num(d.score)}`}
        {num(d.rank) !== null && ` · rank ${num(d.rank)}`}
      </p>
      {comp && recording && from !== null && to !== null && <RangeVideo src={recordingUrl(comp, recording)} from={start ?? from} to={to} />}
      <div className="space-y-0.5">
        <p className="type-small font-semibold text-muted-foreground">Words</p>
        {said ? <p className="max-h-48 overflow-y-auto type-small leading-relaxed">{said || "No words in this span."}</p> : <p className="type-small text-muted-foreground">{none ? "This recording has no words yet." : loading ? "Reading the words…" : "No words to show."}</p>}
      </div>
    </div>
  );
}

/** A cut: its name, its span of the source, and that span played from where it starts. */
function Cut({ value }: { value: WorkflowValue }) {
  const d = value.data ?? {};
  const source = str(d.source);
  const recording = str(d.recording);
  const from = num(d.from);
  const to = num(d.to);
  const start = num(d.start) ?? from;
  return (
    <div className="space-y-1.5">
      <p className="type-body font-medium break-words">{valueLabel(value)}</p>
      <p className="type-small text-muted-foreground">
        {from !== null && to !== null && `${at(from)}–${at(to)} of ${source ?? "its source"}`}
        {start !== null && start !== from && ` · starts at ${at(start)}`}
        {start !== null && to !== null && ` · ${Math.round((to - start) * 10) / 10} s`}
      </p>
      {/* Its draft or render when one was made, else the camera at its range (470). */}
      {source ? <CutPicture source={source} cut={value.id} from={start} to={to} /> : recording && start !== null && to !== null ? <p className="type-small text-muted-foreground">It names no composition to show it from.</p> : <p className="type-small text-muted-foreground">Nothing to show: it names no composition.</p>}
    </div>
  );
}

function Recording({ value, compositions }: { value: WorkflowValue; compositions: Comps }) {
  const comp = playerComposition(value.id, compositions);
  return (
    <div className="space-y-1.5">
      <p className="type-small break-words">{value.id}</p>
      {comp && (isSound(value.id) ? <audio src={recordingUrl(comp, value.id)} controls preload="metadata" className="w-full" aria-label="Plays the recording" /> : <video src={recordingUrl(comp, value.id)} controls preload="metadata" playsInline className="max-h-72 w-full rounded-md bg-black" />)}
    </div>
  );
}

/** A reviewed cut: what was approved, shown as its cut is (471). */
function Approved({ value }: { value: WorkflowValue }) {
  const cut = str(value.data?.cut);
  return (
    <div className="space-y-1.5">
      <p className="type-body font-medium break-words">Approved: {str(value.data?.name) ?? cut ?? value.id}</p>
      <p className="type-small text-muted-foreground">{cut ? `cut ${cut} of ${value.id}` : `the whole of ${value.id}`}</p>
      <CutPicture source={value.id} cut={cut} />
    </div>
  );
}

/** A composition: its title and length, what a stacking step put in it, and its picture (471). */
function Composition({ value, compositions }: { value: WorkflowValue; compositions: Comps }) {
  const summary = compositions.find((c) => c.name === value.id);
  const clips = Array.isArray(value.data?.clips) ? (value.data.clips as { recording?: string; offset_s?: number }[]) : [];
  return (
    <div className="space-y-1.5">
      <p className="type-body font-medium break-words">{summary?.title || value.id}</p>
      <p className="type-small text-muted-foreground">
        {value.id}
        {summary?.seconds != null && ` · ${at(summary.seconds)} long`}
      </p>
      {clips.length > 0 && (
        <div className="space-y-0.5">
          <p className="type-small font-semibold text-muted-foreground">Made of</p>
          {clips.map((c, i) => (
            <p key={i} className="type-small break-all">
              {c.recording}
              {num(c.offset_s) !== null && <span className="text-muted-foreground"> · {offsetWords(c.offset_s!)}</span>}
            </p>
          ))}
        </div>
      )}
      {summary ? <CutPicture source={value.id} seconds={summary.seconds ?? null} /> : <p className="type-small text-muted-foreground">It isn't in this store's compositions.</p>}
    </div>
  );
}

const offsetWords = (s: number) => (Math.abs(s) < 0.0005 ? "the reference" : `starts ${Math.abs(s).toFixed(3)} s ${s > 0 ? "after" : "before"} the reference`);

/** Where each recording sits against the reference, as sync found it, and how sure it is (471). */
function Offsets({ value }: { value: WorkflowValue }) {
  const rows = Array.isArray(value.data?.clips) ? (value.data.clips as { recording?: string; offset_s?: number; drift_ppm?: number; confidence?: number }[]) : [];
  return (
    <div className="space-y-1.5">
      <p className="type-small text-muted-foreground">Against {str(value.data?.reference) ?? value.id}</p>
      <table className="w-full table-fixed type-small">
        <thead className="text-muted-foreground">
          <tr>
            <th className="text-left font-normal">Recording</th>
            <th className="w-20 text-right font-normal">Offset</th>
            <th className="w-14 text-right font-normal">Sure</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t align-top" title={num(r.drift_ppm) !== null ? `Drifts ${r.drift_ppm} parts a million` : undefined}>
              <td className="py-0.5 pr-2 break-all">{r.recording}</td>
              <td className="py-0.5 text-right">{num(r.offset_s) !== null ? `${r.offset_s! > 0 ? "+" : ""}${r.offset_s!.toFixed(3)} s` : "–"}</td>
              <td className={cn("py-0.5 text-right", num(r.confidence) !== null && r.confidence! < 0.5 && "text-destructive")}>{num(r.confidence) !== null ? `${Math.round(r.confidence! * 100)} %` : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What the prep made of a recording: each track, its kind and how much is in it (471). */
function Tracks({ value }: { value: WorkflowValue }) {
  const tracks = useQuery({ queryKey: ["tracks", value.id], queryFn: () => api.recordingTracks(value.id), retry: retryReach, staleTime: 30_000 });
  const list = tracks.data?.tracks ?? [];
  return (
    <div className="space-y-1.5">
      <p className="type-small break-words">What the prep made of {value.id}</p>
      {tracks.isLoading ? (
        <p className="type-small text-muted-foreground">Reading its tracks…</p>
      ) : list.length === 0 ? (
        <p className="type-small text-muted-foreground">It has no tracks.</p>
      ) : (
        <table className="w-full table-fixed type-small">
          <tbody>
            {list.map((t) => {
              const n = num((t as { count?: unknown }).count) ?? num((t as { frames?: unknown }).frames);
              return (
                <tr key={t.id} className="border-t first:border-t-0">
                  <td className="py-0.5 pr-2 break-words">{t.id}</td>
                  <td className="w-20 py-0.5 text-muted-foreground">{t.kind}</td>
                  <td className="w-20 py-0.5 text-right text-muted-foreground">{n !== null ? `${n.toLocaleString()} ${t.kind === "curve" ? "points" : t.kind === "words" ? "words" : "parts"}` : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** A carousel's slides, side by side (471). */
function Stills({ value }: { value: WorkflowValue }) {
  const composition = str(value.data?.composition);
  const format = str(value.data?.format);
  const id = composition ? [composition, format, value.id].filter(Boolean).join("/") : null;
  const one = useQuery({ queryKey: ["exports", "one", id], queryFn: () => api.exportOf(id!), enabled: !!id, retry: false });
  const files = one.data?.files ?? [];
  return (
    <div className="space-y-1.5">
      <p className="type-small break-words">
        {composition ?? "Slides"}
        {format && ` · ${format}`}
      </p>
      {files.length > 0 ? (
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {files.map((f, i) => (
            <a key={f} href={f} target="_blank" rel="noreferrer" className="w-24 shrink-0">
              <img src={f} alt={`Slide ${i + 1}`} className="w-full rounded-sm bg-black" loading="lazy" />
            </a>
          ))}
        </div>
      ) : (
        <p className="type-small text-muted-foreground">{one.isLoading ? "Finding its slides…" : "Its slides aren't there."}</p>
      )}
    </div>
  );
}

/** A video rendered: its file as Exports serves it. */
function Render({ value }: { value: WorkflowValue }) {
  const composition = str(value.data?.composition);
  const format = str(value.data?.format);
  const id = composition ? (format ? `${composition}/${format}/${value.id}` : `${composition}/${value.id}`) : null;
  const one = useQuery({ queryKey: ["exports", "one", id], queryFn: () => api.exportOf(id!), enabled: !!id, retry: false });
  return (
    <div className="space-y-1.5">
      <p className="type-small break-words">
        {composition ?? "A video"}
        {format && ` · ${format}`}
      </p>
      {one.data?.file ? (
        <VideoAt src={one.data.file} format={format} />
      ) : <p className="type-small text-muted-foreground">{one.isLoading ? "Finding its file…" : "Its file isn't there."}</p>}
    </div>
  );
}
