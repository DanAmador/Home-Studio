import { useEffect, useState } from "react";
import { Check, CornerDownRight, MoveHorizontal, RotateCcw, SquareDashed, Trash2 } from "lucide-react";
import type { Comment, CommentBox } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { assistantWord, saidOf, useAgents } from "@/lib/assistant";
import { cn } from "@/lib/utils";
import { CommentWords, ElementChip, HashTextarea } from "./comment-words";
import { TONE, statusWords, type CommentStatus, type HashElement } from "./comments";
import { rangeWords } from "./range";
import { Panel } from "./shell";

/**
 * A comment in the inspector (HomeStudio#113): its words, where it is pinned, the thread of answers,
 * what answered it, and resolving or reopening it. And the draft of one not pinned yet.
 */

const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** The words of a comment, saved when the box is left (⌘ Enter leaves it, Esc puts them back); `#` offers the elements on in its span. */
function Words({ value, onCommit, elements, onElement }: { value: string; onCommit: (words: string) => void; elements: readonly HashElement[]; onElement: (e: HashElement) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <HashTextarea
      value={text}
      rows={3}
      aria-label="What needs changing"
      onValue={setText}
      elements={elements}
      onElement={onElement}
      onBlur={() => text.trim() !== value && text.trim() !== "" ? onCommit(text.trim()) : setText(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget as HTMLTextAreaElement).blur();
        if (e.key === "Escape") setText(value);
      }}
      className="min-h-16 resize-none text-[13px] leading-snug md:text-[13px]"
    />
  );
}

/** The element a comment is pinned to, its chip; none says `#` pins one. */
function ElementNote({ element, elements, onClear }: { element?: { slot: string; id: string }; elements: readonly HashElement[]; onClear?: () => void }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="legend">Element</span>
      {element ? (
        <ElementChip element={element} found={elements.find((e) => e.slot === element.slot && e.id === element.id)} onClear={onClear} />
      ) : (
        <span className="text-[12px] text-muted-foreground">none: type # in the words to pin one</span>
      )}
    </div>
  );
}

/** Where a comment is pinned, and how to move it: a new one's by the range marked on the ruler, a pinned one's by its bar on the Comments lane. */
function SpanNote({ span, how }: { span: { start: number; end: number }; how: string }) {
  return (
    <div className="flex items-center gap-2" data-comment-span>
      <span className="legend">Span</span>
      <span className="tc">{rangeWords(span)}</span>
      <span className="ml-auto flex items-center gap-1 text-[12px] text-muted-foreground">
        <MoveHorizontal className="size-3" /> {how}
      </span>
    </div>
  );
}

function BoxNote({ box, onDraw, onClear }: { box?: CommentBox; onDraw: () => void; onClear?: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="legend">Box</span>
      <span className="tc text-muted-foreground">{box ? `${Math.round(box.x * 100)}%, ${Math.round(box.y * 100)}% · ${Math.round(box.w * 100)} × ${Math.round(box.h * 100)}%` : "none: the whole picture"}</span>
      <span className="ml-auto flex gap-1">
        <Button size="xs" variant="ghost" onClick={onDraw} title="Drag a box over the monitor">
          <SquareDashed className="size-3" /> {box ? "Redraw" : "Draw"}
        </Button>
        {box && onClear && (
          <Button size="xs" variant="ghost" onClick={onClear}>
            Clear
          </Button>
        )}
      </span>
    </div>
  );
}

/** The inspector's badge for each status. */
const LABEL: Record<CommentStatus, string> = { sent: "open", working: "Claude working", attention: "needs you", resolved: "resolved" };

export function CommentInspector({
  comment,
  status,
  elements,
  busy,
  onEdit,
  onAnswer,
  onResolve,
  onReopen,
  onRemove,
  onDraw,
}: {
  comment: Comment;
  /** Where it stands (`statusOf`): its badge's colour. */
  status: CommentStatus;
  /** The elements on in its span, which `#` offers. */
  elements: readonly HashElement[];
  busy: boolean;
  onEdit: (edit: { start?: number; end?: number; words?: string; box?: CommentBox | null; element?: { slot: string; id: string } | null }) => void;
  onAnswer: (words: string) => void;
  onResolve: () => void;
  onReopen: () => void;
  onRemove: () => void;
  onDraw: () => void;
}) {
  const assistant = assistantWord(useAgents().data?.agents);
  const who = (w: "owner" | "claude") => w === "claude" ? saidOf("Claude", assistant) : "You";
  const [reply, setReply] = useState("");
  const open = comment.state === "open";
  const send = () => {
    if (!reply.trim()) return;
    onAnswer(reply.trim());
    setReply("");
  };
  return (
    <div className="pb-6" data-keeps-moments data-comment-inspector={comment.id}>
      <Panel
        title={
          <>
            Comment · {comment.id}
            <span className={cn("tc rounded border px-1 text-[12px]", TONE[status].fill)} title={statusWords(status, assistant)}>
              {saidOf(LABEL[status], assistant)}
            </span>
          </>
        }
        action={
          <>
            <Button size="xs" variant="ghost" className="hover:text-destructive" disabled={busy} onClick={onRemove} title="Take the comment away (Undo brings it back)">
              <Trash2 className="size-3" /> Remove
            </Button>
          </>
        }
      >
        <p className="text-muted-foreground">
          {who(comment.who)} · {when(comment.at)}
        </p>
        <Words value={comment.words} onCommit={(words) => onEdit({ words })} elements={elements} onElement={(e) => onEdit({ element: { slot: e.slot, id: e.id } })} />
        <SpanNote span={comment} how="drag on the lane" />
        <ElementNote element={comment.element} elements={elements} onClear={() => onEdit({ element: null })} />
        <BoxNote box={comment.box} onDraw={onDraw} onClear={() => onEdit({ box: null })} />
        {open ? (
          <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={onResolve} title="Resolve: it stays on the lane">
            <Check className="size-3.5" /> Resolve
          </Button>
        ) : (
          <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={onReopen}>
            <RotateCcw className="size-3.5" /> Reopen
          </Button>
        )}
      </Panel>
      <Panel title={`Answered by${comment.answeredBy.length ? ` · ${comment.answeredBy.length}` : ""}`}>
        {comment.answeredBy.length === 0 ? (
          <p className="text-muted-foreground">{open ? saidOf("No edit has been made for it yet. Ask Claude to work through the comments.", assistant) : "Resolved without an edit made for it."}</p>
        ) : (
          <ul className="space-y-1" data-answered-by>
            {comment.answeredBy.map((a) => (
              <li key={a.id} className="flex items-baseline gap-2">
                <span className="tc shrink-0 rounded bg-white/10 px-1 text-[12px]" title="The edit, in this composition's edit log">
                  {a.id.slice(-7)}
                </span>
                <span>{a.what}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title={`Thread${comment.thread.length ? ` · ${comment.thread.length}` : ""}`}>
        {comment.thread.map((t, i) => (
          <div key={i} className={cn("rounded-md border px-2 py-1.5", t.who === "claude" ? "border-primary/40 bg-primary/5" : "bg-white/[0.03]")}>
            <p className="legend mb-0.5">
              {who(t.who)} · {when(t.at)}
            </p>
            <CommentWords words={t.words} pinned={comment.element?.id} className="block whitespace-pre-wrap" />
          </div>
        ))}
        <div className="flex items-start gap-1.5">
          <Textarea
            value={reply}
            rows={1}
            placeholder="Add to the thread"
            aria-label="Add to the thread"
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && send()}
            className="min-h-8 resize-none text-xs md:text-xs"
          />
          <Button size="icon-sm" variant="ghost" disabled={busy || !reply.trim()} onClick={send} aria-label="Send" title="Add it (⌘ Enter)">
            <CornerDownRight />
          </Button>
        </div>
      </Panel>
    </div>
  );
}

/** A comment being written, before it is pinned: where it will go, its words, and its box. */
export function CommentDraftPanel({
  draft,
  span,
  elements,
  busy,
  onWords,
  onElement,
  onPin,
  onCancel,
  onDraw,
  onClearBox,
}: {
  draft: { words: string; box?: CommentBox; element?: { slot: string; id: string } };
  /** The range marked: where it will be pinned. */
  span: { start: number; end: number };
  /** The elements on in the range, which `#` offers. */
  elements: readonly HashElement[];
  busy: boolean;
  onWords: (words: string) => void;
  /** An element picked after `#`, or the pin taken away (null). */
  onElement: (element: { slot: string; id: string } | null) => void;
  onPin: () => void;
  onCancel: () => void;
  onDraw: () => void;
  onClearBox: () => void;
}) {
  const assistant = assistantWord(useAgents().data?.agents);
  return (
    <div className="pb-6" data-comment-draft>
      <Panel title="New comment">
        <p className="text-muted-foreground">
          {saidOf("Say what needs changing in the range marked; # names an element on in it. Claude can work through it.", assistant)}
        </p>
        <HashTextarea
          autoFocus
          rows={3}
          value={draft.words}
          placeholder="What needs changing here? # names an element"
          aria-label="What needs changing"
          onValue={onWords}
          elements={elements}
          onElement={(e) => onElement({ slot: e.slot, id: e.id })}
          onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && draft.words.trim() && onPin()}
          className="min-h-16 resize-none text-[13px] leading-snug md:text-[13px]"
        />
        <SpanNote span={span} how="drag on the ruler" />
        <ElementNote element={draft.element} elements={elements} onClear={() => onElement(null)} />
        <BoxNote box={draft.box} onDraw={onDraw} onClear={onClearBox} />
        <div className="flex gap-2">
          <Button size="sm" className="flex-1" disabled={busy || !draft.words.trim()} onClick={onPin} title="Pin it (⌘ Enter)">
            Pin comment
          </Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </Panel>
    </div>
  );
}
