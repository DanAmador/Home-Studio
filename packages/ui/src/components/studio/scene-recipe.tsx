import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, CircleAlert, Clock, Film, Loader2, Plus, RotateCcw, X } from "lucide-react";
import type { ParameterSpec, Problem } from "@homestudio/contract";
import type { CompositionDetail, CompositionShot, Footage } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { explain } from "@/lib/api";
import { problemsOf } from "@/lib/films";
import { cn } from "@/lib/utils";
import { useLiveCheck } from "../recipe-editor/check";
import { changedFrom, fmtSec, FPS, problemsFor, type Values } from "../recipe-editor/model";
import { PropertyRow, type PropCtx } from "../recipe-editor/props";
import { probeScene } from "./motion";
import { Fold, matchesFilter, useInspectorFilter } from "./inspector-filter";
import { MomentPalette } from "./moment-palette";
import { paletteOf, pastePhrase, targetOf, type NewMoment } from "./moments";
import type { PlayerElement } from "./project-panels";
import { CaseRuns, useCaseRuns } from "./case-runs";
import { useSceneCase, useSceneSummary, type SceneCase } from "./scene-case";
import { actionsOf, clipSchedules, otherClips, scheduleFromLabels, scheduleSpecs } from "./schedule";

/**
 * What a scene is made from: its recipe and case, edited here with the recipe's own controls (a
 * weapon with its catalog pickers, numbers with their ranges, the keys of a time row), checked as
 * you go. The case stays the record (ADR 0002): an edit is kept (as the scene's variables, or in
 * this browser for footage inside an authored scene) until Film again writes it into the case and films the scene from it. The
 * timeline's Moments row edits the same values, and its palette drops keys and actions onto it.
 */
export function SceneRecipe({
  detail,
  scene,
  footage,
  run,
  refilm,
  filming,
  playhead,
  player,
  clipOffset,
}: {
  detail: CompositionDetail;
  scene: CompositionShot;
  footage: Footage | undefined;
  run: (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;
  refilm: (shots?: string[], overwrite?: boolean) => Promise<unknown>;
  filming: boolean;
  /** The playhead in seconds of the scene's clip: where a new key goes. */
  playhead: number;
  /** The player, whose live timeline the scene's schedule is read from (#59). */
  player: PlayerElement | null;
  /** Where the scene starts in its clip, in seconds; null until its footage's data is read. */
  clipOffset: number | null;
}) {
  const state = useSceneCase(detail, scene, footage, run);
  // The bodies the shot has, for a camera key's Look at: its data track's regions, which is where the
  // Camera lane's inspector reads the regions it can frame.
  const summary = useSceneSummary(detail.name, scene.slot);
  if (state.state === "none" || state.state === "error") return <p className="text-muted-foreground">{state.why}</p>;
  if (state.state === "loading") return <p className="text-[11px] text-muted-foreground">Reading its case…</p>;
  const c = state.scene;
  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline gap-2">
        <span className="font-display text-base leading-none">{c.recipe.name}</span>
        <span className="tc truncate text-[10px] text-muted-foreground" title={`case ${c.ref.case} of ${c.ref.experiment}`}>
          {c.ref.experiment} / {c.ref.case}
        </span>
        {c.href && (
          <a href={c.href} className="ml-auto shrink-0 text-[10.5px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" title={c.newest ? `Its newest shot, ${c.newest}` : `Open ${c.recipe.name}`}>
            open recipe
          </a>
        )}
      </div>
      <CaseSettings
        key={`${scene.slot}:${c.ref.experiment}/${c.ref.case}`}
        c={c}
        filming={filming}
        playhead={playhead}
        refilm={() => refilm([footage!.shot], true)}
        timing={() => timingFromTimeline(c, scene, player, clipOffset)}
        bodies={summary.data?.regions}
      />
    </div>
  );
}

/**
 * A case's settings in the recipe's own controls, Film again, its runs. `timing` reads the
 * schedule off the scene's timeline; footage inside an authored scene (`inside`) has neither that nor
 * variables of its own: its scene's own timeline isn't its clip's.
 */
export function CaseSettings({ c, filming, playhead, refilm, timing, inside = false, bodies }: { c: SceneCase; filming: boolean; playhead: number; refilm: () => Promise<unknown>; timing?: () => string; inside?: boolean; /** The bodies the shot has, for a camera key's Look at. */ bodies?: string[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [problems, setProblems] = useState<Problem[]>([]);
  const { last } = useCaseRuns(c.producer, c.ref);
  const shownProblems = problems.length > 0 || c.changed.length > 0 ? problems : (last?.state === "failed" ? problemsOf(last) : []);
  const filter = useInspectorFilter();
  const propCtx: PropCtx = { catalog: { entries: c.entries, unavailable: c.catalogError }, valueTypes: c.valueTypes, hints: c.hints, ...(bodies?.length ? { bodies } : {}) };
  const act = async (what: string, work: () => Promise<unknown>) => {
    setBusy(what);
    setSaid(null);
    try {
      await work();
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  // Each lane's parameters, in the lane's order; any the lanes don't hold (a switch naming lanes) at the end.
  // A take's shot edits only its own clip's schedule: the others' are left out, as shown.
  const shown = otherClips(c.specs, c.valueTypes, c.values);
  const sections = c.layout.lanes.map((lane) => {
    const own = [...lane.moments, ...lane.keys, ...(lane.length ? [lane.length] : []), ...lane.props].filter((s) => !shown.has(s.name));
    own.forEach((s) => shown.add(s.name));
    return { id: lane.id, title: lane.title, color: lane.color, specs: own };
  });
  const rest = c.specs.filter((s) => !shown.has(s.name));
  if (rest.length) sections.push({ id: "more", title: "More", color: "var(--muted-foreground)", specs: rest });
  // The filter keeps the settings whose name, label or hint holds it; a section it names keeps them all.
  const kept = (title: string, specs: ParameterSpec[]) =>
    matchesFilter(filter, title)
      ? specs
      : specs.filter((s) => {
          const w = c.layout.words(s, c.values, c.entries);
          return matchesFilter(filter, s.name, w.label, w.hint);
        });
  const filtered = sections.map((sec) => ({ ...sec, specs: kept(sec.title, sec.specs) }));

  const palette = paletteOf(c.layout, c.specs, c.valueTypes, c.values, (s) => c.layout.words(s, c.values, c.entries).label, c.entries);
  const put = (item: NewMoment) => {
    const out = pastePhrase(c.values, { items: [{ ...item, rel: 0 }], span: 0 }, playhead, targetOf(c.specs, c.valueTypes, c.values, c.entries), FPS);
    if (out.pasted) c.setAll(out.patch);
    setSaid(out.left.length ? `Left ${out.left.join(", ")}` : null);
  };

  return (
    <div className="space-y-2.5">
      {!filter && palette.length > 0 && (
        <Fold inner title="Add a moment" summary={`${palette.length}`}>
          <MomentPalette items={palette} playheadSec={playhead} onAdd={put} />
        </Fold>
      )}
      {filter && filtered.every((sec) => sec.specs.length === 0) && <p className="text-[11px] text-muted-foreground">No setting of this case matches “{filter}”.</p>}
      <div className="-mx-1.5 space-y-1">
        {filtered
          .filter((sec) => sec.specs.length > 0)
          .map((sec) => {
            const edited = sec.specs.filter((s) => c.changed.includes(s.name)).length;
            const broken = sec.specs.filter((s) => problemsFor(shownProblems, s.name).length > 0).length;
            // Folded until opened, unless it holds edits not saved yet, problems from check, or the filter is narrowing it.
            const unfolded = filter ? true : (open[sec.id] ?? (edited > 0 || broken > 0));
            return (
              <div key={sec.id} className="rounded-lg border bg-card/40">
                <button type="button" aria-expanded={unfolded} onClick={() => setOpen((o) => ({ ...o, [sec.id]: !unfolded }))} className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left">
                  {unfolded ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
                  <span className="size-2 rounded-full" style={{ background: sec.color }} />
                  <span className="text-[12px]">{sec.title}</span>
                  {edited > 0 && <span className="tc text-[10px] text-primary">● {edited}</span>}
                  {broken > 0 && <span className="tc text-[10px] text-destructive">● {broken}</span>}
                  <span className="tc ml-auto text-[10px] text-muted-foreground">{sec.specs.length}</span>
                </button>
                {unfolded && (
                  <div className="space-y-0.5 border-t px-2 py-1">
                    {sec.specs.map((s: ParameterSpec) => {
                      const w = c.layout.words(s, c.values, c.entries);
                      if (s.type.kind === "times")
                        return <TimesRow key={s.name} title={w.label} hint={w.hint} keys={(c.values[s.name] as number[] | undefined) ?? []} base={(c.base[s.name] as number[] | undefined) ?? []} playhead={playhead} onChange={(keys) => c.set(s.name, keys)} />;
                      return (
                        <PropertyRow
                          key={s.name}
                          spec={s}
                          values={c.values}
                          base={c.base[s.name]}
                          onChange={(v) => c.set(s.name, v)}
                          onReset={() => c.set(s.name, c.base[s.name])}
                          ctx={propCtx}
                          problems={problemsFor(shownProblems, s.name)}
                          stale={false}
                          title={w.label}
                          hint={w.hint}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
      </div>

      {c.changed.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/[0.06] p-2.5">
          <p className="text-[11px] leading-snug">
            {c.changed.length} {c.changed.length === 1 ? "setting differs" : "settings differ"} from case {c.ref.case}, which the footage was filmed with.
            {inside || c.inBrowser ? " They're kept in this browser until it's filmed again." : " They're kept as the scene's settings until it's filmed again."}
          </p>
          <LiveCheck producer={c.producer} recipe={c.recipe.name} parameters={changedFrom(c.specs, c.values, c.defaults)} onProblems={setProblems} />
          <div className="flex flex-wrap gap-1.5">
            <Button size="xs" disabled={!!busy || filming} onClick={() => void act("save", async () => setSaid(await c.save(refilm)))} title="Write settings and film again">
              {busy === "save" ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> : <Film className="size-3" />} Film again
            </Button>
            <Button size="xs" variant="ghost" disabled={!!busy} onClick={() => void act("back", c.putBack)}>
              <RotateCcw className="size-3" /> Put back
            </Button>
          </div>
        </div>
      ) : (
        <>
          <LiveCheck producer={c.producer} recipe={c.recipe.name} parameters={changedFrom(c.specs, c.values, c.defaults)} onProblems={setProblems} onlyProblems />
        </>
      )}
      <CaseRuns c={c} disabled={!!busy || filming} />
      {timing && clipSchedules(scheduleSpecs(c.specs, c.valueTypes, c.entries), c.values).length > 0 && (
        <Button size="xs" variant="outline" disabled={!!busy || filming} onClick={() => setSaid(timing())} title="Its schedule from the scene's timeline">
          <Clock className="size-3" /> Timing from the timeline
        </Button>
      )}
      {said && <p className="text-[11px] text-muted-foreground">{said}</p>}
    </div>
  );
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Sets the case's schedule from the scene's live timeline (#59): every GSAP label named `do:who` is
 * an action at its second, which is that much past where the scene starts in its clip. It's held
 * like any edit, until Film again. Says what it read and what it left.
 */
function timingFromTimeline(c: SceneCase, scene: CompositionShot, player: PlayerElement | null, clipOffset: number | null): string {
  const win = player?.iframeElement?.contentWindow;
  const motion = win ? probeScene(win, scene.slot) : null;
  if (!motion) return "The scene's timeline isn't in the player yet.";
  if (clipOffset === null) return "Where the scene starts in its clip isn't read yet; try again in a moment.";
  // A take's shot plays one clip: its timeline is that clip's schedule.
  const [schedule] = clipSchedules(scheduleSpecs(c.specs, c.valueTypes, c.entries), c.values);
  if (!schedule) return "Its recipe takes no schedule.";
  const { actions, read } = scheduleFromLabels(motion.labels, schedule, { offset: clipOffset, seconds: scene.seconds, fps: FPS, rate: scene.rate }, actionsOf(c.values[schedule.spec.name]));
  const left = read.flatMap((r) => (r.ok ? [] : [`${r.name} (${r.why})`]));
  if (actions.length === 0) return `No label on its timeline is an action, do:who.${left.length ? ` Left: ${left.join(", ")}.` : ""}`;
  c.set(schedule.spec.name, actions);
  return `${actions.length} ${actions.length === 1 ? "action" : "actions"} from its labels, now its ${schedule.spec.name}.${left.length ? ` Left: ${left.join(", ")}.` : ""}`;
}

/** A row of keys in seconds of the clip: each one to type or take out, and one more at the playhead. They're the diamonds on the timeline's Moments row too. */
function TimesRow({ title, hint, keys, base, playhead, onChange }: { title: string; hint: string; keys: number[]; base: number[]; playhead: number; onChange: (keys: number[]) => void }) {
  const changed = JSON.stringify(keys) !== JSON.stringify(base);
  const at = r2(Math.max(0, playhead));
  return (
    <div className="space-y-1 py-1" title={hint}>
      <div className="flex items-center gap-1">
        <span className="truncate text-[11.5px] text-foreground/90">{title}</span>
        {changed && (
          <button type="button" onClick={() => onChange(base)} aria-label={`Put ${title} back`} title="Back to how it started" className="shrink-0 text-primary/80 hover:text-primary">
            <RotateCcw className="size-3" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {keys.map((k, i) => (
          <KeyChip key={`${i}:${k}`} value={k} onCommit={(v) => onChange([...keys.slice(0, i), v, ...keys.slice(i + 1)].sort((a, b) => a - b))} onRemove={() => onChange(keys.filter((_, j) => j !== i))} />
        ))}
        <button
          type="button"
          onClick={() => !keys.includes(at) && onChange([...keys, at].sort((a, b) => a - b))}
          className="tc inline-flex h-6 items-center gap-0.5 rounded-md border border-dashed px-1.5 text-[10.5px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
          title="Add a key where the playhead is"
        >
          <Plus className="size-3" /> {fmtSec(at)}
        </button>
      </div>
    </div>
  );
}

function KeyChip({ value, onCommit, onRemove }: { value: number; onCommit: (v: number) => void; onRemove: () => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n >= 0 && n !== value) onCommit(r2(n));
    else setDraft(String(value));
  };
  return (
    <span className="tc inline-flex h-6 items-center rounded-md border bg-card/60 pl-1 text-[10.5px]">
      <input value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} inputMode="decimal" className="w-9 bg-transparent text-right outline-none" aria-label="Key, in seconds" />
      <span className="text-muted-foreground">s</span>
      <button type="button" onClick={onRemove} aria-label="Take this key out" className="grid size-5 place-items-center text-muted-foreground hover:text-destructive">
        <X className="size-2.5" />
      </button>
    </span>
  );
}

/** Check's answer for the settings as edited, asked as they change, in a line. When `onlyProblems` is set, stays quiet unless check found a problem. */
function LiveCheck({ producer, recipe, parameters, onProblems, onlyProblems = false }: { producer: string; recipe: string; parameters: Values; onProblems: (p: Problem[]) => void; onlyProblems?: boolean }) {
  const { check } = useLiveCheck(producer, recipe, parameters);
  const answered = check.status === "done" && check.key === check.want ? check.result : null;
  const problems = answered && !answered.ok ? answered.problems : null;
  useEffect(() => onProblems(problems ?? []), [problems, onProblems]);
  if (onlyProblems) {
    if (!problems?.length) return null;
    return (
      <p className="flex items-start gap-1.5 text-[11px] text-destructive">
        <CircleAlert className="mt-px size-3 shrink-0" /> {problems.map((p) => p.message).join(" ")}
      </p>
    );
  }
  if (check.error) return <p className="text-[11px] text-muted-foreground">{check.error.detail}</p>;
  if (!answered)
    return (
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" /> checking
      </p>
    );
  return answered.ok ? (
    <p className={cn("flex items-center gap-1.5 text-[11px] text-ok")}>
      <CheckCircle2 className="size-3" /> check passes
    </p>
  ) : (
    <p className="flex items-start gap-1.5 text-[11px] text-destructive">
      <CircleAlert className="mt-px size-3 shrink-0" /> {answered.problems.map((p) => p.message).join(" ")}
    </p>
  );
}
