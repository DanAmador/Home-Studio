import { useState } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
import type { ShotDetail } from "@homestudio/contract/api";
import { aspectLabel, formatBytes, formatDateTime, formatDuration, formatValue, relativeTime, sizeLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="legend">{label}</dt>
      <dd className="tc mt-1.5 text-[12.5px] leading-snug text-foreground">{children}</dd>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="text-muted-foreground transition-colors hover:text-foreground"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch {
          /* no clipboard in this context */
        }
      }}
    >
      {done ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
    </button>
  );
}

/**
 * The clapper board: what this shot is, as its manifest says. `recipeName`: the recipe's own name when the page knows
 * it (the recipe editor's shot page), since the manifest's script path only gives a label made from the file name
 * (`UiShotCommand.cs` reads "Ui shot command" for a game's `ui`).
 */
export function Slate({ detail, recipeName }: { detail: ShotDetail; recipeName?: string | null }) {
  const { shot, manifest } = detail;
  return (
    <aside className="overflow-hidden rounded-xl border bg-card/70" aria-label="Slate">
      <div className="clapper h-3.5 border-b" aria-hidden />
      <div className="space-y-5 p-4">
        <div>
          <p className="legend">Recipe</p>
          <p className="mt-2 font-display text-[30px] leading-none tracking-tight">{recipeName ?? shot.recipeLabel ?? "Unknown"}</p>
          {shot.recipe && <p className="tc mt-2 break-all text-[10px] leading-snug text-muted-foreground">{shot.recipe}</p>}
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-4 border-t pt-4">
          {shot.width && shot.height && (
            <Field label="Frame">
              {shot.width}×{shot.height}
              <span className="block text-[10.5px] text-muted-foreground">
                {sizeLabel(shot.width, shot.height)} · {aspectLabel(shot.width, shot.height)}
              </span>
            </Field>
          )}
          {shot.fps && (
            <Field label="Rate">
              {shot.fps} fps
              <span className="block text-[10.5px] text-muted-foreground">frame-locked</span>
            </Field>
          )}
          {shot.durationSeconds !== null && (
            <Field label="Length">
              {shot.media === "still" ? "1 frame" : formatDuration(shot.durationSeconds)}
              {shot.media !== "still" && <span className="block text-[10.5px] text-muted-foreground">{shot.frames} frames</span>}
            </Field>
          )}
          <Field label="On disk">{formatBytes(shot.sizeBytes)}</Field>
          {shot.filmedAt && (
            <Field label="Filmed" className="col-span-2">
              {formatDateTime(shot.filmedAt)}
              <span className="ml-2 text-[10.5px] text-muted-foreground">{relativeTime(shot.filmedAt)}</span>
            </Field>
          )}
          {shot.commit && (
            <Field label="Commit" className="col-span-2">
              <span className="flex items-center gap-2">
                <span title={shot.commit}>{shot.commit.slice(0, 10)}</span>
                <CopyButton text={shot.commit} label="Copy full commit hash" />
              </span>
            </Field>
          )}
        </dl>

        {manifest && shot.values && Object.keys(shot.values).length > 0 && (
          <div className="border-t pt-4">
            <p className="legend mb-2.5">Experiment values</p>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(shot.values).map(([k, v]) => (
                <span key={k} className="tc rounded-[4px] border bg-primary/10 px-2 py-1 text-[11px] text-muted-foreground">
                  {k} <span className="text-primary">{v === "" ? "∅" : formatValue(v)}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {shot.health.length > 0 && (
          <ul className="space-y-1.5 border-t pt-4">
            {shot.health.map((h) => (
              <li key={h.code + h.message} className={cn("flex gap-2 text-xs leading-snug", h.level === "error" ? "text-rec" : "text-primary")}>
                <AlertTriangle className="mt-px size-3.5 shrink-0" />
                <span>{h.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
