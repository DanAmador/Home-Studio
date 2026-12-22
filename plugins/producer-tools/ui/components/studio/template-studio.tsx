import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, CircleAlert, Film, Loader2, RotateCcw, Sparkles, Trash2, Type } from "lucide-react";
import type { RecipeSpec, ValueTypeSpec } from "@homestudio/contract";
import type { ProducerSummary } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { mediaUrl } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { compositionsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { AddToComposition } from "../recipe-editor/add-to-composition";
import { isTyping } from "@/components/recipe-editor/controls";
import { useRecipeDoc, type Doc } from "@/components/recipe-editor/doc";
import { FilmControl } from "../recipe-editor/film";
import { LaneChip } from "../recipe-editor/lane";
import type { Lane } from "@/components/recipe-editor/layout";
import { MarkInspector } from "../recipe-editor/marks/inspector";
import { KINDS, type MarkKind } from "../recipe-editor/marks/model";
import { changedFrom, differing, fmtSec, toFrame, toSec } from "@/components/recipe-editor/model";
import { statusOf } from "@/lib/films";
import { RunsPanel, useRecipeRuns } from "@/components/studio/case-runs";
import { Monitor, Transport } from "../recipe-editor/monitor";
import { Sections } from "../recipe-editor/sidepanel";
import { useStage, type Resume, type StageCtx } from "../recipe-editor/stage";
import { setView, useView, type View } from "../recipe-editor/view";
import { kindLook } from "@/components/studio/kinds";
import { Library, registeredPanels } from "@/components/studio/library";
import { Crumb, CrumbSep, Panel, StudioShell, useFit } from "@/components/studio/shell";
import { TimelinePanel } from "@/components/studio/timeline-panel";
import { FilmedCameraLane } from "@/components/studio/camera-lane";
import { MomentLane } from "@/components/studio/moment-lane";
import { MomentPalette } from "@/components/studio/moment-palette";
import { momentsOf, paletteOf, pastePhrase, targetOf, type Patch } from "@/components/studio/moments";
import { StudioToolbar } from "@/components/studio/studio-toolbar";
import { KindGrid } from "@/components/studio/text-tab";
import { addLabel } from "@/components/studio/toolbar";
import { ClipRow, CueRows, TickRow, type TrackCue } from "@/components/studio/tracks";

/**
 * A recipe in the studio, opened on one of its shots: the shot plays on the monitor, its marks sit
 * over it on the timeline as a composition's cues do, the moments its parameters set are diamonds to
 * drag, and what its data track says happened runs under it. The inspector is the recipe's settings,
 * lane by lane, which Film sends; or the picked mark. It's the recipe editor's whole engine, laid out
 * as the studio lays out a composition.
 */

export function TemplateStudio({ producer, recipe, valueTypes, take, onTake }: { producer: ProducerSummary; recipe: RecipeSpec; valueTypes: ValueTypeSpec[]; take?: string; onTake?: (id: string) => void }) {
  const doc = useRecipeDoc(producer, recipe, valueTypes, take);
  const { shotId, selectShot } = doc;
  // The address moved to another take (back, a link): open it.
  useEffect(() => {
    if (take && shotId && take !== shotId) selectShot(take);
    // Only when the address changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [take]);
  // A take picked on the page: the address follows.
  useEffect(() => {
    if (onTake && shotId && shotId !== take) onTake(shotId);
    // Only when the page's take changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shotId]);
  const first = doc.layout.lanes[0]?.id ?? "";
  useEffect(() => setView({ lane: first, sections: {} }), [recipe.name, first]);
  const resume = useRef<Resume>({ frame: 0, playing: false });
  // Another take starts afresh: its clip, its data, its marks.
  return <TakeStage key={doc.shotId ?? ""} doc={doc} resume={resume} />;
}

function TakeStage({ doc, resume }: { doc: Doc; resume: React.RefObject<Resume> }) {
  const ctx = useStage(doc, resume);
  const v = useView();
  const [zoom, setZoom] = useState(1);
  const { player, marks, shot } = ctx;
  const producer = doc.producer;

  // ---- keys: Space plays, ← → step, Delete takes the picked mark away, Escape lets go
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const jump = e.shiftKey ? 10 : 1;
      switch (e.key) {
        case " ":
          if (e.target instanceof HTMLButtonElement) return;
          e.preventDefault();
          return player.toggle();
        case "ArrowLeft":
          e.preventDefault();
          return player.step(-jump);
        case "ArrowRight":
          e.preventDefault();
          return player.step(jump);
        case "Escape":
          return marks.select(null);
        case "Delete":
        case "Backspace":
          if (marks.selectedId) {
            e.preventDefault();
            marks.remove(marks.selectedId);
          }
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [player, marks]);

  const cues = useMemo<TrackCue[]>(
    () =>
      marks.marks.flatMap((m) => {
        const s = ctx.spans.get(m.id);
        if (!s || s.orphan) return [];
        return [{ key: m.id, kind: m.kind, label: m.text || (m.target ? `on ${m.target}` : ""), from: s.from, to: Math.max(s.to, s.from + 6), locked: m.pin.type === "event" }];
      }),
    [marks.marks, ctx.spans],
  );
  const ticks = useMemo(() => ctx.data.events.map((e) => ({ frame: e.frame, label: `${ctx.eventKinds[e.kind]?.label ?? e.kind} · ${e.subject}${e.of > 1 ? ` ${e.nth}/${e.of}` : ""}`, color: doc.layout.lane(e.subject)?.color, minor: e.minor })), [ctx.data.events, ctx.eventKinds, doc.layout]);
  const addMark = (kind: MarkKind) => {
    const made = marks.add(kind, { type: "range", from: player.frame, to: Math.min(ctx.clipFrames - 1, player.frame + 2 * ctx.fps) });
    if (made) marks.select(made.id);
  };

  const picked = marks.selectedId ? marks.marks.find((m) => m.id === marks.selectedId) : undefined;
  const groups = doc.groups.filter((g) => g.shots.length > 0);
  const aspect = shot?.width && shot.height ? shot.width / shot.height : 16 / 9;
  // Changed from the take on the monitor (or the defaults, with none): what Film would film differently.
  const changed = differing(doc.specs, doc.values, doc.origin ?? doc.defaults).length;

  const top = (
    <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5">
      <Crumb href={compositionsHref(producer.id)}>{producer.id}</Crumb>
      <CrumbSep />
      <span className="legend">recipe</span>
      <CrumbSep />
      <Crumb current>{doc.recipe.name}</Crumb>
      {groups.length > 0 && (
        <Select value={doc.shotId ?? ""} onValueChange={(id) => doc.selectShot(id)}>
          <SelectTrigger size="sm" className="tc h-7 w-auto max-w-72 gap-1.5 text-[11px]" aria-label="Shot">
            <Film className="size-3.5 text-muted-foreground" />
            <SelectValue placeholder="a new shot" />
          </SelectTrigger>
          <SelectContent position="popper" className="max-h-96">
            {groups.map((g) => (
              <SelectGroup key={g.id ?? ""}>
                <SelectLabel className="legend">{g.label}</SelectLabel>
                {g.shots.map((s) => (
                  <SelectItem key={s.id} value={s.id} className="tc text-xs">
                    {s.case ?? s.name}
                    <span className="ml-2 text-[10px] text-muted-foreground">{s.filmedAt ? relativeTime(s.filmedAt) : ""}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      )}
      {shot && (
        <span className="tc text-[11px] text-muted-foreground">
          {shot.durationSeconds ? `${+shot.durationSeconds.toFixed(2)}s · ` : ""}
          {shot.width}×{shot.height}
          {shot.filmedAt ? ` · filmed ${relativeTime(shot.filmedAt)}` : ""}
        </span>
      )}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <CheckPill doc={doc} />
        {changed > 0 && (
          <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={doc.resetAll} title="Put every setting back as the shot was filmed">
            <RotateCcw className="size-3.5" /> {changed} changed
          </Button>
        )}
        <AddToComposition producer={producer.id} shot={doc.shotId} spans={ctx.spans} />
        <FilmControl doc={doc} />
      </div>
    </div>
  );

  const text = (
    <div className="space-y-3 p-3">
      <KindGrid items={KINDS.map((k) => ({ kind: k, label: addLabel(k), disabled: !shot || !marks.ready, title: `Mark a ${k} at the playhead`, onClick: () => addMark(k) }))} />
    </div>
  );

  const inspector = marks.selectedId ? (
    <div className="pb-6">
      <Panel title="Mark" action={<Button size="xs" variant="ghost" onClick={() => marks.select(null)}>Done</Button>} flush>
        <div className="-mx-3.5 -my-1">
          <MarkInspector marks={marks} spans={ctx.spans} events={ctx.data.events} eventKinds={ctx.eventKinds} frames={ctx.clipFrames} fps={ctx.fps} frame={player.frame} seek={player.seek} regions={[...ctx.tracks.keys()]} />
        </div>
      </Panel>
    </div>
  ) : (
    <Settings ctx={ctx} v={v} />
  );

  return (
    <StudioShell
      top={top}
      library={<Library producer={producer} open={{ recipe: doc.recipe.name, take: doc.shotId }} nodes={{ ...Object.fromEntries(registeredPanels().map((p) => [p.id, null])), text }} />}
      monitor={<TakeMonitor ctx={ctx} aspect={aspect} />}
      inspector={inspector}
      timeline={
        <TimelinePanel
          pinned={
            <>
          {shot && (
            <ClipRow
              clips={[{ key: shot.id, label: shot.case ?? shot.name, from: 0, to: ctx.clipFrames, picture: { kind: "image", src: mediaUrl(shot.media === "still" ? "still" : "thumb", shot.producer, shot.id, shot.filmedAt) } }]}
              selected={null}
              icon={Film}
              title="Shot"
              h={56}
              onPick={() => marks.select(null)}
            />
          )}
              <MomentsRow ctx={ctx} />
              <FilmedCameraLane
                rowId={`camera:${ctx.doc.recipe.name}`}
                specs={ctx.doc.specs}
                valueTypes={ctx.doc.valueTypes}
                values={ctx.doc.values}
                write={writer(ctx.doc)}
                frameOf={(sec) => toFrame(sec, ctx.fps)}
                secOf={(frame) => toSec(frame, ctx.fps)}
                seek={(sec) => ctx.player.seek(toFrame(sec, ctx.fps))}
                end={toSec(ctx.clipFrames, ctx.fps)}
              />
            </>
          }
          frames={ctx.axisFrames}
          fps={ctx.fps}
          playhead={player.frame}
          seek={player.seek}
          zoom={zoom}
          setZoom={setZoom}
          guides={ctx.guides}
          end={ctx.endFrame ?? undefined}
          follow={player.playing}
          tools={
            <StudioToolbar
              tools={[
                {
                  id: "delete",
                  label: "Delete",
                  icon: Trash2,
                  tip: picked ? `Delete the ${kindLook(picked.kind).label.toLowerCase()} mark${picked.text ? ` "${picked.text}"` : ""}` : "Delete what's picked: pick a mark first",
                  keys: "⌫",
                  disabled: !picked,
                  danger: true,
                  run: () => picked && marks.remove(picked.id),
                },
              ]}
              add={[{ items: KINDS.map((k) => ({ id: k, label: addLabel(k), icon: kindLook(k).icon, color: kindLook(k).color, disabled: !shot || !marks.ready, hint: `Mark a ${k} at the playhead`, run: () => addMark(k) })) }]}
            />
          }
        >
          <CueRows
            cues={cues}
            selected={marks.selectedId}
            icon={Type}
            title="Marks"
            empty={shot ? "No marks yet: add one at the playhead" : "Film a shot to mark it"}
            onPick={(c) => {
              marks.select(c.key);
              player.seek(c.from);
            }}
            onRetime={(c, from, to) => marks.update(c.key, { pin: { type: "range", from, to } })}
          />
          {ticks.length > 0 && <TickRow ticks={ticks} icon={Sparkles} title="What happened" onSeek={player.seek} />}
        </TimelinePanel>
      }
    />
  );
}

function TakeMonitor({ ctx, aspect }: { ctx: StageCtx; aspect: number }) {
  const { ref, size } = useFit(aspect, 52);
  return (
    <div ref={ref} className="absolute inset-0 grid place-items-center">
      {size && (
        <div style={{ width: size.w }}>
          <div className="overflow-hidden rounded-lg shadow-[0_24px_60px_-20px_rgb(0_0_0/0.8)] ring-1 ring-white/10">
            <Monitor shot={ctx.shot} videoRef={ctx.videoRef} overlay={ctx.picture.overlay} videoStyle={ctx.picture.videoStyle} onClick={ctx.player.toggle} size={size} className="rounded-none border-0" empty="Never filmed: set it up on the right, then Film." />
          </div>
          <Transport player={ctx.player} fps={ctx.fps} frames={ctx.clipFrames} still={ctx.shot?.media === "still"} className="mt-2.5" />
        </div>
      )}
    </div>
  );
}

/** Check's answer for the values on the page, in a word: ready to film, or what's wrong. */
function CheckPill({ doc }: { doc: Doc }) {
  const { verdict, check } = doc;
  const busy = check.status === "checking" || check.status === "waiting";
  const ok = verdict.canFilm;
  return (
    <span className={cn("tc flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px]", ok ? "border-ok/40 text-ok" : verdict.current && !verdict.current.ok ? "border-destructive/50 text-destructive" : "text-muted-foreground")} title={verdict.why}>
      {busy ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" /> : ok ? <CheckCircle2 className="size-3.5" /> : <CircleAlert className="size-3.5" />}
      {busy ? "checking" : ok ? "ready to film" : verdict.current && !verdict.current.ok ? `${doc.problems.length} to fix` : "not checked"}
    </span>
  );
}

/** The recipe's settings, lane by lane, each unfolding to its properties: what Film sends. */
function Settings({ ctx, v }: { ctx: StageCtx; v: View }) {
  const { doc, layout, shot } = ctx;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <div className="pb-6">
      <Panel title="Shot" flush>
        {shot ? (
          <div className="flex items-center gap-2.5">
            <img src={mediaUrl(shot.media === "still" ? "still" : "thumb", shot.producer, shot.id, shot.filmedAt)} alt="" className="h-11 w-[78px] shrink-0 rounded-md object-cover ring-1 ring-white/10" />
            <div className="min-w-0 text-xs">
              <p className="tc truncate">{shot.id}</p>
              <p className="tc text-[10px] text-muted-foreground">
                {shot.group ? `case ${shot.case ?? shot.name} of ${shot.group}` : "filmed on its own"}
                {shot.filmedAt ? ` · ${relativeTime(shot.filmedAt)}` : ""}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No shot yet: the settings are the recipe's defaults.</p>
        )}
      </Panel>
      <DraftRuns ctx={ctx} />
      <Palette ctx={ctx} />
      {layout.lanes.map((lane, i) => {
        const unfolded = open[lane.id] ?? i === 0;
        const problems = layout.problemsOf(lane.id, doc.problems).length;
        return (
          <section key={lane.id} className="border-b">
            <button type="button" aria-expanded={unfolded} onClick={() => setOpen((o) => ({ ...o, [lane.id]: !unfolded }))} className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left hover:bg-accent/40">
              {unfolded ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
              <LaneChip lane={lane} className="min-w-[28px]" />
              <span className="text-[13px]">{lane.title}</span>
              {problems > 0 && <span className="size-1.5 rounded-full bg-destructive" title={`${problems} for check`} />}
              <span className="tc ml-auto text-[10px] text-muted-foreground">{lane.props.length + lane.keys.length + lane.moments.length}</span>
            </button>
            {unfolded && (
              <div className="space-y-2 px-3.5 pb-3">
                {lane.blurb && <p className="text-[11px] leading-snug text-muted-foreground">{lane.blurb}.</p>}
                <Times ctx={ctx} lane={lane} />
                <Sections ctx={ctx} v={v} lane={lane} />
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** A lane's moments and keys as seconds to type; on the timeline they're the diamonds to drag. */
function Times({ ctx, lane }: { ctx: StageCtx; lane: Lane }) {
  const { doc, layout } = ctx;
  const times = [...lane.moments, ...(lane.length ? [lane.length] : [])];
  if (times.length === 0 && lane.keys.length === 0) return null;
  return (
    <div className="space-y-1 rounded-lg border bg-card/40 px-2 py-1.5">
      {times.map((spec) => (
        <TimeField key={spec.name} label={layout.words(spec, doc.values, doc.catalog.entries).label} value={Number(doc.values[spec.name] ?? 0)} onCommit={(n) => doc.set(spec.name, n)} />
      ))}
      {lane.keys.map((spec) => {
        const keys = (doc.values[spec.name] as number[] | undefined) ?? [];
        return (
          <div key={spec.name} className="flex items-center gap-2 py-0.5 text-[11.5px]">
            <span className="w-[5.5rem] shrink-0 truncate">{layout.words(spec, doc.values, doc.catalog.entries).label}</span>
            <span className="tc min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground" title="Drag them on the Moments row">{keys.length ? keys.map((k) => fmtSec(k)).join(", ") : "none"}</span>
            <button
              type="button"
              onClick={() => doc.setKeys(spec.name, [...keys, toSec(ctx.player.frame, ctx.fps)].sort((x, y) => x - y))}
              className="tc shrink-0 rounded border px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
              title="Add a key at the playhead"
            >
              + at {fmtSec(toSec(ctx.player.frame, ctx.fps))}
            </button>
            {keys.length > 0 && (
              <button type="button" onClick={() => doc.setKeys(spec.name, keys.slice(0, -1))} className="tc shrink-0 rounded px-1 text-[10px] text-muted-foreground hover:text-destructive" title="Take the last key away">
                −
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function TimeField({ label, value, onCommit }: { label: string; value: number; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n !== value) onCommit(Math.max(0, n));
    else setDraft(String(value));
  };
  return (
    <label className="flex items-center gap-2 text-[11.5px]">
      <span className="w-[5.5rem] shrink-0 truncate">{label}</span>
      <input value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} inputMode="decimal" className="tc h-6 w-16 rounded border bg-transparent px-1.5 text-[11px] outline-none focus:border-ring" />
      <span className="tc text-[10px] text-muted-foreground">s</span>
    </label>
  );
}

/** The recipe's settings as one edit: a key row's keys go in sorted, anything else as it is. */
const writer = (doc: Doc) => (patch: Patch) => {
  const keys = targetOf(doc.specs, doc.valueTypes, doc.values, doc.catalog.entries).keys;
  for (const [name, value] of Object.entries(patch)) {
    if (keys.has(name)) doc.setKeys(name, value as number[]);
    else doc.set(name, value);
  }
};

/**
 * Every lane's moments and keys, and its schedule's actions, on one row in its lane's colour: drag a
 * diamond to move it in time (⌥ to copy it), pick several to move or copy them together, and ⌘C ⌘V
 * to repeat a run of them at the playhead. It changes the settings Film sends.
 */
function MomentsRow({ ctx }: { ctx: StageCtx }) {
  const { doc, layout } = ctx;
  const { last } = useRecipeRuns(doc.producer.id, doc.recipe.name);
  // Each action as the recipe's last verify or film left it, under the words it acted on.
  const moments = momentsOf(layout, doc.specs, doc.valueTypes, doc.values, [], (s) => layout.words(s, doc.values, doc.catalog.entries).label).map((m) => {
    const ran = m.kind === "action" && m.action ? statusOf(last, m.param, m.index, m.action) : undefined;
    return ran ? { ...m, status: ran.status, ...(ran.words ? { label: ran.words, title: `${ran.words} · ${m.title}` } : {}) } : m;
  });
  if (moments.length === 0 && paletteOf(layout, doc.specs, doc.valueTypes, doc.values, (s) => s.name, doc.catalog.entries).length === 0) return null;
  return (
    <MomentLane
      rowId={`recipe:${doc.recipe.name}`}
      title="Moments"
      hint="The moments the recipe's settings set, and its schedule's actions. Drag to move (⌥ to copy), ⇧ click or drag across to pick several, ⌘C ⌘V to repeat them at the playhead, ⌫ to take out"
      moments={moments}
      values={doc.values}
      target={targetOf(doc.specs, doc.valueTypes, doc.values, doc.catalog.entries)}
      write={writer(doc)}
      frameOf={(sec) => toFrame(sec, ctx.fps)}
      secOf={(frame) => toSec(frame, ctx.fps)}
      seek={(sec) => ctx.player.seek(toFrame(sec, ctx.fps))}
    />
  );
}

/** The settings on the page verified (HomeStudio#95): each action of the schedule reached or not, before it's filmed; a recording's new draft opens with one running. */
function DraftRuns({ ctx }: { ctx: StageCtx }) {
  const { doc } = ctx;
  const { last, running } = useRecipeRuns(doc.producer.id, doc.recipe.name);
  return (
    <div className="border-b px-3.5 py-2.5">
      <RunsPanel producer={doc.producer.id} recipe={doc.recipe.name} parameters={changedFrom(doc.specs, doc.values, doc.defaults)} last={last} running={running} disabled={false} />
    </div>
  );
}

/** Keys and actions to drop onto the Moments row, or put in at the playhead. */
function Palette({ ctx }: { ctx: StageCtx }) {
  const { doc, layout } = ctx;
  const items = paletteOf(layout, doc.specs, doc.valueTypes, doc.values, (s) => layout.words(s, doc.values, doc.catalog.entries).label, doc.catalog.entries);
  if (items.length === 0) return null;
  const at = toSec(ctx.player.frame, ctx.fps);
  return (
    <Panel title="Moments">
      <MomentPalette
        items={items}
        playheadSec={at}
        onAdd={(item) => {
          const out = pastePhrase(doc.values, { items: [{ ...item, rel: 0 }], span: 0 }, at, targetOf(doc.specs, doc.valueTypes, doc.values, doc.catalog.entries), ctx.fps);
          if (out.pasted) writer(doc)(out.patch);
        }}
      />
    </Panel>
  );
}
