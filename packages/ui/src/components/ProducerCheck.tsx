import { useState } from "react";
import type { ProducerCheckResult, ProducerSummary } from "@homestudio/contract/api";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, explain } from "@/lib/api";
import { compositionsListHref } from "@/lib/route";
import { cn } from "@/lib/utils";

/** Hook + renderer for checking a producer's path, worker readiness, and dry recipe check in Settings (619). */
export function useProducerCheck(producerId: string) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ProducerCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      setResult(await api.checkProducer(producerId));
    } catch (err) {
      setResult(null);
      setError(explain(err).detail);
    } finally {
      setChecking(false);
    }
  };

  return { checking, result, error, check };
}

export function ProducerCheckButton({ checking, onCheck }: { checking: boolean; onCheck: () => void }) {
  return (
    <Button size="xs" variant="outline" disabled={checking} onClick={onCheck}>
      {checking ? "Checking…" : "Check this producer"}
    </Button>
  );
}

export function ProducerCheckLines({ result, error }: { result: ProducerCheckResult | null; error: string | null }) {
  if (!result && !error) return null;
  if (error) return <p className="mt-1.5 text-[11px] text-destructive">{error}</p>;
  return (
    <ul className="mt-2 space-y-1 border-t pt-2 text-[11px]">
      {result!.lines.map((line) => (
        <li key={line.id} className="flex items-start gap-2">
          {line.ok ? (
            <Check aria-label="Passed" className="mt-0.5 size-3.5 shrink-0 text-ok" />
          ) : (
            <X aria-label="Failed" className="mt-0.5 size-3.5 shrink-0 text-destructive" />
          )}
          <div className="min-w-0">
            <span className={cn("font-medium", line.ok ? "text-foreground" : "text-destructive")}>{line.label}: </span>
            <span className="text-muted-foreground">{line.detail}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** One row in Settings → Producers with adapter label from the engine and a "Check this producer" action (619). */
export function ProducerSettingsItem({
  producer: p,
  isOpen,
  statusLabel,
  dotClass,
}: {
  producer: ProducerSummary;
  isOpen: boolean;
  statusLabel: string;
  dotClass: string;
}) {
  const { checking, result, error, check } = useProducerCheck(p.id);
  const kindLabel = p.adapterLabel ?? p.adapter;
  return (
    <li className="px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("size-2 shrink-0 rounded-full", dotClass)} />
        <span className="min-w-0 truncate font-medium">{p.name}</span>
        {kindLabel && <span className="tc text-[10px] text-muted-foreground">{kindLabel}</span>}
        {isOpen && <span className="tc text-[10px] text-muted-foreground">open</span>}
        <span className="text-muted-foreground">{statusLabel}</span>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <ProducerCheckButton checking={checking} onCheck={() => void check()} />
          <a href={compositionsListHref(p.id)} className="text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground">
            Compositions →
          </a>
        </div>
      </div>
      <ProducerCheckLines result={result} error={error} />
    </li>
  );
}
