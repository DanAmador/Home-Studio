import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const STATES = {
  "needs-you": { word: "Needs you", dot: "bg-primary" },
  ready: { word: "Ready", dot: "bg-ok" },
  exported: { word: "Exported", dot: "bg-chart-2" },
  failed: { word: "Failed", dot: "bg-destructive" },
  /** Nothing to do and nothing to celebrate: "Rejected", "Edited today". It has no word of its own. */
  quiet: { word: "", dot: "bg-muted-foreground" },
} as const;

/** How a thing stands: a dot and a word, said once. `children` says it more closely ("Exported today"); the colour keeps its meaning. */
export function Status(props: { is: Exclude<keyof typeof STATES, "quiet">; children?: ReactNode } | { is: "quiet"; children: ReactNode }) {
  const { word, dot } = STATES[props.is];
  return (
    <span data-status={props.is} className={cn("inline-flex shrink-0 items-center gap-[7px] type-body whitespace-nowrap", props.is === "needs-you" ? "text-foreground" : "text-muted-foreground")}>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
      {props.children ?? word}
    </span>
  );
}
