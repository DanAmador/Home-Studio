import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, MessageSquare, MessageSquarePlus, Trash2 } from "lucide-react";
import type { Comment, CommentBox, CommentsAnswer, CompositionDetail, CompositionShot, CueElement, TimeRange } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { Button } from "@/components/ui/button";
import { assistantWord, useAgents } from "@/lib/assistant";
import { api, explain, retryReach } from "@/lib/api";
import { useLiveSelect } from "@/lib/live-value";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Keys } from "./command-palette";
import { keysOf, pressed } from "./keys";
import { isTyping } from "../recipe-editor/controls";
import { CommentDraftPanel, CommentInspector } from "./comment-inspector";
import { CommentOverlay } from "./comment-overlay";
import { useCommentPass } from "./comment-pass";
import { CommentsLane } from "./comments-lane";
import { elementsIn, inLane, onPicture, openCount, spanFor, statusOf, type CommentStatus } from "./comments";
import { snapRange } from "./range";
import { type MenuItem, TOOL } from "./studio-toolbar";
import { Tip } from "./tip";
import type { Beside } from "./use-hand-edits";
import type { Playhead } from "./use-playhead";

/**
 * Comments on the studio's page (HomeStudio#113), as one piece the page hooks in: the lane for the
 * timeline, the Comment button, the inspector for the picked one or the one being written, and the boxes
 * over the monitor with the drag that draws one. The comments are read apart from the composition (they
 * change when Claude answers one) and asked again whenever the composition changes.
 *
 * A new comment is written on the range marked on the timeline: Comment (C) begins one on the range
 * marked, or marks one first (the picked cue's or scene's, else two seconds from the playhead), and its
 * edges move it until it is pinned; meanwhile ⌫ doesn't cut the range. Pinned, the range is let go and
 * the comment is a bar on the Comments lane like any clip: dragged to move it, its edges to trim it.
 * `#` in its words offers the elements on in its span (a scene's elements by id, its cues), and picking
 * one pins the comment to it (`element`).
 *
 * They show only in Comment mode (D-2): off by default, kept per browser, toggled by ⇧C or the count
 * beside Comment, and turned on by beginning or picking one. Off, the lane is gone and the boxes are gone
 * but the picked comment's. A box drawn for a mention in the drawer works either way.
 */

const MODE_KEY = "homestudio:comment-mode";
const readMode = () => {
  try {
    return localStorage.getItem(MODE_KEY) === "1";
  } catch {
    return false;
  }
};
const keepMode = (on: boolean) => {
  try {
    localStorage.setItem(MODE_KEY, on ? "1" : "0");
  } catch {
    /* Not kept: the mode still works for this page. */
  }
};

interface Draft {
  /** What was picked when it was begun: picking something else lets it go. Its span is the range marked. */
  picks: string | null;
  words: string;
  box?: CommentBox;
  element?: { slot: string; id: string };
}

export function useCommentsStudio({
  name,
  detail,
  version,
  drawn,
  beside,
  playhead,
  fps,
  pickedId,
  pickKey,
  pickComment,
  scene,
  cue,
  seek,
  range,
  setRange,
  readOnly,
  menu,
}: {
  name: string;
  detail: CompositionDetail | undefined;
  /** Changes whenever the composition does: the comments are read again. */
  version: string | number | null;
  /** The comments as edits still on their way leave them, each with its clip; null when none are. */
  drawn: CommentsAnswer | null;
  /** A change of the comments, sent in its turn among the edits. */
  beside: Beside;
  playhead: Playhead;
  fps: number;
  /** The comment picked, from the page's pick. */
  pickedId: string | null;
  /** The page's pick, whatever it is, as the address keeps it. */
  pickKey: string | null;
  pickComment: (id: string | null) => void;
  /** The scene and cue picked, to pin a comment over. */
  scene: CompositionShot | undefined;
  cue: CueElement | undefined;
  seek: (frame: number) => void;
  /** The range marked on the timeline: the span of the comment written or picked. */
  range: TimeRange | null;
  setRange: (range: TimeRange | null) => void;
  /** Nothing to pin on (a brought-in composition keeps its comments too: false). */
  readOnly?: boolean;
  /** What a right-click on a comment's bar offers. */
  menu?: (comment: Comment) => MenuItem[] | null;
}) {
  const queryClient = useQueryClient();
  const key = useMemo(() => ["comments", name], [name]);
  // Read again whenever the composition changes (`version`, its last commit): Claude's comment tools write to it, so they tell the page as any edit does.
  const query = useQuery({ queryKey: key, queryFn: () => api.comments(name), retry: retryReach });
  const readAt = useRef(version);
  /** The page's own comment change, whose answer it has: the change of the composition it makes isn't read again for it. */
  const own = useRef(false);
  useEffect(() => {
    if (readAt.current === version) return;
    // The composition read for the first time: the comments are being read already.
    const first = readAt.current === null;
    readAt.current = version;
    if (first) return;
    if (own.current) {
      own.current = false;
      return;
    }
    void queryClient.invalidateQueries({ queryKey: key });
  }, [version, key, queryClient]);
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: beside,
    onSuccess: () => {
      own.current = true;
      // A comment pinned, answered, resolved or taken away is a change to the composition: Undo may take it back, which its detail says.
      void queryClient.invalidateQueries({ queryKey: ["composition", name], exact: true });
      setError(null);
    },
    onError: (e) => setError(explain(e).detail),
  });
  const act = useCallback((work: () => Promise<CommentsAnswer>) => mutation.mutateAsync(work).catch(() => null), [mutation]);

  const read = drawn ?? query.data;
  const comments = useMemo(() => read?.comments ?? [], [read]);
  // The comment pass running on this composition, if one is: the comments it took show as worked on.
  const passes = useQuery({ queryKey: ["comment-passes"], queryFn: () => api.commentPasses(), retry: retryReach });
  const pass = passes.data?.passes.find((p) => p.state === "running" && (p.composition === name || p.composition === null)) ?? null;
  const status = useCallback((c: Comment): CommentStatus => statusOf(c, pass), [pass]);

  const [mode, setMode] = useState(readMode);
  const [showResolved, setShowResolved] = useState(false);
  const toggleMode = useCallback(() => {
    setMode((on) => {
      keepMode(!on);
      return !on;
    });
  }, []);
  // Picking a comment (from a mention, a link or the drawer) turns the mode on.
  useEffect(() => {
    if (pickedId) setMode(true);
  }, [pickedId]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drawing, setDrawing] = useState(false);
  const picked = comments.find((c) => c.id === pickedId);

  // Picking something else lets go of a comment not pinned yet.
  useEffect(() => setDraft((d) => (d && d.picks !== pickKey ? null : d)), [pickKey]);
  // Letting go of the range (Esc) lets go of the comment written on it.
  useEffect(() => {
    if (!range) setDraft(null);
  }, [range]);

  /** The range a new comment marks when none is: the picked cue's span, else the picked scene's, else two seconds from the playhead. */
  const markFor = useCallback(
    (withPicks: boolean): TimeRange | null => {
      if (!detail) return null;
      const span = spanFor({ time: playhead.get(), total: detail.seconds, ...(withPicks && scene ? { scene: { start: scene.start, seconds: scene.seconds } } : {}), ...(withPicks && scene && cue ? { cue: { start: cue.start, duration: cue.duration } } : {}) });
      return snapRange(span.start, span.end, detail.seconds, fps);
    },
    [detail, playhead, scene, cue, fps],
  );

  const start = useCallback(() => {
    if (!detail || readOnly) return;
    const span = range ?? markFor(true);
    if (!span) return;
    setRange(span);
    setMode(true);
    keepMode(true);
    // Over the picked cue, with no range of its own marked, it is pinned to that cue.
    setDraft({ picks: pickKey, words: "", ...(!range && scene && cue ? { element: { slot: scene.slot, id: cue.id } } : {}) });
  }, [detail, readOnly, range, markFor, setRange, scene, cue, pickKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(pressed("comment", e) || pressed("comment-mode", e)) || e.repeat || e.defaultPrevented || isTyping(e)) return;
      e.preventDefault();
      if (pressed("comment-mode", e)) toggleMode();
      else start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleMode, start]);

  const pin = useCallback(async () => {
    if (!draft || !draft.words.trim() || !range) return;
    const answer = await act(() => api.addComment(name, { start: range.start, end: range.end, words: draft.words.trim(), ...(draft.box ? { box: draft.box } : {}), ...(draft.element ? { element: draft.element } : {}) }));
    if (answer?.comment) {
      // Pinned, it's a bar on the Comments lane, moved and trimmed there: the range was only for making it.
      setDraft(null);
      setRange(null);
      pickComment(answer.comment.id);
    }
  }, [draft, range, act, name, pickComment, setRange]);

  const onPick = useCallback(
    (c: Comment) => {
      setDraft(null);
      pickComment(c.id);
      seek(Math.round(c.start * fps));
    },
    [pickComment, seek, fps],
  );

  const onDrawn = (box: CommentBox) => {
    if (draft) setDraft({ ...draft, box });
    else if (picked) void act(() => api.editComment(name, picked.id, { box }));
    else if (detail && !readOnly) {
      // A box drawn with nothing in hand starts a comment on the range marked, else at the playhead.
      const span = range ?? markFor(false);
      if (!span) return;
      setRange(span);
      setDraft({ picks: pickKey, words: "", box });
    }
  };

  const busy = mutation.isPending;
  const open = openCount(comments);
  const answered = comments.filter((c) => status(c) === "attention");
  const toRead = answered.length;
  // The red ones, all at once: a comment picked among them is let go of first, as when one is removed.
  const clearAnswered = () => {
    if (picked && answered.includes(picked)) pickComment(null);
    void act(() => api.removeAnsweredComments(name));
  };
  const lane: ReactNode = mode ? (
    <CommentsLane
      comments={inLane(comments, { mode, showResolved, picked: pickedId })}
      fps={fps}
      seconds={detail?.seconds ?? 0}
      picked={pickedId}
      onPick={onPick}
      status={status}
      onSpan={readOnly ? undefined : (c, span) => void act(() => api.editComment(name, c.id, span))}
      showResolved={showResolved}
      onShowResolved={setShowResolved}
      menu={menu}
    />
  ) : null;
  const tool: ReactNode = <CommentsMenu name={name} open={open} toRead={toRead} mode={mode} busy={busy} readOnly={Boolean(readOnly)} noComposition={!detail} range={Boolean(range)} onStart={start} onToggle={toggleMode} onClearAnswered={clearAnswered} />;

  let inspector: ReactNode = null;
  if (draft && range) {
    inspector = (
      <CommentDraftPanel
        draft={draft}
        span={range}
        busy={busy}
        elements={elementsIn(placedLeaves(detail?.shotsInOrder ?? []), range)}
        onWords={(words) => setDraft((d) => d && { ...d, words })}
        onElement={(element) => setDraft((d) => d && { ...d, element: element ?? undefined })}
        onPin={() => void pin()}
        onCancel={() => setDraft(null)}
        onDraw={() => setDrawing(true)}
        onClearBox={() => setDraft({ ...draft, box: undefined })}
      />
    );
  } else if (picked && detail) {
    inspector = (
      <>
        {error && <p className="px-3.5 pt-2 text-xs text-destructive">{error}</p>}
        <CommentInspector
          key={picked.id}
          comment={picked}
          status={status(picked)}
          elements={elementsIn(placedLeaves(detail.shotsInOrder), picked)}
          busy={busy}
          onEdit={(edit) => void act(() => api.editComment(name, picked.id, edit))}
          onAnswer={(words) => void act(() => api.answerComment(name, picked.id, words))}
          onResolve={() => void act(() => api.resolveComment(name, picked.id))}
          onReopen={() => void act(() => api.reopenComment(name, picked.id))}
          onRemove={() => {
            pickComment(null);
            void act(() => api.removeComment(name, picked.id));
          }}
          onDraw={() => setDrawing(true)}
        />
      </>
    );
  }

  // The same drag draws a box to mention in the Claude drawer (HomeStudio#114) when it is waiting for one.
  const overlay = (size: { w: number; h: number }, mention?: { drawing: boolean; setDrawing: (on: boolean) => void; onDrawn: (box: CommentBox) => void }): ReactNode => (
    <OverlayAtPlayhead
      playhead={playhead}
      comments={comments}
      mode={mode}
      size={size}
      tool={mode || drawing || !!mention?.drawing}
      picked={pickedId}
      draft={draft?.box ?? null}
      drawing={drawing || !!mention?.drawing}
      setDrawing={(on) => {
        setDrawing(on);
        mention?.setDrawing(on);
      }}
      onDrawn={mention?.drawing ? mention.onDrawn : onDrawn}
      onPick={onPick}
      status={status}
    />
  );

  // The range is the comment's while one is written: ⌫ doesn't cut it.
  const holdsRange = !!range && !!draft;
  return { lane, tool, inspector, overlay, comments, holdsRange, drafting: !!draft, start, mode: { on: mode, toggle: toggleMode } };
}

/** The boxes over the picture of the comments open at the playhead: drawn again only when which ones are changes. */
function OverlayAtPlayhead({ playhead, comments, mode, ...props }: Omit<ComponentProps<typeof CommentOverlay>, "shown"> & { playhead: Playhead; comments: Comment[]; mode: boolean }) {
  const spans = useMemo(() => spansOnPicture(comments, mode), [comments, mode]);
  const span = useLiveSelect(playhead, (t) => spanIndex(spans, t));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `span` says when the playhead has crossed into other comments.
  const shown = useMemo(() => onPicture(comments, playhead.get(), props.picked, mode), [span, comments, props.picked, mode, playhead]);
  return <CommentOverlay {...props} shown={shown} />;
}

/** Where the comments a playing playhead may show begin and end (onPicture's spans), each list in order: asked every frame, so searched by halves. */
function spansOnPicture(comments: Comment[], mode: boolean): { starts: number[]; ends: number[] } {
  const EPS = 1e-6;
  const on = mode ? comments.filter((c) => c.box && c.state === "open") : [];
  return { starts: on.map((c) => c.start - EPS).sort((a, b) => a - b), ends: on.map((c) => c.end + EPS).sort((a, b) => a - b) };
}

/**
 * Which stretch between the comments' starts and ends `t` is in, as a number: how many have started by
 * `t` and how many have ended before it. Both only grow as `t` does, so the number changes exactly when
 * the comments shown do.
 */
function spanIndex({ starts, ends }: { starts: number[]; ends: number[] }, t: number): number {
  const count = (list: number[], under: (x: number) => boolean) => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (under(list[mid]!)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return count(starts, (s) => s <= t) * (ends.length + 1) + count(ends, (e) => e < t);
}

/**
 * The timeline toolbar's one comments control: "Comments (n)", which opens what was five buttons: Comment, show or hide them,
 * Take away the red ones, and Work comments (its sheet reads what the pass does). The count is the open ones; a red badge says how many Claude answered.
 */
function CommentsMenu({ name, open, toRead, mode, busy, readOnly, noComposition, range, onStart, onToggle, onClearAnswered }: { name: string; open: number; toRead: number; mode: boolean; busy: boolean; readOnly: boolean; noComposition: boolean; range: boolean; onStart: () => void; onToggle: () => void; onClearAnswered: () => void }) {
  const pass = useCommentPass(name);
  const who = assistantWord(useAgents().data?.agents);
  return (
    <>
      <DropdownMenu>
        <Tip label="Comments: add one, show them on the timeline, take away the red ones, have your assistant work the open ones">
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" aria-pressed={mode} className={cn(TOOL, mode && "bg-accent text-accent-foreground")} aria-label="Comments">
              <MessageSquare className="size-4" /> Comments{open > 0 && ` (${open})`}
              {toRead > 0 && (
                <span className="tc rounded bg-red-500 px-1 text-[12px] leading-4 text-white" title={`${toRead} answered by ${who}: ${toRead === 1 ? "needs" : "need"} your attention`}>
                  {toRead}
                </span>
              )}
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="start" className="min-w-60">
          <DropdownMenuItem className="text-xs" disabled={readOnly || noComposition} onSelect={onStart}>
            <MessageSquarePlus className="size-3.5" style={{ color: "var(--chart-3)" }} /> {range ? "Comment on the range marked" : "Comment here"}
            <DropdownMenuShortcut>
              <Keys keys={keysOf("comment")} />
            </DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem className="text-xs" checked={mode} onCheckedChange={onToggle}>
            Show the comments
            <DropdownMenuShortcut>
              <Keys keys={keysOf("comment-mode")} />
            </DropdownMenuShortcut>
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-xs" onSelect={pass.openSheet}>
            <Bot className={cn("size-3.5", pass.running && "animate-pulse motion-reduce:animate-none")} /> {pass.running ? "Working… (read what it does)" : pass.todo > 0 ? `Work ${pass.todo} open ${pass.todo === 1 ? "comment" : "comments"}…` : "Read the last comment pass…"}
          </DropdownMenuItem>
          {toRead > 0 && !readOnly && (
            <DropdownMenuItem variant="destructive" className="text-xs" disabled={busy} onSelect={onClearAnswered} title={`The ones ${who} answered last (Undo brings them back)`}>
              <Trash2 className="size-3.5" /> Take away {toRead === 1 ? "the red comment" : `${toRead} red comments`}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {pass.sheet}
    </>
  );
}
