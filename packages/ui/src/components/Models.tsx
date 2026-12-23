import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ModelsView } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";

type Model = ModelsView["models"][number];

/** The models, asked again every second while one downloads. */
export function useModels() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["models"], queryFn: api.models, staleTime: 30_000, refetchInterval: (q) => (q.state.data?.models?.some((m) => m.running) ? 1000 : false) });
  const [refusal, setRefusal] = useState<string | null>(null);
  const download = async (ids: string[]) => {
    setRefusal(null);
    try {
      for (const id of ids) client.setQueryData<ModelsView>(["models"], await api.downloadModel(id));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    }
  };
  return { models: query.data?.models, failed: query.isError, refusal, download };
}

const total = (models: Model[], of: (m: Model) => number) => models.reduce((sum, m) => sum + of(m), 0);

function Progress({ label, done, bytes }: { label: string; done: number; bytes: number }) {
  return (
    <span className="flex items-center gap-2">
      <progress aria-label={`Downloading ${label}`} max={bytes} value={done} className="h-1.5 w-32 accent-primary" />
      <span className="tc text-muted-foreground">
        {formatBytes(done)} of {formatBytes(bytes)}
      </span>
    </span>
  );
}

/** Settings' list: each model, what it is for, and its download. */
export function ModelRows() {
  const { models, failed, refusal, download } = useModels();
  if (failed) return <p className="text-xs text-muted-foreground">The models couldn't be read.</p>;
  if (!models) return <p className="text-xs text-muted-foreground">Looking…</p>;
  if (models.length === 0) return <p className="text-xs text-muted-foreground">None needed.</p>;
  return (
    <>
      <ul className="divide-y rounded-md border">
        {models.map((m) => (
          <li key={m.id} className="space-y-1 px-3 py-2 text-xs" data-testid={`model-${m.id}`}>
            <div className="flex min-h-6 items-center gap-3">
              <span className="min-w-0 truncate font-medium">{m.name}</span>
              <span className="tc shrink-0 text-muted-foreground">
                {formatBytes(m.bytes)}
                {m.optional && ", optional"}
              </span>
              <span className="ml-auto shrink-0">
                {m.here ? (
                  <span className="font-medium text-ok">Here</span>
                ) : m.running ? (
                  <Progress label={m.name} done={m.done} bytes={m.bytes} />
                ) : (
                  <Button size="xs" variant="outline" aria-label={`${m.error ? "Retry" : "Download"} ${m.name}`} onClick={() => void download([m.id])}>
                    {m.error ? "Retry" : "Download"}
                  </Button>
                )}
              </span>
            </div>
            <p className="text-muted-foreground">{m.why}</p>
            {m.error && !m.running && <p role="alert" className="text-destructive">{m.error}</p>}
          </li>
        ))}
      </ul>
      {refusal && <p role="alert" className="text-xs text-destructive">{refusal}</p>}
    </>
  );
}

const LATER = "homestudio.modelsLater";

/** Under the header while a model the steps need isn't here: one press downloads them all, and work goes on meanwhile. */
export function ModelsNotice() {
  const { models, refusal, download } = useModels();
  const [later, setLater] = useState(() => sessionStorage.getItem(LATER) === "1");
  const needed = (models ?? []).filter((m) => !m.optional);
  const missing = needed.filter((m) => !m.here);
  if (missing.length === 0 || later) return null;
  const running = missing.filter((m) => m.running);
  const idle = missing.filter((m) => !m.running);
  const error = refusal ?? idle.find((m) => m.error)?.error;
  return (
    <section aria-label="Models" data-testid="models-notice" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-popover px-5 py-2 text-xs text-popover-foreground">
      <span>{running.length > 0 ? "Downloading what HomeStudio needs to hear words and find people. You can keep working." : "HomeStudio needs a one-time download to hear words and find people in your recordings."}</span>
      {running.length > 0 && <Progress label="the models" done={total(needed, (m) => (m.here ? m.bytes : m.done))} bytes={total(needed, (m) => m.bytes)} />}
      {error && <span role="alert" className="text-destructive">{error}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {idle.length > 0 && (
          <Button size="xs" onClick={() => void download(idle.map((m) => m.id))}>
            {`${error ? "Retry" : "Download"} (${formatBytes(total(idle, (m) => m.bytes))})`}
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            sessionStorage.setItem(LATER, "1");
            setLater(true);
          }}
        >
          {running.length > 0 ? "Hide" : "Later"}
        </Button>
      </span>
    </section>
  );
}
