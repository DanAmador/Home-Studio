import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Circle, Loader2, Square } from "lucide-react";
import type { ParameterSpec } from "@homestudio/contract";
import type { ProducerSummary, RecordRun } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, explain, retryReach } from "@/lib/api";
import { recordJob } from "@/lib/films";
import { recordLine } from "../../lib/record-runs";
import { defaultStartOf, defaultsFor, fixtureParameters, fixtureValues, placesOf, startOf, type StartPlace } from "../../lib/record-start";
import { recipesHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { genericHints } from "@/components/recipe-editor/hints";
import { PropertyControl, type PropCtx } from "@/components/recipe-editor/props";

/** The producer's recording now, or its last, kept current by the engine's events. */
export function useRecordRun(producer: ProducerSummary) {
  return useQuery({ queryKey: ["record", producer.id], queryFn: () => api.recordRun(producer.id), enabled: producer.record, retry: retryReach });
}

/** The red light a recording shows while it records: lit and breathing, or dark. */
function RecLight({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full",
        on ? "bg-destructive shadow-[0_0_12px_color-mix(in_oklab,var(--destructive)_75%,transparent)] motion-safe:animate-[tally_1.2s_ease-in-out_infinite] motion-reduce:animate-none" : "bg-destructive/35",
      )}
    />
  );
}

/** Record, for a producer whose recorder offers it; nothing for one without. It lights while a recording runs. */
export function RecordButton({ producer, open, onOpen }: { producer: ProducerSummary; open: boolean; onOpen: () => void }) {
  const recording = useRecordRun(producer).data;
  if (!producer.record) return null;
  const live = recording?.state === "recording";
  return (
    <Button variant="outline" aria-expanded={open} onClick={onOpen} title={`Play a performance in ${producer.name}`}>
      <RecLight on={live} /> {live ? "Recording…" : "Record"}
    </Button>
  );
}

/**
 * Record (HomeStudio#95): name the recording, say what it shows, and start it. The producer's
 * recorder opens its app in a window of its own, where its panel's Record and Stop cut clips and
 * Done keeps them; the recipe written from it then opens as a draft, verified while it opens, to film.
 */
export function RecordPanel({ producer }: { producer: ProducerSummary }) {
  const queryClient = useQueryClient();
  const recording = useRecordRun(producer).data ?? null;
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [script, setScript] = useState("");
  const [headless, setHeadless] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const where = useRecordStart(producer);
  /** The recording this page started: once it is done, its draft opens here. */
  const mine = useRef<string | null>(null);

  const live = recording?.state === "recording";
  const done = recording?.outcome?.state === "done" ? recording.outcome : null;

  useEffect(() => {
    if (!done || !recording || mine.current !== recording.id) return;
    mine.current = null;
    void openDraft(done.recipe);
    // Only when this page's recording ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording?.id, done]);

  /** The new recipe's draft, with a verify of its defaults on the way: each action reached or not, before anything is filmed. */
  const openDraft = async (recipe: string) => {
    await queryClient.invalidateQueries({ queryKey: ["recipes", producer.id] });
    try {
      recordJob(queryClient, await api.film({ producer: producer.id, recipe, parameters: {}, dry: true }));
    } catch (e) {
      setError(`The recipe is written, but its verify didn't start: ${explain(e).detail}`);
    }
    window.location.hash = recipesHref(producer.id, recipe);
  };

  const start = async () => {
    setAsking(true);
    setError(null);
    try {
      const scripted = script.trim();
      const started = await api.record(producer.id, { name, ...(about.trim() ? { about: about.trim() } : {}), ...(scripted ? { script: scripted, headless } : {}), ...where.request() });
      mine.current = started.id;
      queryClient.setQueryData(["record", producer.id], started);
    } catch (e) {
      setError(explain(e).detail);
    } finally {
      setAsking(false);
    }
  };

  const cancel = async () => {
    setError(null);
    try {
      queryClient.setQueryData(["record", producer.id], await api.cancelRecord(producer.id));
    } catch (e) {
      setError(explain(e).detail);
    }
  };

  return (
    <section aria-label="Record" className="space-y-3 rounded-xl border bg-card/50 p-4">
      {live ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <RecLight on />
            <h2 className="text-sm">
              Recording <span className="tc">{recording.name}</span>
            </h2>
            <Button size="sm" variant="ghost" className="ml-auto" disabled={recording.cancelling} onClick={() => void cancel()} title="Close the window and keep nothing">
              <Square className="size-3.5" /> Cancel
            </Button>
          </div>
          <p role="status" className="text-xs text-muted-foreground">
            {recordLine(recording)}
          </p>
          {recording.clips.length > 0 && (
            <ol aria-label="Clips" className="space-y-1">
              {recording.clips.map((c, i) => (
                <li key={`${c.name}-${i}`} className="flex items-center gap-2 text-xs">
                  <RecLight on={c.recording} />
                  <span className="tc text-muted-foreground">{c.name}</span>
                  <span>{c.recording ? "recording" : (c.title ?? "stopped")}</span>
                </li>
              ))}
            </ol>
          )}
          {recording.moments.length > 0 && <p className="text-[11px] text-muted-foreground">Moments: {recording.moments.join(", ")}</p>}
        </>
      ) : (
        <>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            {producer.name} opens in a window of its own. Press Record in its panel for each clip and Stop when it’s done, as often as you like; Done keeps the performance and writes a recipe from it, which opens here verified, ready to film.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-"))} placeholder="its name, e.g. explorer-details" aria-label="Recording's name" className="tc h-8 w-64" />
            <Button size="sm" disabled={!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || asking} onClick={() => void start()}>
              {asking ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" /> : <Circle className="size-3.5 fill-destructive text-destructive" />} Start recording
            </Button>
          </div>
          <RecordStart where={where} />
          <label className="block max-w-2xl space-y-1">
            <span className="text-xs text-muted-foreground">What does it show? (optional)</span>
            <Textarea value={about} onChange={(e) => setAbout(e.target.value)} rows={2} placeholder="A sentence: it becomes the recipe's about" className="min-h-12 text-xs md:text-xs" aria-label="What does it show?" />
          </label>
          <details className="max-w-2xl text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground">Play a scripted performance instead</summary>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Input value={script} onChange={(e) => setScript(e.target.value)} placeholder="its file, from the producer's folder" aria-label="Scripted performance" className="tc h-8 w-96 max-w-full" />
              <label className="flex items-center gap-2">
                <Switch size="sm" checked={headless} onCheckedChange={setHeadless} disabled={!script.trim()} aria-label="Without a window" /> without a window
              </label>
            </div>
          </details>
          {recording && recording.state !== "recording" && <LastRecording producer={producer} recording={recording} />}
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </section>
  );
}

/** How the last recording ended, and its draft when it wrote one. */
function LastRecording({ producer, recording }: { producer: ProducerSummary; recording: RecordRun }) {
  const done = recording.outcome?.state === "done" ? recording.outcome : null;
  return (
    <p className={cn("text-xs", recording.state === "failed" ? "text-destructive" : "text-muted-foreground")}>
      Last: <span className="tc">{recording.name}</span>. {recordLine(recording)}{" "}
      {done && (
        <a href={recipesHref(producer.id, done.recipe)} className="text-primary underline-offset-4 hover:underline">
          Open its draft
        </a>
      )}
    </p>
  );
}

/**
 * Where a recording starts and what's made before it opens, for a producer whose provider offers
 * places and fixture parameters (a web producer's `provider.ts`): its places from its catalog, each
 * with its route's own params, and the fixture's parameters (a sample) as its recipes take them.
 * A producer without them has neither, and `request` adds nothing.
 */
function useRecordStart(producer: ProducerSummary) {
  const catalog = useQuery({ queryKey: ["catalog", producer.id], queryFn: () => api.catalog(producer.id), enabled: producer.record, retry: retryReach, staleTime: 5 * 60_000 });
  const described = useQuery({ queryKey: ["recipes", producer.id], queryFn: () => api.recipes(producer.id), enabled: producer.record, retry: retryReach, staleTime: 60_000 });
  const places = useMemo(() => placesOf(catalog.data?.entries), [catalog.data]);
  const fixture = useMemo(() => fixtureParameters(described.data), [described.data]);
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [placeEdits, setPlaceEdits] = useState<Record<string, unknown>>({});
  const [fixtureEdits, setFixtureEdits] = useState<Record<string, unknown>>({});
  // The producer's declared start until another place is picked, else its first place, as a film of the producer starts.
  const start = useMemo(() => defaultStartOf(described.data, places), [described.data, places]);
  const place: StartPlace | null = places.find((p) => p.id === (placeId ?? start?.place)) ?? places[0] ?? null;
  const placeValues = { ...defaultsFor(place?.params ?? []), ...(place && placeId === null && place.id === start?.place ? start.params : {}), ...placeEdits };
  const fixtureSet = { ...defaultsFor(fixture), ...fixtureEdits };
  const ctx: PropCtx = {
    catalog: { entries: catalog.data?.entries ?? null, unavailable: catalog.isError ? explain(catalog.error).detail : null },
    valueTypes: described.data?.valueTypes ?? [],
    hints: genericHints,
  };
  return {
    places,
    place,
    fixture,
    placeValues,
    fixtureSet,
    ctx,
    pick: (id: string) => {
      setPlaceId(id);
      setPlaceEdits({});
    },
    setPlaceValue: (name: string, v: unknown) => setPlaceEdits((e) => ({ ...e, [name]: v })),
    setFixtureValue: (name: string, v: unknown) => setFixtureEdits((e) => ({ ...e, [name]: v })),
    /** What the record request adds: the start, and the fixture's parameters that are set. */
    request: () => {
      const parameters = fixtureValues(fixture, fixtureSet);
      return { ...(place ? { start: startOf(place, placeValues) } : {}), ...(parameters ? { parameters } : {}) };
    },
  };
}

/** The Record panel's place picker, the picked place's params and the fixture's parameters; nothing when the producer offers none. */
function RecordStart({ where }: { where: ReturnType<typeof useRecordStart> }) {
  const { places, place, fixture } = where;
  if (places.length === 0 && fixture.length === 0) return null;
  const row = (spec: ParameterSpec, value: unknown, set: (v: unknown) => void) => (
    <div key={spec.name} role="group" aria-label={spec.title ?? spec.name} className="grid grid-cols-[6rem_minmax(0,16rem)] items-center gap-x-2" title={spec.about}>
      <span className="truncate text-xs text-muted-foreground">{spec.title ?? spec.name}</span>
      <PropertyControl spec={spec} value={value} onChange={set} ctx={where.ctx} invalid={false} />
    </div>
  );
  return (
    <div role="group" aria-label="Where it starts" className="max-w-2xl space-y-1.5">
      {place && (
        <div className="grid grid-cols-[6rem_minmax(0,16rem)] items-center gap-x-2">
          <span className="text-xs text-muted-foreground">Starts at</span>
          <Select value={place.id} onValueChange={where.pick}>
            <SelectTrigger size="sm" className="h-7 text-xs" aria-label="Where it starts">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {places.map((p) => (
                <SelectItem key={p.id} value={p.id} title={p.about ?? undefined}>
                  {p.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {place?.params.map((spec) => row(spec, where.placeValues[spec.name], (v) => where.setPlaceValue(spec.name, v)))}
      {fixture.map((spec) => row(spec, where.fixtureSet[spec.name], (v) => where.setFixtureValue(spec.name, v)))}
    </div>
  );
}
