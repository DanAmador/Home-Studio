import { newerConversation } from "@/lib/assistant";
import { useEffect, useState } from "react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { CompositionDetail, EngineEvent, FilmJob } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { keepListening } from "@/lib/events";
import { landedShots, recordJob } from "@/lib/films";

/** How long a burst of the same kind of event (render progress, a library change) waits before the lists it concerns are read once. */
export const THROTTLE_MS = 2000;

/** What one event holds, or undefined for text that isn't a JSON object (a half-written frame, a proxy's message). */
export function parseEngineEvent(data: unknown): EngineEvent | undefined {
  if (typeof data !== "string") return undefined;
  try {
    const value: unknown = JSON.parse(data);
    return value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string" ? (value as EngineEvent) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs `run` at once, then at most once per `ms` more: calls inside the wait fold into one run at its end.
 * `cancel` drops a run still waiting.
 */
export function throttled(run: () => void, ms: number = THROTTLE_MS): { (): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let again = false;
  const fire = () => {
    run();
    timer = setTimeout(() => {
      timer = undefined;
      if (again) {
        again = false;
        fire();
      }
    }, ms);
  };
  const call = () => {
    if (timer) again = true;
    else fire();
  };
  call.cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    again = false;
  };
  return call;
}

/**
 * Listens to the engine's event stream. A shot appearing in a producer's folder (say, mid-film)
 * refreshes the lists without polling, the Editor's state arrives as it changes, and so does each
 * film job's. Returns whether the stream is connected. A stream the engine dropped (a restart) is
 * opened again, so the page comes back online by itself, and every list is read again once.
 */
export function useEngineEvents(): boolean {
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);

  useEffect(() => {
    // Each burst of one kind of event reads its lists once per wait, not once per event.
    // The projects show their compositions, footage, takes and renders, so each of those changing asks for them.
    const projectList = throttled(() => void queryClient.invalidateQueries({ queryKey: ["projects"] }));
    const jobLists = throttled(() => {
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["exports"] });
    });
    const libraryLists = throttled(() => {
      void queryClient.invalidateQueries({ queryKey: ["library"] });
      void queryClient.invalidateQueries({ queryKey: ["tracks"] });
      void queryClient.invalidateQueries({ queryKey: ["prep", "bindings"] });
    });
    const runLists = throttled(() => {
      void queryClient.invalidateQueries({ queryKey: ["workflow-runs"] });
      void queryClient.invalidateQueries({ queryKey: ["cuts"] });
    });
    const workerRow = throttled(() => void queryClient.invalidateQueries({ queryKey: ["workers"] }), 1000);
    const throttles = [projectList, jobLists, libraryLists, runLists, workerRow];
    // The first hello is the page's own start: its reads are fresh. Any later one is a reconnect.
    let connectedBefore = false;
    const listen = (source: EventSource) => {
      const on = (type: EngineEvent["type"], handle: (event: EngineEvent) => void) =>
        source.addEventListener(type, (e) => {
          const event = parseEngineEvent((e as MessageEvent<string>).data);
          if (event) handle(event);
        });

      // A reconnect may have missed job changes and edits, so it asks for them again.
      on("hello", () => {
        setLive(true);
        // Whatever came while the stream was down is missed (a composition's edit, a job, a shot, a library change):
        // every list is read again once, the ones on screen now and the rest when next opened. A read that gave up is among them.
        if (connectedBefore) void queryClient.invalidateQueries();
        connectedBefore = true;
      });
      // The workers row reads the queue, the holds and the Editor's state, so any of them asks for it again.
      on("hold", () => workerRow());
      // Claude (or the studio's inspector, `by`) changed a composition's files: its page reads it again, and its player follows.
      on("composition-files", (event) => {
        if (event.type !== "composition-files") return;
        // Told first, so the read the page follows knows who changed it.
        window.dispatchEvent(new CustomEvent("homestudio:composition-files", { detail: { name: event.name, by: event.by } }));
        void queryClient.invalidateQueries({ queryKey: ["composition", event.name], exact: true });
        // A composition Claude made (`cut_bits`) is in the lists too.
        void queryClient.invalidateQueries({ queryKey: ["compositions"], exact: true });
        projectList();
        void queryClient.invalidateQueries({ queryKey: ["framing", event.name] });
        // What an element plays, and so the shots it can swap to, changed.
        void queryClient.invalidateQueries({ queryKey: ["footage-candidates", event.name] });
      });
      // A voice's transcript was queued, started, written or failed: its clip shows where it stands, then its words.
      on("transcript", (event) => {
        if (event.type !== "transcript") return;
        // What holds to its words, and the captions, were placed on them (HomeStudio#106): the player follows.
        if (event.transcript.state === "done") window.dispatchEvent(new CustomEvent("homestudio:composition-files", { detail: { name: event.name } }));
        void queryClient.invalidateQueries({ queryKey: ["composition", event.name], exact: true });
        if (event.transcript.state !== "done") return;
        void queryClient.invalidateQueries({ queryKey: ["transcript", event.name, event.file] });
      });
      // A music file's beats were analysed: the composition's Script is read again, for the bars and sections it now lists.
      on("beats", (event) => {
        if (event.type !== "beats") return;
        void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "composition" && q.queryKey[1] === event.name && q.queryKey[2] === "script" });
      });
      // A comment pass ("Work comments") as it goes: its entries, and the threads it answers.
      on("comment-pass", (event) => {
        if (event.type !== "comment-pass") return;
        void queryClient.invalidateQueries({ queryKey: ["comment-pass", event.id] });
        void queryClient.invalidateQueries({ queryKey: ["comment-passes"] });
        void queryClient.invalidateQueries({ queryKey: ["threads"] });
      });
      // A recording came in, moved, was taken out, or its words moved on (HomeStudio#112).
      // A prep step's state moved too (prep-recipes#155): a recording's tracks are listed again, and a body whose hash moved is read again.
      on("library", () => {
        // A folder bound to a prep says so on the library (prep-recipes#163): `prep, bindings` goes with them.
        libraryLists();
        projectList();
      });
      // A step needs a model that isn't here, or one arrived (857): the line under the header comes or goes.
      on("models", () => void queryClient.invalidateQueries({ queryKey: ["models"] }));
      // A workflow run moved (workflows map, #255): the page reads that run again.
      on("workflow", (event) => {
        if (event.type !== "workflow") return;
        void queryClient.invalidateQueries({ queryKey: ["workflow-run", event.run.id] });
        // So do the runs' lists (the Workflows page, the editor's runs, the studio's bar), and the Cuts boards,
        // whose states are the runs' Reviews and renders (330 R6): once per wait, whatever the run count.
        runLists();
      });
      // Claude's conversation in a composition, as it goes: the drawer reads it from the cache.
      on("conversation", (event) => {
        if (event.type === "conversation") queryClient.setQueryData(["conversation", event.conversation.composition], (current: typeof event.conversation | undefined) => newerConversation(current, event.conversation));
      });
      on("shots-changed", (event) => {
        if (event.type !== "shots-changed") return;
        for (const key of ["shots", "shot", "data"]) queryClient.invalidateQueries({ queryKey: [key, event.producer] });
        // A clip that came or went: a take it is says so.
        projectList();
      });
      // A record run as it goes (HomeStudio#95); one done wrote a recipe, so the producer's recipes are read again.
      on("record", (event) => {
        if (event.type !== "record") return;
        queryClient.setQueryData(["record", event.run.producer], event.run);
        if (event.run.state === "done") void queryClient.invalidateQueries({ queryKey: ["recipes", event.run.producer] });
      });
      on("status", (event) => {
        if (event.type !== "status") return;
        queryClient.setQueryData(["status", event.producer], event.status);
        workerRow();
      });
      on("job", (event) => {
        if (event.type === "job" && event.job.kind === "render") {
          // The exports list shows the jobs too. A progress step alone waits its turn; a change of state is read at once.
          if (event.job.state === "rendering" && event.job.progress?.percent !== 0) jobLists();
          else {
            jobLists.cancel();
            void queryClient.invalidateQueries({ queryKey: ["jobs"] });
            void queryClient.invalidateQueries({ queryKey: ["exports"] });
          }
          if (event.job.state !== "rendering" || event.job.progress?.percent === 0) void queryClient.invalidateQueries({ queryKey: ["workers"] });
          if (event.job.state === "done") {
            void queryClient.invalidateQueries({ queryKey: ["renders", event.job.composition] });
            void queryClient.invalidateQueries({ queryKey: ["cuts"] });
            projectList();
          }
        }
        if (event.type === "job" && event.job.kind === "film") {
          const before = queryClient.getQueryData<FilmJob[]>(["films"])?.find((j) => j.id === event.job.id);
          if (before?.state !== event.job.state) void queryClient.invalidateQueries({ queryKey: ["workers"] });
          recordJob(queryClient, event.job);
          // A film that landed: the list gains its shot, and that shot alone (read while it was being filmed) is read again.
          // The compositions that play it are read again (one waiting on it puts it in, and says so itself), and what's outdated in each.
          if (event.job.state === "done") {
            const { producer, shot } = event.job;
            for (const name of compositionsPlaying(queryClient, producer, landedShots(event.job))) void queryClient.invalidateQueries({ queryKey: ["composition", name], exact: true });
            void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "composition" && q.queryKey[2] === "outdated" });
            void queryClient.invalidateQueries({ queryKey: ["shots", producer] });
            projectList();
            void queryClient.invalidateQueries({ queryKey: ["footage-candidates"] });
            for (const key of ["shot", "data"]) void queryClient.invalidateQueries({ queryKey: [key, producer, shot] });
          }
        }
      });
    };
    const stop = keepListening(() => new EventSource("/api/events"), listen, setLive);
    return () => {
      stop();
      for (const t of throttles) t.cancel();
    };
  }, [queryClient]);

  return live;
}

/** The compositions read so far that play one of `shots` of `producer`: as a scene's shot, or as footage a scene names. */
export function compositionsPlaying(queryClient: QueryClient, producer: string, shots: string[]): string[] {
  const wanted = new Set(shots);
  return queryClient
    .getQueriesData<CompositionDetail>({ predicate: (q) => q.queryKey[0] === "composition" && q.queryKey.length === 2 })
    .filter(
      ([, d]) =>
        d &&
        // The scenes that play something, at any depth, and the films they hold as choices.
        (placedLeaves(d.shotsInOrder).some((s) => (s.producer === producer && wanted.has(s.shot)) || s.alternatives?.some((a) => a.producer === producer && wanted.has(a.shot))) ||
          d.footage.some((f) => f.producer === producer && wanted.has(f.shot))),
    )
    .map(([key]) => key[1] as string);
}
