import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConfigurationImportAnswer, ConfigurationSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";

const INVALIDATED_KEYS = [["configuration"], ["producers"], ["workflows"], ["nodes"], ["brands"], ["connections"], ["preps"]] as const;

/**
 * Configuration panel inside Settings (646, 647): shows the loaded configuration's name and counts
 * (steps, workflows, producers, destinations, looks), Reload, Switch buttons when not fixed, Export, and Import.
 */
export function ConfigurationSectionBody() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["configuration"], queryFn: api.configuration, retry: retryReach });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<{ bundle: unknown; answer: ConfigurationImportAnswer } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refreshSummary = async (next: ConfigurationSummary) => {
    queryClient.setQueryData(["configuration"], next);
    await Promise.all(INVALIDATED_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [...key] })));
  };

  const applyUpdate = async (action: () => Promise<ConfigurationSummary>) => {
    setBusy(true);
    setError(null);
    setPendingImport(null);
    try {
      await refreshSummary(await action());
    } catch (err) {
      setError(explain(err).detail);
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    try {
      const bundle = await api.exportConfiguration();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${query.data?.id ?? "configuration"}.homestudio-configuration.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(explain(err).detail);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (bundle: unknown, confirm = false) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.importConfiguration(bundle, confirm);
      if (res.requiresConfirmation) {
        setPendingImport({ bundle, answer: res });
        return;
      }
      setPendingImport(null);
      if (res.configuration) await refreshSummary(res.configuration);
    } catch (err) {
      setError(explain(err).detail);
    } finally {
      setBusy(false);
    }
  };

  if (query.isPending) return <p className="text-xs text-muted-foreground">Reading the configuration…</p>;
  if (query.isError) return <p className="text-xs text-destructive">{explain(query.error).detail}</p>;

  const conf = query.data;
  const counts = conf.counts;
  const switchChoices = !conf.fixed && conf.available ? conf.available : [];

  return (
    <div className="space-y-3 rounded-md border p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground">{conf.name}</span>
        <span className="tc text-[12px] text-muted-foreground">{conf.id}</span>
        {conf.fixed && <span className="tc text-[12px] text-muted-foreground">fixed</span>}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void handleExport()}>
            Export
          </Button>
          {!conf.fixed && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".json,.homestudio-configuration.json,application/json"
                className="hidden"
                aria-label="Import configuration file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  void f.text().then((text) => handleImport(JSON.parse(text))).catch((err) => setError(explain(err).detail));
                }}
              />
              <Button size="xs" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
                Import
              </Button>
            </>
          )}
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void applyUpdate(api.reloadConfiguration)}>
            {busy ? "Reloading…" : "Reload"}
          </Button>
        </div>
      </div>
      <p data-testid="configuration-counts" className="text-muted-foreground">
        {counts.steps} steps · {counts.workflows} workflows · {counts.producers} producers · {counts.destinations} destinations · {counts.looks} looks
      </p>
      {pendingImport && (
        <div role="alert" className="space-y-2 rounded border border-amber-500/40 bg-amber-500/5 p-2.5">
          <p className="font-medium text-foreground">
            "{pendingImport.answer.summary.name}" brings {pendingImport.answer.riskySteps.length} command or code step(s). Trust and load them?
          </p>
          <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
            {pendingImport.answer.riskySteps.map((s) => (
              <li key={s.id}>
                <span className="font-medium text-foreground">{s.name}</span> ({s.kind}): {s.detail}
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-2">
            <Button size="xs" disabled={busy} onClick={() => void handleImport(pendingImport.bundle, true)}>
              Trust & Import
            </Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => setPendingImport(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {switchChoices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <span className="text-muted-foreground">Switch:</span>
          {switchChoices.map((choice) => (
            <Button
              key={choice.id}
              size="xs"
              variant={choice.id === conf.id ? "default" : "outline"}
              disabled={busy || choice.id === conf.id}
              onClick={() => void applyUpdate(() => api.switchConfiguration(choice.id))}
            >
              {choice.name}
            </Button>
          ))}
        </div>
      )}
      {error && <p className="text-destructive">{error}</p>}
    </div>
  );
}
