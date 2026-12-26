import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ModelsView } from "@homestudio/contract/api";
import { Button, Progress, Row, Rows, Status } from "@/components/parts";
import { api, explain } from "@/lib/api";
import { formatBytes } from "@/lib/format";

/** The models, asked again every second while one downloads. */
export function useModels() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["models"], queryFn: api.models, staleTime: 30_000, refetchInterval: (q) => (q.state.data?.models?.some((m) => m.running) ? 1000 : false) });
  const [refusal, setRefusal] = useState<string | null>(null);
  const sent = async (...asks: (() => Promise<ModelsView>)[]) => {
    setRefusal(null);
    try {
      for (const ask of asks) client.setQueryData<ModelsView>(["models"], await ask());
    } catch (error) {
      setRefusal(explain(error).detail);
    }
  };
  const download = (ids: string[]) => sent(...ids.map((id) => () => api.downloadModel(id)));
  return { models: query.data?.models, line: query.data?.line ?? null, failed: query.isError, refusal, download, notNow: () => sent(api.modelsNotNow) };
}

/** Settings' list: each model, what it is for, and its download. */
export function ModelRows() {
  const { models, failed, refusal, download } = useModels();
  if (failed) return <p className="type-small text-muted-foreground">The models couldn't be read.</p>;
  if (!models) return <p className="type-small text-muted-foreground">Looking…</p>;
  if (models.length === 0) return <p className="type-small text-muted-foreground">None needed.</p>;
  return (
    <>
      <Rows flush aria-label="Models">
        {models.map((m) => (
          <Row
            key={m.id}
            testid={`model-${m.id}`}
            wrap
            title={m.name}
            sub={
              <>
                <span className="block">{`${formatBytes(m.bytes)}${m.optional ? ", optional" : ""} · ${m.why}`}</span>
                {!m.here && m.running && (
                  <span className="mt-1 block text-foreground">
                    <Progress label={`Downloading ${m.name}: ${formatBytes(m.done)} of ${formatBytes(m.bytes)}`} value={(m.done / m.bytes) * 100} />
                  </span>
                )}
                {m.error && !m.running && <span role="alert" className="block text-destructive">{m.error}</span>}
              </>
            }
            status={m.here ? <Status is="ready">Here</Status> : undefined}
            actions={
              !m.here && !m.running ? (
                <Button aria-label={`${m.error ? "Retry" : "Download"} ${m.name}`} onClick={() => void download([m.id])}>
                  {m.error ? "Retry" : "Download"}
                </Button>
              ) : undefined
            }
          />
        ))}
      </Rows>
      {refusal && <p role="alert" className="type-small text-destructive">{refusal}</p>}
    </>
  );
}

/**
 * The one line under the header (857): what something here needs a model for, how big it is, Download and Not now. While it loads it
 * says how far, and it goes when it is done. The engine decides when it shows (`line`), so it is there only once a model is needed.
 */
export function ModelsNotice() {
  const { line, refusal, download, notNow } = useModels();
  if (!line) return null;
  const error = refusal ?? line.error;
  return (
    <section aria-label="One-time download" data-testid="models-notice" className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-popover px-5 py-2 type-body text-popover-foreground lg:h-12 lg:flex-nowrap lg:py-0">
      {line.state === "loading" ? (
        <Progress label={`Downloading what is needed to ${line.to}: ${formatBytes(line.done)} of ${formatBytes(line.bytes)}. You can keep working.`} value={(line.done / line.bytes) * 100} />
      ) : (
        <>
          <p className="min-w-0 lg:truncate">
            {error ? <span role="alert">{error}</span> : `HomeStudio needs a one-time download to ${line.to}. Everything else works without it.`}
          </p>
          <span className="flex shrink-0 items-center gap-2 lg:ml-auto">
            <Button onClick={() => void download(line.models)}>{`${error ? "Retry" : "Download"} (${formatBytes(line.bytes)})`}</Button>
            <Button look="bare" onClick={() => void notNow()}>
              Not now
            </Button>
          </span>
        </>
      )}
    </section>
  );
}
