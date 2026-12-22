import { createContext, useContext, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The inspector's filter and its folds. Everything in the inspector starts folded: a fold shows its title and a
 * summary, and opens on a click. Words typed in the filter (at the inspector's top) open every fold and keep, of
 * each list of settings, the ones whose name or words hold them.
 */
const Filter = createContext("");

export const FilterProvider = Filter.Provider;

/** What the inspector's filter holds, trimmed and lower-cased; "" for none. */
export function useInspectorFilter(): string {
  return useContext(Filter);
}

/** Whether any of `texts` holds `filter` (every text does when there's no filter). */
export function matchesFilter(filter: string, ...texts: (string | null | undefined)[]): boolean {
  return !filter || texts.some((t) => !!t && t.toLowerCase().includes(filter));
}

/** The filter box at the inspector's top. */
export function FilterBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="sticky top-0 z-10 border-b bg-background/95 px-3.5 py-2 backdrop-blur">
      <label className="flex h-7 items-center gap-1.5 rounded-md border bg-card/40 px-2 text-xs focus-within:border-primary/60">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && value) {
              e.stopPropagation();
              onChange("");
            }
          }}
          placeholder="Filter settings"
          aria-label="Filter the inspector's settings"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
        {value && (
          <button type="button" onClick={() => onChange("")} aria-label="Clear the filter" className="text-muted-foreground hover:text-foreground">
            <X className="size-3.5" />
          </button>
        )}
      </label>
    </div>
  );
}

/**
 * A folded part of the inspector: its title and summary, opened on a click. It starts folded unless `defaultOpen`,
 * and is open while the filter holds words. `mark` puts a dot before the title (an element on screen now).
 */
export function Fold({
  title,
  summary,
  children,
  defaultOpen = false,
  mark,
  className,
  inner = false,
}: {
  title: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  mark?: string;
  className?: string;
  /** A fold inside another part (a list's item): no rule of its own, a smaller title. */
  inner?: boolean;
}) {
  const filter = useInspectorFilter();
  const [open, setOpen] = useState(defaultOpen);
  const shown = open || !!filter;
  const Chevron = shown ? ChevronDown : ChevronRight;
  return (
    <section className={cn(inner ? "rounded-lg border bg-card/40" : "border-b", className)}>
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
        className={cn("flex w-full min-w-0 items-center gap-1.5 text-left", inner ? "px-2 py-1.5" : "px-3.5 py-2.5")}
      >
        <Chevron className="size-3.5 shrink-0 text-muted-foreground" />
        {mark && <span className="size-1.5 shrink-0 rounded-full" style={{ background: mark }} />}
        <span className={cn("flex min-w-0 items-center gap-1.5", inner ? "text-[12px]" : "legend")}>{title}</span>
        {summary !== undefined && <span className="tc ml-auto min-w-0 truncate pl-2 text-[10px] text-muted-foreground">{summary}</span>}
      </button>
      {shown && <div className={cn(inner ? "space-y-2 border-t px-2 py-2 text-xs" : "space-y-2 px-3.5 pb-3 text-xs")}>{children}</div>}
    </section>
  );
}
