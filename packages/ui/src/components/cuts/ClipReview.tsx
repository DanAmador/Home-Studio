import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { SourceCuts } from "@homestudio/contract/api";
import { Button, Notice, Progress, Row, Rows, Status } from "@/components/parts";
import { TIME } from "@/components/parts/look";
import { at, type Clip, type Pile, rangeTitle } from "./board";
import { useSourceRead } from "./source-read";

/** A key's letter on the button it presses. */
const Key = ({ children }: { children: string }) => (
  <kbd aria-hidden className="ml-0.5 hidden type-small opacity-65 sm:inline">
    {children}
  </kbd>
);

/** The clips of one pile, 40 px each. The arrows pick and play the next one; it scrolls in its own box, never the page. */
export function ClipList({ clips, current, label, finding, onPick, onStep }: { clips: readonly Clip[]; current: string | null; label: string; /** A run is still finding clips: they come in at the end. */ finding: boolean; onPick: (key: string) => void; onStep: (step: 1 | -1) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(false);
  useEffect(() => {
    const row = box.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!row || !box.current) return;
    // By hand: `scrollIntoView` moves the whole window on a phone.
    const [b, r] = [box.current.getBoundingClientRect(), row.getBoundingClientRect()];
    if (r.top < b.top) box.current.scrollTop -= b.top - r.top;
    else if (r.bottom > b.bottom) box.current.scrollTop += r.bottom - b.bottom;
    if (follow.current) row.focus({ preventScroll: true });
    follow.current = false;
  }, [current]);
  return (
    <div
      ref={box}
      className="min-w-0 min-[821px]:max-h-[430px] min-[821px]:overflow-y-auto"
      onKeyDownCapture={(e) => {
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        follow.current = true;
        onStep(step);
      }}
    >
      <Rows aria-label={label}>
        {clips.map((c) => (
          <Row key={c.key} title={c.title} time={at(c.seconds)} status={c.failed ? <Status is="failed">Export failed</Status> : undefined} selected={c.key === current} onSelect={() => onPick(c.key)} />
        ))}
      </Rows>
      {finding && (
        <div className="px-2.5 py-3 text-muted-foreground">
          <Progress label="Still finding clips…" value={null} />
        </div>
      )}
    </div>
  );
}

function ClipStatus({ clip }: { clip: Clip }) {
  if (clip.state === "proposed") return <Status is="needs-you" />;
  if (clip.state === "rejected") return <Status is="quiet">Rejected</Status>;
  if (clip.exporting) return <Status is="ready">Exporting</Status>;
  if (clip.failed) return <Status is="failed">Export failed</Status>;
  if (clip.state === "rendered") return <Status is="exported" />;
  return <Status is="ready">{clip.state === "stale" ? "Changed since its export" : "Kept"}</Status>;
}

/** Beside the picture: how the clip stands, what it is called, and what to do with it. `children` is what is said in it, or its small changes. */
export function ClipSide({ clip, from, editing, more, onKeep, onReject, onEdit, onMore, onExport, children }: { clip: Clip; /** The recording it is of, when the page has several. */ from: string | null; editing: boolean; more: boolean; onKeep?: () => void; onReject?: () => void; onEdit: () => void; onMore: () => void; onExport?: () => void; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <ClipStatus clip={clip} />
      <h2 className="mt-2.5 mb-1.5 type-heading font-semibold tracking-tight wrap-break-word">{clip.title}</h2>
      <p className="text-muted-foreground">
        <span className={TIME}>{at(clip.seconds)}</span>
        {from && ` · ${from}`}
      </p>
      <div className="my-5 flex flex-wrap items-center gap-2">
        {onKeep && (
          <Button look={clip.state === "proposed" ? "main" : "plain"} aria-keyshortcuts="A" onClick={onKeep}>
            Keep <Key>A</Key>
          </Button>
        )}
        {onExport && <Button onClick={onExport}>Export again</Button>}
        {onReject && (
          <Button aria-keyshortcuts="R" onClick={onReject}>
            Reject <Key>R</Key>
          </Button>
        )}
        <Button look="bare" aria-expanded={editing} onClick={onEdit}>
          Edit
        </Button>
        <Button look="bare" aria-expanded={more} aria-label="More about this clip" onClick={onMore}>
          More
        </Button>
      </div>
      {children}
    </div>
  );
}

/** What is said in the clip, as it plays. */
export function ClipQuote({ clip, board }: { clip: Clip; board: SourceCuts }) {
  const { words } = useSourceRead(board);
  const said = useMemo(() => {
    const { from, to } = clip.span;
    const range = clip.span.kind === "range" ? clip.span.range : null;
    const starts = range?.start ?? from;
    return (words ?? [])
      .filter((w) => {
        const mid = (w.start + w.end) / 2;
        return mid >= starts && mid < to && !range?.out?.some((o) => mid >= o.from && mid <= o.to);
      })
      .map((w) => w.text.trim())
      .join(" ");
  }, [words, clip.span]);
  if (!said) return null;
  return (
    <blockquote tabIndex={0} aria-label="What is said" className="mt-4 max-h-60 max-w-[44ch] overflow-y-auto text-muted-foreground outline-offset-4">
      {said}
    </blockquote>
  );
}

const EMPTY: Record<Exclude<Pile, "review">, string> = { kept: "Nothing kept yet.", rejected: "Nothing rejected.", exported: "Nothing exported yet." };

/** A pile with nothing in it: what that means, and where to go on. */
export function EmptyPile({ pile, counts, finding, onPile }: { pile: Pile; counts: Record<Pile, number>; finding: boolean; onPile: (pile: Pile) => void }) {
  if (pile !== "review") return <Notice title={EMPTY[pile]} action={<Button onClick={() => onPile("review")}>Clips to review</Button>} />;
  if (finding) return <Progress label="Still finding clips… They show here as each is ready." value={null} />;
  const done = [counts.kept > 0 && `${counts.kept} kept`, counts.rejected > 0 && `${counts.rejected} rejected`, counts.exported > 0 && `${counts.exported} exported`].filter(Boolean).join(", ");
  const to: Pile = counts.kept > 0 ? "kept" : counts.exported > 0 ? "exported" : "rejected";
  return <Notice title={`All reviewed. ${done}.`} action={<Button onClick={() => onPile(to)}>{to === "kept" ? "See what you kept" : to === "exported" ? "See what is exported" : "See what you rejected"}</Button>} />;
}

/** Reads a source's words for the clips named after a file only, and hands up what they open with, which says more (`rangeTitle`). */
export function SourceTitles({ board, onTitles }: { board: SourceCuts; onTitles: (source: string, titles: ReadonlyMap<string, string>) => void }) {
  const { words } = useSourceRead(board);
  useEffect(() => {
    if (words) onTitles(board.source, new Map(board.ranges.map((r) => [r.id, rangeTitle(r, words)])));
  }, [words, board, onTitles]);
  return null;
}

