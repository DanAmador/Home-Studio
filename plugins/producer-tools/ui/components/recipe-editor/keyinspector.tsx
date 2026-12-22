import { Crosshair, Minus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { NumberField } from "@/components/recipe-editor/fields";
import { LaneChip } from "./lane";
import { fmtSec, toFrame, toSec } from "@/components/recipe-editor/model";
import type { StageCtx } from "./stage";

/** The problems check found that no parameter of the recipe explains: its own rules, a name it doesn't know. They sit on the global lane. */
export function LooseProblems({ ctx }: { ctx: StageCtx }) {
  const { doc, layout } = ctx;
  const own = doc.problems.filter((p) => p.parameter === null || !doc.specs.some((s) => s.name === p.parameter));
  if (!own.length) return null;
  return (
    <ul className={cn("space-y-0.5 rounded-md bg-destructive/[0.06] px-2 py-1.5 outline outline-1 outline-destructive/40", doc.stale && "opacity-70")} aria-label={`Problems with ${layout.recipe.name}`}>
      {own.map((p, i) => (
        <li key={i} className="text-[10.5px] leading-snug text-destructive">
          {p.parameter && <span className="tc mr-1">{p.parameter}</span>}
          {p.message}
        </li>
      ))}
    </ul>
  );
}

/** The picked key, by number: its time, a frame either way, the playhead, removal. */
export function KeyInspector({ ctx, label }: { ctx: StageCtx; label: string }) {
  const { doc, player, layout, fps } = ctx;
  const spec = doc.sel.param ? doc.specs.find((s) => s.name === doc.sel.param) : undefined;
  if (!spec) return null;
  const kind = layout.kindOf(spec);
  const lane = layout.lane(layout.laneOf(spec.name));
  const keys = kind === "keys" ? ((doc.values[spec.name] as number[] | undefined) ?? []) : [];
  const key = doc.sel.key;
  const picked = kind === "keys" ? (key !== null ? keys[key] : undefined) : Number(doc.values[spec.name] ?? 0);
  const issues = kind === "keys" ? [...ctx.keyFlagsOf(spec).entries()].filter(([i]) => i === key || i === -1).flatMap(([, f]) => f) : ctx.momentFlagsOf(spec);

  const pick = (list: number[], at: number) => doc.select({ lane: doc.sel.lane, param: spec.name, key: list.indexOf(at) });
  const set = (sec: number) => {
    if (kind !== "keys") return doc.set(spec.name, kind === "length" ? Math.max(1, sec) : sec);
    if (key === null) return;
    const next = keys.map((k, i) => (i === key ? sec : k)).sort((a, b) => a - b);
    doc.setKeys(spec.name, next);
    pick(next, sec);
  };

  return (
    <div className="space-y-2 rounded-lg border bg-card/60 p-2.5" style={{ borderColor: `color-mix(in oklch, ${lane?.color ?? "var(--border)"} 45%, var(--border))` }}>
      <div className="flex items-center gap-2">
        {lane && <LaneChip lane={lane} />}
        <span className="truncate text-[11.5px]" title={spec.name}>
          {label}
        </span>
        {kind === "keys" && key !== null && (
          <span className="tc whitespace-nowrap text-[10px] text-muted-foreground">
            key {key + 1}/{keys.length}
          </span>
        )}
        <span className="tc ml-auto hidden text-[10px] text-muted-foreground 2xl:inline">{kind === "keys" ? "times, seconds of the clip" : kind === "length" ? "the clip's length" : "a second of the clip"}</span>
      </div>
      {picked === undefined ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[11px] text-muted-foreground">
            {keys.length} {keys.length === 1 ? "key" : "keys"}. Click the row to add one, or
          </p>
          <Button
            size="xs"
            variant="outline"
            className="gap-1"
            onClick={() => {
              const at = toSec(player.frame, fps);
              if (keys.includes(at)) return;
              const next = [...keys, at].sort((a, b) => a - b);
              doc.setKeys(spec.name, next);
              pick(next, at);
            }}
          >
            <Plus /> Key at the playhead (A)
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <label className="flex items-center gap-1.5">
            <span className="legend">time</span>
            <NumberField value={picked} unit="s" step={1 / fps} min={0} onChange={(n) => set(toSec(toFrame(n, fps), fps))} />
          </label>
          <span className="tc text-[10.5px] text-muted-foreground">frame {toFrame(picked, fps)}</span>
          <div className="flex items-center gap-1">
            <Button size="icon-xs" variant="outline" aria-label="One frame earlier" title="One frame earlier (,)" onClick={() => set(toSec(Math.max(0, toFrame(picked, fps) - 1), fps))}>
              <Minus />
            </Button>
            <Button size="icon-xs" variant="outline" aria-label="One frame later" title="One frame later (.)" onClick={() => set(toSec(toFrame(picked, fps) + 1, fps))}>
              <Plus />
            </Button>
            <Button size="xs" variant="outline" className="gap-1" onClick={() => set(toSec(player.frame, fps))} title="Move it to the playhead">
              <Crosshair /> = playhead
            </Button>
            {kind === "keys" && key !== null && (
              <Button
                size="xs"
                variant="destructive"
                className="gap-1"
                onClick={() => {
                  doc.setKeys(spec.name, keys.filter((_, i) => i !== key));
                  doc.select({ lane: doc.sel.lane, param: spec.name, key: null });
                }}
              >
                <Trash2 /> Remove
              </Button>
            )}
          </div>
        </div>
      )}
      {issues.length > 0 && (
        <ul className="space-y-0.5">
          {issues.map((f, i) => (
            <li key={i} className={cn("text-[10.5px] leading-snug", f.source === "check" ? "text-destructive" : "text-primary")}>
              <span className="tc mr-1 text-[9px] uppercase opacity-70">{f.source === "check" ? "check" : "clip"}</span>
              {f.message}
            </li>
          ))}
        </ul>
      )}
      {picked !== undefined && issues.length === 0 && <p className="tc text-[10px] text-muted-foreground">{fmtSec(picked)} · drag it on the timeline, or , and . to nudge a frame (⇧: ten)</p>}
    </div>
  );
}
