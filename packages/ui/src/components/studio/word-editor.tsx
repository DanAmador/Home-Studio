import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { CompositionDetail } from "@homestudio/contract/api";
import { api } from "@/lib/api";
import { pictureFollows, type VoiceWord, wordCutOf } from "./words";
import { lockedWords } from "@homestudio/contract/rows";

/**
 * The word editor (HomeStudio#73): a voice's words edited from the running-text panel beside the
 * timeline and from the word band under a voice clip's waveform, the two one editor. Words picked in
 * either are picked in both; each edit is one change the composition's Undo takes back.
 *
 * - **Correct**: a word retyped, its times and what holds to it unchanged.
 * - **Retime**: a word's edge dragged on the band (snapping to the waveform's quiets) or typed in the panel.
 * - **Hide** from the captions (H): still heard, not shown. **Show as** other text ("15%"), and a
 *   **break** (B) starting a caption group at a word, are the captions' own overrides.
 * - **Cut** (⌫): the picked words taken out of the audio, from the middle of the quiet before them to
 *   the middle of the quiet after, and everything after them moves up; across a join too, as one change. On a
 *   recording's voice in step with its scene the picture goes with them (prep-recipes#168).
 */

type Run = (work: () => Promise<CompositionDetail>) => Promise<CompositionDetail | null>;

export interface WordEditor {
  words: VoiceWord[];
  /** The picked words, first to last, by their place in `words`; null with none. */
  picked: { from: number; to: number } | null;
  pick: (word: string, extend?: boolean) => void;
  /** The playhead put on a word's start. */
  seek: (w: VoiceWord) => void;
  move: (by: number, extend: boolean) => void;
  clear: () => void;
  isPicked: (i: number) => boolean;
  /** The word being retyped, and where: the panel or the band. */
  correcting: { word: string; where: "panel" | "band" } | null;
  startCorrecting: (word?: string, where?: "panel" | "band") => void;
  stopCorrecting: () => void;
  correct: (w: VoiceWord, text: string) => void;
  /** A word's edges moved, in seconds of its file. */
  retime: (w: VoiceWord, times: { start?: number; end?: number }) => void;
  /** The captions' overrides, by word (`<clip>:w<n>`); none until the composition has captions. */
  captions: { hide: ReadonlySet<string>; text: Readonly<Record<string, string>>; breaks: ReadonlySet<string> } | null;
  toggleHide: () => void;
  showAs: (text: string) => void;
  toggleBreak: () => void;
  cut: () => void;
}

const Context = createContext<WordEditor | null>(null);
export const WordEditorProvider = Context.Provider;
export const useWordEditor = () => useContext(Context);

export function useWordEditorState(detail: CompositionDetail | undefined, words: VoiceWord[], run: Run, say: (s: string) => void, seek: (frame: number) => void, fps: number): WordEditor {
  const name = detail?.name ?? "";
  const [ends, setEnds] = useState<{ a: string; b: string } | null>(null);
  const [correcting, setCorrecting] = useState<WordEditor["correcting"]>(null);
  const a = ends ? words.findIndex((w) => w.word === ends.a) : -1;
  const b = ends ? words.findIndex((w) => w.word === ends.b) : -1;
  const picked = a >= 0 && b >= 0 ? { from: Math.min(a, b), to: Math.max(a, b) } : null;
  const chosen = useMemo(() => (picked ? words.slice(picked.from, picked.to + 1) : []), [words, picked?.from, picked?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = useCallback((word: string, extend = false) => {
    // The keys that edit the picked words go to the page, not to a field left focused (the zoom, a number box).
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) focused.blur();
    setEnds((e) => (extend && e ? { a: e.a, b: word } : { a: word, b: word }));
  }, []);
  const move = useCallback(
    (by: number, extend: boolean) => {
      if (words.length === 0) return;
      const at = b >= 0 ? b : by > 0 ? -1 : words.length;
      const next = words[Math.max(0, Math.min(words.length - 1, at + by))]!.word;
      setEnds((e) => (extend && e ? { a: e.a, b: next } : { a: next, b: next }));
    },
    [words, b],
  );
  const clear = useCallback(() => {
    setEnds(null);
    setCorrecting(null);
  }, []);
  const host = detail?.captions;
  const captions = useMemo(() => (host ? { hide: new Set(host.hide), text: host.text, breaks: new Set(host.breaks) } : null), [host]);

  const editCaptions = (edit: Parameters<typeof api.editCaptions>[1]) => {
    if (!captions) return say("The captions come with the voice's words: none yet");
    void run(() => api.editCaptions(name, edit));
  };

  const built: WordEditor = {
    words,
    picked,
    pick,
    seek: (w) => seek(Math.round(w.start * fps)),
    move,
    clear,
    isPicked: (i) => !!picked && i >= picked.from && i <= picked.to,
    correcting,
    startCorrecting: (word, where = "panel") => {
      const w = word ?? (picked ? words[picked.from]?.word : undefined);
      if (w) setCorrecting({ word: w, where });
    },
    stopCorrecting: () => setCorrecting(null),
    correct: (w, text) => {
      setCorrecting(null);
      const t = text.replace(/\s+/g, " ").trim();
      if (!t || t === w.text) return;
      void run(() => api.editWord(name, w.file, w.id, { text: t }));
    },
    retime: (w, times) => void run(() => api.editWord(name, w.file, w.id, times)),
    captions,
    toggleHide: () => {
      if (chosen.length === 0) return;
      const all = chosen.every((w) => captions?.hide.has(w.word));
      editCaptions({ hide: Object.fromEntries(chosen.map((w) => [w.word, !all])) });
    },
    showAs: (text) => {
      if (chosen.length === 0) return;
      const t = text.trim();
      const [first, ...rest] = chosen;
      // The run shows as one text on its first word; the words after it are hidden (still heard).
      editCaptions({ text: { [first!.word]: t || null }, ...(rest.length ? { hide: Object.fromEntries(rest.map((w) => [w.word, !!t])) } : {}) });
    },
    toggleBreak: () => {
      const first = chosen[0];
      if (first) editCaptions({ breaks: { [first.word]: !captions?.breaks.has(first.word) } });
    },
    cut: () => {
      if (!picked) return;
      const asked = wordCutOf(words, picked.from, picked.to);
      if (!asked) return;
      if ("refused" in asked) return say(asked.refused);
      // On a recording's voice in step with its scene the picture is cut with it (prep-recipes#168): what the engine names the change too.
      const what = detail && pictureFollows(detail, asked.clip, fps) ? "picture and sound" : "sound only";
      setEnds(null);
      // A cut closes the main row up and takes the sound with it, so neither may be locked.
      const track = detail?.audio.clips.find((c) => c.id === asked.clip)?.track;
      const held = detail?.rows?.locked?.find((r) => r === "main" || r === `a${track}`);
      if (held) return say(lockedWords(held));
      void run(() => api.cutWords(name, asked.clip, asked.cut)).then((d) => d && say(`Cut “${asked.text}” (${what})`));
    },
  };
  // The editor as one value that is the same until what it shows changes (its words, the pick, the word being retyped, the
  // captions): what reads it from the context isn't drawn again for the page being. Its actions are the latest ones.
  const latest = useRef(built);
  latest.current = built;
  const calls = useMemo(
    () => ({
      seek: (w: VoiceWord) => latest.current.seek(w),
      move: (by: number, extend: boolean) => latest.current.move(by, extend),
      startCorrecting: (word?: string, where?: "panel" | "band") => latest.current.startCorrecting(word, where),
      correct: (w: VoiceWord, text: string) => latest.current.correct(w, text),
      retime: (w: VoiceWord, times: { start?: number; end?: number }) => latest.current.retime(w, times),
      toggleHide: () => latest.current.toggleHide(),
      showAs: (text: string) => latest.current.showAs(text),
      toggleBreak: () => latest.current.toggleBreak(),
      cut: () => latest.current.cut(),
    }),
    [],
  );
  const pickedFrom = picked?.from;
  const pickedTo = picked?.to;
  return useMemo<WordEditor>(
    () => ({
      ...calls,
      words,
      picked: pickedFrom === undefined || pickedTo === undefined ? null : { from: pickedFrom, to: pickedTo },
      pick,
      clear,
      isPicked: (i) => pickedFrom !== undefined && pickedTo !== undefined && i >= pickedFrom && i <= pickedTo,
      correcting,
      stopCorrecting: () => setCorrecting(null),
      captions,
    }),
    [calls, words, pickedFrom, pickedTo, pick, clear, correcting, captions],
  );
}
