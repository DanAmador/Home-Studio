import { ChevronDown, ChevronRight, SlidersHorizontal } from "lucide-react";
import type { ParameterSpec } from "@homestudio/contract";
import { cn } from "@/lib/utils";
import type { SummaryChip, Values } from "@/components/recipe-editor/hints";
import type { Lane as LaneInfo } from "@/components/recipe-editor/layout";
import { fmtSec, toFrame } from "@/components/recipe-editor/model";
import { PlanRows } from "./plan";
import { Result } from "./result";
import type { StageCtx } from "./stage";
import { Row, useAxis } from "@/components/recipe-editor/timeline";
import { isDataOpen, isLaneOpen, setLaneOpen, setView, type View } from "./view";

const HEAD_H = 30;

/** A lane picked: the properties panel is about it, and `[`, `]` and S act on it. */
export function pickLane(ctx: StageCtx, lane: string, openPanel?: boolean): void {
  setView(openPanel ? { lane, panel: true } : { lane });
  ctx.selectKey(lane, null, null);
}

export function LaneChip({ lane, className }: { lane: LaneInfo; className?: string }) {
  return (
    <span className={cn("tc inline-grid h-[18px] min-w-[30px] place-items-center rounded px-1 text-[9px] font-semibold text-black", className)} style={{ background: lane.color }}>
      {lane.short}
    </span>
  );
}

/** One swimlane: its header, then what you ask for (its keys), then what the shot did (its result). */
export function Lane({ ctx, v, lane, show }: { ctx: StageCtx; v: View; lane: LaneInfo; show: { keys: boolean; results: boolean; names: boolean } }) {
  const open = isLaneOpen(v, lane.id);
  const issues = ctx.issuesOf(lane.id);
  const on = v.lane === lane.id;
  return (
    <div style={{ boxShadow: `inset 3px 0 0 ${lane.color}` }} className="border-b-2 border-b-border">
      <Row
        h={HEAD_H}
        className={cn("bg-white/[0.04]", on && "bg-white/[0.07]")}
        label={
          <div className={cn("flex h-full items-center", on && "bg-accent/30")}>
            <button
              type="button"
              onClick={() => {
                setLaneOpen(lane.id, !open);
                pickLane(ctx, lane.id);
              }}
              aria-expanded={open}
              title={`${lane.title}${lane.blurb ? `: ${lane.blurb}` : ""}\n\n${open ? "Click to fold this lane away ([)." : "Click to open this lane (])."}`}
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2.5 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
              <LaneChip lane={lane} />
              <span className="truncate text-[12px] font-medium">{lane.title}</span>
            </button>
            {issues.check + issues.clip > 0 && (
              <span
                className={cn("tc mr-1 rounded px-1 text-[9.5px]", issues.check ? "bg-destructive/20 text-destructive" : "bg-primary/20 text-primary")}
                title={`${issues.check} from check, ${issues.clip} outside the clip`}
              >
                {issues.check + issues.clip}!
              </span>
            )}
            <button
              type="button"
              aria-pressed={v.solo === lane.id}
              onClick={() => setView({ solo: v.solo === lane.id ? null : lane.id })}
              title={v.solo === lane.id ? "Show every lane again (S)" : `Solo: show only ${lane.title} (S)`}
              className={cn(
                "tc mr-0.5 grid size-[18px] shrink-0 place-items-center rounded border text-[9.5px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                v.solo === lane.id ? "border-primary bg-primary text-primary-foreground" : "border-foreground/15 text-muted-foreground hover:text-foreground",
              )}
            >
              S
            </button>
            <button
              type="button"
              onClick={() => pickLane(ctx, lane.id, true)}
              aria-label={`${lane.title} properties`}
              title={`${lane.title} properties (P)`}
              className={cn("mr-2 grid size-[18px] shrink-0 place-items-center rounded text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", on && v.panel && "text-primary")}
            >
              <SlidersHorizontal className="size-3.5" />
            </button>
          </div>
        }
      >
        {open ? <LaneSummary ctx={ctx} lane={lane} /> : <FoldedKeys ctx={ctx} lane={lane} />}
      </Row>

      {open && show.keys && <PlanRows ctx={ctx} lane={lane} names={show.names} />}
      {open && show.results && <Result ctx={ctx} lane={lane} dataOpen={isDataOpen(v, lane.id)} names={show.names} />}
    </div>
  );
}

/** A lane's time parameters, each with where it sits now: the diamonds a folded lane keeps on its one line. */
export function laneTimes(lane: LaneInfo, values: Values): { sec: number; spec: ParameterSpec; key: number | null }[] {
  return [
    ...lane.keys.flatMap((s) => ((values[s.name] as number[] | undefined) ?? []).map((sec, key) => ({ sec, spec: s, key }))),
    ...lane.moments.map((s) => ({ sec: Number(values[s.name] ?? 0), spec: s, key: null })),
    ...(lane.length ? [{ sec: Number(values[lane.length.name] ?? 0), spec: lane.length, key: null }] : []),
  ];
}

/** A folded lane keeps its keys on its one line; a click opens the lane on that key. */
function FoldedKeys({ ctx, lane }: { ctx: StageCtx; lane: LaneInfo }) {
  const a = useAxis();
  const { doc, layout } = ctx;
  const times = laneTimes(lane, doc.values);
  if (times.length === 0) return <LaneSummary ctx={ctx} lane={lane} />;
  return (
    <>
      {times.map((t, j) => {
        const w = layout.words(t.spec, doc.values, doc.catalog.entries);
        return (
          <button aria-label={`Key ${w.label}`}
            key={j}
            type="button"
            title={`${w.label} · ${fmtSec(t.sec)}`}
            onClick={() => {
              setLaneOpen(lane.id, true);
              setView({ lane: lane.id });
              ctx.selectKey(lane.id, t.spec.name, t.key);
            }}
            className="absolute top-1/2 grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center outline-none"
            style={{ left: a.x(toFrame(t.sec, a.fps)) }}
          >
            <span className="block size-[9px] rotate-45 border border-black/50" style={{ background: lane.color, opacity: 0.9 }} />
          </button>
        );
      })}
    </>
  );
}

/** A value in a few words, for a lane's header when the producer's hints say nothing of it. */
function brief(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "boolean") return v ? "on" : "off";
  if (typeof v === "number" || typeof v === "string") return String(v).length > 24 ? `${String(v).slice(0, 23)}…` : String(v);
  if (Array.isArray(v)) return v.length === 0 ? null : v.every((x) => typeof x === "string") && v.join(", ").length <= 24 ? v.join(", ") : `${v.length} set`;
  return Object.keys(v).length ? "set" : null;
}

/** What a lane holds, on its header, so it says so before you open anything. */
export function chipsOf(ctx: StageCtx, lane: LaneInfo): SummaryChip[] {
  const { doc, layout } = ctx;
  const hinted = layout.hints.summary?.(lane.id, doc.values, doc.catalog.entries);
  if (hinted?.length) return hinted;
  return lane.props.flatMap((s) => {
    const text = brief(doc.values[s.name]);
    return text === null ? [] : [{ text: `${layout.words(s, doc.values, doc.catalog.entries).label}: ${text}` }];
  });
}

function LaneSummary({ ctx, lane }: { ctx: StageCtx; lane: LaneInfo }) {
  const chips = chipsOf(ctx, lane);
  return (
    <button type="button" onClick={() => pickLane(ctx, lane.id, true)} title="Open its properties" className="absolute inset-y-0 left-3 right-3 flex items-center gap-1.5 overflow-hidden text-left outline-none">
      {chips.length === 0 && <span className="tc text-[10px] text-muted-foreground">nothing set</span>}
      {chips.map((c, i) =>
        c.colour ? (
          <span key={i} title={c.title ?? c.text} className="size-3.5 shrink-0 self-center rounded-full border border-black/40" style={{ background: c.colour }} />
        ) : (
          <span key={i} title={c.title ?? c.text} className="inline-flex h-5 max-w-[15rem] shrink-0 items-center truncate rounded border bg-card/70 px-1.5 text-[10.5px]">
            {c.text}
          </span>
        ),
      )}
    </button>
  );
}
