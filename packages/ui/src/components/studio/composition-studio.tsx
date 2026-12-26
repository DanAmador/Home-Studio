import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompositionDetail, Cue, CueElement, FilmJob, Mention, PlayerDocument, ProducerSummary, ScriptMoment, ShotSummary, StudioPublish, TimeRange } from "@homestudio/contract/api";
import { ClipboardCopy, Film } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type HandEdit, lockedBy, movedTexts, orderAfterMove, timelineOf } from "@homestudio/contract/hand-edits";
import { findScene, placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { lockedWords } from "@homestudio/contract/rows";
import { TryAgainNotice } from "@/components/Notice";
import { api, engineAddress, explain, failedActions, retryReach } from "@/lib/api";
import { compositionHref } from "@/lib/route";
import { liveValue, useLiveAtRest, useLiveSelect } from "@/lib/live-value";
import { ClaudeDrawer, useConversation, withMentions } from "../composition/ClaudeDrawer";
import { changeTarget, flashOnTimeline } from "./claude-changes";
import { framedIn, useFraming } from "../composition/FramingPanel";
import { lostIn } from "../composition/framing";
import { selectionOf, usePublishStudio } from "./studio-state";
import { candidates, mentionsOfPicks, withRangeChip } from "./mentions";
import { markIn, markOut, rangeWords, snapRange } from "./range";
import { addCamera, keyframeOf } from "./camera-lane";
import { type BriefTarget, briefFor, commentTarget, sceneTarget, scopeOf } from "./claude-brief";
import { ElementPicksProvider, useElementEditing } from "./element-editing";
import { useCommentsStudio } from "./comments-studio";
import { ShortcutsSheet } from "../ShortcutsSheet";
import { CommandPalette } from "./command-palette";
import { keysOf } from "./keys";
import { changeWords } from "./kinds";
import { entriesOf, groupEntries, type PaletteEntry } from "./palette-entries";
import { useAddressParam } from "./address";
import { cueWords, FPS, r3, sceneAt, titleOf, trimmedOut } from "./composition-helpers";
import { readPath, writePath } from "./inside";
import { nestOf, studioPath } from "./nested";
import { useInside } from "./inside-rows";
import { sceneCues, useStoredFlag } from "./lanes";
import { Library } from "./library";
import { PanelStateProvider, type PanelState } from "./panels/state";
import { previewBindings, type PreviewKeys, RecordingPreview } from "./recording-preview";
import { usePutIn } from "./use-put-in";
import { momentMention, scopeOf as scriptScopeOf, stepMoment } from "./script-lines";
import { HfPlayer, patchTimes, type PlayerElement, type RenderSpans, shapeLabel, timingChanges } from "./project-panels";
import { useSceneClips } from "./scene-clips";
import { everyClip, sceneAtTime, sceneLevel, subtreeLeaves, wholeCue } from "./scene-level";
import { MissingFootageCard, MissingFootageStrip } from "./missing-footage";
import { missingFootage } from "./scene-status";
import { askForTransition } from "./joints";
import { allPicks, cueKey, isLocked, itemOf, type MorePicks, moreOf, NO_MORE, type Pick, pickAlso, readPick, slotOf, writePick } from "./selection";
import { StudioShell, useFit } from "./shell";
import { isSimpleShow, StudioProvider, type Studio, useStudio } from "./studio-context";
import { useConfiguration } from "@/lib/configuration";
import { useOwnerTools } from "@/lib/owner-tools";
import { StudioInspector } from "./studio-inspector";
import { MakeCutProvider, useCutsLane } from "./cuts-lane";
import { StudioTimeline } from "./studio-timeline";
import { MAX_ZOOM } from "../recipe-editor/timeline";
import { clampZoom, ZOOM_STEP } from "./timeline-panel";
import { layoutById, type LayoutId, pickLayout, rememberLayout, SHOW_LAYOUT, storedLayout } from "./layouts";
import { ItemMenuHost } from "./studio-toolbar";
import { WaitingBar } from "@/components/workflows/WaitingBar";
import { StudioTopBar } from "./studio-top-bar";
import { type DeleteTarget, deleteTarget, type GroupAction, groupActions } from "./toolbar";
import { trackUndos, useTrackUndo } from "./track-undo";
import { type TrackCue, useStable } from "./tracks";
import { bindKeys, useStudioKeys } from "./use-studio-keys";
import { clipboard, type Copied, goesWith } from "./clipboard";
import { useClipboard } from "./use-clipboard";
import { needsAdopting, type EditByHand, useHandEdits } from "./use-hand-edits";
import { RefusedLine } from "./refused-line";
import { PlayRow } from "./play-row";
import { usePlayhead } from "./use-playhead";
import { openLibrary } from "./library-events";
import { useWordEditorState, WordEditorProvider } from "./word-editor";
import { anchorWords, useVoiceWords, wordsInStretch } from "./words";

/**
 * A composition in the studio: its scenes end to end with their cues over them, played by HyperFrames'
 * own player. Picking a cue edits its properties, whatever its kind; picking a scene shows what it was
 * made from (its recipe and case, which film it again) and its framing; with nothing picked, the
 * composition itself: its formats, footage and renders. This file holds the page's state and wires it
 * to its parts: the top bar, the library, the monitor, the inspector and the timeline.
 */

/**
 * The open composition, while the one edited is another that it holds (HomeStudio#115): it keeps playing
 * in the player around the edited one, which starts at `offset` on its axis and plays `seconds` there.
 */
interface Outer {
  name: string;
  src: string;
  width: number;
  height: number;
  offset: number;
  seconds: number;
  /** The way down, for `studio_state`: the open composition, then each scene down to the edited one. */
  path: string[];
  /** The compositions before the edited one in the top bar, the open one first, each going back out to it. */
  crumbs: { label: string; go: () => void }[];
  /** Back out of the edited composition, to the one holding it (Esc). */
  goOut: () => void;
}


/**
 * The studio on a composition. Going inside a scene that plays another composition (`in=`) makes that
 * composition the one edited, while the open one keeps playing in the player (`nested.ts`).
 */
export function CompositionStudio({ producer, name }: { producer: ProducerSummary; name: string }) {
  const [inParam, setIn] = useAddressParam("in");
  const [, setSel] = useAddressParam("sel");
  const path = useMemo(() => readPath(inParam), [inParam]);
  // Each composition on the way down, read as the walk reaches it.
  const [chainNames, setChainNames] = useState<string[]>([name]);
  const details = useQueries({ queries: chainNames.map((n) => ({ queryKey: ["composition", n], queryFn: () => api.composition(n), retry: retryReach, refetchOnWindowFocus: false })) });
  const byName = new Map(chainNames.map((n, i) => [n, details[i]?.data]));
  const nest = nestOf(name, path, (n) => byName.get(n));
  const names = nest.chain.map((c) => c.name);
  useEffect(() => {
    if (names.join("/") !== chainNames.join("/")) setChainNames(names);
  }, [names, chainNames]);
  const open = byName.get(name);
  const goTo = (depth: number) => {
    setSel(null);
    setIn(writePath(nest.prefix.slice(0, depth)));
  };
  if (nest.pending && path.length > 0) return <p className="p-8 text-sm text-muted-foreground">Opening the composition…</p>;
  if (nest.chain.length === 1 || !open)
    return <StudioBody key={name} producer={producer} name={name} outer={null} path={nest.rest} setPath={(p) => setIn(writePath([...nest.prefix, ...p]))} />;
  const outer: Outer = {
    name,
    src: open.src,
    width: open.formats[0]?.width ?? open.width,
    height: open.formats[0]?.height ?? open.height,
    offset: nest.offset,
    seconds: nest.seconds,
    path: studioPath(nest) ?? [name],
    crumbs: nest.chain.slice(0, -1).map((c, i) => ({ label: titleOf(byName.get(c.name), c.name), go: () => goTo(i) })),
    goOut: () => goTo(nest.prefix.length - 1),
  };
  return <StudioBody key={nest.target} producer={producer} name={nest.target} outer={outer} path={nest.rest} setPath={(p) => setIn(writePath([...nest.prefix, ...p]))} />;
}

function StudioBody({ producer, name, outer, path, setPath }: { producer: ProducerSummary; name: string; outer: Outer | null; path: string[]; setPath: (path: string[]) => void }) {
  const queryClient = useQueryClient();
  // Read again when the engine says it changed (an edit answers with it, the engine's events invalidate it), not each time the window is focused.
  const query = useQuery({ queryKey: ["composition", name], queryFn: () => api.composition(name), retry: retryReach, refetchOnWindowFocus: false });
  /** What the next read of the composition follows: the inspector's own change (already on the live page), files changed some other way, or a reload asked for. */
  const told = useRef<"inspector" | "files" | "reload" | null>(null);
  /** Why the last edit wasn't made, said by the timeline; `stays` once an imported video can't be made editable either. */
  const [refusal, setRefusal] = useState<{ why: string; stays?: boolean } | null>(null);
  const refuse = useCallback((why: string | null) => setRefusal(why === null ? null : { why }), []);
  // Every change of the composition goes through its queue: an edit by hand is drawn as it is made (use-hand-edits.ts).
  // The last answer is the change: whatever the inspector said before it doesn't speak for it (an Undo commits the inspector's pause first).
  const landed = useCallback(() => void (told.current = null), []);
  const { drawn, edit: made, step, run, beside } = useHandEdits({ name, outer: outer?.name ?? null, landed, refused: refuse });
  const detail = drawn.detail ?? query.data;
  // A finished video imported as it was: what it keeps as it is says so, whichever way it was tried.
  const imported = !!detail?.source;
  const locked = useMemo(() => (imported ? () => refuse(IMPORTED) : null), [imported, refuse]);
  const adopt = () => void run(() => api.adopt(name)).then((d) => !d && setRefusal((r) => r && { ...r, stays: true }));
  const framing = useFraming(name);
  // What Undo would take back, and what Redo would bring back (the change the last Undo took back, while nothing else has changed since): the detail says, as of its last change.
  const history = detail?.history;
  // The composition's last change: what's read from what it's made of (its Script, its comments) is read again only when it moves.
  // While edits are on their way it waits for the last one.
  const head = drawn.head ?? (history ? history.head : query.data ? query.dataUpdatedAt : null);
  // The Script (T3.1): its moments, read again whenever the composition changes; the last one read stays shown meanwhile.
  const script = useQuery({ queryKey: ["composition", name, "script", head], queryFn: () => api.script(name), enabled: !!query.data, staleTime: Infinity, placeholderData: keepPreviousData, retry: retryReach });
  const moments = script.data?.moments;
  const conversation = useConversation(name);
  /** Counts the player's reloads: each one loads the composition's document again into a second player, swapped in once it's painted. */
  const [rev, setRev] = useState(0);
  /** The player showing now: what the motion rows read the scene's live timeline from. */
  const [player, setPlayer] = useState<PlayerElement | null>(null);
  /** The range marked on the timeline (I and O, a drag on the ruler), seconds of the composition edited, as `time` is. */
  const [marked, setMarked] = useState<TimeRange | null>(null);
  // The timeline's zoom, held outside the page: a wheel step draws the timeline and not the whole page (StudioTimeline reads it).
  const zoom$ = useMemo(() => liveValue(1), []);
  const setZoom = zoom$.set;
  // `?claude=1`: opened with the panel on show (a request sent from the Work with Claude page); read once, then out of the address.
  const [claudeAsked, setClaudeAsked] = useAddressParam("claude");
  const [claude, setClaude] = useState(claudeAsked !== null);
  useEffect(() => {
    if (claudeAsked === null) return;
    setClaude(true);
    setClaudeAsked(null);
  }, [claudeAsked, setClaudeAsked]);
  const [safe, setSafe] = useState(false);
  const [muted, setMuted] = useState(false);
  /** Counts Export presses: each one takes the Render panel into view. */
  const [exportAsked, setExport] = useState(0);
  /** Counts "Open project" presses in the palette: each one opens the Project sheet. */
  const [projectAsked, setProject] = useState<{ n: number; at: string | null }>({ n: 0, at: null });
  /** The ⌘K palette is open. */
  const [palette, setPalette] = useState(false);
  const [tips, setTips] = useState(false);
  /** "Show animation": the motion rows on the timeline outside a scene; the timeline's button and the palette both set it. */
  const [animation, setAnimation] = useStoredFlag("homestudio.studio.show-animation", false);
  /** "Show sound" inside a scene: the audio tracks and captions there too (outside a scene they always show). */
  const [sound, setSound] = useStoredFlag("homestudio.studio.inside-sound", false);
  // The opening layout (610): this composition's own choice, else its project's last, else what its project's kind needs.
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects(), retry: retryReach, staleTime: 15_000 });
  const projectName = query.data?.project ?? null;
  const inProject = projects.data?.projects.find((p) => projectName !== null && p.name === projectName);
  const kind = inProject?.kind;
  const [chosen, setChosen] = useState<LayoutId | null>(null);
  const simpleShow = isSimpleShow(useOwnerTools().simple, inProject, useConfiguration().kinds);
  const layout = simpleShow ? SHOW_LAYOUT : layoutById(chosen ?? (() => { const s = storedLayout(name, projectName); return pickLayout(s.own, s.ofProject, kind); })())!;
  const setLayout = (id: LayoutId) => {
    setChosen(id);
    rememberLayout(name, projectName, id);
  };
  const [formatId, setFormatId] = useAddressParam("format");
  // The language the picture plays (ADR 0008); the composition's own when unsaid.
  const [languageId, setLanguageId] = useAddressParam("language");
  /** The camera action picked on the Camera lane, by its place on the lane (HomeStudio#98). */
  const [sel, setSel] = useAddressParam("sel");
  // Nothing on a locked row is picked, however it came to be (`isLocked`).
  const pick = isLocked(detail, readPick(sel)) ? null : readPick(sel);
  const cameraPick = itemOf(pick, "camera") === null ? null : Number(itemOf(pick, "camera"));
  /** More scenes, cues or sounds picked besides the one picked (⇧ or ⌘ click), which move and go with it (HomeStudio#102). */
  const [asked, setMore] = useState<MorePicks>(NO_MORE);
  const more = useMemo(() => (detail?.rows?.locked ? moreOf(allPicks(null, asked).filter((p) => !isLocked(detail, p))) : asked), [detail, asked]);
  const { scenes: scenePicks, cues: cuePicks, sounds: soundPicks } = more;
  const setPick = useCallback(
    (p: Pick) => {
      setMore(NO_MORE);
      setSel(writePick(p));
    },
    [setSel],
  );
  /** A ⇧ or ⌘ click: it joins what's picked, or leaves it. */
  const pickMore = useCallback(
    (p: Pick) => {
      const next = pickAlso(readPick(sel), more, p);
      setMore(next.more);
      setSel(writePick(next.lead));
    },
    [sel, more, setSel],
  );
  /** All of these picked: what a box touched, what a paste put in. None lets go of everything. */
  const pickAll = useCallback(
    (all: Pick[]) => {
      const picks = all.filter((p) => !isLocked(detail, p));
      setMore(picks.length > 1 ? moreOf(picks) : NO_MORE);
      setSel(writePick(picks[0] ?? null));
    },
    [detail, setSel],
  );

  /** An edit by hand. The texts it moves to other clips stay picked there. */
  const edit = useStable((e: HandEdit): ReturnType<EditByHand> => {
    if (locked && needsAdopting(e)) return locked(), Promise.resolve(null);
    const held = detail?.rows?.locked && lockedBy(timelineOf(detail), e);
    if (held) return refuse(lockedWords(held)), Promise.resolve(null);
    const moved = e.do === "textTimes" && detail && movedTexts(timelineOf(detail), e.edits);
    if (moved) {
      const now = new Map(e.edits.map((x, i) => [cueKey(x.slot, x.id), moved[i]!]));
      const was = allPicks(readPick(sel), more);
      const next = was.map((p): Pick => (p?.kind === "cue" ? { kind: "cue", ...(now.get(cueKey(p.slot, p.id)) ?? { slot: p.slot, id: p.id }) } : p));
      if (next.some((p, i) => writePick(p) !== writePick(was[i]!))) pickAll(next);
    }
    return made(e);
  });

  // ---- films the page asked for, by footage name, to show their progress
  const [waiting, setWaiting] = useState<Record<string, string>>({});
  // Read once; the engine's job events keep it current after that (recordJob in useEngineEvents).
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, enabled: Object.keys(waiting).length > 0, staleTime: Infinity });
  const jobOf = useCallback((shot: string): FilmJob | undefined => films.data?.find((j) => j.id === waiting[shot]), [films.data, waiting]);
  const refilm = useCallback(
    async (shots?: string[], overwrite = false, format?: string, outdated?: boolean) => {
      const answer = await api.refilm(name, { shots, overwrite, ...(format ? { format } : {}), ...(outdated ? { outdated } : {}) });
      // A pass's film is waited on apart from the shot's own: `<shot>@<format>`.
      setWaiting((w) => ({ ...w, ...Object.fromEntries(answer.queued.map((q) => [format ? `${q.shot}@${format}` : q.shot, q.job])) }));
      // Its footage was replaced in place: the player loads it again once the composition is read.
      if (answer.copied.length > 0) told.current = "reload";
      await queryClient.invalidateQueries({ queryKey: ["composition", name], exact: true });
      return answer;
    },
    [name, queryClient],
  );

  // ---- what the player shows: the composition's document (`detail.player`), loaded again only when what it plays changed
  /** The document the player shows now, loaded or patched, or is loading; null until a read says it. */
  const shown = useRef<PlayerDocument | null>(null);
  /** The src of the player showing: a reload still loading leaves the old one there, which isn't the one to patch. */
  const showing = useRef<string | null>(null);
  const reload = useCallback(() => setRev((r) => r + 1), []);

  // Claude (or anyone) changed the project's files: the player follows them once the composition is read again (useEngineEvents invalidates it).
  // The inspector's own change is on the live page already, unless it asked for a reload.
  const takeReloadAsk = useRef<() => boolean>(() => false);
  useEffect(() => {
    const changed = (e: Event) => {
      const said = (e as CustomEvent<{ name: string; by?: string }>).detail;
      if (said.name !== name) return;
      told.current = said.by === "inspector" && !takeReloadAsk.current() ? "inspector" : said.by === "inspector" ? "reload" : "files";
    };
    window.addEventListener("homestudio:composition-files", changed);
    return () => window.removeEventListener("homestudio:composition-files", changed);
  }, [name]);

  // A cut opened on its own (`?cut=<id>&only=1`, 533): the show held to the cut's stretch, nothing copied. Its edges are the show's seconds, read as the Cuts lane reads them.
  const [cutParam] = useAddressParam("cut");
  const [onlyParam] = useAddressParam("only");
  const holdsCut = !!cutParam && onlyParam === "1" && !outer;
  const cutsRead = useQuery({ queryKey: ["cuts", name], queryFn: () => api.cuts(name), enabled: holdsCut && !!detail, retry: retryReach });
  const heldCut = holdsCut ? (cutsRead.data?.ranges.find((r) => r.id === cutParam) ?? null) : null;
  // A promoted cut is its own composition: that opens instead.
  const promotedTo = heldCut?.promoted ?? null;
  useEffect(() => {
    if (promotedTo) window.location.replace(compositionHref(promotedTo, detail?.project));
  }, [promotedTo, detail?.project]);
  const crop = useMemo(() => (heldCut && !heldCut.promoted ? { from: Math.round(heldCut.from * FPS), to: Math.max(Math.round(heldCut.from * FPS) + 1, Math.round(heldCut.to * FPS)) } : null), [heldCut]);
  const cropSeconds = useMemo(() => (crop ? { from: crop.from / FPS, to: crop.to / FPS } : null), [crop]);
  // On frames and inside the composition as it is now: an edit or an Undo may have shortened it.
  const range = useMemo(() => (detail && marked ? snapRange(marked.start, marked.end, detail.seconds, FPS) : null), [detail, marked]);
  // What Render can render besides the whole cut: the scenes picked (from the first's start to the last's end) and the range marked.
  const renderSpans = useMemo<RenderSpans>(() => {
    const lead = readPick(sel);
    const slots = [...(lead?.kind === "scene" ? [lead.slot] : []), ...scenePicks];
    const scenes = detail ? slots.flatMap((slot) => sceneOf(everyClip(detail), slot) ?? []).sort((a, b) => a.start - b.start) : [];
    const first = scenes[0];
    const last = scenes.at(-1);
    const picked = first && last ? { start: first.start, end: Math.max(...scenes.map((s) => s.start + s.seconds)), label: first === last ? first.slot : `${first.slot} … ${last.slot}` } : null;
    return { picked, marked: range };
  }, [detail, sel, scenePicks, range]);
  const format = detail ? (detail.formats.find((f) => f.id === formatId) ?? detail.formats[0]!) : null;
  const own = detail?.formats[0] ?? null;
  const other = format && own && format.id !== own.id ? format : null;
  // The voice's words (HomeStudio#106).
  const words = useVoiceWords(detail);
  // The scenes gone into (double-click), outermost first, inside the composition edited: the timeline zooms to the innermost and the player loops it (`path`).
  const levels = useInside(detail, path, detail?.player?.version ?? rev);
  // The level of scenes gone into (the holding scenes the path follows): its scenes are the Scenes row's blocks, edited there.
  const level = detail ? sceneLevel(detail, path) : null;
  const inside = levels[levels.length - 1] ?? null;
  const focus = useMemo(() => (inside ? { from: Math.round(inside.from * FPS), to: Math.round(inside.to * FPS) } : null), [inside]);
  // What the Script lists: the level gone into (the scenes `path` follows, and the element's span inside a scene), the whole composition otherwise.
  const insideFrom = inside?.from;
  const insideTo = inside?.to;
  const scriptScope = useMemo(
    () => (detail ? scriptScopeOf(detail.shotsInOrder, path, insideFrom !== undefined && insideTo !== undefined ? { from: insideFrom, to: insideTo } : null) : null),
    [detail, path, insideFrom, insideTo],
  );
  /** Back out to `depth` levels in (0: the composition itself, at its whole length). */
  const goOut = useCallback(
    (depth: number) => {
      setPath(path.slice(0, depth));
      if (depth === 0) setZoom(1);
    },
    [path, setPath],
  );

  // Inside a composition another holds (HomeStudio#115), the player plays the open one: its time is the edited one's, `shift` later.
  // The playhead is a live value, not state: it moving renders only what shows it, not this page (`playhead.get()` where it's read when acting).
  // What the player goes round: the range marked, or else the scene gone into.
  const loop = useMemo(() => (range ? { from: range.start, to: range.end } : (inside ?? cropSeconds)), [range, inside, cropSeconds]);
  const { playhead, playing, seek, hold, peek, toggle: togglePlay, shuttle, setPace, player: playerTime } = usePlayhead({ fps: FPS, shift: outer?.offset ?? 0, outerSeconds: outer?.seconds ?? null, loop });

  /**
   * Into a scene of the level the studio is at, as a double-click on it does: one that holds scenes shows them as the
   * Scenes row's blocks, any other is zoomed to and looped; one playing another composition is gone into as that composition.
   */
  const levelPath = level?.path;
  const enterScene = useCallback(
    (slot: string) => {
      const s = detail ? sceneOf(everyClip(detail), slot) : undefined;
      if (!s) return;
      const into = [...(levelPath ?? []), slot];
      if (s.composition) {
        setSel(null);
        return setPath(into);
      }
      setPath(into);
      setPick({ kind: "scene", slot });
      seek(Math.round(s.start * FPS));
    },
    [detail, levelPath, setPath, setPick, setSel, seek],
  );

  // Arriving on a picked scene or cue (a link, Back from its recipe), the playhead starts at it, not at 0.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !detail) return;
    arrived.current = true;
    const s = sceneOf(everyClip(detail), slotOf(pick) ?? "");
    if (!s) return;
    const cue = pick?.kind === "cue" ? s.elements.find((e) => e.id === pick.id) : undefined;
    seek(Math.round((s.start + (cue?.start ?? 0)) * FPS));
  }, [detail, pick, seek]);

  // ---- the timeline's rows
  // The cues of the level gone into (T2.1): every scene's at the top level, a holding scene's own scenes' inside it.
  const cues = useMemo<TrackCue[]>(
    () => (detail && level ? sceneCues(subtreeLeaves(detail, level), FPS, (e) => (other && Object.keys(e.props).some((p) => p.endsWith(`-${other.id}`)) ? shapeLabel(other.id) : undefined)) : []),
    [detail, level, other],
  );
  const framedSlots = useMemo(() => new Set((framing.data ?? []).filter((sc) => other && framedIn(sc, other.id)).map((sc) => sc.slot)), [framing.data, other]);
  // The scenes where a crop of the wide film loses the action in that format, with how many places.
  const lostSlots = useMemo(() => new Map((framing.data ?? []).flatMap((sc) => (other ? [[sc.slot, lostIn(sc, other.id).length] as const] : [])).filter(([, n]) => n > 0)), [framing.data, other]);
  const clips = useSceneClips({ detail, scenes: level?.scenes, fps: FPS, jobOf, other, framedSlots, lostSlots });
  const upper = useSceneClips({ detail, scenes: detail?.above, fps: FPS, jobOf, other, framedSlots, lostSlots });

  /** The scene under the playhead now: where a key adds what it adds. */
  const sceneNow = () => (detail ? sceneAt(detail, playhead.get()) : undefined);
  // The scene picked, at any depth (placed: its start from the composition's).
  const picked = detail ? sceneOf(everyClip(detail), slotOf(pick) ?? "") : undefined;
  const pickedAudio = pick?.kind === "audio" ? detail?.audio.clips.find((c) => c.id === pick.id) : undefined;
  const pickedTrack = pick?.kind === "track" ? detail?.audio.tracks.find((t) => t.n === pick.n) : undefined;
  const pickedCue = pick?.kind === "cue" ? picked?.elements.find((e) => e.id === pick.id) : undefined;
  // Comments pinned to the cut (HomeStudio#113): the lane, the button, the inspector and the boxes over the monitor.
  const comments = useCommentsStudio({
    name,
    detail,
    version: head,
    drawn: drawn.comments,
    beside,
    playhead,
    fps: FPS,
    pickedId: pick?.kind === "comment" ? pick.id : null,
    pickKey: sel,
    pickComment: (id) => setPick(id ? { kind: "comment", id } : null),
    scene: picked,
    cue: pickedCue,
    seek,
    range,
    setRange: setMarked,
    menu: (c) => (detail ? [{ id: "brief", label: "Copy brief for Claude Code", icon: ClipboardCopy, run: () => copyBrief(commentTarget(detail, c)) }] : null),
  });

  const [said, setSaid] = useState<string | null>(null);
  // HyperFrames Studio's inspector over the player (ADR 0006): an element picked on the picture or the timeline is edited there.
  // The source's cuts as ranges of it (348): a lane under the scenes, the picked one in the inspector.
  const cutsLane = useCutsLane({ name, detail, pick, setPick, marked: range, run, seek, say: setSaid, fps: FPS, words, player, keepCut: holdsCut });
  // The cut opened on its own starts at its start, wherever the link's pick put the playhead.
  const croppedAt = useRef<string | null>(null);
  useEffect(() => {
    if (!crop || !cutParam || croppedAt.current === cutParam) return;
    croppedAt.current = cutParam;
    seek(crop.from);
  }, [crop, cutParam, seek]);
  // Export opens on the cut picked (415), and opens by itself for a link that asks it (`export=1`, a run's Review clip).
  const exportSpans = useMemo<RenderSpans>(() => ({ ...renderSpans, cut: cutsLane.picked }), [renderSpans, cutsLane.picked]);
  const [exportParam, setExportParam] = useAddressParam("export");
  useEffect(() => {
    if (!detail || !exportParam) return;
    setExportParam(null);
    setExport((n) => n + 1);
  }, [detail, exportParam, setExportParam]);
  const elementEditing = useElementEditing({ name, detail, player, on: !outer, say: setSaid, run, pickCue: (cue) => setPick({ kind: "cue", ...((detail && wholeCue(detail, cue)?.pieces[0]) ?? cue) }), now: () => playhead.get(), language: detail?.languages?.slice(1).includes(languageId ?? "") ? languageId : null, onEdited: reload });
  // Something else picked on the timeline (a scene, a cue, a clip) lets go of the element picked.
  const clearElement = useRef(elementEditing.clear);
  useLayoutEffect(() => {
    clearElement.current = elementEditing.clear;
    takeReloadAsk.current = elementEditing.takeReloadAsk;
  });

  // Each read of the composition (an edit's answer, a read the engine's events asked for): the player follows what its
  // document became. Times alone moved are patched into the player showing; anything else loads it again, double-buffered.
  // Only another language of the composition is asked for; its own, or one it lost, plays as written.
  const language = detail?.languages?.slice(1).includes(languageId ?? "") ? languageId : null;
  const src = !detail || !format ? null : outer ? `${outer.src}?v=${rev}` : `${detail.src}?v=${rev}&format=${format.id}${language ? `&language=${encodeURIComponent(language)}` : ""}`;
  const srcNow = useRef(src);
  const livePlayer = useRef(player);
  useLayoutEffect(() => {
    srcNow.current = src;
    livePlayer.current = player;
  });
  // While edits are on their way the player waits for the last one's answer.
  const settled = drawn.waiting === 0;
  /** The playhead was taken back from past the end, and no player told yet. */
  const heldEnd = useRef(false);
  const load = () => {
    heldEnd.current = false;
    reload();
  };
  // An edit may leave the playhead past the end, where there is no picture: it goes to the last frame there is.
  // The player showing isn't sent there: its film of that moment may not be loaded, and it would show black. The next one starts there.
  const seconds = detail?.seconds;
  useEffect(() => {
    const last = Math.max(0, Math.round((seconds ?? 0) * FPS) - 1);
    if (seconds !== undefined && arrived.current && Math.round(playhead.get() * FPS) > last) {
      hold(last);
      heldEnd.current = true;
    }
  }, [seconds, playhead, hold]);
  useEffect(() => {
    if (!settled) return;
    const next = query.data?.player;
    const why = told.current;
    told.current = null;
    if (!next) return;
    const was = shown.current;
    shown.current = next;
    // The player showing stays: it goes where an edit left the playhead.
    const stays = () => {
      if (heldEnd.current) seek(Math.round(playhead.get() * FPS));
      heldEnd.current = false;
    };
    if (why === "reload") return load();
    // The first read: the player loads the files as they are.
    if (!was) return;
    // The same document: files it doesn't hash (a script, a stylesheet, footage replaced in place) may still have changed.
    if (was.version === next.version) return why === "files" ? load() : stays();
    if (why === "inspector") return stays();
    const now = livePlayer.current;
    const changes = outer ? null : timingChanges(was, next);
    if (changes && now && showing.current === srcNow.current && patchTimes(now.iframeElement, changes, now.currentTime ?? 0)) return stays();
    load();
    // Only a new read is followed; the rest it reads through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.dataUpdatedAt, settled]);
  // The newest click has the inspector: a comment started lets go of the element picked, as a pick does.
  useEffect(() => {
    if (sel || comments.drafting) clearElement.current();
  }, [sel, comments.drafting]);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 4000);
    return () => clearTimeout(t);
  }, [said]);

  /** One of HomeStudio's own cues added at the playhead, or at `at` in the scene `slot` (the Script's "Zoom here"); picked once it's there. */
  const addNative = (kind: Cue["kind"], atOrNow?: number, slot?: string) => {
    const at = atOrNow ?? playhead.get();
    const s = slot && detail ? sceneOf(everyClip(detail), slot) : sceneNow();
    if (!s || !detail) return;
    if (locked) return locked();
    if (detail.rows?.locked?.includes("text")) return refuse(lockedWords("text"));
    const id = `${s.slot}-${kind}-${Date.now().toString(36)}`;
    const made: Cue = { id, kind, start: r3(Math.max(0, Math.min(s.seconds, at - s.start))), duration: 2, text: kind === "caption" ? "New caption" : "", target: null, crop: { x: 0.3, y: 0.25, w: 0.4, h: 0.5 }, pad: 0.25, textAt: kind === "caption" ? "bottom" : "above", mark: null };
    void run(() => api.setCue(name, s.slot, made)).then((d) => d && setPick({ kind: "cue", slot: s.slot, id }));
  };
  /** A copy of `e` at `start` (seconds of its scene, or of one beside it: before 0, past its end); the copy is picked once it's there. */
  const copyCue = useCallback(
    (slot: string, e: CueElement, start: number) => {
      const keys = (d: CompositionDetail | undefined | null) => (d ? placedLeaves(everyClip(d)).flatMap((s) => s.elements.map((x) => ({ slot: s.slot, id: x.id, at: s.start + x.start }))) : []);
      const before = new Set(keys(detail).map((x) => cueKey(x.slot, x.id)));
      void run(() => api.copyElement(name, { slot, id: e.id, start })).then((d) => {
        const [made] = keys(d).filter((x) => !before.has(cueKey(x.slot, x.id))).sort((a, b) => a.at - b.at);
        if (made) setPick({ kind: "cue", slot: made.slot, id: made.id });
      });
    },
    [detail, run, name, setPick],
  );

  /** The clip above that a cut at `at` (seconds of the composition) is for: `slot`, or unsaid one of those picked; with the cut a frame or more from its ends. */
  const upperAt = useCallback(
    (at: number, slot?: string) => {
      const picks = slot === undefined ? allPicks(pick, more).flatMap((p) => (p?.kind === "scene" ? [p.slot] : [])) : [slot];
      return level?.path.length ? undefined : detail?.above?.find((s) => picks.includes(s.slot) && at > s.start + 1 / FPS - 1e-6 && at < s.start + s.seconds - 1 / FPS + 1e-6);
    },
    [detail, level, pick, more],
  );
  /**
   * The clip above the cut is for (`upperAt`), else the scene of the level at `at` (seconds of the composition), split there into two neighbours playing the same shot,
   * its sound with it; one that holds scenes splits the scene under the cut. The cut has to be a frame or more from the ends of the scene playing footage there.
   */
  const splitAt = useCallback(
    (at: number, missed: string, slot?: string) => {
      if (!detail || !level) return;
      if (locked) return locked();
      const above = upperAt(at, slot);
      if (above) return void edit({ do: "split", slot: above.slot, at: r3(at - above.start) });
      if (detail.above?.some((s) => s.slot === slot)) return refuse(missed);
      const s = sceneAtTime(level, at);
      const leaf = placedLeaves(detail.shotsInOrder).find((x) => at > x.start + 1 / FPS - 1e-6 && at < x.start + x.seconds - 1 / FPS + 1e-6);
      if (!s || !leaf) return refuse(missed);
      void edit({ do: "split", slot: s.slot, at: r3(at - s.start) });
    },
    [detail, level, edit, locked, refuse, upperAt],
  );
  /** S, ⌘B: the sounds picked under the playhead split there, and the clip there when it's picked too or no sound is. */
  const split = useCallback(() => {
    const at = playhead.get();
    const picks = allPicks(pick, more);
    const sounds = (detail?.audio.clips ?? []).filter((c) => picks.some((p) => p?.kind === "audio" && p.id === c.id) && at > c.start + 1 / FPS - 1e-6 && at < c.start + c.duration - 1 / FPS + 1e-6);
    const slot = upperAt(at)?.slot ?? (level && sceneAtTime(level, at)?.slot);
    const clip = sounds.length === 0 || picks.some((p) => p?.kind === "scene" && p.slot === slot);
    if (clip) splitAt(at, "Put the playhead inside a clip, a frame or more from its ends, to split it there");
    // A clip's own sound is split with it.
    for (const s of sounds) if (!clip || s.clip !== slot) void edit({ do: "splitSound", id: s.id, at: r3(at) });
  }, [splitAt, upperAt, playhead, pick, more, detail, level, edit]);
  /** The edit that starts a clip of the level, or above, where frame `from` of it is now; null when it's gone. */
  const headTrim = useCallback(
    (c: { key: string; from: number }, from: number): HandEdit | null => {
      const s = level?.scenes.find((x) => x.slot === c.key) ?? detail?.above?.find((x) => x.slot === c.key);
      if (!s || !detail) return null;
      const first = s.scenes ? (placedLeaves(detail.shotsInOrder).find((l) => l.path?.includes(s.slot)) ?? s) : s;
      return { do: "trimStart", slot: s.slot, head: r3(Math.max(0, first.head + ((from - c.from) / FPS) * (first.rate || 1))) };
    },
    [detail, level],
  );
  /** Q and W: the clip under the playhead, one above when it's what is picked (or `slot`), starts or ends there, what's after it following; the playhead stays on the cut made. */
  const trimHere = useCallback(
    (edge: "start" | "end", slot?: string) => {
      const at = Math.round(playhead.get() * FPS);
      const above = upperAt(at / FPS, slot)?.slot;
      const c = above ? upper.find((x) => x.key === above) : clips.find((x) => at > x.from && at < x.to);
      if (!c) return refuse(`Put the playhead inside a clip to trim its ${edge} there`);
      const made: HandEdit | null = edge === "end" ? { do: "trimEnd", slot: c.key, seconds: (at - c.from) / FPS } : headTrim(c, at);
      if (!made) return;
      const done = edit(made);
      // A clip above is cut where the playhead is; one of the main row starts where it did, with what was at the playhead.
      if (edge === "end" || above) return;
      seek(c.from);
      // Refused: back where it was.
      void done.then((d) => d || seek(at));
    },
    [clips, upper, upperAt, playhead, refuse, headTrim, edit, seek],
  );
  /** A scene dragged to `to` among the scenes of its level, the picked ones there with it, in their order; inside a holding scene, the order of its scenes. */
  const moveEdit = useCallback(
    (slot: string, to: number): HandEdit | null => {
      const found = detail ? findScene(detail.shotsInOrder, slot) : null;
      if (!found) return null;
      const order = found.siblings.map((s) => s.slot);
      const within = found.path.at(-1);
      const picked = new Set([...scenePicks, ...(pick?.kind === "scene" ? [pick.slot] : [])]);
      const next = orderAfterMove(order, slot, to, picked);
      return next && { do: "move", order: next, ...(within !== undefined ? { within } : {}) };
    },
    [detail, scenePicks, pick],
  );
  const reorder = useCallback(
    (slot: string, to: number) => {
      const made = moveEdit(slot, to);
      if (made) void edit(made);
    },
    [moveEdit, edit],
  );
  /**
   * Group (the picked neighbours of the level made one scene that holds them, picked once it's there) or Ungroup (a
   * holding scene's scenes lifted into its place, the first of them picked; inside it, back out to where it was first).
   */
  const regroup = useCallback(
    (a: GroupAction) => {
      if (a.kind === "group")
        return void run(() => api.groupScenes(name, a.slots)).then((d) => {
          const made = d && findScene(d.shotsInOrder, a.slots[0]!)?.path.at(-1);
          if (made) setPick({ kind: "scene", slot: made });
        });
      const at = path.indexOf(a.slot);
      if (at >= 0) setPath(path.slice(0, at));
      const first = detail && sceneOf(everyClip(detail), a.slot)?.scenes?.[0]?.slot;
      void run(() => api.ungroupScene(name, a.slot)).then((d) => d && first && setPick({ kind: "scene", slot: first }));
    },
    [run, name, setPick, path, setPath, detail],
  );
  const groupActs = detail && level ? groupActions(detail, level, pick, scenePicks) : NO_GROUP_ACTIONS;

  /** A range taken out, picture and sound, everything after it closing up: one change, the playhead where it was. */
  const cutSpan = useCallback((span: TimeRange) => {
    if (!detail) return;
    if (locked) return locked();
    const cut = snapRange(span.start, span.end, detail.seconds, FPS);
    if (!cut) return;
    setMarked(null);
    seek(Math.round(cut.start * FPS));
    // Not cut: the range is marked again, to try again.
    void edit({ do: "cutRange", ...cut }).then((d) => (d ? setSaid(`Cut ${rangeWords(cut)}`) : setMarked(cut)));
  }, [detail, edit, locked, seek, setSaid]);
  /** The range marked taken out (⌫). */
  const cutRange = useCallback(() => range && !comments.holdsRange && cutSpan(range), [range, comments.holdsRange, cutSpan]);
  // The word editor (HomeStudio#73): the voice's words picked and edited from the running text and the word band alike.
  // Held to a cut, the Script tab and the words panel list only the words in its stretch; their edits are the show's (#534).
  const cutWords = useMemo(() => (cropSeconds ? wordsInStretch(words, cropSeconds.from, cropSeconds.to) : words), [words, cropSeconds]);
  const wordEd = useWordEditorState(detail, cutWords, run, setSaid, seek, FPS);
  const { settle } = elementEditing;
  // The owner's last change may be a track edit (a bit's edges, a speaker's name): Undo takes that back while the composition itself hasn't changed since.
  const tracksUndone = useTrackUndo();
  const waitingToSend = drawn.waiting > 0;
  useEffect(() => {
    trackUndos.clear();
  }, [name, head, waitingToSend]);
  const trackUndoNext = tracksUndone.done.at(-1) ?? null;
  const trackRedoNext = tracksUndone.undone.at(-1) ?? null;
  const undoNext = trackUndoNext ?? history?.undo;
  const redoNext = trackRedoNext ?? history?.redo;
  /** A track edit taken back or brought again: the page's mirror of the engine's stacks says which, and a refusal is said and lets the mirror go. */
  const trackStep = useCallback(
    async (rec: string, way: "undo" | "redo") => {
      try {
        if (way === "undo") {
          const answer = await api.undoTrackEdit(rec);
          trackUndos.undid();
          setSaid(`Undid ${changeWords(answer.undid)}`);
        } else {
          const answer = await api.redoTrackEdit(rec);
          trackUndos.redid();
          setSaid(`Redid ${changeWords(answer.redid)}`);
        }
      } catch (error) {
        trackUndos.clear();
        failedActions.saidHere(error);
        refuse(explain(error).detail);
      } finally {
        await queryClient.invalidateQueries({ queryKey: ["tracks", rec] });
      }
    },
    [queryClient, setSaid, refuse],
  );
  const undo = useCallback(() => {
    if (trackUndoNext && tracksUndone.recording) return void trackStep(tracksUndone.recording, "undo");
    void step("undo", async () => {
      // The inspector's writes still on their way are part of the change Undo takes back.
      await settle();
      const answer = await api.undo(name);
      setSaid(`Undid ${changeWords(answer.undid)}`);
      return answer.composition;
    });
  }, [trackUndoNext, tracksUndone.recording, trackStep, step, name, settle, setSaid]);
  const redo = useCallback(() => {
    if (trackRedoNext && tracksUndone.recording) return void trackStep(tracksUndone.recording, "redo");
    void step("redo", async () => {
      await settle();
      const answer = await api.redo(name);
      setSaid(`Redid ${changeWords(answer.redid)}`);
      return answer.composition;
    });
  }, [trackRedoNext, tracksUndone.recording, trackStep, step, name, settle, setSaid]);

  /** What Delete would delete, given what's picked: the key, the toolbar's Delete and its tooltip. */
  const toDelete = useMemo(() => (detail ? deleteTarget(allPicks(pick, more), detail) : null), [detail, pick, more]);
  /**
   * Clips, sounds and cues taken away (the key, the toolbar's Delete, a right-click's Delete, a cut): one change Undo takes
   * back. The engine keeps what is cut for a paste, and what was copied and is deleted before it was pasted.
   */
  const remove = useCallback(
    async (target: DeleteTarget, cut?: Copied): Promise<boolean> => {
      const { slots, sounds, texts } = target;
      const copied = clipboard.get();
      const timeline = detail && timelineOf(detail);
      const kept = !cut && copied && timeline && goesWith(copied, name, timeline, target) ? ({ ...copied, timeline, cut: true } satisfies Copied) : null;
      if (kept) clipboard.set(kept);
      setPick(null);
      // Inside a scene deleted: back out to the level it's in first.
      const out = path.findIndex((slot) => slots.includes(slot));
      if (out >= 0) goOut(out);
      const gone = !!(await edit({ do: "delete", ...(slots.length ? { slots } : {}), ...(sounds.length ? { sounds } : {}), ...(texts.length ? { texts } : {}), ...(cut || kept ? { cut: true } : {}) }));
      if (!gone && kept && clipboard.get() === kept) clipboard.set(copied);
      return gone;
    },
    [setPick, edit, path, goOut, detail, name],
  );
  const clipActions = useClipboard({ name, detail, edit, remove, pickAll, refuse, playhead });
  const putIn = usePutIn({ name, detail, edit, pickAll, refuse, locked, playhead, inside: !!level?.path.length });

  // ---- keys: what each of keys.ts's does here
  const ownEnter = (e: KeyboardEvent) => {
    const t = e.target instanceof Element ? e.target : null;
    return !!t?.closest("button, a, [role=button], [role=menuitem], [role=option]") && !t.closest("[data-clip]");
  };
  // Space plays wherever the focus is (a button just clicked doesn't take it again), but an open menu or list keeps it.
  const inMenu = (e: KeyboardEvent) => e.target instanceof Element && !!e.target.closest("[role=menu], [role=listbox], [role=dialog]");
  // Tabs, sliders and lists go along with the arrows, Home and End themselves.
  const free = (e: KeyboardEvent) => !e.defaultPrevented && !inMenu(e);
  const last = detail ? Math.round(detail.seconds * FPS) : 0;
  const here = () => Math.round(playhead.get() * FPS);
  const stepBy = (e: KeyboardEvent) => seek(Math.min(last, Math.max(0, here() + (e.code === "Comma" || e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1))));
  const cuts = () => [...clips, ...(path.length ? [] : upper)].flatMap((c) => [c.from, c.to]);
  const cutBefore = () => Math.max(...cuts().filter((f) => f < here()));
  const cutAfter = () => Math.min(...cuts().filter((f) => f > here()));
  /** To a cut, when there is one that way. */
  const goToCut = (frame: number) => Number.isFinite(frame) && seek(frame);
  const canAdd = () => !detail?.source && !!sceneNow();
  const grouped = (kind: GroupAction["kind"]) => {
    const a = groupActs.find((x) => x.kind === kind);
    return { takes: () => (locked ? pick?.kind === "scene" : !!a), run: () => (locked ? locked() : a && regroup(a)) };
  };
  const zoomBy = (by: number) => setZoom(clampZoom(zoom$.get() * by));
  const picksAny = pick?.kind === "scene" || pick?.kind === "cue" || pick?.kind === "audio";
  // The moments picked on a scene's row take their keys themselves, before the page (moment-lane.tsx).
  const held = { element: elementEditing.canDelete, moments: false, range: !!range && !comments.holdsRange, words: !!wordEd.picked, picked: picksAny, copiedMoments: clipActions.moments };
  const keys = !detail
    ? []
    : bindKeys(held, {
        palette: { run: () => setPalette(true) },
        shortcuts: { run: () => setTips((o) => !o) },
        undo: { can: () => !!undoNext, run: undo },
        redo: { can: () => !!redoNext, run: redo },
        play: { label: range ? "Play the range marked, again and again" : undefined, takes: (e) => !inMenu(e), run: togglePlay },
        "play-back": { run: () => shuttle(-1) },
        "play-stop": { run: () => shuttle(0) },
        "play-on": { run: () => shuttle(1) },
        // Inside a scene, its start and its end.
        "go-start": { takes: free, run: () => seek(clips[0]?.from ?? 0) },
        "go-end": { takes: free, run: () => seek(clips.at(-1)?.to ?? last) },
        "cut-before": { takes: free, run: () => goToCut(cutBefore()) },
        "cut-after": { takes: free, run: () => goToCut(cutAfter()) },
        step: { run: stepBy },
        "step-arrows": { run: stepBy },
        "moment-step": {
          can: () => !!moments?.length,
          takes: () => !!moments?.length,
          run: (e) => {
            const at = stepMoment(moments ?? [], playhead.get(), e.key === "]" ? 1 : -1, FPS);
            if (at === null) return setSaid(e.key === "]" ? "No line after the playhead" : "No line before the playhead");
            seek(Math.round(at * FPS));
          },
        },
        delete: { can: () => !!toDelete, run: () => (toDelete ? remove(toDelete) : detail.source && locked?.()) },
        // Words selected on the page (a comment's, the Script's) are the browser's to copy.
        copy: { can: () => !!toDelete, takes: () => !!toDelete && !window.getSelection()?.toString(), run: () => toDelete && clipActions.copy(toDelete) },
        cut: { can: () => !!toDelete, run: () => (toDelete ? clipActions.cut(toDelete) : detail.source && locked?.()) },
        paste: { can: () => clipActions.canPaste, run: clipActions.paste },
        duplicate: { can: () => !!toDelete, run: () => (toDelete ? clipActions.duplicate(toDelete) : detail.source && locked?.()) },
        split: { can: () => !detail.source, run: split },
        "trim-start": { can: () => !detail.source, run: () => trimHere("start") },
        "trim-end": { can: () => !detail.source, run: () => trimHere("end") },
        transition: {
          can: () => !detail.source && clips.length > 1,
          run: () => (locked ? locked() : detail.rows?.locked?.includes("main") ? refuse(lockedWords("main")) : askForTransition(here())),
        },
        "pick-all": {
          run: () => {
            const all = [...clips, ...(path.length ? [] : upper)].map((c) => ({ kind: "scene", slot: c.key }) as const);
            if (all.length) pickAll([...all.filter((p) => pick?.kind === "scene" && p.slot === pick.slot), ...all]);
          },
        },
        escape: {
          can: () => !!document.fullscreenElement || !!range || path.length > 0 || !!outer || !!pick || !!wordEd.picked || elementEditing.picked,
          run: () => {
            // Full screen goes before anything on the page under it.
            if (document.fullscreenElement) return void document.exitFullscreen();
            // An element picked goes first: back to the scene's inspector.
            if (elementEditing.picked) return elementEditing.clear();
            // A range marked goes first.
            if (range) return setMarked(null);
            // Inside a scene, Escape goes back out a level before it lets go of what's picked; inside a composition another holds, back out to that one.
            if (path.length > 0) return goOut(path.length - 1);
            if (outer) return outer.goOut();
            wordEd.clear();
            setPick(null);
          },
        },
        mark: {
          each: [undefined, undefined, () => !!range, () => !!range],
          run: (e) => {
            const k = e.key.toLowerCase();
            if (e.shiftKey) return void (range && seek(Math.round((k === "i" ? range.start : range.end) * FPS)));
            setMarked((k === "i" ? markIn : markOut)(range, playhead.get(), detail.seconds, FPS));
          },
        },
        "cut-range": { run: cutRange },
        // Enter on a picked scene goes inside it, as a double-click does; a button or link that has the focus keeps its own Enter (but a scene's own clip doesn't).
        "enter-scene": {
          can: () => pick?.kind === "scene" && !path.includes(pick.slot),
          takes: (e) => pick?.kind === "scene" && !path.includes(pick.slot) && !ownEnter(e),
          run: () => pick?.kind === "scene" && enterScene(pick.slot),
        },
        group: grouped("group"),
        ungroup: grouped("ungroup"),
        "element-remove": { run: elementEditing.remove },
        "add-caption": { can: canAdd, run: () => addNative("caption") },
        "add-zoom": { can: canAdd, run: () => addNative("zoom") },
        "add-highlight": { can: canAdd, run: () => addNative("highlight") },
        "words-cut": { run: () => wordEd.cut() },
        "words-hide": { run: () => wordEd.toggleHide() },
        "words-break": { run: () => wordEd.toggleBreak() },
        "words-correct": { run: () => wordEd.startCorrecting() },
        "words-move": { run: (e) => wordEd.move(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey) },
        "zoom-fit": { can: () => zoom$.get() !== 1, run: () => setZoom(1) },
        "zoom-in": { can: () => zoom$.get() < MAX_ZOOM, run: () => zoomBy(ZOOM_STEP) },
        "zoom-out": { can: () => zoom$.get() > 1, run: () => zoomBy(1 / ZOOM_STEP) },
        fullscreen: {
          run: toggleFullScreen,
        },
        format: {
          can: () => detail.formats.length > 1,
          takes: () => detail.formats.length > 1,
          run: () => {
            const at = Math.max(0, detail.formats.findIndex((f) => f.id === format?.id));
            setFormatId(detail.formats[(at + 1) % detail.formats.length]!.id);
          },
        },
      });
  // A recording looked at (838) takes the page's keys while it's open, and the edit underneath stops.
  const lookedKeys = useRef<PreviewKeys>(null);
  const looked = useLiveSelect(putIn.looking, (v) => v?.recording.path ?? null);
  useEffect(() => {
    if (looked) shuttle(0);
  }, [looked, shuttle]);
  useStudioKeys(looked ? previewBindings(lookedKeys) : keys, !!detail);
  /** The palette's entries: the keymap's, and the actions that have no key of their own. */
  // The pick stays: the Export group can export the scenes picked.
  const exportNow = () => setExport((n) => n + 1);
  const entries: PaletteEntry[] = [
    ...entriesOf(keys),
    ...groupEntries(groupActs, regroup),
    { id: "project", group: "Project", label: "Open the project", run: () => setProject((p) => ({ n: p.n + 1, at: null })) },
    { id: "export", group: "Project", label: "Export", run: exportNow },
    { id: "claude", group: "Project", label: claude ? "Close Claude" : "Talk to Claude", run: () => setClaude((c) => !c) },
    { id: "comment", group: "View", label: range ? "Comment on the range marked" : "Comment here", keys: keysOf("comment"), run: comments.start },
    { id: "comment-mode", group: "View", label: comments.mode.on ? "Hide the comments" : "Show the comments", keys: keysOf("comment-mode"), run: comments.mode.toggle },
    { id: "sound", group: "View", label: sound ? "Hide the sound inside the scene" : "Show the sound inside the scene", can: () => path.length > 0, run: () => setSound(!sound) },
    { id: "animation", group: "View", label: animation ? "Hide animation" : "Show animation", can: () => path.length === 0 && !simpleShow, run: () => setAnimation(!animation) },
    // The camera moves Add ▾ offered, now that it is gone: frame a region or go wide at the playhead.
    { id: "camera-frame", group: "Cues", label: "Frame the camera at the playhead", can: () => !simpleShow && !!detail && !detail.source, run: () => detail && addCamera(detail, run, playhead.get(), "frame", regionsOf) },
    { id: "camera-wide", group: "Cues", label: "Go wide at the playhead", can: () => !simpleShow && !!detail && !detail.source, run: () => detail && addCamera(detail, run, playhead.get(), "wide", regionsOf) },
  ];

  // What the page shows, told to the engine once it settles, for an agent's `studio_state` (HomeStudio#107).
  const cameraKey = useMemo(() => {
    if (!detail || cameraPick === null) return null;
    const lane = placedLeaves(detail.shotsInOrder).flatMap((s) => s.camera.map((a) => s.start + a.t)).sort((p, q) => p - q);
    const key = lane[cameraPick] !== undefined ? keyframeOf(detail, Math.round(lane[cameraPick]! * 1000) / 1000) : null;
    return key ? { slot: key.slot, id: key.element.id } : null;
  }, [detail, cameraPick]);
  const pickedWords = wordEd.picked ? cutWords.slice(wordEd.picked.from, wordEd.picked.to + 1).map((w) => w.word) : [];
  // Mentions (HomeStudio#114): the chips of the message being written to Claude, what is picked and what `@` offers. The page keeps the chips so a box drawn on the monitor can add one.
  const [chips, setChips] = useState<Mention[]>([]);
  const [mentionDrawing, setMentionDrawing] = useState(false);
  /** "Ask Claude about this" on a right-click: the drawer opens with the scene or cue mentioned in the message being written. */
  const askClaude = (p: Pick) => {
    if (!detail) return;
    const made = mentionsOfPicks({ pick: p, scenePicks: new Set(), cuePicks: new Set(), camera: null, words: [], range: null }, { detail, words, comments: comments.comments });
    setChips((c) => withMentions(c, made));
    setClaude(true);
  };

  /** "Copy brief for Claude Code" on a scene's or a comment's right-click: a prompt for a session outside the studio, held to that clip (claude-brief.ts). */
  const copyBrief = (target: BriefTarget) => {
    if (!detail) return;
    const text = briefFor({ detail, target, engine: engineAddress() });
    const copied = navigator.clipboard?.writeText(text);
    if (!copied) return setSaid("No clipboard here to copy the brief to");
    void copied.then(
      () => setSaid(`Brief copied, held to ${scopeOf(name, target)}: paste it into Claude Code`),
      () => setSaid("The clipboard refused the brief"),
    );
  };

  /** "Ask Claude about this" on a line of the Script: the drawer opens with the moment mentioned. */
  const askMoment = (m: ScriptMoment) => {
    setChips((c) => withMentions(c, [momentMention(m)]));
    setClaude(true);
  };

  // The element picked on the picture (loose-ends/226): in studio_state's selection, and among what's picked to mention.
  const pickedElements = elementEditing.elementPick ? [elementEditing.elementPick] : [];
  const mentionable = (() => {
    if (!claude || !detail) return { picked: [] as Mention[], candidates: [] as Mention[] };
    const source = { detail, words, comments: comments.comments };
    return { picked: mentionsOfPicks({ pick, scenePicks, cuePicks, soundPicks, camera: cameraKey, words: pickedWords, range, elements: pickedElements }, source), candidates: candidates(source) };
  })();
  // The range marked is a chip of the message being written while the drawer is open, following it as it's marked, moved, let go or cut.
  const rangeKey = range ? `${range.start}-${range.end}` : "";
  useEffect(() => {
    if (claude) setChips((c) => withRangeChip(c, range));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claude, rangeKey]);
  const published: Omit<StudioPublish, "time"> | null =
    detail && format ? { composition: outer?.name ?? name, ...(outer ? { target: name, path: outer.path } : {}), format: format.id, selection: selectionOf({ pick, scenePicks, cuePicks, soundPicks, camera: cameraKey, words: pickedWords, range, elements: pickedElements }) } : null;

  // A read that failed (an engine restarting as the page opened) says so with Try again; one already read stays.

  // What the panels and lanes read (useStudio), kept as it is while only the playhead moves: none of them is drawn again for it.
  const busy = drawn.slow;
  const studio = useMemo<Studio | null>(() => (detail ? { name, detail, edit, run, busy, fps: FPS, playhead, seek, say: setSaid, refuse, locked, simpleShow, putIn } : null), [name, detail, edit, run, busy, playhead, seek, setSaid, refuse, locked, simpleShow, putIn]);

  // What the side panels read beyond the studio (panels/state.tsx): they render themselves, the page passes no panel content.
  const panelState: PanelState = {
    moments,
    scriptFailed: script.isError,
    comments: comments.mode.on,
    scriptScope,
    pick,
    setMarked,
    cutSpan,
    reorder,
    askAbout: askMoment,
    pickComment: (id) => setPick({ kind: "comment", id }),
    addNative,
    copyCue: (slot, e, start) => copyCue(slot, e, start),
    frameCamera: simpleShow || !detail || detail.source ? undefined : () => addCamera(detail, run, playhead.get(), "frame", regionsOf),
    fromSource: !!detail?.source,
    language: language ?? "",
    setLanguage: setLanguageId,
    reload,
    refilm: () => void refilm(),
    picked: picked ? { slot: picked.slot, authored: !!picked.authored } : null,
    simpleShow,
    translated: (detail?.languages?.length ?? 0) > 1,
  };

  if (query.isError && !query.data) return <TryAgainNotice error={query.error} onRetry={() => void query.refetch()} />;
  if (!detail || !format || !own) return <p className="p-8 text-sm text-muted-foreground">Opening the composition…</p>;
  const regionsOf = (slot: string) => [...new Set((framing.data ?? []).filter((sc) => sc.slot === slot).flatMap((sc) => sc.elements.flatMap((el) => el.regions)))];
  const missingInfo = missingFootage(detail.footage, placedLeaves(everyClip(detail)).length);
  const allMissingFilming =
    missingInfo !== null &&
    detail.footage
      .filter((f) => !f.present)
      .every((f) => {
        const job = jobOf(f.shot);
        return !!job && !["done", "failed", "cancelled"].includes(job.state);
      });
  const showMissingCard = !outer && detail.shotsInOrder.length > 0 && missingInfo !== null && !allMissingFilming;
  const lastFrame = Math.max(0, Math.round(detail.seconds * FPS) - 1);
  const playRow = (
    <PlayRow
      playhead={playhead}
      fps={FPS}
      from={crop?.from ?? 0}
      frames={crop ? crop.to - crop.from : Math.max(1, Math.round(detail.seconds * FPS))}
      range={range}
      playing={playing}
      onPlay={togglePlay}
      onStart={() => seek(clips[0]?.from ?? 0)}
      onEnd={() => seek(clips.at(-1)?.to ?? lastFrame)}
      muted={muted}
      onMuted={(off) => {
        setMuted(off);
        if (player) player.muted = off;
      }}
      onPace={setPace}
      onFullScreen={toggleFullScreen}
    />
  );
  const openFootageList = () => setProject((p) => ({ n: p.n + 1, at: "footage" }));

  return (
    <StudioProvider value={studio!}>
    <PanelStateProvider value={panelState}>
    <WordEditorProvider value={wordEd}>
    <MakeCutProvider value={detail.source ? undefined : cutsLane.addSpan}>
    <ElementPicksProvider value={elementEditing.picks}>
    <ItemMenuHost>
      <PublishStudio state={published} />
      <StudioShell
        top={
          <>
          <StudioTopBar
            producer={producer}
            crumbs={outer?.crumbs ?? []}
            heldCut={heldCut && crop ? { id: heldCut.id, name: heldCut.name } : null}
            path={path}
            levels={levels}
            goOut={goOut}
            format={format}
            own={own}
            setFormatId={setFormatId}
            languages={detail.languages ?? []}
            language={language ?? detail.languages?.[0] ?? ""}
            setLanguage={(tag) => setLanguageId(tag === detail.languages?.[0] ? null : tag)}
            said={said}
            undoNext={undoNext}
            undo={undo}
            redoNext={redoNext}
            redo={redo}
            claude={claude}
            claudeWorking={!!conversation.data?.running}
            onClaude={() => setClaude((c) => !c)}
            onExport={exportNow}
            onSettings={(at) => setProject((p) => ({ n: p.n + 1, at: at ?? null }))}
          />
          <WaitingBar composition={name} />
          </>
        }
        drawer={
          claude ? (
            <ClaudeDrawer
              name={detail.name}
              view={{ get: () => ({ time: playhead.get(), picked: pick?.kind === "cue" ? pick : pick?.kind === "scene" ? { kind: "shot", slot: pick.slot } : null }), subscribe: playhead.subscribe }}
              onClose={() => setClaude(false)}
              mention={{ chips, setChips, ...mentionable, drawing: mentionDrawing, setDrawing: setMentionDrawing }}
              onShowChange={(change) => {
                // A change chip: the playhead to it, its scene or cue picked, its block flashed on the timeline (T4.2).
                const at = changeTarget(change, detail, FPS);
                if (at.frame !== null) seek(at.frame);
                if (at.pick) setPick(at.pick);
                flashOnTimeline(at.block);
              }}
            />
          ) : undefined
        }
        library={
          <Library
            key={layout.id}
            initialTab={layout.tab ?? undefined}
            producer={producer}
            open={{ composition: name }}
            onAddComposition={detail.source ? undefined : (inner) => void run(() => api.addComposition(name, inner, level?.holder?.slot))}
            onAddTake={detail.source ? undefined : (shot: ShotSummary) => void run(() => api.addShots(name, [{ producer: shot.producer, shot: shot.id }], undefined, level?.holder?.slot))}
            onAddRecipe={
              detail.source
                ? undefined
                : (recipe, from) =>
                    void run(async () => {
                      const made = await api.addScene(name, { producer: from, recipe: recipe.name });
                      setWaiting((w) => ({ ...w, [made.slot]: made.job.id }));
                      setPick({ kind: "scene", slot: made.slot });
                      return made.composition;
                    })
            }
          />
        }
        monitor={
          <Fitted aspect={outer ? outer.width / outer.height : format.width / format.height} controls={playRow}>
            {(size) => (
              <div className="relative">
                {showMissingCard ? (
                  <div style={{ width: size.w, height: size.h }} className="rounded-lg bg-zinc-950" />
                ) : (
                  <HfPlayer
                    bare
                    src={src!}
                    width={outer?.width ?? format.width}
                    height={outer?.height ?? format.height}
                    size={size}
                    onTime={playerTime.onTime}
                    startAt={playerTime.startAt}
                    safe={safe}
                    onPlayer={(el) => {
                      showing.current = el.getAttribute("src");
                      el.muted = muted;
                      playerTime.onPlayer(el);
                      setPlayer(el);
                    }}
                  />
                )}
                {elementEditing.overlay}
                <RecordingPreview composition={name} fps={FPS} putIn={putIn} keys={lookedKeys} />
                {showMissingCard && (
                  <MissingFootageCard
                    detail={detail}
                    onRefilm={refilm}
                    onShowFootage={openFootageList}
                    style={{ height: size.h }}
                  />
                )}
                {/* An empty cut: what to do, over the picture, not a black frame. */}
                {!outer && detail.shotsInOrder.length === 0 && (
                  <div className="absolute inset-x-0 top-0 z-10 grid place-items-center rounded-lg bg-black/70 text-center" style={{ height: size.h }}>
                    <div className="space-y-2 px-6">
                      <Film className="mx-auto size-6 text-muted-foreground" />
                      <p className="text-sm text-foreground">Nothing in the video yet</p>
                      <Button size="sm" variant="outline" onClick={() => openLibrary("media")}>
                        Add footage
                      </Button>
                    </div>
                  </div>
                )}
                {comments.overlay(size, {
                  drawing: mentionDrawing,
                  setDrawing: setMentionDrawing,
                  onDrawn: (box) => {
                    const time = playhead.get();
                    setChips((c) => withMentions(c, [{ kind: "box", ...box, time: r3(time), label: `@box at ${Math.round(time * 10) / 10} s` }]));
                  },
                })}
              </div>
            )}
          </Fitted>
        }
        transport={playRow}
        inspector={
          <StudioInspector
            elementPanel={elementEditing.panel}
            laneInspector={cutsLane.inspector}
            commentInspector={comments.inspector}
            pickedAudio={pickedAudio}
            pickedTrack={pickedTrack}
            cameraPick={cameraPick}
            pickedCue={pickedCue}
            picked={picked}
            setPick={setPick}
            words={words}
            moments={moments ?? []}
            regionsOf={regionsOf}
            format={format}
            own={own}
            other={other}
            setFormatId={setFormatId}
            jobOf={jobOf}
            refilm={refilm}
            player={player}
            onFramingChanged={reload}
            language={language ?? ""}
            safe={safe}
            onSafe={() => setSafe(!safe)}
            exportAsked={exportAsked}
            projectAsked={projectAsked}
            renderSpans={exportSpans}
          />
        }
        timeline={
          <>
          {showMissingCard && (
            <MissingFootageStrip detail={detail} onRefilm={refilm} onShowFootage={openFootageList} />
          )}
          <StudioTimeline
            layout={layout}
            setLayout={setLayout}
            clips={clips}
            upper={upper}
            cues={cues}
            focus={focus}
            crop={crop}
            range={range}
            setMarked={setMarked}
            zoom={zoom$}
            setZoom={setZoom}
            playing={playing}
            pick={pick}
            setPick={setPick}
            scenePicks={scenePicks}
            cuePicks={cuePicks}
            soundPicks={soundPicks}
            pickMore={pickMore}
            path={path}
            setPath={setPath}
            goOut={goOut}
            levels={levels}
            enterScene={enterScene}
            level={level!}
            groupActs={groupActs}
            regroup={regroup}
            sound={sound}
            setSound={setSound}
            picked={picked}
            player={player}
            shift={outer?.offset ?? 0}
            peek={peek}
            words={words}
            commentTool={simpleShow && comments.comments.length === 0 && !comments.mode.on ? null : comments.tool}
            safe={safe}
            onSafe={() => setSafe(!safe)}
            commentLane={comments.lane}
            cutsLane={cutsLane}
            split={split}
            splitAt={(at, slot) => splitAt(at, "Split a clip a frame or more from its ends", slot)}
            toDelete={toDelete}
            remove={remove}
            clipActions={clipActions}
            pickAll={pickAll}
            askClaude={askClaude}
            copyBrief={(slot) => detail && copyBrief(sceneTarget(detail, slot, comments.comments))}
            cutRange={cutRange}
            rangeIsComment={comments.holdsRange}
            copyCue={copyCue}
            regionsOf={regionsOf}
            moveEdit={moveEdit}
            headTrim={headTrim}
            trimHere={trimHere}
            animation={animation}
            setAnimation={setAnimation}
          />
          {refusal && <RefusedLine why={refusal.why} way={imported && !refusal.stays ? { label: "Make it editable", go: adopt } : undefined} onDismiss={() => setRefusal(null)} />}
          </>
        }
      />
      <CommandPalette open={palette} onOpenChange={setPalette} entries={entries} />
      <ShortcutsSheet open={tips} onOpenChange={setTips} />
    </ItemMenuHost>
    </ElementPicksProvider>
    </MakeCutProvider>
    </WordEditorProvider>
    </PanelStateProvider>
    </StudioProvider>
  );
}

const NO_GROUP_ACTIONS: GroupAction[] = [];
/** What an imported finished video says when someone tries to edit its clips. */
const IMPORTED = "This video was imported finished, so its clips stay as they are.";

/** What the page shows, told to the engine once it settles (usePublishStudio), with the playhead where it came to rest: a playing one draws it never. */
function PublishStudio({ state }: { state: Omit<StudioPublish, "time"> | null }) {
  const time = useLiveAtRest(useStudio().playhead);
  usePublishStudio(state ? { ...state, time: r3(time) } : null);
  return null;
}

/** The whole stage, not the player: the player an edit loads takes the old one's place inside it. */
const toggleFullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.querySelector("[data-monitor]")?.requestFullscreen());

/** The monitor's picture, as big as the stage allows in the format's shape. On a full screen `controls` go under it, as nothing else of the page is there. */
function Fitted({ aspect, controls, children }: { aspect: number; controls: React.ReactNode; children: (size: { w: number; h: number }) => React.ReactNode }) {
  const [full, setFull] = useState(false);
  useEffect(() => {
    const told = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", told);
    return () => document.removeEventListener("fullscreenchange", told);
  }, []);
  const { ref, size } = useFit(aspect, full ? 88 : 0, full ? 0 : 14);
  return (
    <div ref={ref} data-monitor className="absolute inset-0 grid place-items-center">
      {size && <div className="overflow-hidden rounded-lg">{children(size)}</div>}
      {full && <div className="absolute inset-x-0 bottom-0 bg-background">{controls}</div>}
    </div>
  );
}
