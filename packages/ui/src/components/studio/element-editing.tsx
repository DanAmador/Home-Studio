import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Context, type ReactNode } from "react";
import { ConnectedDomEditOverlay, DomEditProvider, PreviewReadOnlyProvider, PropertyPanel, usePlayerStore, usePreviewPersistence, useProjectFileWriter, useDomEditSession } from "@hyperframes/studio";
import "virtual:hf-studio.css";
import type { CompositionDetail, CompositionShot, LinkedFootage } from "@homestudio/contract/api";
import { placedLeaves, sceneOf } from "@homestudio/contract/scenes";
import { ArrowLeft, Trash2 } from "lucide-react";
import type { Run } from "./composition-helpers";
import { useInspectorFilter } from "./inspector-filter";
import { LinkedFootageCase } from "./linked-footage";
import { SwapStrip } from "./swap-strip";
import { footageOfPick } from "./swap";
import { AtPlayhead } from "./studio-context";
import { cueAtPoint, type CueOnPicture } from "./cue-hit";
import type { PlayerElement } from "./project-panels";
import type { ElementPick } from "@homestudio/contract/api";
import { elementPickOf } from "./studio-state";
import { lineAtPoint } from "./line-hit";
import { api } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";
import type { CompositionLine } from "@homestudio/contract/api";
import { styleNote } from "./words-panel";
import { elementMention, MENTION_DRAG } from "./mentions";

/**
 * Editing a scene's elements on the picture with HyperFrames Studio's own inspector (ADR 0006): its canvas overlay over
 * HomeStudio's player, where an element is picked, moved, sized, turned and deleted, and its PropertyPanel in
 * HomeStudio's inspector for the one picked. An element is picked on the picture or from the timeline (a part's row in
 * a scene's motion, a row inside a scene). Both read and patch the composition's files through HyperFrames' studio API,
 * which the engine serves over the store; each pause in the writes is one change of the composition's, which Undo
 * takes back. Its styles hold to `.hf-studio` (`virtual:hf-studio.css`).
 */

/** What the timeline does with the element editing: pick an element of a scene by its selector, and say which is picked. */
export interface ElementPicks {
  /** Picks what `target` (`#id`, as the motion rows name a part) finds in the scene `slot` on the picture now. */
  pick: (slot: string, target: string) => void;
  /** Deletes what `target` finds in the scene `slot`, with what animates it, without picking it; null where nothing can be deleted. */
  removeAt: ((slot: string, target: string) => void) | null;
  /** The id of the element picked, or null with none picked (or one with no id). */
  pickedId: string | null;
  /** How the element picked is named (`#ko-t4`), or null with none picked. */
  pickedLabel: string | null;
  /** Deletes the element picked with what animates it, one change Undo takes back; null when none is picked or it can't be. */
  remove: (() => void) | null;
}

const ElementPicksContext = createContext<ElementPicks | null>(null);

export const ElementPicksProvider = ElementPicksContext.Provider;

/** The element editing's picks, or null outside the studio (or where elements aren't edited). */
export function useElementPicks(): ElementPicks | null {
  return useContext(ElementPicksContext);
}

type Said = (message: string) => void;

/** The iframe's map of each scene's id to its file (`data-composition-src`), which a picked element's file is read by. */
function scenesOf(iframe: HTMLIFrameElement | null): Map<string, string> {
  const map = new Map<string, string>();
  const doc = (() => {
    try {
      return iframe?.contentDocument ?? null;
    } catch {
      return null;
    }
  })();
  for (const host of Array.from(doc?.querySelectorAll<HTMLElement>("[data-composition-id][data-composition-src]") ?? [])) {
    map.set(host.dataset.compositionId!, host.dataset.compositionSrc!);
  }
  return map;
}

/**
 * The studio's own shell and playback contexts, which its panels read (a toast, the preview's iframe) and the package
 * doesn't export a provider for. It keeps its contexts on `globalThis` by name (`createStableContext`, so HMR keeps
 * them); HomeStudio provides them with what it has, and nothing for what HyperFrames Studio's own shell would.
 */
function studioContext(name: string): Context<unknown> | null {
  return (globalThis as { __hfStudioContexts?: Map<string, Context<unknown>> }).__hfStudioContexts?.get(name) ?? null;
}

function StudioShell({ value, children }: { value: { shell: unknown; playback: unknown }; children: ReactNode }) {
  const Shell = studioContext("StudioShellContext");
  const Playback = studioContext("StudioPlaybackContext");
  let out = children;
  if (Playback) out = <Playback.Provider value={value.playback}>{out}</Playback.Provider>;
  if (Shell) out = <Shell.Provider value={value.shell}>{out}</Shell.Provider>;
  return <>{out}</>;
}

const nothing = () => undefined;
const nothingAsync = async () => undefined;
/** How tall the player's own controls are, along the bottom of the picture (`.hfp-controls`). */
const PLAYER_CONTROLS = 56;
// The same values on every render: the session's callbacks are made anew whenever what they're given changes.
const NO_ELEMENTS: never[] = [];
const NO_FILES: never[] = [];
const noTimelineSelection = () => new Set<string>();
const NO_HISTORY = { recordEdit: nothingAsync };

/** The scene `slot`'s root in the player's document; null when it isn't there (or the document isn't one we may read). */
function rootOf(iframe: HTMLIFrameElement | null, slot: string): HTMLElement | null {
  try {
    const doc = iframe ? iframe.contentDocument : null;
    return doc ? doc.querySelector<HTMLElement>(`[data-composition-id="${CSS.escape(slot)}"]`) : null;
  } catch {
    return null;
  }
}

/** What `target` finds under `root`; null when nothing, or when it isn't a selector the player reads. */
function elementAt(root: HTMLElement | null, target: string): HTMLElement | null {
  if (!root) return null;
  try {
    return root.querySelector<HTMLElement>(target);
  } catch {
    return null;
  }
}

/** The session of HyperFrames' DOM editing over the composition's player; `on` false (a composition edited from inside another) leaves the player as it is. */
export function useElementEditing({
  name,
  detail,
  player,
  on: asked,
  say,
  run,
  pickCue,
  now,
  language,
  onEdited,
}: {
  name: string;
  detail: CompositionDetail | undefined;
  player: PlayerElement | null;
  on: boolean;
  say: Said;
  run: Run;
  /** A cue clicked on the picture: picked as the timeline picks it, its inspector in place of HyperFrames' panel. */
  pickCue: (cue: CueOnPicture) => void;
  /** The playhead, read when an element is picked: the time its pick names. */
  now: () => number;
  /** The language the picture plays besides the composition's own, or null for the own: the one a double-click edits. */
  language: string | null;
  /** A line's words saved: the player loads the document again. */
  onEdited: () => void;
}) {
  const on = asked && !!detail;
  const iframe = on ? (player?.iframeElement ?? null) : null;
  const previewIframeRef = useRef<HTMLIFrameElement | null>(iframe);
  const activeCompPathRef = useRef<string | null>(null);
  const projectIdRef = useRef<string | null>(name);
  // Where HyperFrames' hooks read them (from their handlers and effects), kept current as the page commits.
  useLayoutEffect(() => {
    previewIframeRef.current = iframe;
    projectIdRef.current = name;
  }, [iframe, name]);
  const importedFontAssetsRef = useRef([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [previewDocumentVersion, setPreviewDocumentVersion] = useState(0);
  const readOnly = !!detail?.source;
  const showToast = useCallback((message: string) => say(message), [say]);
  // The inspector patches the live page as it writes, and asks for a reload where it can't: the player loads the
  // document again once that change is committed (takeReloadAsk), and only then.
  const refreshPreviewDocumentVersion = useCallback(() => setPreviewDocumentVersion((v) => v + 1), []);
  const reloadAsked = useRef(false);
  const reloadPreview = useCallback(() => {
    reloadAsked.current = true;
    setPreviewDocumentVersion((v) => v + 1);
  }, []);
  /** Whether the inspector asked for a reload since this was last asked: its change to the composition, committed, loads the player again only then. */
  const takeReloadAsk = useCallback(() => {
    const asked = reloadAsked.current;
    reloadAsked.current = false;
    return asked;
  }, []);
  // The studio's overlay follows the picture only once its player store says a preview has booted: HomeStudio's has, once it shows.
  useEffect(() => {
    if (iframe) usePlayerStore.setState({ previewBooted: true, timelineProjectId: name });
  }, [iframe, name]);
  const files = useProjectFileWriter({ projectId: on ? name : null });
  const persistence = usePreviewPersistence({
    showToast,
    readOptionalProjectFile: files.readOptionalProjectFile,
    writeProjectFile: files.writeProjectFile,
    // The store's history is the history: each change is a commit Undo takes back.
    recordEdit: nothingAsync,
    previewIframeRef,
    activeCompPathRef,
    reloadPreview,
  });
  // The same map while the scenes are the same: a new one each time the document's version ticks would make the
  // session's callbacks anew, which tick the version again.
  const scenesKey = useMemo(() => JSON.stringify([...scenesOf(iframe)]), [iframe, previewDocumentVersion]);
  const compIdToSrc = useMemo(() => new Map<string, string>(JSON.parse(scenesKey) as [string, string][]), [scenesKey]);
  const session = useDomEditSession({
    projectId: on ? name : null,
    activeCompPath: null,
    compIdToSrc,
    captionEditMode: false,
    compositionLoading: false,
    previewIframeRef,
    timelineElements: NO_ELEMENTS,
    getTimelineSelectionSet: noTimelineSelection,
    setSelectedTimelineElementId: nothing,
    setTimelineSelectionSet: nothing,
    setRightCollapsed: nothing,
    setRightPanelTab: nothing,
    showToast,
    refreshPreviewDocumentVersion,
    queueDomEditSave: persistence.queueDomEditSave,
    readProjectFile: files.readProjectFile,
    writeProjectFile: files.writeProjectFile,
    updateEditingFileContent: nothing,
    editHistory: NO_HISTORY,
    fileTree: NO_FILES,
    importedFontAssetsRef,
    projectDir: detail?.folder ?? null,
    projectIdRef,
    previewIframe: iframe,
    refreshKey,
    previewDocumentVersion,
    rightPanelTab: "design",
    applyStudioManualEditsToPreviewRef: persistence.applyStudioManualEditsToPreviewRef as never,
    syncPreviewHotkeys: nothing,
    reloadPreview,
    setRefreshKey,
    handleTimelineElementsDelete: nothingAsync,
    readOnlyPreview: readOnly,
  });

  const shellValue = useMemo(
    () => ({
      shell: {
        projectId: name,
        activeCompPath: null,
        setActiveCompPath: nothing,
        showToast,
        previewIframeRef,
        editHistory: { canUndo: false, canRedo: false, undoLabel: undefined, redoLabel: undefined },
        writeBlockedReason: readOnly ? "HomeStudio doesn't edit a composition brought in from a producer." : null,
        handleUndo: nothingAsync,
        handleRedo: nothingAsync,
        renderQueue: { jobs: [], isRendering: false, loadError: null, actionError: null, dismissActionError: nothing, reloadRenders: nothing, deleteRender: nothing, cancelRender: nothing, clearCompleted: nothing, startRender: nothingAsync, ffmpeg: null, ffmpegMissing: false, ffmpegChecking: false, recheckFfmpeg: nothing },
        compositionDimensions: detail ? { width: detail.formats[0]?.width ?? 1920, height: detail.formats[0]?.height ?? 1080 } : null,
        waitForPendingDomEditSaves: persistence.waitForPendingDomEditSaves,
        handlePreviewIframeRef: nothing,
      },
      playback: { captionEditMode: false, compositionLoading: false, refreshKey, setRefreshKey, timelineElements: NO_ELEMENTS, isPlaying: false, refreshPreviewDocumentVersion },
    }),
    [name, showToast, readOnly, detail, persistence.waitForPendingDomEditSaves, refreshKey, refreshPreviewDocumentVersion],
  );

  // A press on a cue's words or box picks the cue, before HyperFrames' picking passes through it to the footage behind
  // (a cue's element lets the pointer through): its mousedown, which follows, goes no further either.
  const { clearDomSelection } = session;
  const cuePressed = useRef(false);
  // The studio's pick as it is now, read at the press: the callback below stays the same function.
  const pickCueNow = useRef(pickCue);
  pickCueNow.current = pickCue;
  const onPressCapture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      cuePressed.current = false;
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const cue = cueAtPoint(iframe, e.clientX, e.clientY);
      if (!cue) return;
      cuePressed.current = true;
      e.preventDefault();
      e.stopPropagation();
      clearDomSelection();
      pickCueNow.current(cue);
    },
    [iframe, clearDomSelection],
  );
  const onMouseDownCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!cuePressed.current) return;
    cuePressed.current = false;
    e.preventDefault();
    e.stopPropagation();
  }, []);

  // The element picked as studio_state and a mention name it (loose-ends/226): its scene, its id or path, and when it was picked.
  const pickedElement = (on ? session.domEditSelection?.element : null) ?? null;
  const nowRef = useRef(now);
  nowRef.current = now;
  const [elementPick, setElementPick] = useState<ElementPick | null>(null);
  useEffect(() => setElementPick(pickedElement ? elementPickOf(pickedElement, nowRef.current()) : null), [pickedElement]);

  // A double-click on text on the picture edits that line in place (401): its field over the words, saved by `setLine`.
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<{ line: CompositionLine; tag: string; box: { left: number; top: number; width: number; height: number } } | null>(null);
  const onDoubleClickCapture = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (readOnly || !detail) return;
      const frame = e.currentTarget.getBoundingClientRect();
      const { clientX, clientY } = e;
      void queryClient.fetchQuery({ queryKey: ["lines", name, "picture"], queryFn: () => api.lines(name), staleTime: 0 }).then((all) => {
        const tag = language && all.languages.includes(language) ? language : all.languages[0]!;
        // A voice group's own words are the voice's, changed in the captions: on the picture only its translations are.
        const hit = lineAtPoint(iframe, tag === all.languages[0] ? all.lines.filter((l) => l.kind !== "voice") : all.lines, clientX, clientY);
        if (!hit || (hit.line.kind !== "voice" && detail.rows?.locked?.includes("text"))) return;
        const b = hit.box;
        setEditing({ line: hit.line, tag, box: { left: b.left - frame.left, top: b.top - frame.top, width: b.width, height: b.height } });
      });
    },
    [readOnly, detail, queryClient, name, iframe, language],
  );
  const saveWords = (text: string | null) => {
    const e = editing;
    setEditing(null);
    // An own-language line never goes empty (it is the one every language falls back to).
    if (!e || text === null || text === (e.line.text[e.tag] ?? "") || (!text.trim() && e.tag === detail?.languages?.[0])) return;
    void run(() => api.setLine(name, { src: e.line.src, id: e.line.id, language: e.tag, text })).then((d) => {
      if (!d) return;
      void queryClient.invalidateQueries({ queryKey: ["lines", name] });
      onEdited();
    });
  };

  /** The package names its canvas on a plain box, which a screen reader can't name: it is a group. */
  const nameCanvas = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const name = () => el.querySelector('[aria-label="Composition canvas"]:not([role])')?.setAttribute("role", "group");
    name();
    const watch = new MutationObserver(name);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);

  /** The canvas over the player: hover, pick, drag, size and turn what is on the picture; a cue's words or box pick the cue. */
  const overlay: ReactNode = on ? (
    // Over the picture, but not the player's controls along its bottom, which stay the player's to press.
    <div ref={nameCanvas} className="hf-studio pointer-events-auto absolute inset-x-0 top-0 z-20" style={{ bottom: PLAYER_CONTROLS }} onPointerDownCapture={onPressCapture} onMouseDownCapture={onMouseDownCapture} onDoubleClickCapture={onDoubleClickCapture}>
      <StudioShell value={shellValue}>
        <PreviewReadOnlyProvider readOnly={readOnly}>
          <DomEditProvider value={session}>
            <ConnectedDomEditOverlay activeCompositionPath={null} showHoverSelection shouldShowSelectedDomBounds />
          </DomEditProvider>
        </PreviewReadOnlyProvider>
      </StudioShell>
      {elementPick && <ElementChip pick={elementPick} />}
      {editing && <WordsOnPicture key={`${editing.line.src}#${editing.line.id}`} line={editing.line} tag={editing.tag} own={detail?.languages?.[0] ?? detail?.language ?? ""} box={editing.box} onDone={saveWords} />}
    </div>
  ) : null;

  const picked = on ? session.domEditSelection : null;
  /** HyperFrames' PropertyPanel for the element picked on the picture, or null with none picked. */
  const panel: ReactNode = picked ? (
    <PickedElement key={`${picked.sourceFile ?? ""}#${picked.id ?? picked.selector ?? ""}`} detail={detail} element={picked.element} label={picked.id ? `#${picked.id}` : (picked.selector ?? "element")} run={run} onBack={session.clearDomSelection} onDelete={readOnly ? undefined : () => void session.handleDomEditElementDelete(picked)}>
      <StudioShell value={shellValue}>
      <PreviewReadOnlyProvider readOnly={readOnly}>
        <DomEditProvider value={session}>
          <PropertyPanel
            projectId={name}
            projectDir={detail?.folder ?? null}
            assets={[]}
            element={picked}
            multiSelectCount={session.domEditGroupSelections.length}
            multiSelectedElements={session.domEditGroupSelections}
            copiedAgentPrompt={session.copiedAgentPrompt}
            onClearSelection={session.clearDomSelection}
            onSetStyle={session.handleDomStyleCommit}
            onSetAttribute={session.handleDomAttributeCommit}
            onSetAttributes={session.handleDomAttributesCommit}
            onSetAttributeBatch={session.handleDomAttributeBatchCommit}
            onSetAttributeLive={session.handleDomAttributeLiveCommit}
            onSetAttributeQuiet={session.handleDomAttributeQuietCommit}
            onSetHtmlAttribute={session.handleDomHtmlAttributeCommit}
            onSetManualOffset={session.handleDomPathOffsetCommit}
            onSetManualSize={session.handleDomBoxSizeCommit}
            onSetManualRotation={session.handleDomRotationCommit}
            onSetText={session.handleDomTextCommit}
            onSetTextFieldStyle={session.handleDomTextFieldStyleCommit}
            onAddTextField={session.handleDomAddTextField}
            onRemoveTextField={session.handleDomRemoveTextField}
            onAskAgent={nothing}
            previewIframeRef={previewIframeRef}
            gsapAnimations={session.selectedGsapAnimations}
            gsapMultipleTimelines={session.gsapMultipleTimelines}
            gsapUnsupportedTimelinePattern={session.gsapUnsupportedTimelinePattern}
            onUpdateGsapProperty={session.handleGsapUpdateProperty}
            onUpdateGsapMeta={session.handleGsapUpdateMeta}
            onDeleteGsapAnimation={session.handleGsapDeleteAnimation}
            onAddGsapProperty={session.handleGsapAddProperty}
            onRemoveGsapProperty={session.handleGsapRemoveProperty}
            onUpdateGsapFromProperty={session.handleGsapUpdateFromProperty}
            onAddGsapFromProperty={session.handleGsapAddFromProperty}
            onRemoveGsapFromProperty={session.handleGsapRemoveFromProperty}
            onAddGsapAnimation={session.handleGsapAddAnimation}
            onCommitAnimatedProperty={session.commitAnimatedProperty}
            onCommitAnimatedProperties={session.commitAnimatedProperties}
            onAddKeyframe={session.handleGsapAddKeyframe}
            onRemoveKeyframe={session.handleGsapRemoveKeyframe}
            onConvertToKeyframes={(animId, duration) => session.handleGsapConvertToKeyframes(animId, undefined, duration)}
            onSetArcPath={session.handleSetArcPath}
            onUpdateArcSegment={session.handleUpdateArcSegment}
            onUnroll={session.handleUnroll}
            onUpdateKeyframeEase={session.handleUpdateKeyframeEase}
            onUpdateSegmentEase={session.handleUpdateSegmentEase}
            onSetAllKeyframeEases={session.handleSetAllKeyframeEases}
          />
        </DomEditProvider>
      </PreviewReadOnlyProvider>
      </StudioShell>
    </PickedElement>
  ) : null;

  const { buildDomSelectionFromTarget, applyDomSelection, handleDomEditElementDelete, domEditSelection } = session;
  /** HyperFrames' selection of what `target` finds in the scene `slot` on the picture now; null, said why, when nothing. */
  const selectionAt = useCallback(
    async (slot: string, target: string) => {
      const root = rootOf(iframe, slot);
      const element = elementAt(root, target);
      if (!element) {
        say(`${target} isn't in ${slot} on the picture now`);
        return null;
      }
      const selection = await buildDomSelectionFromTarget(element, { exactTarget: true });
      if (!selection) say(`${target} can't be edited here`);
      return selection;
    },
    [iframe, buildDomSelectionFromTarget, say],
  );
  const pick = useCallback(
    (slot: string, target: string) =>
      void selectionAt(slot, target).then((selection) => {
        if (selection) applyDomSelection(selection, { revealPanel: false });
      }),
    [selectionAt, applyDomSelection],
  );
  const removeAt = useCallback(
    (slot: string, target: string) =>
      void selectionAt(slot, target).then((selection) => {
        if (selection) void handleDomEditElementDelete(selection);
      }),
    [selectionAt, handleDomEditElementDelete],
  );
  /** Deletes the element picked (⌫), with what animates it: one change Undo takes back. */
  const remove = useCallback(() => {
    if (!on || readOnly || !domEditSelection) return;
    void handleDomEditElementDelete(domEditSelection);
  }, [on, readOnly, domEditSelection, handleDomEditElementDelete]);
  const pickedLabel = picked ? (picked.id ? `#${picked.id}` : (picked.selector ?? "element")) : null;
  const picks = useMemo<ElementPicks | null>(
    () => (on ? { pick, removeAt: readOnly ? null : removeAt, pickedId: domEditSelection?.id ?? null, pickedLabel, remove: !readOnly && domEditSelection ? remove : null } : null),
    [on, pick, removeAt, domEditSelection, pickedLabel, readOnly, remove],
  );
  /** Waits for the inspector's writes still on their way, so an Undo after them takes them back, not the change before. */
  const { waitForPendingDomEditSaves } = persistence;
  const settle = useCallback(() => waitForPendingDomEditSaves().catch(() => undefined), [waitForPendingDomEditSaves]);

  return { overlay, panel, picked: picked !== null, clear: session.clearDomSelection, picks, remove, canDelete: !readOnly && picked !== null, settle, takeReloadAsk, elementPick };
}

/** The element picked, named as Claude is told it, at the picture's top left: dragged onto Claude's drawer, it is mentioned there. */
function ElementChip({ pick }: { pick: ElementPick }) {
  const mention = elementMention(pick);
  return (
    <span
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(MENTION_DRAG, JSON.stringify(mention));
        e.dataTransfer.effectAllowed = "copy";
      }}
      onPointerDownCapture={(e) => e.stopPropagation()}
      onMouseDownCapture={(e) => e.stopPropagation()}
      className="tc absolute left-2 top-2 z-30 cursor-grab rounded-full border bg-card/90 px-2 py-0.5 text-[12px] shadow-sm"
      title="Drag onto Claude's drawer to mention it"
    >
      {mention.label}
    </span>
  );
}

/**
 * The element picked on the picture, in the inspector's place: the scene it's in, the recipe of the footage it plays
 * when it plays a case's (`data-case`, on it, inside it or around it), and HyperFrames Studio's panel for it.
 */
function PickedElement({ detail, element, label, run, onBack, onDelete, children }: { detail: CompositionDetail | undefined; element: HTMLElement | null | undefined; label: string; run: Run; onBack: () => void; onDelete?: () => void; children: ReactNode }) {
  const found = detail && element ? footageOfElement(detail, element) : null;
  const scene = found?.scene ?? (detail && element ? sceneOfElement(detail, element) : undefined);
  // The footage element the strip swaps: the picked one, or the only one of the footage it holds.
  const swapId = found && element ? (found.link.elements.find((e) => e.id && e.id === element.id)?.id ?? (found.link.elements.length === 1 ? found.link.elements[0]!.id : "")) : "";
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-center gap-2 border-b px-3.5 py-2.5">
        <button type="button" onClick={onBack} className="text-muted-foreground hover:text-foreground" aria-label="Back to the scene" title="Let go of it: the scene's inspector again">
          <ArrowLeft className="size-3.5" />
        </button>
        <span className="tc truncate text-[12px]">{label}</span>
        {scene && <span className="tc ml-auto shrink-0 text-[12px] text-muted-foreground">in {scene.slot}</span>}
        {onDelete && (
          <button type="button" onClick={onDelete} className={`${scene ? "" : "ml-auto "}shrink-0 text-muted-foreground hover:text-destructive`} aria-label={`Delete ${label}`} title={`Delete ${label} (⌫)`}>
            <Trash2 className="size-3.5" />
          </button>
        )}
      </div>
      {found && detail && (
        <div className="border-b px-3.5 py-2.5">
          <AtPlayhead>{(time) => <LinkedFootageCase detail={detail} scene={found.scene} link={found.link} run={run} sceneSecond={Math.max(0, time - found.scene.start)} now defaultOpen />}</AtPlayhead>
        </div>
      )}
      {found && detail && swapId && (
        <div className="border-b px-3.5 py-2.5">
          <SwapStrip detail={detail} scene={found.scene} element={swapId} run={run} />
        </div>
      )}
      <HfPanelFolds>{children}</HfPanelFolds>
    </div>
  );
}

/**
 * The linked footage an element plays: its own `data-case`, else the nearest one around it, else the first inside it;
 * else the footage of its scene it is, or holds, by id or src (footage that names no case is linked by its shot's folder).
 */
export function footageOfElement(detail: CompositionDetail, element: HTMLElement): { scene: CompositionShot; link: LinkedFootage } | null {
  const holder = element.closest<HTMLElement>("[data-case]") ?? element.querySelector<HTMLElement>("[data-case]");
  const media = [element, ...element.querySelectorAll<HTMLElement>("video, img")].filter((e) => /^(video|img)$/i.test(e.tagName) || e === element);
  return footageOfPick(placedLeaves(detail.shotsInOrder), {
    slot: (holder ?? element).closest<HTMLElement>("[data-composition-id]")?.getAttribute("data-composition-id") ?? null,
    ref: holder?.getAttribute("data-case") ?? null,
    elements: media.map((e) => ({ id: e.id || null, src: e.getAttribute("src") })),
  });
}

function sceneOfElement(detail: CompositionDetail, element: HTMLElement): CompositionShot | undefined {
  let at: HTMLElement | null = element;
  while (at) {
    const id = at.getAttribute("data-composition-id");
    const scene = id ? sceneOf(detail.shotsInOrder, id) : undefined;
    if (scene) return scene;
    at = at.parentElement?.closest<HTMLElement>("[data-composition-id]") ?? null;
  }
  return undefined;
}

/**
 * HyperFrames Studio's PropertyPanel, its sections folded as each first shows (they keep their own open state, which
 * the package doesn't let a host set), and while the inspector's filter holds words, open and narrowed to the
 * sections whose words hold them.
 */
function HfPanelFolds({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const filter = useInspectorFilter();
  const seen = useRef(new WeakSet<Element>());
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const apply = () => {
      for (const section of Array.from(root.querySelectorAll<HTMLElement>("section[data-panel-section]"))) {
        const toggle = section.querySelector<HTMLButtonElement>(":scope > div > button[aria-expanded]");
        const open = toggle?.getAttribute("aria-expanded") === "true";
        if (!seen.current.has(section)) {
          seen.current.add(section);
          if (!filter && open) toggle?.click();
        }
        if (filter) {
          if (!open) toggle?.click();
          const text = `${section.dataset.panelSection ?? ""} ${section.textContent ?? ""}`.toLowerCase();
          section.style.display = text.includes(filter) ? "" : "none";
        } else section.style.display = "";
      }
    };
    apply();
    const watch = new MutationObserver(apply);
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [filter]);
  return (
    <div ref={box} className="hf-studio min-h-0 flex-1">
      {children}
    </div>
  );
}

/** The field a double-click on text opens over its words: Enter or leaving it saves, Esc lets go, Shift+Enter breaks the line. */
function WordsOnPicture({ line, tag, own, box, onDone }: { line: CompositionLine; tag: string; own: string; box: { left: number; top: number; width: number; height: number }; onDone: (text: string | null) => void }) {
  const [draft, setDraft] = useState(line.text[tag] ?? "");
  const closed = useRef(false);
  const finish = (text: string | null) => {
    if (closed.current) return;
    closed.current = true;
    onDone(text);
  };
  const note = tag === own ? styleNote(line, draft, tag) : undefined;
  return (
    <>
    <textarea
      autoFocus
      ref={(el) => el?.select()}
      value={draft}
      aria-label={`${line.label}, edited on the picture`}
      placeholder={draft ? undefined : line.text[own]}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(draft)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") finish(null);
        else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          finish(draft);
        }
      }}
      onPointerDownCapture={(e) => e.stopPropagation()}
      onMouseDownCapture={(e) => e.stopPropagation()}
      className="absolute z-40 resize-none rounded border-2 placeholder:text-white/50 border-ring bg-black/80 p-1 text-sm leading-tight text-white outline-none"
      style={{ left: box.left - 4, top: box.top - 4, width: Math.max(box.width + 8, 160), minHeight: box.height + 8 }}
    />
    {note && (
      <p className="absolute z-40 rounded bg-black/80 px-1 py-0.5 text-[12px] text-amber-300" style={{ left: box.left - 4, top: box.top + Math.max(box.height, 24) + 8 }}>
        {note}
      </p>
    )}
    </>
  );
}
