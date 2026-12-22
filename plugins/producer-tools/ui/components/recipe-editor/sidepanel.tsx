import { ChevronDown, ChevronRight, PanelRightClose } from "lucide-react";
import type { ParameterSpec } from "@homestudio/contract";
import { Button } from "@/components/ui/button";
import { sameValue } from "@/lib/params";
import { cn } from "@/lib/utils";
import { KeyInspector, LooseProblems } from "./keyinspector";
import { LaneChip, pickLane } from "./lane";
import type { Lane } from "@/components/recipe-editor/layout";
import { MarkInspector } from "./marks/inspector";
import { problemsFor } from "@/components/recipe-editor/model";
import { LaneSwitch, PropertyRow } from "@/components/recipe-editor/props";
import type { StageCtx } from "./stage";
import { setView, type View } from "./view";
import { otherClips } from "@/components/studio/schedule";

/** The properties panel: the picked mark, or the picked lane's key and properties, with a tab per lane. */
export function SidePanel({ ctx, v, className }: { ctx: StageCtx; v: View; className?: string }) {
  const { doc, layout, marks } = ctx;
  const lane = layout.lane(v.lane) ?? layout.lanes[0];
  const markPicked = !!marks.selectedId && !!ctx.shot;
  const spec = doc.sel.param ? doc.specs.find((s) => s.name === doc.sel.param) : undefined;
  const keyHere = !markPicked && !!spec && !!lane && layout.laneOf(spec.name) === lane.id && layout.kindOf(spec) !== "prop";
  // The lane tabs as a tablist: ← and → (Home, End) move between lanes and take the focus along.
  const onTabKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const ids = layout.lanes.map((l) => l.id);
    const at = Math.max(0, ids.indexOf(lane?.id ?? ""));
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: ids.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const next = ids[(to + ids.length) % ids.length]!;
    pickLane(ctx, next);
    document.getElementById(`lane-tab-${next}`)?.focus();
  };
  return (
    <section aria-label="Properties" className={cn("flex min-h-0 flex-col rounded-xl border bg-card/50", className)}>
      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5" role="tablist" aria-label="Lane" onKeyDown={onTabKey}>
          {layout.lanes.map((l) => {
            const on = !markPicked && l.id === lane?.id;
            return (
              <button
                key={l.id}
                id={`lane-tab-${l.id}`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls="lane-panel"
                tabIndex={l.id === lane?.id ? 0 : -1}
                onClick={() => pickLane(ctx, l.id)}
                title={`${l.title}${l.blurb ? `: ${l.blurb}` : ""}`}
                className={cn("flex h-7 items-center rounded-md px-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", on ? "bg-accent" : "opacity-55 hover:opacity-100")}
              >
                <LaneChip lane={l} className="min-w-[28px]" />
                {layout.problemsOf(l.id, doc.problems).length > 0 && <span className="ml-1 size-1.5 rounded-full bg-destructive" />}
              </button>
            );
          })}
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Close the properties panel" title="Close the panel (P)" onClick={() => setView({ panel: false })}>
          <PanelRightClose />
        </Button>
      </div>
      <div
        className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5 [scrollbar-width:thin]"
        {...(!markPicked && lane ? { id: "lane-panel", role: "tabpanel", "aria-labelledby": `lane-tab-${lane.id}` } : {})}
      >
        {markPicked ? (
          <>
            <p className="legend">Mark</p>
            <div className="-mx-3 -my-1">
              <MarkInspector marks={marks} spans={ctx.spans} events={ctx.data.events} eventKinds={ctx.eventKinds} frames={ctx.clipFrames} fps={ctx.fps} frame={ctx.player.frame} seek={ctx.player.seek} regions={[...ctx.tracks.keys()]} />
            </div>
          </>
        ) : lane ? (
          <>
            <div>
              <p className="text-[13px] font-medium">{lane.title}</p>
              {lane.blurb && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{lane.blurb}.</p>}
            </div>
            {keyHere && <KeyInspector ctx={ctx} label={layout.words(spec!, doc.values, doc.catalog.entries).label} />}
            {lane.id === layout.global && <LooseProblems ctx={ctx} />}
            {!keyHere && lane.keys.length + lane.moments.length > 0 && (
              <p className="rounded-md bg-muted/40 px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">Click a diamond on the timeline to set its time by number. Click an empty spot on a row to add one.</p>
            )}
            <Sections ctx={ctx} v={v} lane={lane} />
          </>
        ) : null}
      </div>
    </section>
  );
}

/** A lane's properties in the sections its producer's hints group them in; any they don't name go in "More". */
export function Sections({ ctx, v, lane }: { ctx: StageCtx; v: View; lane: Lane }) {
  const { doc, layout } = ctx;
  // A take's shot edits only its own clip's schedule.
  const others = otherClips(doc.specs, doc.valueTypes, doc.values);
  lane = { ...lane, props: lane.props.filter((p) => !others.has(p.name)) };
  const listed = layout.hints.sections?.(lane.id) ?? [];
  const named = new Set(listed.flatMap((s) => s.names));
  const sections: { title: string; specs: ParameterSpec[]; switches?: boolean }[] = [
    ...listed.map((s) => ({ title: s.title, specs: s.names.flatMap((n) => lane.props.filter((p) => p.name === n)) })),
    { title: listed.length ? "More" : "Properties", specs: lane.props.filter((p) => !named.has(p.name)) },
  ].filter((s) => s.specs.length > 0);
  // A lane's switches (a set of choices naming lanes) go in its first section.
  if (lane.switches.length) {
    if (sections[0]) sections[0].switches = true;
    else sections.push({ title: "Properties", specs: [], switches: true });
  }
  if (sections.length === 0) return <p className="text-[11px] text-muted-foreground">Nothing to set here but times.</p>;
  const base = (name: string) => (doc.origin ? doc.origin[name] : doc.defaults[name]);
  return (
    <div className="space-y-1.5">
      {sections.map((s, i) => {
        const key = `${lane.id}:${s.title}`;
        const open = v.sections[key] ?? (i === 0 || sections.length <= 2);
        const all = [...s.specs, ...(s.switches ? lane.switches : [])];
        const edited = all.filter((sp) => !sameValue(sp, doc.values[sp.name], base(sp.name))).length;
        const bad = all.some((sp) => problemsFor(doc.problems, sp.name).length > 0);
        return (
          <div key={key} className="rounded-lg border bg-card/40">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setView((st) => ({ sections: { ...st.sections, [key]: !open } }))}
              className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {open ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
              <span className="legend">{s.title}</span>
              {bad && <span className="size-1.5 rounded-full bg-destructive" title="Check found something wrong here" />}
              {edited > 0 && (
                <span className="tc text-[10px] text-primary" title={`${edited} changed from how it started`}>
                  ● {edited}
                </span>
              )}
              <span className="tc ml-auto text-[10px] text-muted-foreground">{all.length}</span>
            </button>
            {open && (
              <div className="space-y-0.5 border-t px-2 py-1">
                {s.specs.map((sp) => {
                  const w = layout.words(sp, doc.values, doc.catalog.entries);
                  return (
                    <PropertyRow
                      key={sp.name}
                      spec={sp}
                      values={doc.values}
                      base={base(sp.name)}
                      onChange={(value) => doc.set(sp.name, value)}
                      onReset={() => doc.reset(sp.name)}
                      ctx={ctx.propCtx}
                      problems={problemsFor(doc.problems, sp.name)}
                      stale={doc.stale}
                      title={w.label}
                      hint={w.hint}
                    />
                  );
                })}
                {s.switches &&
                  lane.switches.map((sp) => {
                    const w = layout.words(sp, doc.values, doc.catalog.entries);
                    return <LaneSwitch key={sp.name} spec={sp} lane={lane.id} value={doc.values[sp.name]} onChange={(value) => doc.set(sp.name, value)} title={w.label} hint={w.hint} />;
                  })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
