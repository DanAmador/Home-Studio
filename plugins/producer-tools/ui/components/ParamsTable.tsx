import { useState } from "react";
import { formatValue } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The parameters the shot was filmed with, as its manifest recorded them. Empty ones are dimmed and can be hidden. */
export function ParamsTable({ parameters }: { parameters: Record<string, unknown> }) {
  const [hideEmpty, setHideEmpty] = useState(true);
  const all = Object.entries(parameters);
  const empty = (v: unknown) => v === "" || v === null || (Array.isArray(v) && v.length === 0);
  const shown = hideEmpty ? all.filter(([, v]) => !empty(v)) : all;
  const hiddenCount = all.length - shown.length;

  return (
    <section aria-label="Parameters" className="rounded-xl border bg-card/50">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <div className="flex items-baseline gap-3">
          <h2 className="legend">Parameters</h2>
          <span className="tc text-[10px] text-muted-foreground">{all.length}</span>
        </div>
        {all.some(([, v]) => empty(v)) && (
          <button type="button" onClick={() => setHideEmpty(!hideEmpty)} className="tc text-[10px] text-muted-foreground transition-colors hover:text-primary">
            {hideEmpty ? `show ${hiddenCount} empty` : "hide empty"}
          </button>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No parameters recorded.</p>
      ) : (
        <dl className="divide-y">
          {shown.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)] gap-3 px-4 py-1.5">
              <dt className="tc truncate text-[11px] text-muted-foreground" title={k}>{k}</dt>
              <dd className={cn("tc break-words text-[11px]", empty(v) ? "text-muted-foreground/50" : "text-foreground")}>{empty(v) ? "∅" : formatValue(v)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
