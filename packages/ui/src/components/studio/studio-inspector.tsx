import { type ReactNode, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Film, LayoutTemplate, RotateCcw, Shapes } from "lucide-react";
import type { AudioClip, AudioTrack, Refilm, CompositionDetail, CompositionFormat, CompositionShot, CueElement, FilmJob, ScriptMoment } from "@homestudio/contract/api";
import { findScene, placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { Button as PartButton, Field, Switch } from "@/components/parts";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { describeJob, problemsOf, skippedSaid } from "@/lib/films";
import { useScenePrefetch, useSceneSummary } from "./scene-case";
import { madeOfSaid } from "@/lib/hyperframes";
import { useLiveAtRest } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { FramingPanel } from "../composition/FramingPanel";
import { ClipCopyPanel } from "./about-panel";
import { AnchorPanel } from "./anchor-panel";
import { AudioClipInspector, AudioTrackInspector } from "./audio-inspector";
import { CameraInspector, keyframeOf } from "./camera-lane";
import { footageOf, pictureOf, r3, type Run, sceneAt } from "./composition-helpers";
import { type PlayerElement, type RenderSpans, shapeLabel } from "./project-panels";
import { ExportDialog } from "./export-dialog";
import { ProjectSheet } from "./project-sheet";
import { SceneRecipe } from "./scene-recipe";
import { useRegistryTitles } from "./registry-titles";
import { CueTranslations, WordsPanel } from "./words-panel";
import { AuthoredScene, BlockScene, Components, SceneVariables, VariableRows } from "./scene-variables";
import { LinkedFootageList } from "./linked-footage";
import { choiceCount } from "./alternatives";
import { SceneChoices } from "./scene-choices";
import type { Pick } from "./selection";
import { Panel } from "./shell";
import { useSimpleShow, useStudio } from "./studio-context";
import { momentNear, type VoiceWord, wordNear } from "./words";
import { CueInspector, type CueEdit } from "./cue-inspector";
import type { EditByHand } from "./use-hand-edits";
import { everyClip, wholeCue } from "./scene-level";
import { type InspectorDef, InspectorList } from "./inspectors";

/** What the studio hands the right column: everything any kind of pick's inspector reads. */
export interface StudioInspectorProps {
  /** An active lane's inspector (e.g. cuts), checked before commentInspector. */
  laneInspector?: ReactNode | null;
  /** A comment picked, or one being written: its own inspector, first. */
  commentInspector: ReactNode | null;
  pickedAudio: AudioClip | undefined;
  pickedTrack: AudioTrack | undefined;
  /** The camera key picked on the Camera lane, by its place on the lane. */
  cameraPick: number | null;
  pickedCue: CueElement | undefined;
  /** The scene picked, or the picked cue's. */
  picked: CompositionShot | undefined;
  setPick: (p: Pick) => void;
  words: VoiceWord[];
  /** The Script's moments (T3.2): an edge near one offers to hold to it, as one near a word does. */
  moments: readonly ScriptMoment[];
  regionsOf: (slot: string) => string[];
  format: CompositionFormat;
  own: CompositionFormat;
  /** The format shown, when it isn't the composition's own. */
  other: CompositionFormat | null;
  setFormatId: (id: string) => void;
  /** The safe-zone boxes over the picture, and the toggle the sheet holds for one format. */
  safe: boolean;
  onSafe: () => void;
  jobOf: (shot: string) => FilmJob | undefined;
  refilm: (shots?: string[], overwrite?: boolean, format?: string, outdated?: boolean) => Promise<Refilm>;
  player: PlayerElement | null;
  onFramingChanged: () => void;
  /** The language the picture plays besides the composition's own; "" for the own. */
  language: string;
  /** Counts Export presses: each one opens the sheet at its Export group. */
  exportAsked: number;
  /** Counts "Open project" presses in the palette: each one opens the Project sheet. */
  projectAsked: { n: number; at: string | null };
  /** What the Export group can export besides the whole cut: the scenes picked, the range marked. */
  renderSpans: RenderSpans;
  /** HyperFrames Studio's PropertyPanel for the element picked on the picture (ADR 0006), shown over anything else picked. */
  elementPanel?: ReactNode;
}

/** What an inspector entry reads: the studio's props, the composition open, and what plays footage in it. */
export interface InspectorContext extends StudioInspectorProps {
  name: string;
  detail: CompositionDetail;
  edit: EditByHand;
  run: Run;
  busy: boolean;
  /** What plays footage, at any depth: cues and camera actions live in those scenes. */
  leaves: CompositionShot[];
  /** Every cue of those scenes. */
  elements: CueElement[];
}

/** The right column's inspectors, one per kind of pick, asked in this order. */
const inspectors = new InspectorList<InspectorContext>();

/** Plugs a kind of pick's inspector into the right column, after the ones there (one of the same kind is replaced in place). */
export const registerInspector = (def: InspectorDef<InspectorContext>) => inspectors.register(def);
/** Takes a kind of pick's inspector out of the right column. */
export const unregisterInspector = (kind: string) => inspectors.unregister(kind);
/** The right column's inspectors, in the order they're asked. */
export const registeredInspectors = () => inspectors.all();
/** The inspector that shows what `ctx` has picked; none when nothing is. */
export const inspectorFor = (ctx: InspectorContext) => inspectors.for(ctx);

/**
 * The studio's right column: what's picked, whatever its kind (a comment, an audio clip or track, a camera
 * key, a cue, a scene), drawn by that kind's entry in the list; with nothing picked, the video itself.
 */
export function StudioInspector(props: StudioInspectorProps) {
  const { elementPanel, exportAsked, projectAsked, own, other, setFormatId, safe, onSafe, jobOf, refilm, renderSpans } = props;
  const { name, detail, edit, run, busy } = useStudio();
  // Each scene's data is read once the page is idle and as a clip is hovered, so a pick finds its panel's data cached.
  useScenePrefetch(detail);
  // The project sheet (Settings) and the Export dialog.
  const [sheet, setSheet] = useState<{ open: boolean; at?: string | null }>({ open: false });
  const [exporting, setExporting] = useState(false);
  const openSheet = (at: string | null = null) => setSheet({ open: true, at });
  const seen = useRef(exportAsked);
  useEffect(() => {
    if (exportAsked === seen.current) return;
    seen.current = exportAsked;
    setExporting(true);
  }, [exportAsked]);
  const projectSeen = useRef(projectAsked.n);
  useEffect(() => {
    if (projectAsked.n === projectSeen.current) return;
    projectSeen.current = projectAsked.n;
    openSheet(projectAsked.at);
  }, [projectAsked]);
  const leaves = placedLeaves(detail.shotsInOrder);
  const ctx: InspectorContext = { ...props, name, detail, edit, run, busy, leaves, elements: leaves.flatMap((s) => s.elements) };
  const entry = inspectorFor(ctx);
  const inspector = entry ? <entry.Inspector key={entry.kind} ctx={ctx} /> : <VideoSettings name={detail.title ?? name} own={own} open={openSheet} />;
  return (
    <>
      {elementPanel ?? inspector}
      <ProjectSheet open={sheet.open} onOpenChange={(open) => setSheet({ open })} at={sheet.at} own={own} other={other} setFormatId={setFormatId} safe={safe} onSafe={onSafe} jobOf={jobOf} refilm={refilm} />
      <ExportDialog open={exporting} onOpenChange={setExporting} renderSpans={renderSpans} onFraming={setFormatId} />
    </>
  );
}

// ---- the built-in kinds of pick, in the order they're asked

/** A lane's own inspector while its lane has the pick (the Cuts lane's cut). */
registerInspector({ kind: "lane", shows: (c) => !!c.laneInspector, Inspector: ({ ctx }) => <>{ctx.laneInspector}</> });

/** A comment picked, or one being written. */
registerInspector({ kind: "comment", shows: (c) => !!c.commentInspector, Inspector: ({ ctx }) => <>{ctx.commentInspector}</> });

/** An audio clip: its sound, at the playhead while it's over the clip. */
registerInspector({
  kind: "audio",
  shows: (c) => !!c.pickedAudio,
  Inspector: ({ ctx: { pickedAudio, detail, busy, edit, run, setPick } }) => {
    const clip = pickedAudio!;
    return (
      <AtRest key={clip.id} changes={(t) => t < clip.start || t > clip.start + clip.duration}>
        {(time) => (
          <AudioClipInspector
            detail={detail}
            clip={clip}
            time={time}
            busy={busy}
            edit={edit}
            run={run}
            onRemove={() => {
              setPick(null);
              void edit({ do: "delete", sounds: [clip.id] });
            }}
          />
        )}
      </AtRest>
    );
  },
});

/** An audio track. */
registerInspector({
  kind: "track",
  shows: (c) => !!c.pickedTrack,
  Inspector: ({ ctx: { pickedTrack, detail, run } }) => <AudioTrackInspector key={pickedTrack!.n} detail={detail} track={pickedTrack!} run={run} />,
});

/** A camera key on the Camera lane (a source has no camera): what holds it to a word or moment, then the key. */
registerInspector({
  kind: "camera",
  shows: (c) => c.cameraPick !== null && !c.detail.source,
  Inspector: ({ ctx: { cameraPick, detail, leaves, busy, run, name, words, moments, regionsOf } }) => {
    const index = cameraPick!;
    const lane = leaves.flatMap((s) => s.camera.map((a) => s.start + a.t)).sort((p, q) => p - q);
    const key = lane[index] !== undefined ? keyframeOf(detail, Math.round(lane[index]! * 1000) / 1000) : null;
    const at = key ? (sceneOf(everyClip(detail), key.slot)?.start ?? 0) + key.element.start : 0;
    return (
      <>
        {key && (
          <AnchorPanel
            busy={busy}
            items={[
              {
                label: "Start",
                state: key.element.anchor,
                near: wordNear(words, at),
                hold: (word: string, edge: "start" | "end") => void run(() => api.setAnchor(name, { slot: key.slot, id: key.element.id, word, edge })),
                letGo: () => void run(() => api.setAnchor(name, { slot: key.slot, id: key.element.id, word: null })),
                nearMoment: momentNear(moments, at),
                holdMoment: (moment: string, edge: "start" | "end") => void run(() => api.setAnchor(name, { slot: key.slot, id: key.element.id, moment, edge })),
              },
            ]}
          />
        )}
        <CameraInspector key={index} detail={detail} index={index} regions={regionsOf} busy={busy} run={run} />
      </>
    );
  },
});

/** A cue in its scene: its properties, with what holds its start and end. */
registerInspector({
  kind: "cue",
  shows: (c) => !!c.pickedCue && !!c.picked,
  Inspector: ({ ctx: { pickedCue, picked, detail, busy, edit, run, name, words, moments, regionsOf, elements, other, onFramingChanged } }) => {
    const cue = pickedCue!;
    const scene = picked!;
    // A text over cuts is timed whole; what holds its end is its last piece's.
    const whole = wholeCue(detail, { slot: scene.slot, id: cue.id })!;
    const [start, end] = [r3(whole.from - scene.start), whole.from + whole.seconds];
    const last = whole.pieces.at(-1)!;
    const lastCue = sceneOf(everyClip(detail), last.slot)!.elements.find((e) => e.id === last.id)!;
    const edgeOf = (end: boolean) => (end ? last : whole.pieces[0]!);
    const hold = (end: boolean) => (word: string, edge: "start" | "end") => void run(() => api.setAnchor(name, { ...edgeOf(end), end, word, edge }));
    const letGo = (end: boolean) => () => void run(() => api.setAnchor(name, { ...edgeOf(end), end, word: null }));
    const holdMoment = (end: boolean) => (moment: string, edge: "start" | "end") => void run(() => api.setAnchor(name, { ...edgeOf(end), end, moment, edge }));
    const anchor = (
      <AnchorPanel
        busy={busy}
        items={[
          { label: "Start", state: cue.anchor, near: wordNear(words, whole.from), hold: hold(false), letGo: letGo(false), nearMoment: momentNear(moments, whole.from), holdMoment: holdMoment(false) },
          {
            label: "End",
            state: lastCue.anchorEnd,
            near: wordNear(words, end),
            hold: hold(true),
            letGo: letGo(true),
            nearMoment: momentNear(moments, end),
            holdMoment: holdMoment(true),
          },
        ]}
      />
    );
    return (
      <CueInspector
        key={`${scene.slot}:${cue.id}`}
        element={cue}
        sceneLabel={scene.slot}
        start={start}
        seconds={whole.seconds}
        earliest={detail.source ? 0 : r3(-scene.start)}
        regions={regionsOf(scene.slot)}
        known={elements}
        variables={scene.variables}
        format={other ? { id: other.id, label: shapeLabel(other.id) } : null}
        onEdit={(e: CueEdit) => {
          const { start, duration, ...rest } = e;
          const at = { slot: scene.slot, id: cue.id };
          void (Object.keys(rest).length ? run(() => api.editElement(name, { ...at, ...e })) : edit({ do: "textTimes", edits: [{ ...at, start, duration }] }));
        }}
        anchor={anchor}
        translations={cue.kind === "caption" && !detail.source ? <CueTranslations slot={scene.slot} id={cue.id} onEdited={onFramingChanged} /> : null}
      />
    );
  },
});

/** A scene: what it was made from, its footage, its framing; its start held to a word (never the first scene's: it starts at 0), or to a moment of a scene before it. */
registerInspector({
  kind: "scene",
  shows: (c) => !!c.picked,
  Inspector: ({ ctx: { picked, detail, leaves, busy, run, name, words, moments, language, onFramingChanged, jobOf, refilm, player, format, own } }) => {
    const scene = picked!;
    const first = scene.start < 1e-6;
    const before = new Set(leaves.filter((s) => s.start < scene.start - 1e-6).map((s) => s.slot));
    return (
      <SceneInspector
        words={scene.authored && !detail.source ? <WordsPanel scene={scene} language={language} onEdited={onFramingChanged} /> : null}
        held={
          !first && (
            <AnchorPanel
              busy={busy}
              items={[
                {
                  label: "Start",
                  state: scene.anchor,
                  near: wordNear(words, scene.start),
                  hold: (word, edge) => void run(() => api.setAnchor(name, { slot: scene.slot, word, edge })),
                  letGo: () => void run(() => api.setAnchor(name, { slot: scene.slot, word: null })),
                  nearMoment: momentNear(
                    moments.filter((m) => before.has(m.slot)),
                    scene.start,
                  ),
                  holdMoment: (moment, edge) => void run(() => api.setAnchor(name, { slot: scene.slot, moment, edge })),
                },
              ]}
            />
          )
        }
        detail={detail}
        scene={scene}
        jobOf={jobOf}
        run={run}
        refilm={refilm}
        player={player}
        framing={<AtRest changes={(t) => sceneAt(detail, t)?.slot ?? ""}>{(time) => <FramingPanel name={detail.name} format={format} own={own.id} time={time} slot={scene.slot} label={shapeLabel} onChanged={onFramingChanged} iframe={player?.iframeElement ?? null} />}</AtRest>}
      />
    );
  },
});

/** A scene: what it was made from (a recipe's case, which films it again), its footage, its framing, and its title and description. Its cues are on the timeline. */
function SceneInspector({
  words,
  held,
  detail,
  scene,
  jobOf,
  run,
  refilm,
  player,
  framing,
}: {
  /** What holds its start to a word or a moment (AnchorPanel), under its name. */
  held?: React.ReactNode;
  /** An authored scene's Words (401): its first panel. */
  words?: React.ReactNode;
  detail: CompositionDetail;
  scene: CompositionShot;
  jobOf: (shot: string) => FilmJob | undefined;
  run: Run;
  refilm: (shots?: string[], overwrite?: boolean) => Promise<unknown>;
  /** The player, whose live timeline a scene's schedule is read from. */
  player: PlayerElement | null;
  framing: React.ReactNode;
}) {
  // The playhead isn't read here: each part that shows it (the recipe's keys, the footage and the cues on screen) reads it where it came to rest,
  // so a playing one renders none of the scene's forms (the cues on screen, a list of names, follow it as they change).
  // Its place among the scenes of its own level: Earlier and Later move it there, inside whatever holds it.
  const level = findScene(detail.shotsInOrder, scene.slot);
  const at = level?.index ?? -1;
  const siblings = level?.siblings.length ?? detail.shotsInOrder.length;
  const row = detail.above?.find((s) => s.slot === scene.slot)?.row;
  const { edit } = useStudio();
  const f = footageOf(detail, scene);
  const sounds = detail.audio.clips.filter((s) => s.clip === scene.slot);
  // Where the playhead is in the scene's clip: a key added there lands under it.
  const data = useSceneSummary(detail.name, scene.slot);
  const clipSecond = (time: number) => sceneSecondOf(scene, time) * (scene.rate || 1) + (data.data?.clipOffset ?? 0);
  const job = f && jobOf(f.shot);
  const filming = !!job && !["done", "failed", "cancelled", "refused"].includes(job.state);
  const failed = job?.state === "failed" || job?.state === "refused";
  const failureWhy = failed ? (problemsOf(job).map((p) => p.message).join(" ") || (job.outcome?.state === "failed" ? job.outcome.message : undefined) || describeJob(job).detail || "Filming failed.") : null;
  const progress = job?.state === "filming" && job.progress?.frames ? Math.round((job.progress.frames.done / Math.max(1, job.progress.frames.total)) * 100) : null;
  const picture = pictureOf(detail, scene, f);
  // Its other films and cases (a leaf of producer footage), and how many there are to choose, newer films on offer counted.
  const choosable = !detail.source && !scene.scenes && !scene.authored && !scene.recording && !scene.composition && !scene.scene && !!scene.shot;
  const simpleShow = useSimpleShow();
  const freshness = useQuery({ queryKey: ["composition", detail.name, "outdated"], queryFn: () => api.outdated(detail.name), staleTime: 5_000, enabled: !simpleShow && (choosable || !!scene.footage?.length) });
  const choices = choiceCount(scene, freshness.data);
  // A scene a block made reads as that block, and one a component was applied to lists it (HomeStudio#124); any other says nothing more.
  const made = madeOfSaid(scene, useRegistryTitles(detail));
  return (
    <div className="pb-6">
      <div className="space-y-4 border-b px-3.5 py-3">
        <div className="flex items-center gap-2.5">
          <div className="relative h-11 w-[78px] shrink-0 overflow-hidden rounded-md bg-well ring-1 ring-white/10">
            {picture?.kind === "image" && <img src={picture.src} alt="" className="size-full object-cover" />}
            {picture?.kind === "video" && <video src={`${picture.src}#t=0.4`} preload="metadata" muted className="size-full object-cover" />}
          </div>
          <div className="min-w-0">
            <h2 className="truncate type-body font-semibold" title={made?.title ?? scene.slot}>
              {made?.title ?? scene.slot}
            </h2>
            <p className="type-small text-muted-foreground">{row ? `Clip above, row ${row}` : `Clip ${at + 1} of ${siblings}`}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <NumberField key={`${scene.slot}:${scene.seconds}`} label="Lasts, seconds" value={r3(scene.seconds)} hint="Moves its end; the clips after it follow" onCommit={(seconds) => void edit({ do: "trimEnd", slot: scene.slot, seconds })} />
          {!detail.source && (
            <NumberField key={`head:${scene.slot}:${scene.head}`} label="Starts in file" value={r3(scene.head)} min={0} hint="How far into its file it starts, in seconds. Its end stays where it was" onCommit={(head) => void edit({ do: "trimStart", slot: scene.slot, head })} />
          )}
        </div>
        {!detail.source && <SpeedField key={`rate:${scene.slot}:${scene.rate}`} rate={scene.rate} onCommit={(rate) => void edit({ do: "speed", slot: scene.slot, rate })} />}
        {sounds.length > 0 && (
          <SoundField
            key={`sound:${scene.slot}:${sounds[0]!.volume}`}
            volume={sounds[0]!.volume}
            onCommit={(volume) =>
              void run(async () => {
                let done: unknown;
                for (const sound of sounds) done = await api.editAudioClip(detail.name, sound.id, { volume });
                return done as Awaited<ReturnType<typeof api.editAudioClip>>;
              })
            }
          />
        )}
      </div>

      {words}

      {framing}

      <ClipCopyPanel detail={detail} scene={scene} run={run} />

      {made?.title && (
        <Panel
          title={
            <>
              <Shapes className="size-3.5 text-[var(--chart-1)]" /> {made.title}
            </>
          }
          fold={{ summary: scene.variables.length ? `${scene.variables.length} to set` : "from the registry", defaultOpen: true }}
        >
          <BlockScene detail={detail} scene={scene} run={run} made={made} />
        </Panel>
      )}

      {made && !made.title && !simpleShow && (
        <Panel title={<><Shapes className="size-3.5 text-[var(--chart-5)]" /> Components</>} fold={{ summary: made.components.map((c) => c.title).join(", ") }}>
          <p className="text-xs text-muted-foreground">
            <Components made={made} />
          </p>
        </Panel>
      )}

      {/* A comedian's show: a card's words are still set here; what filmed a scene, its other films and its marks aren't shown. */}
      {simpleShow && !made?.title && scene.scene && scene.variables.length > 0 && (
        <Panel title={<><LayoutTemplate className="size-3.5" /> Card</>}>
          <VariableRows detail={detail} scene={scene} run={run} />
        </Panel>
      )}

      {!made?.title && !simpleShow && (
        <Panel
          title={
            <>
              <LayoutTemplate className="size-3.5" /> Recipe
            </>
          }
          fold={{ summary: scene.scene ? "a scene recipe's scene" : scene.authored ? "authored here" : (f?.case ? `${f.case.experiment} / ${f.case.case}` : (f?.shot ?? "")) }}
        >
          {scene.scene ? (
            <SceneVariables detail={detail} scene={scene} run={run} />
          ) : scene.authored ? (
            <AuthoredScene detail={detail} scene={scene} run={run} />
          ) : (
            <AtRest>{(time) => <SceneRecipe detail={detail} scene={scene} footage={f} run={run} refilm={refilm} filming={filming} playhead={clipSecond(time)} player={player} clipOffset={data.data?.clipOffset ?? null} />}</AtRest>
          )}
          {f && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn("flex items-center gap-1.5 text-xs", filming ? "text-foreground" : failed ? "text-destructive" : f.present ? "text-ok" : "text-muted-foreground")}>
                  <span className={cn("size-1.5 rounded-full", filming ? "animate-pulse motion-reduce:animate-none bg-primary" : failed ? "bg-destructive" : f.present ? "bg-ok" : "bg-muted-foreground/50")} />
                  {filming ? (progress !== null ? `recording ${progress}%` : job!.state) : failed ? (f.present ? `recording again failed · its ${f.media} is here` : "film failed") : f.present ? `its ${f.media} is here` : `its ${f.media} is missing`}
                </span>
                {f.case && (
                  <Button size="xs" variant="outline" className="ml-auto" disabled={filming} onClick={() => void refilm([f.shot], f.present)} title={f.present ? `Record case ${f.case.case} again and use the new shot` : `Record case ${f.case.case}`}>
                    <RotateCcw className="size-3" /> {f.present ? "Record again" : "Film it"}
                  </Button>
                )}
              </div>
              {failureWhy && <p className="text-xs leading-snug text-destructive">{failureWhy}</p>}
              {skippedSaid(job) && <p className="text-xs leading-snug text-amber-300">{skippedSaid(job)}</p>}
            </div>
          )}
        </Panel>
      )}

      {held}

      {choosable && !simpleShow && (
        <Panel title={<><Film className="size-3.5" /> Footage</>} fold={{ summary: choices > 0 ? `${choices} to choose` : "the one it plays" }}>
          <SceneChoices detail={detail} scene={scene} run={run} />
        </Panel>
      )}

      {scene.authored && !!scene.footage?.length && !simpleShow && (
        <Panel title={<><Film className="size-3.5" /> Footage</>} fold={choices > 0 ? { summary: `${choices} to choose`, defaultOpen: true } : undefined}>
          <AtRest>{(time) => <LinkedFootageList detail={detail} scene={scene} run={run} sceneSecond={sceneSecondOf(scene, time)} />}</AtRest>
        </Panel>
      )}

      {scene.marksChanged && !detail.source && !simpleShow && (
        <Panel title="Marks">
          <div className="flex items-center gap-2">
            <span>Its shot's marks changed since they were copied in.</span>
            <Button size="xs" variant="outline" className="ml-auto" onClick={() => void run(() => api.refreshMarks(detail.name, scene.slot))}>
              Update
            </Button>
          </div>
        </Panel>
      )}

    </div>
  );
}

/** Where the playhead is in a scene, seconds from its start, held inside it: what's on screen there comes first. */
const sceneSecondOf = (scene: CompositionShot, time: number) => Math.max(0, Math.min(scene.seconds, time - scene.start));

/**
 * `children` given the playhead where it came to rest (useLiveAtRest), and again whenever `changes` makes
 * something else of it: a playing playhead renders the form inside only then, not every frame.
 */
function AtRest({ changes, children }: { changes?: (time: number) => unknown; children: (time: number) => ReactNode }) {
  return children(useLiveAtRest(useStudio().playhead, changes));
}

/** A number typed under its name, saved on Enter or on leaving it. */
function NumberField({ label, value, min, hint, onCommit }: { label: string; value: number; min?: number; hint: string; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && (min !== undefined ? n >= min : n > 0) && n !== value) onCommit(n);
    else setDraft(String(value));
  };
  return <Field label={label} title={hint} inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

const SPEEDS = ["0.5", "1", "1.5", "2"].map((id) => ({ id, label: `${id}×` }));

/** How fast a clip plays its file: one of four, or any from 0.1 to 10 typed. */
function SpeedField({ rate, onCommit }: { rate: number; onCommit: (rate: number) => void }) {
  return (
    <div className="space-y-1.5 type-body">
      <span className="block">Speed</span>
      <Switch aria-label="Speed" items={SPEEDS} value={String(rate)} onChange={(id) => onCommit(Number(id))} />
      <NumberField label="Any other speed" value={rate} min={0.1} hint="From 0.1 to 10. Its length and its texts follow" onCommit={(n) => onCommit(Math.min(10, n))} />
    </div>
  );
}

/** How loud a clip's own sound is, saved when the slider is let go. */
function SoundField({ volume, onCommit }: { volume: number; onCommit: (volume: number) => void }) {
  const [draft, setDraft] = useState(volume);
  const save = () => draft !== volume && onCommit(draft);
  return (
    <Field label={`Sound, ${Math.round(draft * 100)} %`}>
      {(control) => <input {...control} type="range" min={0} max={Math.max(1, volume)} step={0.01} value={draft} onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={save} onKeyUp={save} onBlur={save} className="h-1 w-full cursor-pointer accent-[var(--foreground)]" />}
    </Field>
  );
}

/** Nothing picked: the video itself, and the way to its words and its other shapes. */
function VideoSettings({ name, own, open }: { name: string; own: CompositionFormat; open: (at: string) => void }) {
  return (
    <div className="space-y-4 px-3.5 py-3 type-body">
      <h2 className="font-semibold">This video</h2>
      <dl className="space-y-3">
        {[
          ["Name", name],
          ["Shape", shapeLabel(own.id)],
          ["Size", `${own.width} × ${own.height}`],
        ].map(([term, says]) => (
          <div key={term}>
            <dt className="type-small text-muted-foreground">{term}</dt>
            <dd className="break-words">{says}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col items-start gap-2">
        <PartButton onClick={() => open("about")}>Title and description</PartButton>
        <PartButton onClick={() => open("formats")}>Other shapes to export</PartButton>
      </div>
    </div>
  );
}
