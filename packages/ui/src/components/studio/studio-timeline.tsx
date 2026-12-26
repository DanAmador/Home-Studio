import { memo, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Activity, ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, AudioLines, BookmarkPlus, Captions, Check, ClipboardCopy, ClipboardPaste, Copy, CopyPlus, CornerDownRight, Diamond, Frame, Gauge, Group, Headphones, Link2, Link2Off, MessageSquareText, PenLine, Scissors, ScissorsLineDashed, Trash2, Ungroup, Unlink, Volume2 } from "lucide-react";
import { orderAfterMove } from "@homestudio/contract/hand-edits";
import { findScene, placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import type { AnchorState, AudioClip, CompositionShot, CueElement, SetAnchor, TimeRange } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { cueNoun } from "./kinds";
import { LAYOUTS, type LayoutDef, type LayoutId, lanesFor } from "./layouts";
import { api } from "@/lib/api";
import { type LiveValue, useLiveSelect } from "@/lib/live-value";
import { footageOf, r3 } from "./composition-helpers";
import type { Level } from "./inside";
import { useElementPicks } from "./element-editing";
import { inFocus, type LaneContext, hasRecordings, LaneStack, levelBlocks, type OverlayBlock, type OverlaysSummary, overlayBlocks, registeredLanes, useFilesOver, useStoredFlag } from "./lanes";
import "./lanes/index";
import { LaneHostProvider, type LaneHost } from "./lanes/host";
import { useIncoming } from "./lanes/incoming";
import { lineFrames } from "./lanes/lines";
import { usePlacedLines } from "./lanes/lines-lane";
import type { PlayerElement } from "./project-panels";
import { rangeFrames, rangeWords, snapRange, moveEdge } from "./range";
import { allPicks, cueKey, itemOf, type Pick, splitCueKey, writePick } from "./selection";
import { StudioProvider, useStudio } from "./studio-context";
import { useHeldNode, useSameNode } from "./held-nodes";
import { type MenuItem, StudioToolbar, type Tool } from "./studio-toolbar";
import { useDraggingType, useSnapPoints } from "./timeline-dnd";
import { TimelinePanel } from "./timeline-panel";
import type { CutsLane } from "./cuts-lane";
import type { ClipActions } from "./use-clipboard";
import { Tip } from "./tip";
import { type DeleteTarget, deleteTarget, type GroupAction, clipMenu } from "./toolbar";
import { keysOf } from "./keys";
import { everyClip, type SceneLevel } from "./scene-level";
import { useTrial } from "./use-trial";
import { type TrackClip, type TrackCue, useStable } from "./tracks";
import { inSoundRow } from "./use-put-in";
import { anchorWords, type VoiceWord, wordNear } from "./words";

/**
 * The studio's timeline, its lanes placed by `LaneStack` (lanes.tsx). Over the rows: what can be done to what's picked,
 * each in its place and dim when it can't be, then the comments and what is shown (studio-toolbar.tsx). Under the ruler:
 * the text, then the clips (footage, sound or a composition dropped there comes in as one), the picked scene's own rows
 * and those of the scene gone into, the voice and the music. The rows share all its height (row-height.tsx). The captions,
 * the words under the voice and what HomeStudio found show when View asks for them.
 */
export function StudioTimeline({
  layout,
  setLayout,
  clips: realClips,
  upper: realUpper,
  cues: realCues,
  focus,
  crop,
  range,
  setMarked,
  zoom: zoom$,
  playing,
  setZoom,
  pick,
  setPick,
  scenePicks,
  cuePicks,
  soundPicks,
  pickMore,
  path,
  setPath,
  goOut,
  levels,
  enterScene,
  level,
  groupActs,
  regroup,
  sound,
  setSound,
  picked,
  player,
  shift,
  peek,
  words,
  commentTool,
  safe,
  onSafe,
  commentLane,
  cutsLane,
  split,
  splitAt,
  toDelete,
  remove,
  clipActions,
  pickAll,
  askClaude,
  copyBrief,
  cutRange,
  rangeIsComment,
  copyCue,
  regionsOf,
  moveEdit,
  headTrim,
  trimHere,
  animation,
  setAnimation,
}: {
  layout: LayoutDef;
  setLayout: (id: LayoutId) => void;
  clips: TrackClip[];
  /** The clips of the rows above the main one. */
  upper: TrackClip[];
  cues: TrackCue[];
  /** The frames of the scene gone into, which the timeline zooms to. */
  focus: { from: number; to: number } | null;
  /** A cut opened on its own: the axis, ruler and rows hold only its frames. */
  crop: { from: number; to: number } | null;
  range: TimeRange | null;
  setMarked: Dispatch<SetStateAction<TimeRange | null>>;
  /** The axis's zoom, kept outside the page: a change draws the timeline, not the page. */
  zoom: LiveValue<number>;
  setZoom: (zoom: number) => void;
  /** Whether the picture plays: the timeline follows it then. */
  playing: LiveValue<boolean>;
  pick: Pick;
  setPick: (p: Pick) => void;
  scenePicks: ReadonlySet<string>;
  cuePicks: ReadonlySet<string>;
  soundPicks: ReadonlySet<string>;
  /** A ⇧ or ⌘ click: it joins what's picked, whatever its kind, or leaves it. */
  pickMore: (p: Pick) => void;
  path: string[];
  setPath: (path: string[]) => void;
  /** Back out to `depth` levels in (0: the whole composition), as Esc does. */
  goOut: (depth: number) => void;
  /** The levels gone into, outermost first. */
  levels: Level[];
  /** Into a scene, as a double-click on its clip does. */
  enterScene: (slot: string) => void;
  /** The level of scenes the studio is at: the Scenes row's blocks are its scenes, edited there. */
  level: SceneLevel;
  /** Group or Ungroup as what's picked allows (toolbar.ts `groupActions`), and doing one. */
  groupActs: GroupAction[];
  regroup: (action: GroupAction) => void;
  /** "Show sound" inside a scene. */
  sound: boolean;
  setSound: (on: boolean) => void;
  picked: CompositionShot | undefined;
  player: PlayerElement | null;
  /** The open composition's start in the one the player plays. */
  shift: number;
  /** Shows another frame with the playhead left where it is; null goes back to it. */
  peek: (frame: number | null) => void;
  words: VoiceWord[];
  commentTool: ReactNode;
  /** Whether the picture shows its safe edges, and the switch for it. */
  safe: boolean;
  onSafe: () => void;
  commentLane: ReactNode;
  /** The source's Cuts lane (348), its count and its "+ Add". */
  cutsLane: CutsLane;
  split: () => void;
  /** The scene at `at` (seconds) split there: a right-click's "Split here". */
  /** `slot`: the clip it is asked of. */
  splitAt: (at: number, slot?: string) => void;
  /** What Delete would delete, given what's picked. */
  toDelete: DeleteTarget | null;
  remove: (t: DeleteTarget) => void;
  /** Copy, cut, paste and duplicate. */
  clipActions: ClipActions;
  /** All of these picked, and nothing else. */
  pickAll: (picks: Pick[]) => void;
  /** Opens Claude's drawer with this scene or cue mentioned. */
  askClaude: (p: Pick) => void;
  /** Copies a prompt for a Claude Code session outside the studio that works this scene's open comments, held to it (claude-brief.ts). */
  copyBrief: (slot: string) => void;
  cutRange: () => void;
  /** The range marked is a comment's span (written or picked): it isn't cut. */
  rangeIsComment?: boolean;
  copyCue: (slot: string, e: CueElement, start: number) => void;
  regionsOf: (slot: string) => string[];
  moveEdit: LaneHost["moveEdit"];
  headTrim: NonNullable<LaneHost["headTrim"]>;
  /** The clip under the playhead starts or ends there (Q, W). */
  trimHere: (edge: "start" | "end", slot?: string) => void;
  /** "Show animation": the motion rows outside a scene. The page keeps it, so the ⌘K palette can set it too. */
  animation: boolean;
  setAnimation: (on: boolean) => void;
}) {
  const studio = useStudio();
  const { name, detail, edit, run, busy, fps, playhead, seek, say: setSaid, refuse, locked, simpleShow } = studio;
  // An edge being dragged: the rows below are drawn from `trial`, the timeline as it would be let go there.
  const { trial, clips, upper, cues, tryTrim, drawEdit, showTrial, peek: peekAt } = useTrial({ detail, level, clips: realClips, upper: realUpper, cues: realCues, fps, locked: !!locked, player, playhead, shift, peek });
  const drawn = useMemo(() => (trial ? { ...studio, detail: trial.detail } : studio), [studio, trial]);
  const zoom = useLiveSelect(zoom$, (z) => z);
  // What the stable range handlers below read: the range and the composition as they are now.
  const latest = useRef({ range, detail });
  latest.current = { range, detail };
  // The playhead in frames, for the axis: moved without rendering the timeline, read where it's shown.
  const playheadFrame = useMemo(() => ({ get: () => Math.round(playhead.get() * fps), subscribe: playhead.subscribe }), [playhead, fps]);
  const frames = Math.max(1, Math.round(detail.seconds * fps));
  // A sound dragged from the library's Audio tab, or a file from outside the page: the Audio lane is drawn to take it, tracks or none.
  // Told as a drag begins and ends, not as it moves.
  const draggingSound = useDraggingType("audio");
  const elementPicks = useElementPicks();
  const noTracks = detail.audio.tracks.length === 0;
  const filesOver = useFilesOver(noTracks);
  const draggingRecording = useDraggingType("recording");
  const soundComing = useIncoming(studio.putIn, inSoundRow).some(Boolean);
  const soundOffered = draggingSound || draggingRecording || filesOver || soundComing;
  // The scene gone into, by its ends: the same span is the same, whichever object says it.
  const focusFrom = focus?.from;
  const focusTo = focus?.to;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const span = useMemo(() => (focusFrom === undefined || focusTo === undefined ? null : { from: focusFrom, to: focusTo }), [focusFrom, focusTo]);
  // Inside a scene, only its own cues and camera keys: its neighbours' are about other scenes.
  const shownCues = useMemo(() => inFocus(cues, span), [cues, span]);
  // Every scene's moments at once: off by default, remembered, because each row reads its scene's case.
  const [moments, setMoments] = useStoredFlag("homestudio.studio.moments", false);
  const [showCaptions, setShowCaptions] = useStoredFlag("homestudio.studio.captions-shown", false);
  const [found, setFound] = useStoredFlag("homestudio.studio.found-shown", false);
  const placedLines = usePlacedLines(name, detail);
  const lineKinds = useMemo(() => new Set<string>((placedLines.data ?? []).map((l) => l.kind)), [placedLines.data]);
  const placedLineFrames = useMemo(() => lineFrames(placedLines.data ?? [], fps), [placedLines.data, fps]);
  useSnapPoints("lines:placed", placedLineFrames);

  // A camera key is an item pick (`item:camera:<n>`) like any lane's: a pick elsewhere, Esc or an empty press lets it go.
  const cameraPicked = itemOf(pick, "camera") === null ? null : Number(itemOf(pick, "camera"));

  const pickCue = useStable((key: string, from: number, more: boolean) => {
    if (more) return pickMore({ kind: "cue", ...splitCueKey(key) });
    setPick({ kind: "cue", ...splitCueKey(key) });
    seek(from);
  });
  const isCuePicked = (key: string) => (pick?.kind === "cue" && cueKey(pick.slot, pick.id) === key) || cuePicks.has(key);
  // The cues and camera keys of the level gone into, and only the scene's inside one; a brought-in composition has no Camera lane.
  const blocks = useMemo(() => inFocus(detail.source ? overlayBlocks(cues, NO_SHOTS, fps) : levelBlocks(drawn.detail, trial?.level ?? level, cues, fps), span), [cues, detail.source, drawn, trial, level, fps, span]);
  const pickBlock = useStable((b: OverlayBlock, more: boolean) => {
    if (b.camera === undefined) return pickCue(b.key, b.from, more);
    setPick({ kind: "item", lane: "camera", id: String(b.camera) });
    seek(b.from);
  });

  // ---- the tool row: what can be done to what's picked (studio-toolbar.tsx)
  // Each tool's `run` is one function for good, so a pick changes the tools whose words changed and no others.
  const runSplit = useStable(() => split());
  const runRemoveElement = useStable(() => elementPicks?.remove?.());
  const runDelete = useStable(() => toDelete && remove(toDelete));
  const shownRange = useMemo(() => (range ? { ...rangeFrames(range, fps), words: `${(range.end - range.start).toFixed(2)} s` } : null), [range, fps]);
  const onRange = useMemo(
    () => ({
      // As a range is drawn or an edge dragged, the monitor shows the frame the moving edge is on, so where it will cut is seen before letting go; the playhead stays there.
      mark: (a: number, b: number) => {
        const r = snapRange(a / fps, b / fps, latest.current.detail.seconds, fps);
        setMarked(r);
        if (r) seek(Math.round((b < a ? r.start : r.end) * fps));
      },
      edge: (edge: "start" | "end", f: number) => {
        const { range: now, detail: d } = latest.current;
        if (!now) return;
        const r = moveEdge(now, edge, f / fps, d.seconds, fps);
        setMarked(r);
        if (r) seek(Math.round((edge === "start" ? r.start : r.end) * fps));
      },
    }),
    [fps, seek, setMarked],
  );
  // ---- right-click menus: the same actions, on what was right-clicked
  const ask = (p: Pick): MenuItem => ({ id: "ask", label: "Ask Claude about this", icon: MessageSquareText, apart: true, run: () => askClaude(p) });
  /** Holding an edge to the word nearest it, or letting go of the one it is held to: dragging it there only puts it there. */
  const holdItems = (edges: { what: string; state?: AnchorState; at: number; held: Omit<SetAnchor, "word" | "edge">; offer?: boolean }[]): MenuItem[] =>
    detail.source
      ? []
      : edges.flatMap(({ what, state, at, held, offer = true }): MenuItem[] => {
          const id = held.end ? "hold-end" : "hold";
          const set = (to: { word: string | null; edge?: "start" | "end" }) => void run(() => api.setAnchor(name, { ...held, ...to }));
          if (state) return [{ id, label: `Let ${what || "it "}go of ${anchorWords(state)}`, icon: Link2Off, run: () => set({ word: null }) }];
          const near = offer ? wordNear(words, at) : null;
          return near ? [{ id, label: `Hold ${what}to this word: “${near.text}”`, icon: Link2, run: () => set({ word: near.word, edge: near.edge }) }] : [];
        });
  const picksNow = () => allPicks(pick, { scenes: scenePicks, cues: cuePicks, sounds: soundPicks });
  /** What a right-click acts on: all that's picked when it's on one of them (`among`), else the one clicked. */
  const targetOf = (clicked: NonNullable<Pick>) => {
    const all = picksNow();
    const among = all.length > 1 && all.some((p) => writePick(p) === writePick(clicked));
    return { among, target: among ? toDelete : deleteTarget([clicked], detail) };
  };
  /** Delete on a right-click; `one` is what the one clicked is called. */
  const deleteItems = (clicked: NonNullable<Pick>, one: string): MenuItem[] => {
    const { among, target } = targetOf(clicked);
    return target ? [{ id: "delete", label: among ? target.words : one, icon: Trash2, keys: keysOf("delete"), danger: true, apart: true, run: () => remove(target) }] : [];
  };
  /** Copy, cut, paste and duplicate on a right-click. */
  const copyItems = (clicked: NonNullable<Pick>): MenuItem[] => {
    const { target } = targetOf(clicked);
    return [
      ...(target
        ? [
            { id: "copy", label: "Copy", icon: Copy, keys: keysOf("copy"), apart: true, run: () => clipActions.copy(target) },
            { id: "cut", label: "Cut", icon: Scissors, keys: keysOf("cut"), run: () => clipActions.cut(target) },
          ]
        : []),
      { id: "paste", label: "Paste at the playhead", icon: ClipboardPaste, keys: keysOf("paste"), apart: !target, disabled: !clipActions.canPaste, run: clipActions.paste },
      ...(target ? [{ id: "duplicate", label: "Duplicate at the playhead", icon: CopyPlus, keys: keysOf("duplicate"), run: () => clipActions.duplicate(target) }] : []),
    ];
  };
  /** Each sound held to this clip let go of it, staying where it is. */
  const unlinkItems = (sounds: AudioClip[]): MenuItem[] =>
    sounds.length === 0 ? [] : [{ id: "unlink", label: "Unlink sound", icon: Unlink, run: () => void sounds.forEach((s) => void edit({ do: "unlink", id: s.id })) }];
  const sceneActions = useStable((c: TrackClip, frame: number): MenuItem[] => {
    const at = playheadFrame.get();
    const off = at <= c.from || at >= c.to;
    const above = !!detail.above?.some((s) => s.slot === c.key);
    return [
      ...(detail.source
        ? []
        : [
            { id: "split-at", label: "Split here", icon: Scissors, run: () => splitAt(frame / fps, c.key) },
            { id: "split", label: "Split at the playhead", icon: Scissors, keys: keysOf("split"), disabled: off, run: () => splitAt(at / fps, c.key) },
            { id: "trim-start", label: "Trim start to the playhead", icon: ArrowLeftToLine, keys: keysOf("trim-start"), disabled: off, run: () => trimHere("start", c.key) },
            { id: "trim-end", label: "Trim end to the playhead", icon: ArrowRightToLine, keys: keysOf("trim-end"), disabled: off, run: () => trimHere("end", c.key) },
          ]),
      ...unlinkItems(detail.audio.clips.filter((s) => s.clip === c.key)),
      ...copyItems({ kind: "scene", slot: c.key }),
      // A clip above is a recording's: nothing is inside it, and it lies where it was put, not on a word.
      ...(above ? [] : [{ id: "in", label: "Open", icon: CornerDownRight, keys: keysOf("enter-scene"), apart: true, run: () => enterScene(c.key) }]),
      // Group the picked ones this is among, or Ungroup this one.
      ...groupActs.flatMap((a): MenuItem[] =>
        (a.kind === "group" && a.slots.includes(c.key)) || (a.kind === "ungroup" && a.slot === c.key) ? [{ id: a.kind, label: a.label, icon: a.kind === "group" ? Group : Ungroup, keys: keysOf(a.kind), run: () => regroup(a) }] : [],
      ),
      // An authored scene to use again: written as a scene recipe, filmed, and played by reference (CONTEXT.md, "Authored scene").
      ...(!simpleShow && sceneOf(everyClip(detail), c.key)?.authored
        ? [{ id: "recipe", label: "Make it a recipe", icon: BookmarkPlus, run: () => void run(async () => (await api.makeSceneRecipe(name, c.key, c.key)).composition) }]
        : []),
      ...(above ? [] : holdItems([{ what: "", state: level.scenes.find((x) => x.slot === c.key)?.anchor, at: c.from / fps, held: { slot: c.key }, offer: c.key !== level.scenes[0]?.slot }])),
      ask({ kind: "scene", slot: c.key }),
      ...(simpleShow ? [] : [{ id: "brief", label: "Copy brief for Claude Code", icon: ClipboardCopy, run: () => copyBrief(c.key) }]),
      ...deleteItems({ kind: "scene", slot: c.key }, above ? "Delete the clip" : "Delete the scene"),
    ];
  });
  const sceneMenu = useStable((c: TrackClip, frame: number): MenuItem[] => {
    const at = playheadFrame.get();
    return clipMenu(sceneActions(c, frame), at > c.from && at < c.to);
  });
  const soundMenu = useStable((s: AudioClip): MenuItem[] => {
    const at = playhead.get();
    return [
      { id: "split", label: "Split at the playhead", icon: Scissors, keys: keysOf("split"), disabled: at <= s.start || at >= s.start + s.duration, run: () => void edit({ do: "splitSound", id: s.id, at: r3(at) }) },
      ...(s.clip ? unlinkItems([s]) : []),
      ...copyItems({ kind: "audio", id: s.id }),
      ...deleteItems({ kind: "audio", id: s.id }, "Delete the audio clip"),
    ];
  });
  const pickCueBlock = useStable((c: TrackCue, more?: boolean) => pickCue(c.key, c.from, !!more));
  const cueMenu = useStable((key: string): MenuItem[] | null => {
    const { slot, id } = splitCueKey(key);
    const s = sceneOf(everyClip(detail), slot);
    const e = s?.elements.find((x) => x.id === id);
    if (!s || !e) return null;
    return [
      ...copyItems({ kind: "cue", slot, id }),
      ...holdItems([
        { what: "its start ", state: e.anchor, at: s.start + e.start, held: { slot, id, end: false } },
        { what: "its end ", state: e.anchorEnd, at: s.start + e.start + e.duration, held: { slot, id, end: true } },
      ]),
      ask({ kind: "cue", slot, id }),
      ...deleteItems({ kind: "cue", slot, id }, simpleShow ? "Delete" : `Delete the ${cueNoun(e.kind)}`),
    ];
  });
  // Handed to rows that are drawn again only when what they hold changes: each is the same function every render.
  const overlayMenu = useStable((b: OverlayBlock) => (b.camera === undefined ? cueMenu(b.key) : null));
  const letGo = useStable(() => setPick(null));
  const pickBox = useStable((touched: Pick[], add: boolean) => pickAll(add ? [...picksNow().filter((p) => p?.kind === "scene" || p?.kind === "cue" || p?.kind === "audio"), ...touched] : touched));

  const host: LaneHost = useMemo(
    () => ({
      pick,
      setPick,
      scenePicks,
      cuePicks,
      soundPicks,
      pickMore,
      cutsLane,
      commentLane,
      words,
      player,
      picked,
      path,
      setPath,
      sceneMenu,
      cueMenu,
      soundMenu,
      clips,
      upper,
      level,
      levels,
      enterScene,
      moveEdit,
      copyCue,
      regionsOf,
      pickCue,
      headTrim,
      tryTrim,
      drawEdit,
      showTrial,
      peek: peekAt,
      say: setSaid,
      playhead,
      run,
    }),
    [
      pick,
      setPick,
      scenePicks,
      cuePicks,
      soundPicks,
      pickMore,
      cutsLane,
      commentLane,
      words,
      player,
      picked,
      path,
      setPath,
      sceneMenu,
      cueMenu,
      soundMenu,
      clips,
      upper,
      level,
      levels,
      enterScene,
      moveEdit,
      copyCue,
      regionsOf,
      pickCue,
      headTrim,
      tryTrim,
      drawEdit,
      showTrial,
      peekAt,
      setSaid,
      playhead,
      run,
    ],
  );

  const ctx: LaneContext = {
    detail: drawn.detail,
    cues: shownCues,
    focus: path.length > 0,
    animation: animation && !simpleShow,
    moments: moments && !simpleShow,
    soundOffered,
    sound,
    cuts: cutsLane.count,
    lineKinds,
    captions: showCaptions,
    found: found && !simpleShow,
    host,
  };

  const overlays = useMemo<OverlaysSummary>(
    () => ({ blocks, isPicked: (b) => (b.camera === undefined ? isCuePicked(b.key) : cameraPicked === b.camera), onPick: pickBlock, menu: overlayMenu }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blocks, pick, cuePicks, cameraPicked, pickBlock, overlayMenu],
  );

  const lanes = lanesFor(registeredLanes(), layout, path.length > 0);

  const splitTool: Tool = { id: "split", label: "Split", icon: Scissors, tip: "Split the scene under the playhead there, into two playing the same shot", keys: keysOf("split"), run: runSplit };
  // An element picked on the picture or a motion row goes before whatever else is picked.
  const deleteTool: Tool = elementPicks?.remove
    ? { id: "delete", label: "Delete", icon: Trash2, tip: `Delete ${elementPicks.pickedLabel} and what animates it`, keys: keysOf("element-remove"), disabled: busy, danger: true, run: runRemoveElement }
    : { id: "delete", label: "Delete", icon: Trash2, tip: toDelete ? toDelete.words : "Delete what's picked", keys: keysOf("delete"), disabled: !toDelete, danger: true, run: runDelete };
  // The picked scene's place among its own level: Earlier and Later move it there, inside whatever holds it.
  const pickedAt = pick?.kind === "scene" && !detail.source ? findScene(detail.shotsInOrder, pick.slot) : null;
  const pickedAbove = pick?.kind === "scene" && !!detail.above?.some((s) => s.slot === pick.slot);
  const pickedScene = pickedAt || pickedAbove ? sceneOf(everyClip(detail), pick!.kind === "scene" ? pick!.slot : "") : undefined;
  const playingScenes = placedLeaves(detail.shotsInOrder).length;
  /** The picked scene `by` places along its level, alone. */
  const step = (by: number) => {
    if (!pickedAt || pick?.kind !== "scene") return;
    const order = orderAfterMove(pickedAt.siblings.map((s) => s.slot), pick.slot, pickedAt.index + by, new Set());
    const within = pickedAt.path.at(-1);
    if (order) void edit({ do: "move", order, ...(within !== undefined ? { within } : {}) });
  };
  // It acts on the clip picked, so the playhead must be in that one.
  const cutBefore = () => {
    const c = pick?.kind === "scene" ? [...clips, ...upper].find((x) => x.key === pick.slot) : undefined;
    const at = playheadFrame.get();
    if (!c || at <= c.from || at >= c.to) return refuse("Put the playhead inside the clip to cut away what comes before it");
    trimHere("start");
  };
  const runDuplicate = useStable(() => toDelete && clipActions.duplicate(toDelete));
  const duplicateTool: Tool = { id: "duplicate", label: "Duplicate", icon: CopyPlus, tip: "Another one like it, at the playhead", keys: keysOf("duplicate"), disabled: !toDelete, run: runDuplicate };
  // One place for what each kind of thing alone can do: a clip's speed, a text's words, a sound's hold on its clip.
  const speedItems = useStable((): MenuItem[] => {
    if (!pickedScene) return [];
    const now = pickedScene.rate ?? 1;
    return SPEEDS.map((rate) => ({ id: String(rate), label: `${rate}×`, icon: Math.abs(now - rate) < 0.001 ? Check : undefined, run: () => void edit({ do: "speed", slot: pickedScene.slot, rate }) }));
  });
  const runWords = useStable(() => {
    const words = document.querySelector<HTMLTextAreaElement>("[data-cue-words]");
    if (!words?.checkVisibility()) return setSaid("This one has no words to edit in its settings");
    words.focus();
    words.select();
  });
  const pickedSound = pick?.kind === "audio" ? detail.audio.clips.find((c) => c.id === pick.id) : undefined;
  const runUnlink = useStable(() => pickedSound && void edit({ do: "unlink", id: pickedSound.id }));
  const kindTool: Tool =
    pick?.kind === "cue"
      ? { id: "words", label: "Edit words", icon: PenLine, tip: "Type its words, in its settings on the right", run: runWords }
      : pick?.kind === "audio"
        ? { id: "unlink", label: "Unlink", icon: Unlink, tip: pickedSound?.clip ? "Let the sound go of its clip: it stays where it is when the clip moves" : "It isn't held to a clip", disabled: !pickedSound?.clip, run: runUnlink }
        : { id: "speed", label: "Speed", icon: Gauge, tip: "How fast the clip plays", disabled: !pickedScene || !!detail.source || scenePicks.size > 0, run: NOTHING, menu: speedItems };
  const tools: Tool[] = [splitTool, duplicateTool, pickedAt && playingScenes <= 1 ? { ...deleteTool, disabled: true } : deleteTool, kindTool];
  const canCutRange = !!range && !rangeIsComment;
  const pickedTrack = pick?.kind === "track" ? pick.n : pickedSound?.track;
  const onlyHear = detail.audio.tracks.find((t) => t.n === pickedTrack);
  const more = useStable((): MenuItem[] => {
    // On the row already, or first in this menu by its plain name.
    const skip = new Set(["split-at", "split", "trim-start", "group", "ungroup", "duplicate", "delete", ...(pick?.kind === "audio" ? ["unlink"] : [])]);
    const rest = (items: MenuItem[] | null) => (items ?? []).filter((m) => !skip.has(m.id));
    const c = pick?.kind === "scene" ? [...clips, ...upper].find((x) => x.key === pick.slot) : undefined;
    return [
      ...(canCutRange
        ? [
            { id: "cut-range", label: simpleShow ? "Remove this part" : `Cut the range out, ${rangeWords(range!)}`, icon: ScissorsLineDashed, keys: keysOf("cut-range"), danger: true, run: () => cutRange() },
            ...(detail.source && hasRecordings(detail) ? [{ id: "add-cut", label: "Save the range as a clip", icon: Scissors, run: () => cutsLane.add() }] : []),
          ]
        : []),
      ...(pickedAt
        ? [
            { id: "earlier", label: "Move earlier", icon: ArrowLeft, disabled: pickedAt.index <= 0, apart: true, run: () => step(-1) },
            { id: "later", label: "Move later", icon: ArrowRight, disabled: pickedAt.index >= pickedAt.siblings.length - 1, run: () => step(1) },
          ]
        : []),
      ...(pickedScene ? [{ id: "cut-before", label: "Cut away before the playhead", icon: ArrowLeftToLine, keys: keysOf("trim-start"), run: cutBefore }] : []),
      ...groupActs.map((a): MenuItem => ({ id: a.kind, label: a.label, icon: a.kind === "group" ? Group : Ungroup, keys: keysOf(a.kind), disabled: busy, run: () => regroup(a) })),
      ...(onlyHear ? [{ id: "solo", label: onlyHear.solo ? "Hear every row again" : "Only hear this row", icon: Headphones, run: () => void run(() => api.editAudioTrack(name, onlyHear.n, { solo: !onlyHear.solo })) }] : []),
      ...rest(c ? sceneActions(c, playheadFrame.get()) : pick?.kind === "cue" ? cueMenu(cueKey(pick.slot, pick.id)) : pickedSound ? soundMenu(pickedSound) : null),
    ];
  });
  const hasMore = canCutRange || !!pickedScene || pick?.kind === "cue" || !!onlyHear || groupActs.length > 0;

  // The tool row's own nodes: the same elements while what they show is, so a pick doesn't draw the row's buttons again.
  const goBack = useStable(() => goOut(path.length - 1));
  const backLabel = path.length > 1 ? (levels[path.length - 2]?.label ?? "Back") : "All scenes";
  const backNode = useSameNode(path.length > 0 ? <BackButton depth={path.length} label={backLabel} tip={path.length > 1 ? `Go back out to ${levels[path.length - 2]?.label ?? "the scene holding this one"}` : "Go back out to all the scenes"} onBack={goBack} /> : null);
  const toggleSound = useStable(() => setSound(!sound));
  const toggleAnimation = useStable(() => setAnimation(!animation));
  const toggleMoments = useStable(() => setMoments(!moments));
  const toggleCaptions = useStable(() => setShowCaptions(!showCaptions));
  const toggleFound = useStable(() => setFound(!found));
  const commentToolNode = useHeldNode(commentTool);
  const viewItems = <ViewItems simpleShow={!!simpleShow} layout={layout} setLayout={setLayout} inside={path.length > 0} sound={sound} animation={animation} moments={moments} captions={showCaptions} found={found} safe={safe} onCaptions={toggleCaptions} onFound={toggleFound} onSafe={onSafe} onSound={toggleSound} onAnimation={toggleAnimation} onMoments={toggleMoments} />;

  return (
    <LaneHostProvider value={host}>
      <StudioProvider value={drawn}>
      <TimelinePanel
        focus={focus}
        crop={crop}
        fill
        above={<LaneStack lanes={lanes} ctx={ctx} where="top" overlays={overlays} />}
        pinned={<LaneStack lanes={lanes} ctx={ctx} where="pinned" />}
        frames={frames}
        fps={fps}
        guides={NO_GUIDES}
        range={shownRange}
        onRange={onRange}
        // A press on nothing lets go of what's picked, which is how the inspector comes back to the composition.
        onBackground={letGo}
        onBox={pickBox}
        playhead={playheadFrame}
        seek={seek}
        zoom={zoom}
        setZoom={setZoom}
        follow={playing}
        tools={<StudioToolbar back={backNode} tools={tools} more={hasMore ? more : null} />}
        aside={commentToolNode}
        view={viewItems}
      >
        <LaneStack lanes={lanes} ctx={ctx} where="body" />
      </TimelinePanel>
      </StudioProvider>
    </LaneHostProvider>
  );
}

/** The speeds a clip plays at with one press; its settings take any. */
const SPEEDS = [0.5, 1, 1.5, 2];
const NOTHING = () => {};
const NO_SHOTS: CompositionShot[] = [];
const NO_GUIDES: never[] = [];

/** "All scenes" (or the scene's name), back out of the scene gone into. */
const BackButton = memo(function BackButton({ depth, label, tip, onBack }: { depth: number; label: string; tip: string; onBack: () => void }) {
  return (
    <Tip label={tip} keys={keysOf("escape")}>
      <Button size="sm" variant="secondary" className="mr-1 font-normal" onClick={onBack} aria-label={depth > 1 ? "Go back out" : "All scenes"}>
        <ArrowLeft /> {label}
      </Button>
    </Tip>
  );
});

/** The page's switches in the View menu: what the timeline and the picture show besides the video itself. */
function ViewItems({ simpleShow, layout, setLayout, inside, sound, animation, moments, captions, found, safe, onSound, onAnimation, onMoments, onCaptions, onFound, onSafe }: { simpleShow: boolean; layout: LayoutDef; setLayout: (id: LayoutId) => void; inside: boolean; sound: boolean; animation: boolean; moments: boolean; captions: boolean; found: boolean; safe: boolean; onSound: () => void; onAnimation: () => void; onMoments: () => void; onCaptions: () => void; onFound: () => void; onSafe: () => void }) {
  const soundItem = (
    <DropdownMenuCheckboxItem checked={sound} onCheckedChange={onSound} title="The sound rows and captions under this scene, to time it to the voice">
      <Volume2 className="size-4" /> Sound
    </DropdownMenuCheckboxItem>
  );
  // A comedian's show has one layout, and no scenes' moments or motion rows to show.
  const captionsItem = (
    <DropdownMenuCheckboxItem checked={captions} onCheckedChange={onCaptions} title="The captions on a row of their own, and the words under the voice, to read and cut there">
      <Captions className="size-4" /> Show captions
    </DropdownMenuCheckboxItem>
  );
  const safeItem = (
    <DropdownMenuCheckboxItem checked={safe} onCheckedChange={onSafe} title="Where a phone or a site covers the picture's edges with its own buttons">
      <Frame className="size-4" /> Show safe edges
    </DropdownMenuCheckboxItem>
  );
  if (simpleShow)
    return (
      <>
        {captionsItem}
        {safeItem}
        {inside && soundItem}
        <DropdownMenuSeparator />
      </>
    );
  return (
    <>
      {captionsItem}
      <DropdownMenuCheckboxItem checked={found} onCheckedChange={onFound} title="What HomeStudio heard and saw in the recordings, under the sound">
        <AudioLines className="size-4" /> Show what HomeStudio found
      </DropdownMenuCheckboxItem>
      {safeItem}
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Layout</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={layout.id} onValueChange={(v) => setLayout(v as LayoutId)}>
        {LAYOUTS.map((l) => (
          <DropdownMenuRadioItem key={l.id} value={l.id} title={l.hint}>
            {l.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      {!inside && (
        <DropdownMenuCheckboxItem checked={moments} onCheckedChange={onMoments} title={moments ? "Hide the highlights: each scene still has its own row when it's picked" : "Show every scene's highlights at once, one row each: what the video does end to end"}>
          <Diamond className="size-4" /> Highlights
        </DropdownMenuCheckboxItem>
      )}
      {inside ? (
        soundItem
      ) : (
        <DropdownMenuCheckboxItem checked={animation} onCheckedChange={onAnimation} title="The motion rows of the scene playing, as inside a scene">
          <Activity className="size-4" /> Animation
        </DropdownMenuCheckboxItem>
      )}
      <DropdownMenuSeparator />
    </>
  );
}
