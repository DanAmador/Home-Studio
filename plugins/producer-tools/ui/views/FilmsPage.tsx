import { useMemo } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, explain, retryReach } from "@/lib/api";
import { filmProducersOf, filterFilms, filtersOf, STATE_FILTERS, type StateFilter } from "@/lib/exports";
import { activeJobs } from "@/lib/films";
import { exportsHref, useRoute } from "@/lib/route";
import { cn } from "@/lib/utils";
import { FilmDetail, FilmsTable, filmsHref, LiveFilm, LiveRecording, Recordings } from "./ExportsFilms";

const ALL = "all";

/**
 * `#/:films`: the takes the producers' Editors film and the performances their recorders play, the ones running on
 * top, and one opened beside the list (`?film=<id>`). It was Exports' third list; it is the producer tools' own page.
 */
export function FilmsPage() {
  const route = useRoute();
  const queryClient = useQueryClient();
  const filters = filtersOf(route.params);
  const filmId = route.params.get("film");
  // Kept current by the engine's job events (recordJob): every film job it holds, newest first.
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach });
  // Each producer that can record: its recording now, or its last. The engine's record events keep each current.
  const runs = useQueries({
    queries: (producers.data ?? []).filter((p) => p.record).map((p) => ({ queryKey: ["record", p.id], queryFn: () => api.recordRun(p.id), retry: retryReach, staleTime: Infinity })),
  });
  const recordRuns = runs.flatMap((r) => (r.data ? [r.data] : []));
  const recording = recordRuns.filter((r) => r.state === "recording");
  const cancelRecording = useMutation({
    mutationFn: (producer: string) => api.cancelRecord(producer),
    onSuccess: (run) => queryClient.setQueryData(["record", run.producer], run),
  });
  const all = films.data ?? [];
  const shown = useMemo(() => filterFilms(all, filters), [all, filters.producer, filters.state]);
  const live = activeJobs(all);
  const picked = filmId ? (all.find((j) => j.id === filmId) ?? null) : null;
  const keep = new URLSearchParams([...(filters.producer ? [["producer", filters.producer]] : []), ...(filters.state !== "all" ? [["state", filters.state]] : [])]);
  const setFilter = (key: "producer" | "state", value: string) => {
    const next = new URLSearchParams(keep);
    if (value === ALL) next.delete(key);
    else next.set(key, value);
    history.replaceState(null, "", filmsHref(next));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  };

  return (
    <div className="mx-auto max-w-[1680px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="font-display text-4xl leading-none">Films & takes</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            What the producers' Editors film. <a href={exportsHref()} className="underline-offset-4 hover:underline">Exports</a> holds the renders.
          </p>
        </div>
        <p className="tc ml-auto text-xs text-muted-foreground" aria-live="polite">
          {films.data ? `${shown.length} filmed` : ""}
        </p>
      </header>

      {films.isError && <p role="alert" className="text-sm text-destructive">{explain(films.error).detail}</p>}

      {recording.length + live.length > 0 && (
        <section aria-label="Filming" className="space-y-2">
          <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {recording.map((r) => (
              <LiveRecording key={r.id} run={r} cancelling={cancelRecording.isPending} cancel={() => cancelRecording.mutate(r.producer)} />
            ))}
            {live.map((j) => (
              <LiveFilm key={j.id} job={j} keep={keep} />
            ))}
          </ul>
        </section>
      )}

      <div className={cn("grid gap-6", picked && "lg:grid-cols-[minmax(0,1fr)_30rem]")}>
        <section aria-label="Films" className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={filters.producer ?? ALL} onValueChange={(v) => setFilter("producer", v)}>
              <SelectTrigger size="sm" className="tc h-8 w-auto min-w-40 gap-2 text-xs" aria-label="Producer">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL} className="tc text-xs">All producers</SelectItem>
                {filmProducersOf(all).map((p) => (
                  <SelectItem key={p} value={p} className="tc text-xs">{p}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={filters.state} onValueChange={(v) => setFilter("state", v as StateFilter)}>
              <SelectTrigger size="sm" className="tc h-8 w-auto min-w-36 gap-2 text-xs" aria-label="State">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATE_FILTERS.map((s) => (
                  <SelectItem key={s.id} value={s.id} className="tc text-xs">{s.word}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {films.isPending && <p className="text-sm text-muted-foreground">Reading the films…</p>}
          {films.data && shown.length === 0 && <p className="text-sm text-muted-foreground">{all.length === 0 ? "No films yet" : "No film matches these filters."}</p>}
          {shown.length > 0 && <FilmsTable jobs={shown} selected={filmId} keep={keep} />}
          <Recordings runs={recordRuns} />
        </section>

        {picked && (
          <aside aria-label="Details" className="min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
            <FilmDetail job={picked} />
          </aside>
        )}
      </div>
    </div>
  );
}
