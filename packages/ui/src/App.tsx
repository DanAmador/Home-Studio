import { Suspense, useEffect, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Header, LiveContext } from "@/components/Header";
import { Notice, TryAgainNotice } from "@/components/Notice";
import { LibraryReading } from "@/components/LibraryReading";
import { ModelsNotice, useModels } from "@/components/Models";
import { PageBoundary } from "@/components/PageBoundary";
import { Button } from "@/components/parts";
import { Skeleton } from "@/components/ui/skeleton";
import { useEngineEvents } from "@/hooks/useEngineEvents";
import { useFileDrop } from "@/hooks/useFileDrop";
import { api, engineSilence, retryReach } from "@/lib/api";
import { DEVLOGS, DEVLOGS_PRODUCER } from "@/lib/library";
import { useOwnerTools } from "@/lib/owner-tools";
import { loadModule } from "@/lib/modules";
import { keepPageTops } from "@/lib/page-top";
import { useProducerTheme } from "@/lib/theme";
import { homeHref, pageOf, useRoute } from "@/lib/route";

const Loading = () => {
  // Past three seconds a bare outline reads as broken, so it says what it is doing.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 3_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="mx-auto max-w-[1680px] px-5 pt-20">
      <Skeleton className="h-12 w-72" />
      <LibraryReading className="mt-4 max-w-sm" />
      {slow && (
        <p role="status" className="mt-4 text-sm text-muted-foreground">
          Still loading… the engine is taking longer than usual.
        </p>
      )}
    </div>
  );
};

/** While a request has run out of time: the plain notice under the menu, Try again, and the engine asked every few seconds so it clears itself when it returns. */
function EngineSilent({ onRetry }: { onRetry: () => void }) {
  useEffect(() => {
    const ask = () => void api.producers().then(onRetry, () => {});
    const t = setInterval(ask, 4_000);
    return () => clearInterval(t);
  }, [onRetry]);
  return (
    <div role="alert" className="flex h-12 items-center justify-center gap-4 border-t bg-popover px-4 type-body text-popover-foreground">
      <span>Engine is not answering.</span>
      <Button onClick={() => void api.producers().then(onRetry, () => {})}>Try again</Button>
    </div>
  );
}

// The composition studio has a top bar of its own (a status dot holds the producer picker and the workers), so it drops the header and its shell fills the page.
// The connection-lost bar and the download line (h-12 each) stand above it instead of covering it.
const barsOnly = (bars: number) => ({ "--header-h": `${bars * 3}rem` }) as CSSProperties;

export function App() {
  const live = useEngineEvents();
  useEffect(keepPageTops, []);
  const dropped = useFileDrop();
  const route = useRoute();
  const { simple } = useOwnerTools();
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach });

  const list = producers.data;
  // A producer in the address that the config doesn't have falls back to a notice, never another producer's pages.
  const producer = list?.find((p) => p.id === route.producer) ?? null;
  // Its module's hints are read as pages open, so they wait for it; one that fails turns the status dot red.
  const loaded = useQuery({ queryKey: ["module", producer?.id], queryFn: () => loadModule(producer!), enabled: !!producer, staleTime: Infinity, retry: false });
  // Its own look while it's open; HomeStudio's again on leaving it.
  useProducerTheme(producer?.theme);

  const { line } = useModels();
  const silent = useSyncExternalStore(engineSilence.subscribe, engineSilence.get);
  const queryClient = useQueryClient();
  const recover = () => void queryClient.invalidateQueries();

  if (producers.isError && silent) {
    return (
      <Notice
        title="Engine is not answering"
        action={
          <div className="flex items-center justify-center gap-4">
            <Button onClick={() => void producers.refetch()}>Try again</Button>
          </div>
        }
      >
        <p>It may be restarting. This page tries again by itself.</p>
      </Notice>
    );
  }
  if (producers.isError) return <TryAgainNotice error={producers.error} onRetry={() => void producers.refetch()} />;
  if (!list || (producer && loaded.isPending)) return <Loading />;
  // The Devlogs (HomeStudio#112) stand where a producer does: compositions of recordings alone, which have none. Every page of theirs but a composition is the Compositions list filtered to them.
  const devlogs = route.producer === DEVLOGS;
  const def = pageOf(devlogs && route.page !== "composition" ? { producer: DEVLOGS, params: route.params, page: "compositions" } : route);
  const open = devlogs ? DEVLOGS_PRODUCER : producer;
  // A page that belongs to a producer the config doesn't have shows a notice.
  if (!def || (def.producer && !open)) {
    return (
      <LiveContext.Provider value={live}>
        <Header producers={list} producer={null}>{silent && <EngineSilent onRetry={recover} />}</Header>
        <main>
          <Notice title={simple ? "That page isn't here" : `No producer called “${route.producer}”`} action={<a href={homeHref} className="text-sm text-primary underline-offset-4 hover:underline">Projects</a>} />
        </main>
      </LiveContext.Provider>
    );
  }
  const studio = !!def.bare;
  const View = def.view;

  return (
    <LiveContext.Provider value={live}>
      {studio ? silent && <EngineSilent onRetry={recover} /> : <Header producers={list} producer={def.producer && !devlogs ? open!.id : null}>{silent && <EngineSilent onRetry={recover} />}</Header>}
      <ModelsNotice />
      {!studio && <LibraryReading className="mx-auto max-w-[1680px] px-6 pt-4" />}
      <main style={studio ? barsOnly(Number(silent) + Number(line !== null)) : undefined}>
        {/* Keyed by page, so leaving a failed one clears its message. */}
        <PageBoundary key={def.key?.(route) ?? def.page}>
          <Suspense fallback={<Loading />}>
            <View route={route} producers={list} producer={open} />
          </Suspense>
        </PageBoundary>
      </main>
      {dropped && def.producer && (
        <p role="status" className="fixed bottom-4 left-1/2 z-50 max-w-md -translate-x-1/2 rounded-lg border bg-popover px-4 py-2.5 text-sm text-popover-foreground shadow-lg">
          {dropped}
        </p>
      )}
    </LiveContext.Provider>
  );
}
