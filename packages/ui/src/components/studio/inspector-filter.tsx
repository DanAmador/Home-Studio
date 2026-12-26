import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A folded part of the inspector: its title and summary, opened on a click. It starts folded unless `defaultOpen`.
 * `mark` puts a dot before the title (an element on screen now).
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
  const [shown, setShown] = useState(defaultOpen);
  const Chevron = shown ? ChevronDown : ChevronRight;
  return (
    <section className={cn(inner ? "rounded-lg border bg-card/40" : "border-b", className)}>
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
        className={cn("flex w-full min-w-0 items-center gap-1.5 text-left", inner ? "px-2 py-1.5" : "px-3.5 py-2.5")}
      >
        <Chevron className="size-3.5 shrink-0 text-muted-foreground" />
        {mark && <span className="size-1.5 shrink-0 rounded-full" style={{ background: mark }} />}
        <span className={cn("flex min-w-0 items-center gap-1.5", inner ? "text-xs" : "type-body")}>{title}</span>
        {summary !== undefined && <span className="tc ml-auto min-w-0 truncate pl-2 text-xs text-muted-foreground">{summary}</span>}
      </button>
      {shown && <div className={cn(inner ? "space-y-2 border-t px-2 py-2 text-xs" : "space-y-2 px-3.5 pb-3 text-xs")}>{children}</div>}
    </section>
  );
}
