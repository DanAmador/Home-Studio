import { AlertTriangle } from "lucide-react";
import type { Problem } from "@homestudio/contract";
import { cn } from "@/lib/utils";

const SHOWN_ALLOWED = 12;

/**
 * What a check or a film found wrong. The message is for people; the code is only a label.
 * `named` puts the parameter in front, for problems shown away from their field.
 */
export function ProblemList({ problems, named = false, className }: { problems: Problem[]; named?: boolean; className?: string }) {
  if (problems.length === 0) return null;
  return (
    <ul className={cn("space-y-1.5", className)}>
      {problems.map((p, i) => (
        <li key={i} className="flex gap-2 text-xs leading-snug text-destructive">
          <AlertTriangle className="mt-px size-3.5 shrink-0" strokeWidth={1.75} />
          <div className="min-w-0">
            {named && p.parameter && <span className="tc mr-1.5">{p.parameter}</span>}
            <span className="break-words">{p.message}</span> <span className="tc text-[10px] opacity-70">{p.code}</span>
            {p.allowed && p.allowed.length > 0 && (
              <p className="tc mt-1 break-words text-[10px] text-muted-foreground" title={p.allowed.join(", ")}>
                accepted: {p.allowed.slice(0, SHOWN_ALLOWED).join(", ")}
                {p.allowed.length > SHOWN_ALLOWED && `, and ${p.allowed.length - SHOWN_ALLOWED} more`}
              </p>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
