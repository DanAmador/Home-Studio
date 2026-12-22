import type { ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import type { ParameterSpec } from "@homestudio/contract";
import { sameValue } from "@/lib/params";
import { cn } from "@/lib/utils";
import { chipsOf, pickLane } from "./lane";
import type { Lane } from "@/components/recipe-editor/layout";
import { fmtSec } from "@/components/recipe-editor/model";
import { KeyPlot, MomentPlot } from "./plots";
import type { StageCtx } from "./stage";
import { Row, useAxis } from "@/components/recipe-editor/timeline";
import { setView } from "./view";

/** The plan: what you ask the recipe for, as keys on the time axis. */

export const planH = (names: boolean) => (names ? 28 : 24);

/** A row's label: a plain-word name (the parameter's own in its tooltip), a mark when it changed, and what is wrong with it. */
export function PlainLabel({
  color,
  label,
  sub,
  tip,
  count,
  changed,
  onReset,
  flagged,
  warned,
  selected,
  onClick,
  right,
  dim,
}: {
  color: string;
  label: string;
  sub?: ReactNode;
  tip?: string;
  count?: number;
  changed?: boolean;
  onReset?: () => void;
  /** Check found something wrong. */
  flagged?: boolean;
  /** Something is outside the clip. */
  warned?: boolean;
  selected?: boolean;
  onClick?: () => void;
  right?: ReactNode;
  /** Nothing set on it: an empty row you can add to. */
  dim?: boolean;
}) {
  const body = (
    <>
      <span className="h-4 w-[3px] shrink-0 rounded-full" style={{ background: color }} />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[11.5px] leading-[14px]", flagged ? "text-destructive" : warned ? "text-primary" : dim ? "text-muted-foreground" : "text-foreground/90")}>
          {label}
          {changed && <span className="ml-1 text-primary">●</span>}
        </span>
        {sub && <span className="tc block truncate text-[9.5px] leading-[11px] text-muted-foreground">{sub}</span>}
      </span>
      {right}
      {count !== undefined && <span className="tc text-[10px] text-muted-foreground">{count}</span>}
      {(flagged || warned) && <AlertTriangle className={cn("size-3 shrink-0", flagged ? "text-destructive" : "text-primary")} />}
    </>
  );
  const cell = "flex h-full min-w-0 flex-1 items-center gap-2 pl-6 pr-2 text-left";
  return (
    <div title={tip} className={cn("group/label flex h-full items-center", selected && "bg-accent/50")}>
      {onClick ? (
        <button type="button" onClick={onClick} aria-pressed={selected} className={cn(cell, "outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}>
          {body}
        </button>
      ) : (
        <div className={cell}>{body}</div>
      )}
      {changed && onReset && (
        // Hidden until the row is hovered or has focus, but always reachable by Tab.
        <button
          type="button"
          aria-label={`Put ${label} back`}
          title="Back to how it started"
          onClick={onReset}
          className="mr-2 shrink-0 rounded text-muted-foreground opacity-0 outline-none transition-opacity hover:text-primary focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-focus-within/label:opacity-100 group-hover/label:opacity-100"
        >
          <RotateCcw className="size-3" />
        </button>
      )}
    </div>
  );
}

export function PlanRows({ ctx, lane, names }: { ctx: StageCtx; lane: Lane; names: boolean }) {
  if (lane.keys.length + lane.moments.length === 0 && !lane.length) return <WholeClipRow ctx={ctx} lane={lane} names={names} />;
  return (
    <>
      {lane.length && <MomentRow ctx={ctx} lane={lane} spec={lane.length} length names={names} />}
      {lane.moments.map((s) => (
        <MomentRow key={s.name} ctx={ctx} lane={lane} spec={s} names={names} />
      ))}
      {lane.keys.map((s) => (
        <KeyRow key={s.name} ctx={ctx} lane={lane} spec={s} names={names} />
      ))}
    </>
  );
}

/** Where a value started: the picked shot's, or the default. */
const baseOf = (ctx: StageCtx, name: string) => (ctx.doc.origin ? ctx.doc.origin[name] : ctx.doc.defaults[name]);

/** A `times` parameter as a row of keys you add to, drag and remove. */
function KeyRow({ ctx, lane, spec, names }: { ctx: StageCtx; lane: Lane; spec: ParameterSpec; names: boolean }) {
  const { doc, layout } = ctx;
  const keys = (doc.values[spec.name] as number[] | undefined) ?? [];
  const flags = ctx.keyFlagsOf(spec);
  const on = doc.sel.lane === lane.id && doc.sel.param === spec.name;
  const w = layout.words(spec, doc.values, doc.catalog.entries);
  const h = planH(names);
  const pick = (key: number | null) => {
    setView({ lane: lane.id });
    ctx.selectKey(lane.id, spec.name, key);
  };
  return (
    <Row
      h={h}
      className={cn("group/plan bg-white/[0.02]", on && "bg-white/[0.04]")}
      label={
        <PlainLabel
          color={lane.color}
          dim={keys.length === 0}
          label={w.label}
          sub={names ? `${spec.name} · ${keys.length} ${keys.length === 1 ? "key" : "keys"}` : undefined}
          tip={w.hint}
          count={names ? undefined : keys.length}
          changed={!sameValue(spec, keys, baseOf(ctx, spec.name))}
          onReset={() => doc.reset(spec.name)}
          flagged={[...flags.values()].some((f) => f.some((x) => x.source === "check"))}
          warned={flags.size > 0}
          selected={on && doc.sel.key === null}
          onClick={() => pick(null)}
        />
      }
    >
      <KeyPlot
        name={w.label}
        keys={keys}
        onChange={(k) => doc.setKeys(spec.name, k)}
        color={lane.color}
        h={h}
        selected={on ? doc.sel.key : null}
        onSelect={pick}
        flags={flags}
        ghosts={ctx.ghostKeysOf(spec.name)}
        echo={ctx.echoOf(spec)}
        snapTo={ctx.snapTargets}
      />
      {keys.length === 0 && <span className="pointer-events-none absolute inset-y-0 left-3 hidden items-center text-[10.5px] text-muted-foreground group-hover/plan:flex">No keys yet. Click anywhere on this row to add one.</span>}
    </Row>
  );
}

/** A number that is a second of the clip, as one key; or the clip's own length, as one key at its end. */
function MomentRow({ ctx, lane, spec, length, names }: { ctx: StageCtx; lane: Lane; spec: ParameterSpec; length?: boolean; names: boolean }) {
  const { doc, layout } = ctx;
  const value = Number(doc.values[spec.name] ?? 0);
  const flags = length ? [] : ctx.momentFlagsOf(spec);
  const on = doc.sel.lane === lane.id && doc.sel.param === spec.name;
  const w = layout.words(spec, doc.values, doc.catalog.entries);
  const h = planH(names);
  const pick = () => {
    setView({ lane: lane.id });
    ctx.selectKey(lane.id, spec.name, null);
  };
  return (
    <Row
      h={h}
      className={cn("bg-white/[0.02]", on && "bg-white/[0.04]")}
      label={
        <PlainLabel
          color={lane.color}
          label={w.label}
          sub={names ? `${spec.name} · ${fmtSec(value)}` : undefined}
          right={names ? undefined : <span className="tc text-[10px] text-muted-foreground">{fmtSec(value)}</span>}
          tip={w.hint}
          changed={!sameValue(spec, doc.values[spec.name], baseOf(ctx, spec.name))}
          onReset={() => doc.reset(spec.name)}
          flagged={flags.some((x) => x.source === "check")}
          warned={flags.length > 0}
          selected={on}
          onClick={pick}
        />
      }
    >
      <MomentPlot
        name={w.label}
        value={value}
        onChange={(sec) => doc.set(spec.name, length ? Math.max(1, sec) : sec)}
        color={lane.color}
        h={h}
        selected={on}
        onSelect={pick}
        flags={flags}
        ghosts={length ? [] : ctx.ghostMomentsOf(spec.name)}
        snapTo={ctx.snapTargets}
        range={length || doc.seconds === null ? ctx.axisFrames / ctx.fps : doc.seconds}
      />
    </Row>
  );
}

/** A lane with no times: what it sets holds for the whole clip, drawn as one bar. */
function WholeClipRow({ ctx, lane, names }: { ctx: StageCtx; lane: Lane; names: boolean }) {
  const a = useAxis();
  const h = planH(names);
  const facts = chipsOf(ctx, lane)
    .filter((c) => !c.colour)
    .map((c) => c.text);
  const empty = lane.props.length + lane.switches.length === 0;
  return (
    <Row
      h={h}
      className="bg-white/[0.02]"
      label={
        <PlainLabel
          color={lane.color}
          dim={empty}
          label={empty ? "Nothing to set" : "For the whole clip"}
          sub={names ? lane.props.map((s) => s.name).join(" · ") : undefined}
          tip={empty ? `${ctx.layout.recipe.name} has no parameters here.` : `These don't change during the clip, so they have no keys: set them in the properties panel.\n\n${facts.join("\n")}`}
          onClick={empty ? undefined : () => pickLane(ctx, lane.id, true)}
        />
      }
    >
      {!empty && (
        <div className="absolute inset-y-0 flex items-center" style={{ left: a.x(0), width: a.x(ctx.axisFrames) - a.x(0) }}>
          <div
            className="tc flex h-[14px] w-full items-center overflow-hidden whitespace-nowrap rounded-[3px] px-2 text-[9.5px] text-foreground/80"
            style={{ background: `color-mix(in oklch, ${lane.color} 22%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in oklch, ${lane.color} 45%, transparent)` }}
            title={facts.join(", ")}
          >
            {facts.join(" · ")}
          </div>
        </div>
      )}
    </Row>
  );
}
