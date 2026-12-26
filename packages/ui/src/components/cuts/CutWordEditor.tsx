import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Scissors, Split, Trash2, Unlink2, X } from "lucide-react";
import type { CutMark } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { ItemMenu, type MenuItem } from "@/components/studio/studio-toolbar";
import { isTyping } from "@/components/recipe-editor/controls";
import { cn } from "@/lib/utils";
import { playFromWord, wordAt } from "./board";
import {
  cutText,
  linesBySpeaker,
  marksOnCutText,
  moveEdge,
  nearerEdge,
  outIndexAt,
  splitAt,
  type CutSelection,
  type CutText,
  type CutWord,
} from "./cut-words";

export interface CutWordEditorProps {
  /** All words of the show (or window), mapped to `CutWord`. */
  words: readonly CutWord[];
  /** Cut being edited; null/undefined uses show-word selection mode (e.g. Make a cut). */
  cut?: {
    id: string;
    from: number;
    to: number;
    fromPin?: string;
    toPin?: string;
    out?: readonly { from: number; to: number }[];
    marks?: readonly CutMark[];
  } | null;
  readOnly?: boolean;
  /** Whether a later cut exists after this one (enables Join with next). */
  hasNext?: boolean;
  /** Optional speaker display metadata keyed by `CutWord.who`. */
  speakerMeta?: ReadonlyMap<string, { name: string; color: string }>;
  playhead: number | null;
  onPlay?: (t: number) => void;
  onPause?: () => number | null;
  onCorrect?: (w: CutWord, text: string) => Promise<unknown>;
  onTakeOut?: (from: CutWord, to: CutWord) => Promise<unknown> | void;
  onBringBack?: (at: number) => Promise<unknown> | void;
  onMoveToWord?: (edge: "start" | "end", word: CutWord) => Promise<unknown> | void;
  onSplit?: (at: CutWord) => Promise<unknown> | void;
  onJoin?: () => Promise<unknown> | void;
  onUndo?: () => Promise<unknown> | void;
  onMakeCut?: (first: CutWord, last: CutWord) => void;
  label?: string;
  /** How to use it, in a line of its own under a plain label. */
  hint?: string;
  busy?: boolean;
}

const pendingKey = (w: CutWord) => `${w.file}:${w.pin}:${w.start}`;

/**
 * Word-level editor for a cut (ticket 550) or show-word selection (ticket 551):
 * - Cut words with 8 greyed context words on each side (clicking a context word moves the nearer edge).
 * - Draggable and keyboard-movable start/end edge handles.
 * - Select words (click/drag/Shift+Arrows) and Delete/Backspace or menu "Take out" (struck through & dimmed);
 *   click or Enter on a taken-out word brings it back.
 * - Selection menu offers Take out, Split here, and Join with next (or Make a cut when no cut is open).
 * - Preserves double-click / Enter inline word correction (`WordField`), Tab/Shift+Tab navigation,
 *   click-to-play from breath, auto-scroll to the playing word (paused on hover), speaker-turn grouping,
 *   unit mark badges, and Cmd+Z / Ctrl+Z undo on the board.
 */
export function CutWordEditor({
  words,
  cut = null,
  readOnly = false,
  hasNext = false,
  speakerMeta,
  playhead,
  onPlay,
  onPause,
  onCorrect,
  onTakeOut,
  onBringBack,
  onMoveToWord,
  onSplit,
  onJoin,
  onUndo,
  onMakeCut,
  label = "What is said",
  hint,
  busy = false,
}: CutWordEditorProps) {
  const isCutMode = cut !== null;
  const editableCut = isCutMode && !readOnly;

  const baseText = useMemo<CutText>(() => {
    if (!cut) return { words: [...words], from: 0, to: words.length - 1, out: [] };
    return cutText(words, cut);
  }, [words, cut?.from, cut?.to, cut?.fromPin, cut?.toPin, cut?.out]);

  const [dragEdge, setDragEdge] = useState<{ edge: "start" | "end"; index: number } | null>(null);
  const dragEdgeRef = useRef<{ edge: "start" | "end"; index: number } | null>(null);

  const text = useMemo<CutText>(
    () => (dragEdge ? moveEdge(baseText, dragEdge.edge, dragEdge.index) : baseText),
    [baseText, dragEdge],
  );

  const [sel, setSel] = useState<CutSelection | null>(null);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [pending, setPending] = useState<Map<string, string>>(() => new Map());

  // Reset selection and active edit when switching cuts.
  useEffect(() => {
    setSel(null);
    setEditingIdx(null);
    setDragEdge(null);
    dragEdgeRef.current = null;
  }, [cut?.id]);

  // Clamp selection if words array shrinks.
  useEffect(() => {
    setSel((prev) => {
      if (!prev) return null;
      if (text.words.length === 0) return null;
      const lo = isCutMode ? Math.max(0, text.from) : 0;
      const hi = isCutMode ? Math.max(lo, text.to) : text.words.length - 1;
      if (lo > hi) return null;
      return {
        anchor: Math.min(hi, Math.max(lo, prev.anchor)),
        head: Math.min(hi, Math.max(lo, prev.head)),
      };
    });
  }, [text.words.length, text.from, text.to, isCutMode]);

  // Clear pending correction badges once the fetched words match.
  useEffect(() => {
    if (pending.size === 0) return;
    const left = new Map(
      [...pending].filter(([k, val]) => text.words.find((w) => pendingKey(w) === k)?.text !== val),
    );
    if (left.size !== pending.size) setPending(left);
  }, [text.words, pending]);

  const save = (w: CutWord, raw: string) => {
    const nextText = raw.replace(/\s+/g, " ").trim();
    const k = pendingKey(w);
    if (!onCorrect || !nextText || nextText === (pending.get(k) ?? w.text)) return;
    setPending((m) => new Map(m).set(k, nextText));
    onCorrect(w, nextText).catch(() =>
      setPending((m) => {
        const next = new Map(m);
        next.delete(k);
        return next;
      }),
    );
  };

  const openEdit = (idx: number | null) => {
    if (idx !== null) onPause?.();
    setEditingIdx(idx);
  };

  // Active cut words (excluding context and taken-out words) for playback highlighting & Enter-off-word.
  const activeEntries = useMemo(() => {
    const list: { idx: number; word: CutWord }[] = [];
    if (text.from > text.to) return list;
    for (let i = text.from; i <= text.to; i++) {
      if (outIndexAt(text, i) < 0) list.push({ idx: i, word: text.words[i]! });
    }
    return list;
  }, [text]);

  const playingEntry = useMemo(() => {
    if (playhead === null || activeEntries.length === 0) return null;
    const hit = wordAt(
      activeEntries.map((e) => ({ start: e.word.start, end: e.word.end, idx: e.idx })),
      playhead,
    );
    return hit ? activeEntries.find((e) => e.idx === hit.idx) ?? null : null;
  }, [playhead, activeEntries]);
  const playingIdx = playingEntry?.idx ?? null;

  const box = useRef<HTMLDivElement>(null);
  const over = useRef(false);
  useEffect(() => {
    const b = box.current;
    if (over.current || playingIdx === null) return;
    const el = b?.querySelector<HTMLElement>(`[data-word-index="${playingIdx}"]`);
    if (!b || !el) return;
    if (el.offsetTop < b.scrollTop || el.offsetTop + el.offsetHeight > b.scrollTop + b.clientHeight) {
      b.scrollTop = Math.max(0, el.offsetTop - b.clientHeight / 3);
    }
  }, [playingIdx]);

  const marks = useMemo(
    () => (cut?.marks?.length ? marksOnCutText(text, cut.marks) : null),
    [text, cut?.marks],
  );
  const lines = useMemo(() => linesBySpeaker(text), [text]);

  // Pointer drag across words for selection.
  const dragSelect = useRef<{ anchor: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);
  useEffect(() => {
    const onPointerUp = () => {
      if (dragSelect.current) {
        justDragged.current = dragSelect.current.moved;
        dragSelect.current = null;
      }
    };
    window.addEventListener("pointerup", onPointerUp);
    return () => window.removeEventListener("pointerup", onPointerUp);
  }, []);

  // Pointer drag for start/end edge handles.
  const startHandleDrag = (edge: "start" | "end", startIdx: number) => {
    const next = { edge, index: startIdx };
    dragEdgeRef.current = next;
    setDragEdge(next);

    const onMove = (e: PointerEvent) => {
      const container = box.current;
      if (!container) return;
      const hits = document.elementsFromPoint(e.clientX, e.clientY);
      const hitEl = hits.find((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.wordIndex !== undefined);
      let idx = hitEl ? Number(hitEl.dataset.wordIndex) : Number.NaN;
      if (Number.isNaN(idx)) {
        // Fall back to nearest word element horizontally/vertically inside container.
        let bestDist = Infinity;
        for (const el of container.querySelectorAll<HTMLElement>("[data-word-index]")) {
          const r = el.getBoundingClientRect();
          const dx = e.clientX < r.left ? r.left - e.clientX : e.clientX > r.right ? e.clientX - r.right : 0;
          const dy = e.clientY < r.top ? r.top - e.clientY : e.clientY > r.bottom ? e.clientY - r.bottom : 0;
          const d = dx * dx + dy * dy * 4;
          if (d < bestDist) {
            bestDist = d;
            idx = Number(el.dataset.wordIndex);
          }
        }
      }
      if (Number.isNaN(idx)) return;
      const clamped =
        edge === "start"
          ? Math.max(0, Math.min(baseText.to, idx))
          : Math.min(baseText.words.length - 1, Math.max(baseText.from, idx));
      const updated = { edge, index: clamped };
      dragEdgeRef.current = updated;
      setDragEdge(updated);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const final = dragEdgeRef.current;
      dragEdgeRef.current = null;
      setDragEdge(null);
      if (!final) return;
      const orig = final.edge === "start" ? baseText.from : baseText.to;
      if (final.index !== orig) {
        const target = baseText.words[final.index];
        if (target) void onMoveToWord?.(final.edge, target);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleBringBack = (wordIdx: number) => {
    const w = text.words[wordIdx];
    if (!w || !cut?.out || !onBringBack) return;
    const m = (w.start + w.end) / 2;
    const at = cut.out.findIndex((o) => m >= o.from - 1e-6 && m <= o.to + 1e-6);
    if (at >= 0) {
      setSel(null);
      void onBringBack(at);
    }
  };

  const selBounds = sel && text.words.length > 0
    ? { lo: Math.min(sel.anchor, sel.head), hi: Math.max(sel.anchor, sel.head) }
    : null;

  const canTakeOut = (() => {
    if (!editableCut || !selBounds || text.from > text.to) return false;
    const { lo, hi } = selBounds;
    if (lo < text.from || hi > text.to) return false;
    // Cannot take out every single word of the cut.
    if (lo === text.from && hi === text.to) return false;
    // Must contain at least one word not already taken out.
    let hasActive = false;
    for (let i = lo; i <= hi; i++) {
      if (outIndexAt(text, i) < 0) {
        hasActive = true;
        break;
      }
    }
    if (!hasActive) return false;
    const touchesStart = lo === text.from && text.words[lo]!.start <= cut!.from + 0.002;
    const touchesEnd = hi === text.to && text.words[hi]!.end >= cut!.to - 0.002;
    if (touchesStart && touchesEnd) return false;
    if (touchesStart || touchesEnd) return !!onMoveToWord;
    return !!onTakeOut;
  })();

  const handleTakeOutSelection = () => {
    if (!editableCut || !selBounds || !canTakeOut) return;
    const { lo, hi } = selBounds;
    const touchesStart = lo === text.from && text.words[lo]!.start <= cut!.from + 0.002;
    const touchesEnd = hi === text.to && text.words[hi]!.end >= cut!.to - 0.002;
    setSel(null);
    if (touchesStart && onMoveToWord) {
      const next = text.words[hi + 1];
      if (next) void onMoveToWord("start", next);
      return;
    }
    if (touchesEnd && onMoveToWord) {
      const prev = text.words[lo - 1];
      if (prev) void onMoveToWord("end", prev);
      return;
    }
    const fromW = text.words[lo];
    const toW = text.words[hi];
    if (fromW && toW) void onTakeOut?.(fromW, toW);
  };

  const canSplit =
    editableCut &&
    !!onSplit &&
    !!selBounds &&
    selBounds.lo > text.from &&
    selBounds.lo <= text.to &&
    splitAt(text, selBounds.lo) !== null;

  const handleSplit = () => {
    if (!canSplit || !selBounds) return;
    const w = text.words[selBounds.lo];
    if (!w) return;
    setSel(null);
    void onSplit?.(w);
  };

  const canJoin = editableCut && !!onJoin && hasNext;
  const handleJoin = () => {
    if (!canJoin) return;
    setSel(null);
    void onJoin?.();
  };

  const extendSelection = (dir: -1 | 1) => {
    if (text.words.length === 0) return;
    const min = isCutMode ? text.from : 0;
    const max = isCutMode ? text.to : text.words.length - 1;
    if (min > max) return;
    const focusedIdx = Number((document.activeElement as HTMLElement | null)?.dataset?.wordIndex ?? Number.NaN);
    const baseAnchor = sel ? sel.anchor : !Number.isNaN(focusedIdx) ? focusedIdx : (playingIdx ?? min);
    const baseHead = sel ? sel.head : baseAnchor;
    const nextHead = Math.max(min, Math.min(max, baseHead + dir));
    setSel({ anchor: Math.max(min, Math.min(max, baseAnchor)), head: nextHead });
    box.current?.querySelector<HTMLElement>(`[data-word-index="${nextHead}"]`)?.focus({ preventScroll: true });
  };

  const nextActiveAfter = (idx: number, step: -1 | 1): number | null => {
    const pos = activeEntries.findIndex((e) => e.idx === idx);
    if (pos < 0) return null;
    return activeEntries[pos + step]?.idx ?? null;
  };

  const selectionMenuItems = (idx: number): MenuItem[] | null => {
    if (!editableCut) return null;
    const items: MenuItem[] = [];
    const targetLo = selBounds && idx >= selBounds.lo && idx <= selBounds.hi ? selBounds.lo : idx;
    const targetHi = selBounds && idx >= selBounds.lo && idx <= selBounds.hi ? selBounds.hi : idx;
    const isOut = outIndexAt(text, idx) >= 0;

    if (isOut && onBringBack) {
      items.push({
        id: "bring-back",
        label: "Bring back",
        run: () => handleBringBack(idx),
      });
    } else if (targetLo >= text.from && targetHi <= text.to) {
      const touchesStart = targetLo === text.from && text.words[targetLo]!.start <= cut!.from + 0.002;
      const touchesEnd = targetHi === text.to && text.words[targetHi]!.end >= cut!.to - 0.002;
      const validOut =
        !(targetLo === text.from && targetHi === text.to) &&
        ((touchesStart || touchesEnd) ? !!onMoveToWord : !!onTakeOut);
      if (onTakeOut || onMoveToWord) {
        items.push({
          id: "take-out",
          label: "Take out",
          icon: Trash2,
          keys: "⌫",
          disabled: busy || !validOut,
          run: () => {
            if (touchesStart && onMoveToWord) {
              const next = text.words[targetHi + 1];
              if (next) void onMoveToWord("start", next);
            } else if (touchesEnd && onMoveToWord) {
              const prev = text.words[targetLo - 1];
              if (prev) void onMoveToWord("end", prev);
            } else {
              const fw = text.words[targetLo];
              const tw = text.words[targetHi];
              if (fw && tw) void onTakeOut?.(fw, tw);
            }
            setSel(null);
          },
        });
      }
      if (onSplit) {
        items.push({
          id: "split",
          label: "Split here",
          icon: Split,
          disabled: busy || targetLo <= text.from || splitAt(text, targetLo) === null,
          run: () => {
            const w = text.words[targetLo];
            if (w) void onSplit(w);
            setSel(null);
          },
        });
      }
      if (onJoin && hasNext) {
        items.push({
          id: "join",
          label: "Join with next",
          icon: Unlink2,
          disabled: busy,
          run: () => {
            setSel(null);
            void onJoin();
          },
        });
      }
    }
    return items.length > 0 ? items : null;
  };

  // Window key handlers: Enter off a word opens the playing word for correction, Cmd/Ctrl+Z undoes on the board,
  // Delete/Backspace takes out an active selection, Shift+Arrows extends selection.
  const latestRef = useRef({
    text,
    activeEntries,
    playingIdx,
    editingIdx,
    sel,
    selBounds,
    editableCut,
    canTakeOut,
    onCorrect,
    onPause,
    onBringBack,
    onMoveToWord,
    onUndo,
    handleTakeOutSelection,
    extendSelection,
    handleBringBack,
  });
  latestRef.current = {
    text,
    activeEntries,
    playingIdx,
    editingIdx,
    sel,
    selBounds,
    editableCut,
    canTakeOut,
    onCorrect,
    onPause,
    onBringBack,
    onMoveToWord,
    onUndo,
    handleTakeOutSelection,
    extendSelection,
    handleBringBack,
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const cur = latestRef.current;
      if (cur.editingIdx !== null) return;

      // Cmd+Z / Ctrl+Z on the board (when onUndo is provided).
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && cur.onUndo) {
        if (isTyping(e)) return;
        if (!isCutMode && !box.current?.contains(document.activeElement)) return;
        e.preventDefault();
        e.stopPropagation();
        void cur.onUndo();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTyping(e)) return;
      const target = e.target as HTMLElement | null;
      const inEditor = !!box.current?.contains(target);

      if ((e.key === "Delete" || e.key === "Backspace") && !e.shiftKey && cur.editableCut && cur.selBounds) {
        if (cur.canTakeOut) {
          e.preventDefault();
          e.stopPropagation();
          cur.handleTakeOutSelection();
        }
        return;
      }

      if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && (inEditor || cur.sel !== null)) {
        e.preventDefault();
        e.stopPropagation();
        cur.extendSelection(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }

      if (e.key === "Escape" && cur.sel !== null && (inEditor || !isCutMode)) {
        e.preventDefault();
        e.stopPropagation();
        setSel(null);
        return;
      }

      if (e.key !== "Enter" || e.shiftKey) return;

      const wordIdxAttr = target?.dataset?.wordIndex;
      if (wordIdxAttr !== undefined && inEditor) {
        const idx = Number(wordIdxAttr);
        if (cur.editableCut && outIndexAt(cur.text, idx) >= 0 && cur.onBringBack) {
          e.preventDefault();
          e.stopPropagation();
          cur.handleBringBack(idx);
          return;
        }
        if (cur.editableCut && (idx < cur.text.from || idx > cur.text.to) && cur.onMoveToWord) {
          const w = cur.text.words[idx];
          if (w) {
            e.preventDefault();
            e.stopPropagation();
            void cur.onMoveToWord(nearerEdge(cur.text, idx), w);
          }
          return;
        }
        if (cur.onCorrect) {
          e.preventDefault();
          e.stopPropagation();
          openEdit(idx);
        }
        return;
      }

      if (!target || !/^(BUTTON|A)$/.test(target.tagName)) {
        if (!isCutMode || !cur.onCorrect) return;
        const stopped = cur.onPause?.() ?? null;
        const atWord =
          stopped !== null
            ? wordAt(
                cur.activeEntries.map((a) => ({ start: a.word.start, end: a.word.end, idx: a.idx })),
                stopped,
              )
            : null;
        const targetIdx = atWord?.idx ?? cur.playingIdx ?? cur.activeEntries[0]?.idx ?? null;
        if (targetIdx === null) return;
        e.preventDefault();
        openEdit(targetIdx);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [isCutMode]);

  const handleBoxKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingIdx !== null) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.tagName === "INPUT") return;

    if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      extendSelection(e.key === "ArrowLeft" ? -1 : 1);
      return;
    }

    if (!e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const idxAttr = t?.dataset?.wordIndex;
      if (idxAttr !== undefined) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopPropagation();
        const dir = e.key === "ArrowLeft" ? -1 : 1;
        const nextIdx = Math.max(0, Math.min(text.words.length - 1, Number(idxAttr) + dir));
        box.current?.querySelector<HTMLElement>(`[data-word-index="${nextIdx}"]`)?.focus({ preventScroll: true });
        if (!isCutMode || (nextIdx >= text.from && nextIdx <= text.to && outIndexAt(text, nextIdx) < 0)) {
          setSel({ anchor: nextIdx, head: nextIdx });
        }
      }
      return;
    }

    if ((e.key === "Delete" || e.key === "Backspace") && !e.shiftKey && editableCut && selBounds) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      if (canTakeOut) handleTakeOutSelection();
      return;
    }

    if (e.key === "Escape" && sel !== null) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      setSel(null);
    }
  };

  const renderEdgeHandle = (edge: "start" | "end") => {
    if (!editableCut || !onMoveToWord || text.from > text.to) return null;
    const currentIdx = edge === "start" ? text.from : text.to;
    return (
      <button
        type="button"
        data-edge-handle={edge}
        disabled={busy}
        aria-label={edge === "start" ? "Move the clip's start" : "Move the clip's end"}
        title={edge === "start" ? "Drag or press arrows to move start" : "Drag or press arrows to move end"}
        onPointerDown={(e) => {
          if (e.button !== 0 || busy) return;
          e.preventDefault();
          e.stopPropagation();
          startHandleDrag(edge, currentIdx);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopPropagation();
          const step = e.key === "ArrowLeft" ? -1 : 1;
          const targetIdx =
            edge === "start"
              ? Math.max(0, Math.min(text.to, text.from + step))
              : Math.min(text.words.length - 1, Math.max(text.from, text.to + step));
          if (targetIdx !== currentIdx) {
            const target = text.words[targetIdx];
            if (target) void onMoveToWord(edge, target);
          }
        }}
        className="mx-0.5 inline-flex h-5 w-2 cursor-ew-resize items-center justify-center rounded-sm bg-primary/80 align-middle type-small font-bold text-primary-foreground outline-none hover:bg-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <span aria-hidden className="h-3 w-px bg-primary-foreground/80" />
      </button>
    );
  };

  const selectedWords = selBounds ? text.words.slice(selBounds.lo, selBounds.hi + 1) : [];

  return (
    <section aria-label="Its words" className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className={hint ? "type-body" : "legend"}>{label}</p>
        {hint && <p className="type-small text-muted-foreground">{hint}</p>}
      </div>
      {text.words.length === 0 ? (
        <p className="type-small text-muted-foreground">No words in this span.</p>
      ) : (
        <div className="space-y-1.5">
          <div
            ref={box}
            onPointerEnter={() => (over.current = true)}
            onPointerLeave={() => (over.current = false)}
            onKeyDown={handleBoxKeyDown}
            className="relative max-h-80 overflow-y-auto rounded-lg border bg-background/40 p-3 type-body leading-7"
          >
            {lines.map((line) => {
              const meta = line.who ? speakerMeta?.get(line.who) : undefined;
              return (
                <p key={line.from} className="mb-1.5 last:mb-0">
                  {line.who && (
                    <span
                      data-speaker={line.who}
                      className="tc mr-1.5 inline-flex -translate-y-0.5 items-center gap-1 align-middle type-small font-medium not-italic"
                      style={meta ? { color: meta.color } : undefined}
                      title={meta ? `${meta.name}: ${line.who}` : line.who}
                    >
                      <span
                        aria-hidden
                        className="size-1.5 rounded-full"
                        style={{ background: meta?.color ?? "currentColor" }}
                      />
                      {meta?.name ?? line.who}
                    </span>
                  )}
                  {line.words.map((w, k) => {
                    const idx = line.from + k;
                    const inCut = idx >= text.from && idx <= text.to;
                    const isContext = isCutMode && !inCut;
                    const isOut = isCutMode && inCut && outIndexAt(text, idx) >= 0;
                    const isSelected = !!selBounds && idx >= selBounds.lo && idx <= selBounds.hi;
                    const isPlaying = playingIdx === idx;
                    const key = pendingKey(w);
                    const wordText = pending.get(key) ?? w.text;
                    const wMarks = marks?.wordMarks.get(idx);
                    const beforeMoments = marks?.beforeWordMoments.get(idx);
                    const menuItems = selectionMenuItems(idx);
                    const canClick =
                      (isContext && editableCut && !!onMoveToWord) ||
                      (isOut && editableCut && !!onBringBack) ||
                      (!isContext && !isOut && (!!onPlay || !!onCorrect || !isCutMode || editableCut));

                    const btn = (
                      <button
                        type="button"
                        data-word={w.pin}
                        data-word-index={idx}
                        data-context={isContext || undefined}
                        data-out={isOut || undefined}
                        data-picked={isSelected || undefined}
                        disabled={!canClick}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          if (isContext || isOut) return;
                          e.preventDefault();
                          e.currentTarget.focus({ preventScroll: true });
                          justDragged.current = false;
                          if (e.shiftKey && sel) {
                            dragSelect.current = { anchor: sel.anchor, moved: true };
                            setSel({ anchor: sel.anchor, head: idx });
                            return;
                          }
                          dragSelect.current = { anchor: idx, moved: false };
                          setSel({ anchor: idx, head: idx });
                        }}
                        onPointerEnter={() => {
                          if (!dragSelect.current) return;
                          if (isCutMode && (idx < text.from || idx > text.to)) return;
                          if (idx !== dragSelect.current.anchor) dragSelect.current.moved = true;
                          setSel({ anchor: dragSelect.current.anchor, head: idx });
                        }}
                        onContextMenu={() => {
                          if (!editableCut || isContext) return;
                          if (!selBounds || idx < selBounds.lo || idx > selBounds.hi) {
                            setSel({ anchor: idx, head: idx });
                          }
                        }}
                        onClick={(e) => {
                          const wasDragged = justDragged.current;
                          justDragged.current = false;
                          if (isContext) {
                            if (editableCut && onMoveToWord) {
                              setSel(null);
                              void onMoveToWord(nearerEdge(text, idx), w);
                            }
                            return;
                          }
                          if (isOut) {
                            if (editableCut && onBringBack) handleBringBack(idx);
                            return;
                          }
                          if (!wasDragged && !e.shiftKey) {
                            onPlay?.(playFromWord(w));
                          }
                        }}
                        onDoubleClick={() => {
                          if (!isContext && !isOut && onCorrect) openEdit(idx);
                        }}
                        title={
                          [
                            isContext && editableCut ? `Click to move ${nearerEdge(text, idx)} here` : "",
                            isOut && editableCut ? "Click or Enter to bring back" : "",
                            w.heard ? `Heard “${w.heard}”` : "",
                            !isContext && !isOut && onCorrect ? "Double-click to fix" : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || undefined
                        }
                        className={cn(
                          "select-none rounded-sm px-[2px] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring",
                          isContext && "text-muted-foreground/45 hover:bg-muted/60 hover:text-muted-foreground",
                          isOut && "text-muted-foreground/45 line-through decoration-1 hover:bg-muted/60 hover:text-foreground/70",
                          !isContext && !isOut && canClick && "hover:bg-muted",
                          isPlaying && !isSelected && "bg-primary/25 text-foreground",
                          isSelected && !isOut && !isContext && "bg-primary text-primary-foreground",
                          (w.heard || pending.has(key)) && "underline decoration-chart-1 decoration-dotted underline-offset-4",
                          pending.has(key) && "opacity-70",
                        )}
                      >
                        {wordText}
                      </button>
                    );

                    return (
                      <Fragment key={`${w.file}:${w.pin}:${idx}`}>
                        {isCutMode && idx === text.from && renderEdgeHandle("start")}
                        {beforeMoments && (
                          <span className="tc mx-0.5 rounded px-1 align-middle type-small uppercase leading-4 tracking-wide ring-1 ring-chart-1">
                            {beforeMoments.map((m) => m.name).join(" · ")}
                          </span>
                        )}
                        {wMarks && wMarks.length > 0 && (
                          <span className="tc mr-1 rounded px-1 align-middle type-small uppercase leading-4 tracking-wide ring-1 ring-chart-1">
                            {wMarks.map((m) => m.name).join(" · ")}
                          </span>
                        )}
                        {editingIdx === idx ? (
                          <WordField
                            text={wordText}
                            onDone={(value, move) => {
                              save(w, value);
                              openEdit(move ? nextActiveAfter(idx, move) : null);
                            }}
                            onCancel={() => openEdit(null)}
                          />
                        ) : menuItems ? (
                          <ItemMenu items={menuItems}>{btn}</ItemMenu>
                        ) : (
                          btn
                        )}
                        {isCutMode && idx === text.to && renderEdgeHandle("end")}
                        {" "}
                      </Fragment>
                    );
                  })}
                </p>
              );
            })}
            {marks?.tailMoments && marks.tailMoments.length > 0 && (
              <span className="tc mx-0.5 rounded px-1 align-middle type-small uppercase leading-4 tracking-wide ring-1 ring-chart-1">
                {marks.tailMoments.map((m) => m.name).join(" · ")}
              </span>
            )}
          </div>

          {selBounds && selectedWords.length > 0 && (editableCut || (!isCutMode && onMakeCut)) && (
            <div
              role="toolbar"
              aria-label="Selection actions"
              className="flex flex-wrap items-center gap-1.5 rounded-md border bg-card/60 px-2.5 py-1.5 type-small"
            >
              <span className="tc mr-auto truncate type-small text-muted-foreground">
                {selectedWords.length} {selectedWords.length === 1 ? "word" : "words"}
              </span>
              {editableCut && (onTakeOut || onMoveToWord) && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canTakeOut}
                  onClick={handleTakeOutSelection}
                  title={canTakeOut ? "Take selected words out (⌫)" : "Keep at least one word"}
                >
                  <Trash2 /> Take out
                </Button>
              )}
              {editableCut && onSplit && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canSplit}
                  onClick={handleSplit}
                  title={canSplit ? "Split the clip before the first selected word" : "Pick a word after the start"}
                >
                  <Split /> Split here
                </Button>
              )}
              {editableCut && onJoin && hasNext && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canJoin}
                  onClick={handleJoin}
                  title="Join this clip with the next one"
                >
                  <Unlink2 /> Join with next
                </Button>
              )}
              {!isCutMode && onMakeCut && (
                <Button
                  size="xs"
                  disabled={busy || selectedWords.at(-1)!.end - selectedWords[0]!.start < 0.1}
                  onClick={() => {
                    onMakeCut(selectedWords[0]!, selectedWords.at(-1)!);
                    setSel(null);
                  }}
                  title="Make a proposed clip from these words"
                >
                  <Scissors /> Make a clip
                </Button>
              )}
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => setSel(null)}
                aria-label="Clear selection"
                title="Clear selection (Esc)"
              >
                <X />
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** A word's text in a field the size of it: Enter saves, Tab saves and moves on (Shift+Tab back), Esc cancels, leaving it saves. */
export function WordField({
  text,
  onDone,
  onCancel,
}: {
  text: string;
  onDone: (value: string, move: 0 | 1 | -1) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(text);
  const ended = useRef(false);
  const end = (f: () => void) => {
    if (ended.current) return;
    ended.current = true;
    f();
  };
  return (
    <input
      autoFocus
      aria-label={`Fix “${text}”`}
      value={value}
      size={Math.max(4, value.length + 1)}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          end(() => onDone(value, 0));
        } else if (e.key === "Tab") {
          e.preventDefault();
          end(() => onDone(value, e.shiftKey ? -1 : 1));
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          end(onCancel);
        }
      }}
      onBlur={() => end(() => onDone(value, 0))}
      className="rounded-sm border border-primary bg-background px-1 py-0 type-body leading-6 outline-none ring-2 ring-primary/30"
    />
  );
}
