import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { Scissors } from "lucide-react";
import type { CompositionDetail } from "@homestudio/contract/api";
import { placedLeaves, placedScenes } from "@homestudio/contract/scenes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { referenceOf } from "@/components/cuts/board";
import type { MakeCut } from "./cuts-lane";
import { NumberBox } from "./cue-inspector";
import { openLibrary } from "./library-events";
import { usePlayheadSelect, useStudio } from "./studio-context";
import { useVoiceSpeakers, type WordSpeaker } from "./track-bands";
import { LazyBlock } from "./lazy-block";
import { useWordEditor, type WordEditor } from "./word-editor";
import { pictureFollows, wordSaidAt, type VoiceWord } from "./words";

/**
 * The running text in the Script tab (HomeStudio#73, #369): the narration's words as a page, the word
 * being said lit as it plays. Click a word to go to it, drag or ⇧ click across words to pick them;
 * picked, they're corrected (Enter, or a double click), hidden from the captions (H), shown as other
 * text, given a caption break (B), retimed, or cut out of the audio (⌫). The same words are picked on
 * the voice clip's band under its waveform, and each edit is one change Undo takes back.
 *
 * Marks between words: a thin rule where a caption group starts (the owner's own breaks in colour), a
 * pause of a third of a second or more with its length, and scissors where a cut closed up. Where a voice is
 * a recording's and its speakers track tells two or more apart, each change of speaker starts a line with
 * the speaker's name in the speakers band's colour (prep-recipes#161).
 */

const PAUSE = 0.35;
const PARAGRAPH = 1.2;

/** The most words in a block of the running text, which is drawn only while it is near the panel's view. */
const BLOCK_MAX = 60;
/** A block's lines are about this high before it's been drawn: nine words of a 19 px text on a panel's width, 35 px a line. */
const LINE_H = 35;

/** The running text in blocks: each ends where a paragraph does (a gap of a second or more), or after `BLOCK_MAX` words. */
export function blocksOf(words: readonly Pick<VoiceWord, "start" | "end" | "word">[]): { key: string; from: number; to: number }[] {
  const out: { key: string; from: number; to: number }[] = [];
  let from = 0;
  for (let i = 1; i <= words.length; i++) {
    const cut = i === words.length || i - from >= BLOCK_MAX || (i - from >= 12 && words[i]!.start - words[i - 1]!.end >= PARAGRAPH);
    if (!cut) continue;
    out.push({ key: words[from]!.word, from, to: i });
    from = i;
  }
  return out;
}

export function TranscriptPanel({ detail, onMakeCut }: { detail: CompositionDetail; onMakeCut?: MakeCut }) {
  const { simpleShow } = useStudio();
  const ed = useWordEditor();
  const scroller = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const words = ed?.words ?? NO_WORDS;
  // The word being said: the panel is drawn again only when it changes, not on every move of the playhead.
  const said = usePlayheadSelect((t) => wordSaidAt(words, t));
  const captions = detail.captions;
  const groupStarts = useMemo(() => new Set(captions?.groups.map((g) => g.words[0]).filter((w): w is string => !!w).slice(1)), [captions]);
  const held = useMemo(
    () => new Set([...placedScenes(detail.shotsInOrder).map((s) => s.anchor?.word), ...placedLeaves(detail.shotsInOrder).flatMap((s) => s.elements.flatMap((e) => [e.anchor?.word, e.anchorEnd?.word]))].filter((w): w is string => !!w)),
    [detail.shotsInOrder],
  );
  const blocks = useMemo(() => blocksOf(words), [words]);
  // Who said each word, by place in `words`; null with no speakers to tell apart.
  const who = useVoiceSpeakers(detail, words);
  // What the words' handlers use is the editor as it is now, so a word isn't drawn again for the editor being made anew.
  const latest = useRef<WordEditor | null>(ed);
  latest.current = ed;
  const live = useMemo(() => new Proxy({} as WordEditor, { get: (_, k) => (latest.current as unknown as Record<string, unknown>)[k as string] }), []);
  const heights = useRef(new Map<string, number>()).current;

  // The word being said kept in view as it plays.
  useEffect(() => {
    const box = scroller.current;
    const el = box?.querySelector<HTMLElement>(`[data-said]`);
    if (!box || !el || dragging.current) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop + 8 || top > box.scrollTop + box.clientHeight - 40) box.scrollTo({ top: Math.max(0, top - box.clientHeight / 3) });
  }, [said]);

  useEffect(() => {
    const up = () => (dragging.current = false);
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);

  const voices = detail.audio.tracks.filter((t) => t.voice).map((t) => t.n);
  const waiting = detail.audio.files.filter((f) => detail.audio.clips.some((c) => voices.includes(c.track) && c.file === f.file) && (f.transcript.state === "queued" || f.transcript.state === "running"));
  const picked = ed?.picked ?? null;
  const correcting = ed?.correcting?.where === "panel" ? ed.correcting.word : null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-transcript-panel>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-3 [scrollbar-width:thin]">
        {words.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {waiting.length ? (
              simpleShow ? "Transcribing…" : "Transcribing the voice with Parakeet…"
            ) : simpleShow ? (
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>Add your video to this show</span>
                <Button size="xs" variant="outline" onClick={() => openLibrary("media")}>
                  Add video
                </Button>
              </span>
            ) : (
              "A voice clip's words show here as text once it's transcribed: drop a recording on a voice track."
            )}
          </p>
        ) : (
          <div className="font-display text-[19px] leading-[1.85] tracking-[0.005em] text-foreground/90 [overflow-wrap:anywhere]">
            {blocks.map((b, k) => {
              const inBlock = said >= b.from && said < b.to;
              const pickLo = picked && picked.to >= b.from && picked.from < b.to ? Math.max(picked.from, b.from) : -1;
              const pickHi = pickLo >= 0 ? Math.min(picked!.to, b.to - 1) : -1;
              const fixing = correcting !== null && words.slice(b.from, b.to).some((w) => w.word === correcting) ? correcting : null;
              return (
                <LazyBlock key={b.key} id={b.key} root={scroller} heights={heights} eager={k < 2} estimate={Math.ceil((b.to - b.from) / 9) * LINE_H} keep={inBlock || pickLo >= 0 || fixing !== null}>
                  <WordBlock words={words} who={who} from={b.from} to={b.to} said={inBlock ? said : -1} pickLo={pickLo} pickHi={pickHi} correcting={fixing} groupStarts={groupStarts} held={held} captions={ed?.captions ?? null} ed={live} dragging={dragging} simpleShow={!!simpleShow} />
                </LazyBlock>
              );
            })}
          </div>
        )}
      </div>
      {ed?.picked ? (
        <Picked ed={ed} detail={detail} onMakeCut={onMakeCut} />
      ) : (
        simpleShow && words.length > 0 && (
          <p className="shrink-0 border-t bg-card/40 px-3.5 py-2 text-xs text-muted-foreground">
            Pick words in the Script, then Make a clip
          </p>
        )
      )}
    </div>
  );
}

const NO_WORDS: VoiceWord[] = [];

/** One block of the running text: drawn again only when a word of it is said, picked or retyped, or its words change. */
const WordBlock = memo(function WordBlock({
  words,
  who,
  from,
  to,
  said,
  pickLo,
  pickHi,
  correcting,
  groupStarts,
  held,
  captions,
  ed,
  dragging,
  simpleShow,
}: {
  words: readonly VoiceWord[];
  /** Who said each word, by place in `words`, or null. */
  who: readonly (WordSpeaker | null)[] | null;
  from: number;
  to: number;
  /** The word said, a place in `words`, or -1 when it isn't in this block. */
  said: number;
  /** The picked words in this block, from to (inclusive), or -1. */
  pickLo: number;
  pickHi: number;
  correcting: string | null;
  groupStarts: ReadonlySet<string>;
  held: ReadonlySet<string>;
  captions: WordEditor["captions"];
  ed: WordEditor;
  dragging: React.RefObject<boolean>;
  simpleShow: boolean;
}) {
  const out: React.ReactNode[] = [];
  for (let i = from; i < to; i++) {
    const w = words[i]!;
    const prev = words[i - 1];
    const gap = prev ? w.start - prev.end : 0;
    const joined = !!prev && prev.clip !== w.clip && prev.file === w.file;
    const speaker = who?.[i] ?? null;
    const turn = !!speaker && (!prev || who?.[i - 1]?.label !== speaker.label);
    out.push(
      <Fragment key={w.word}>
        {prev && gap >= PARAGRAPH && !joined && <span className="block h-2" aria-hidden />}
        {turn && prev && !(gap >= PARAGRAPH && !joined) && <span className="block h-1" aria-hidden />}
        {turn && (
          <span data-speaker={speaker.label} className="tc mr-1.5 inline-flex -translate-y-0.5 items-center gap-1 align-middle text-[10px] font-medium not-italic" style={{ color: speaker.color }} title={`${speaker.name}: the speakers track's ${speaker.label}`}>
            <span aria-hidden className="size-1.5 rounded-full" style={{ background: speaker.color }} />
            {speaker.name}
          </span>
        )}
        {joined && (
          <span className="mx-0.5 inline-flex -translate-y-0.5 items-center align-middle text-amber-300/90" title="A cut closed up here">
            <Scissors className="size-3" />
          </span>
        )}
        {prev && gap >= PAUSE && !joined && <span className="tc mx-0.5 inline-block -translate-y-0.5 rounded border border-white/10 px-1 align-middle text-[9px] leading-[14px] text-muted-foreground/80">{gap.toFixed(1)}s</span>}
        {groupStarts.has(w.word) && <span aria-hidden className={cn("mx-[3px] inline-block h-[0.9em] w-px -translate-y-[0.1em] align-middle", captions?.breaks.has(w.word) ? "w-[2px] bg-primary" : "bg-white/25")} />}
        <Word w={w} i={i} ed={ed} said={i === said} on={pickLo >= 0 && i >= pickLo && i <= pickHi} held={held.has(w.word)} hidden={!!captions?.hide.has(w.word)} shownAs={captions?.text[w.word]} correcting={correcting === w.word} dragging={dragging} simpleShow={simpleShow} />{" "}
      </Fragment>,
    );
  }
  return <p>{out}</p>;
});

const Word = memo(function Word({ w, i, ed, said, on, held, hidden, shownAs, correcting, dragging, simpleShow }: { w: VoiceWord; i: number; ed: WordEditor; said: boolean; on: boolean; held: boolean; hidden: boolean; shownAs: string | undefined; correcting: boolean; dragging: React.RefObject<boolean>; simpleShow: boolean }) {
  if (correcting) return <Retype w={w} ed={ed} className="h-7 w-28 font-display text-[17px]" />;
  return (
    <span
      role="button"
      tabIndex={-1}
      data-word={w.word}
      data-said={said || undefined}
      data-picked={on || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragging.current = !e.shiftKey;
        ed.pick(w.word, e.shiftKey);
        if (!e.shiftKey) ed.seek(w);
      }}
      onPointerEnter={() => dragging.current && ed.pick(w.word, true)}
      onDoubleClick={() => ed.startCorrecting(w.word, "panel")}
      title={[w.heard !== undefined ? (simpleShow ? `Heard “${w.heard}”` : `Parakeet heard “${w.heard}”`) : null, w.retimed ? "Retimed" : null, hidden ? "Hidden from the captions (still heard)" : null, shownAs ? `Shown as “${shownAs}”` : null, held ? "Something is held to it" : null, `${w.start.toFixed(2)}–${w.end.toFixed(2)} s`].filter(Boolean).join(" · ")}
      className={cn(
        "relative cursor-text rounded-[3px] px-[1px] transition-colors select-none",
        said && !on && "bg-[var(--chart-5)]/25 text-foreground",
        on && "bg-primary/85 text-primary-foreground",
        !on && "hover:bg-white/10",
        hidden && !on && "text-muted-foreground/45 line-through decoration-dotted decoration-1",
        w.heard !== undefined && "underline decoration-[var(--chart-5)]/70 decoration-1 underline-offset-[5px]",
        held && !on && "shadow-[inset_0_-2px_0_var(--chart-5)]",
      )}
    >
      {w.text}
      {w.retimed && <span aria-hidden className="absolute -top-0.5 right-0 size-1 rounded-full bg-amber-300" />}
      {shownAs && <span className="tc ml-1 rounded bg-white/10 px-1 align-middle text-[10px] not-italic text-foreground/80 no-underline">{shownAs}</span>}
    </span>
  );
});

/** A word retyped in place: Enter or leaving it keeps it, Escape doesn't. */
export function Retype({ w, ed, className }: { w: VoiceWord; ed: WordEditor; className?: string }) {
  const [text, setText] = useState(w.text);
  const done = useRef(false);
  return (
    <Input
      autoFocus
      value={text}
      aria-label={`Correct “${w.text}”`}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          done.current = true;
          ed.correct(w, text);
        } else if (e.key === "Escape") {
          done.current = true;
          ed.stopCorrecting();
        }
      }}
      onBlur={() => !done.current && ed.correct(w, text)}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn("inline-flex px-1.5 py-0 align-baseline", className)}
    />
  );
}

/** What can be done to the picked words, under the text. */
function Picked({ ed, detail, onMakeCut }: { ed: WordEditor; detail: CompositionDetail; onMakeCut?: MakeCut }) {
  const { fps, simpleShow } = useStudio();
  const [asking, setAsking] = useState(false);
  const [as, setAs] = useState("");
  const first = ed.words[ed.picked!.from]!;
  const last = ed.words[ed.picked!.to]!;
  const chosen = ed.words.slice(ed.picked!.from, ed.picked!.to + 1);
  const one = chosen.length === 1 ? chosen[0]! : null;
  const text = chosen.map((w) => w.text).join(" ");
  const allHidden = !!ed.captions && chosen.every((w) => ed.captions!.hide.has(w.word));
  const shown = ed.captions?.text[chosen[0]!.word];
  const broken = ed.captions?.breaks.has(chosen[0]!.word);
  const t = one ? detail.audio.clips.find((c) => c.id === one.clip) : undefined;
  const canMakeCut = last.end - first.start >= 0.1;
  const makeCutFromPicked = () => {
    if (!onMakeCut || !canMakeCut) return;
    const ref = referenceOf({ kind: "composition", detail });
    const sameRef = !ref?.file || (first.file === ref.file && last.file === ref.file);
    const words7 = chosen.slice(0, 7).map((w) => w.text.trim()).filter(Boolean);
    const name = words7.length ? `${words7.join(" ")}${chosen.length > 7 ? "…" : ""}` : undefined;
    onMakeCut({
      from: first.start,
      to: last.end,
      ...(name ? { name } : {}),
      ...(sameRef ? { fromPin: first.id, toPin: last.id } : {}),
    });
  };
  return (
    <footer className="shrink-0 space-y-2 border-t bg-card/40 px-3.5 py-2.5 text-xs">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate font-display text-[15px]" title={text}>
          “{text}”
        </span>
        <span className="tc shrink-0 text-[10px] text-muted-foreground">
          {chosen[0]!.start.toFixed(2)}–{chosen.at(-1)!.end.toFixed(2)} s
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="xs" variant="outline" disabled={!one} onClick={() => { if (one) ed.startCorrecting(one.word, "panel"); }} title="Correct what was heard (Enter)">
          Correct
        </Button>
        <Button size="xs" variant="outline" disabled={!ed.captions} onClick={ed.toggleHide} title="Hidden from the captions, still heard (H)">
          {allHidden ? "Show" : "Hide"}
        </Button>
        <Button size="xs" variant="outline" disabled={!ed.captions} aria-pressed={asking} onClick={() => (setAs(shown ?? ""), setAsking(!asking))} title="Show other text for these words">
          Show as…
        </Button>
        <Button size="xs" variant="outline" disabled={!ed.captions} aria-pressed={broken} onClick={ed.toggleBreak} title="Start a caption group here (B)">
          {broken ? "Unbreak" : "Break"}
        </Button>
        {onMakeCut && (
          <Button
            size="xs"
            variant="outline"
            className="ml-auto"
            disabled={!canMakeCut}
            onClick={makeCutFromPicked}
            title={simpleShow ? "Make a clip from these words" : "Make a proposed cut from these words"}
          >
            {simpleShow ? "Make a clip of this" : "Make a cut"}
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          className={onMakeCut ? "hover:text-destructive" : "ml-auto hover:text-destructive"}
          onClick={ed.cut}
          title={
            simpleShow
              ? pictureFollows(detail, chosen[0]!.clip, fps)
                ? "Delete these words, picture and sound (⌫)"
                : "Delete these words from the audio (⌫)"
              : pictureFollows(detail, chosen[0]!.clip, fps)
                ? "Cut these words, picture and sound (⌫)"
                : "Cut these words from the audio (⌫)"
          }
        >
          <Scissors /> {simpleShow ? "Delete these words" : "Cut"}
        </Button>
      </div>
      {asking && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            ed.showAs(as);
            setAsking(false);
          }}
        >
          <Input autoFocus value={as} placeholder={text} onChange={(e) => setAs(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setAsking(false)} className="h-7 text-[12px]" aria-label="Show as" />
          <Button size="xs" type="submit">
            {as.trim() ? "Show" : "Clear"}
          </Button>
        </form>
      )}
      {one && t && (
        <div className="grid grid-cols-2 gap-2">
          {/* Retimed in seconds of the composition, kept in seconds of its file. */}
          <NumberBox label="Starts" unit="s" value={Math.round(one.start * 1000) / 1000} step={0.01} min={0} onCommit={(v) => ed.retime(one, { start: Math.round((one.fileStart + v - one.start) * 1000) / 1000 })} />
          <NumberBox label="Ends" unit="s" value={Math.round(one.end * 1000) / 1000} step={0.01} min={0} onCommit={(v) => ed.retime(one, { end: Math.round((one.fileEnd + v - one.end) * 1000) / 1000 })} />
        </div>
      )}
      {one?.heard !== undefined && <p className="text-[10.5px] text-muted-foreground">{simpleShow ? `Heard “${one.heard}”` : `Parakeet heard “${one.heard}”`}. Retype it as heard to take the correction off.</p>}
    </footer>
  );
}
