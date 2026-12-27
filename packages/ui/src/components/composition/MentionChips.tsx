import { X } from "lucide-react";
import type { Mention } from "@homestudio/contract/api";
import { cn } from "@/lib/utils";

/**
 * The chips of mentions in the Claude drawer (HomeStudio#114): what the owner pointed Claude at, in the
 * message box before it is sent and under it once it is. A chip is the thing's short name; removing one
 * takes it out of the message.
 */

const KIND_WORDS: Record<Mention["kind"], string> = {
  scene: "scene",
  cue: "text or effect",
  camera: "camera key",
  words: "words",
  audioClip: "audio clip",
  track: "sound row",
  comment: "comment",
  box: "box on the picture",
  range: "range",
  moment: "line of the Script",
  element: "element of a scene",
};

export function MentionChip({ mention, onRemove }: { mention: Mention; onRemove?: () => void }) {
  return (
    <span data-mention={mention.kind} title={KIND_WORDS[mention.kind]} className="tc inline-flex max-w-full items-center gap-1 rounded-full border border-primary/40 bg-primary/10 py-px pl-2 pr-1 text-[12px] text-primary">
      <span className="truncate">{mention.label}</span>
      {onRemove ? (
        <button type="button" aria-label={`Remove ${mention.label}`} onClick={onRemove} className="grid size-4 shrink-0 place-items-center rounded-full hover:bg-primary/20">
          <X className="size-3" />
        </button>
      ) : (
        <span className="w-1" />
      )}
    </span>
  );
}

/** The chips of a message being written. */
export function MentionBar({ chips, onRemove }: { chips: Mention[]; onRemove: (i: number) => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-1" aria-label="Mentions">
      {chips.map((m, i) => (
        <MentionChip key={`${i}-${m.label}`} mention={m} onRemove={() => onRemove(i)} />
      ))}
    </div>
  );
}

/** What `@` offers under the message box; the active one is chosen with Enter or Tab. */
export function MentionPicker({ options, active, onChoose, onHover }: { options: Mention[]; active: number; onChoose: (m: Mention) => void; onHover: (i: number) => void }) {
  return (
    <ul role="listbox" aria-label="Mention" className="absolute bottom-full left-0 z-10 mb-1 max-h-48 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-md">
      {options.map((m, i) => (
        <li key={`${m.kind}-${m.label}`} role="option" aria-selected={i === active}>
          <button type="button" className={cn("tc flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs", i === active && "bg-accent")} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => onHover(i)} onClick={() => onChoose(m)}>
            <span className="truncate">{m.label}</span>
            <span className="ml-auto shrink-0 text-[12px] text-muted-foreground">{KIND_WORDS[m.kind]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
