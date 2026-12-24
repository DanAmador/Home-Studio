import { useState, type ReactNode } from "react";
import type { CutRecut, SourceRange } from "@homestudio/contract/api";
import { Button, Field } from "@/components/parts";
import { api } from "@/lib/api";
import { useLiveSelect, type LiveValue } from "@/lib/live-value";
import type { Clip } from "./board";
import { CutWordEditor } from "./CutWordEditor";
import type { CutWord } from "./cut-words";
import type { SourceRead } from "./source-read";

/** Makes one small change and says so; `source` words or picture changed too, so what shows them is read again. */
export type MakeEdit = (said: string, work: () => Promise<unknown>, changes?: "words" | "picture") => Promise<unknown>;

/** The share of the picture's width one press of Left or Right moves the framing. */
const NUDGE = 0.05;
/** Whether a word's id is a real one, which the engine can hold an edge to; a word with a made-up id is given by its second. */
const isPin = (pin: string) => /^([^:]+:)?w[0-9]+$/.test(pin);
const pinOr = (pin: string, seconds: number) => (isPin(pin) ? pin : seconds);

/**
 * The small changes, in place of the page's quote (790): the title, where the clip starts and ends (by its words or a step at a time),
 * its words, and its framing. Anything more is the editor's, one link away. Mounted per clip (`key`), so nothing half typed moves to the next.
 */
export function ClipEdit({ clip, read, playhead, seek, pause, hasNext, busy, edit, onUndo, editor, onDone }: { clip: Clip; read: SourceRead; /** In the source's seconds. */ playhead: LiveValue<number>; seek: (t: number) => void; pause: () => number | null; hasNext: boolean; busy: boolean; edit: MakeEdit; onUndo?: () => Promise<unknown>; editor: string; onDone: () => void }) {
  const range = clip.span.kind === "range" ? clip.span.range : null;
  const own = clip.span.kind === "promoted" ? clip.span.cut.name : null;
  const step = (body: CutRecut, said: string) => void edit(said, () => (range ? api.moveCutRange(clip.source, range.id, body) : api.recut(own!, body)), "picture");
  return (
    <section aria-label="Small changes" className="mt-4 max-w-[560px] space-y-5">
      {range && <Title key={range.name} range={range} shown={clip.title} busy={busy} onSave={(name) => void edit("Renamed it", () => api.renameCutRange(clip.source, range.id, name))} />}
      <Words clip={clip} read={read} playhead={playhead} seek={seek} pause={pause} hasNext={hasNext} busy={busy} edit={edit} onUndo={onUndo} />
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(11rem,max-content))]">
        {(["start", "end"] as const).map((edge) => (
          <Pair key={edge} label={edge === "start" ? "Start" : "End"}>
            <Button disabled={busy} aria-label={`${edge === "start" ? "Start" : "End"} a word earlier`} onClick={() => step({ edge, by: "word", step: -1 }, `Moved the ${edge} a word earlier`)}>
              Earlier
            </Button>
            <Button disabled={busy} aria-label={`${edge === "start" ? "Start" : "End"} a word later`} onClick={() => step({ edge, by: "word", step: 1 }, `Moved the ${edge} a word later`)}>
              Later
            </Button>
          </Pair>
        ))}
        {range && (
          <Pair label="Framing">
            <Button disabled={busy} aria-label="Frame it further left" onClick={() => void edit("Moved the framing left", () => api.frameCutRange(clip.source, range.id, -NUDGE), "picture")}>
              Left
            </Button>
            <Button disabled={busy} aria-label="Frame it further right" onClick={() => void edit("Moved the framing right", () => api.frameCutRange(clip.source, range.id, NUDGE), "picture")}>
              Right
            </Button>
          </Pair>
        )}
      </div>
      {own && <p className="text-muted-foreground">This clip is a video of its own: its title, words and framing change in the editor.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onDone}>Done</Button>
        <Button look="bare" asChild>
          <a href={editor}>Open in editor</a>
        </Button>
      </div>
    </section>
  );
}

function Pair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1.5">{label}</p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}

/** The clip's name, saved on Enter or on leaving the field; Escape puts it back. */
function Title({ range, shown, busy, onSave }: { range: SourceRange; shown: string; busy: boolean; onSave: (name: string) => void }) {
  const now = shown.replace(/^“|”$/g, "");
  const [text, setText] = useState(now);
  const save = () => {
    const name = text.trim();
    if (!name) setText(now);
    else if (name !== now && name !== range.name) onSave(name);
  };
  return (
    <Field
      label="Title"
      value={text}
      maxLength={200}
      disabled={busy}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") setText(now);
      }}
    />
  );
}

/** Its words, the one playing lit: apart, so that a playing clip draws only this again. */
function Words({ clip, read, playhead, seek, pause, hasNext, busy, edit, onUndo }: Pick<Parameters<typeof ClipEdit>[0], "clip" | "read" | "playhead" | "seek" | "pause" | "hasNext" | "busy" | "edit" | "onUndo">) {
  const at = useLiveSelect(playhead, (t) => t);
  if (!read.cutWords) return null;
  const { span, source } = clip;
  if (span.kind === "promoted")
    return <CutWordEditor words={read.cutWords} cut={{ id: span.cut.name, from: span.from, to: span.to, marks: span.cut.unit?.marks ?? [] }} readOnly speakerMeta={read.speakerMeta} playhead={at} onPlay={seek} onPause={pause} busy={busy} />;
  const r = span.range;
  const { file } = read;
  return (
    <CutWordEditor
      words={read.cutWords}
      cut={{ id: r.id, from: r.from, to: r.to, fromPin: r.fromPin, toPin: r.toPin, out: r.out, marks: r.unit?.marks ?? [] }}
      label="Words"
      hint="Drag the yellow ends to where it starts and stops. Double-click a word to fix it."
      hasNext={hasNext}
      speakerMeta={read.speakerMeta}
      playhead={at}
      onPlay={seek}
      onPause={pause}
      // A misheard word is the show's: every clip holding it says it right.
      onCorrect={file ? (w: CutWord, text: string) => edit(`“${w.text}” is “${text}” now`, () => api.editWord(source, w.file || file, w.pin, { text }), "words") : undefined}
      onTakeOut={(from, to) => edit(`Took out ${from.pin === to.pin ? `“${from.text}”` : `“${from.text} … ${to.text}”`}`, () => api.takeOutWords(source, r.id, { from: pinOr(from.pin, from.start), to: pinOr(to.pin, to.end) }))}
      onBringBack={(t) => edit("Brought the words back", () => api.bringBackWords(source, r.id, { at: t }))}
      onMoveToWord={(edge, w) =>
        edit(`Moved the ${edge} to “${w.text}”`, () => api.moveCutRange(source, r.id, edge === "start" ? (isPin(w.pin) ? { fromPin: w.pin } : { from: w.start }) : isPin(w.pin) ? { toPin: w.pin } : { to: w.end }), "picture")
      }
      onSplit={(w) => edit(`Split it at “${w.text}”`, () => api.splitCut(source, r.id, { at: pinOr(w.pin, w.start) }))}
      onJoin={() => edit("Joined it with the next one", () => api.joinCuts(source, r.id))}
      onUndo={onUndo}
      busy={busy}
    />
  );
}
