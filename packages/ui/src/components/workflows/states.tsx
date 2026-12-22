import type { CutState, Export, NodeKind, WorkflowItem, WorkflowItemState } from "@homestudio/contract/api";
import { RANGE_LOOK } from "@/components/cuts/SourceTimeline";
import { cn } from "@/lib/utils";
import { type Counts, KINDS, STATE_ORDER } from "./graph";

/** An item's state in the owner's words; a parked one says what it waits on. */
export function stateWord(item: Pick<WorkflowItem, "state" | "parked">): string {
  if (item.state === "parked") return item.parked === "review" ? "waiting on review" : item.parked === "capped" ? "held at the Claude cap" : "waiting on a producer";
  return item.state === "cached" ? "done (cached)" : item.state;
}

type DotState = WorkflowItemState | Export["state"] | CutState | "stale";

const TONE: Record<Exclude<DotState, CutState | "stale">, string> = {
  planned: "bg-muted-foreground/30",
  queued: "bg-muted-foreground/70",
  running: "bg-primary animate-pulse",
  rendering: "bg-primary animate-pulse",
  parked: "border-2 border-primary",
  done: "bg-ok",
  cached: "bg-ok/50",
  failed: "bg-destructive",
  skipped: "bg-muted-foreground/20",
  cancelled: "bg-muted-foreground/30",
};

export function StateDot({ state }: { state: DotState }) {
  const look = state in RANGE_LOOK ? RANGE_LOOK[state as CutState | "stale"].dot : TONE[state as Exclude<DotState, CutState | "stale">];
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", look)} />;
}

/** A step's items as small dots with their counts, what needs a look first. */
export function StateCounts({ counts }: { counts: Counts }) {
  const present = STATE_ORDER.filter((s) => counts[s]);
  if (present.length === 0) return <span className="text-[12px] text-muted-foreground">no items yet</span>;
  return (
    <ul className="flex flex-wrap gap-x-2 gap-y-0.5">
      {present.map((s) => (
        <li key={s} className="tc flex items-center gap-1 text-[12px] text-muted-foreground" title={`${counts[s]} ${s === "parked" ? "waiting" : s}`}>
          <StateDot state={s} />
          {counts[s]}
          <span className="sr-only">{s === "parked" ? "waiting" : s}</span>
        </li>
      ))}
    </ul>
  );
}

/** A node's kind as a pill: "Native · HomeStudio", "Prompt · Claude", "Gate · You", "Output · Out", in the kind's colour; `only` drops the word where a group's heading already says it. */
export function KindBadge({ kind, only }: { kind: NodeKind; only?: boolean }) {
  const k = KINDS.find((x) => x.kind === kind)!;
  return (
    <span
      data-kind={kind}
      className="tc inline-block rounded-full border px-1.5 py-px text-[12px] leading-snug"
      style={{ color: k.colour, background: `color-mix(in oklab, ${k.colour} 12%, transparent)`, borderColor: `color-mix(in oklab, ${k.colour} 40%, transparent)` }}
    >
      {only ? k.badge : `${k.label} · ${k.badge}`}
    </span>
  );
}
