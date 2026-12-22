import { useDraggable } from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { fmtSec } from "../recipe-editor/model";
import type { NewMoment, PaletteItem } from "./moments";
import type { DragData } from "./timeline-dnd";

/**
 * What can go on the Moments row: a key for each time row, and each of a schedule's verbs with each
 * subject. Drag one onto the row to put it in where it's let go, or click it to put it in at the
 * playhead. Grouped by verb, so a schedule reads as what each subject can do.
 */
export function MomentPalette({ items, playheadSec, onAdd }: { items: PaletteItem[]; playheadSec: number | null; onAdd: (item: NewMoment) => void }) {
  if (items.length === 0) return null;
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <div className="space-y-1.5 rounded-lg border bg-card/40 px-2 py-1.5" data-keeps-moments>
      <p className="text-[10.5px] leading-snug text-muted-foreground">
        Drag onto the Moments row, or click to put in at {playheadSec === null ? "the playhead (over this clip)" : fmtSec(playheadSec)}.
      </p>
      {groups.map((g) => (
        <div key={g} className="flex flex-wrap items-center gap-1">
          <span className="legend w-11 shrink-0 truncate" title={g}>
            {g}
          </span>
          {items
            .filter((i) => i.group === g)
            .map((i) => (
              <Chip key={i.key} item={i} disabled={playheadSec === null} onAdd={() => onAdd(i.item)} />
            ))}
        </div>
      ))}
    </div>
  );
}

function Look({ item, lifted }: { item: PaletteItem; lifted?: boolean }) {
  return (
    <span className={`tc inline-flex h-6 items-center gap-1 rounded-md border bg-card px-1.5 text-[10.5px] ${lifted ? "border-primary shadow-[0_8px_24px_-6px_rgb(0_0_0/0.9)]" : ""}`}>
      <span className="block size-2 rotate-45 border border-black/60" style={{ background: item.color }} />
      {item.item.kind === "action" && <span className="text-muted-foreground">{item.item.action.do}</span>}
      <span>{item.label}</span>
    </span>
  );
}

function Chip({ item, disabled, onAdd }: { item: PaletteItem; disabled: boolean; onAdd: () => void }) {
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: `palette:${item.key}`, data: { type: "new-moment", newMoment: item.item, overlay: <Look item={item} lifted /> } satisfies DragData });
  return (
    <button
      ref={setNodeRef}
      type="button"
      {...attributes}
      {...listeners}
      onClick={() => !disabled && onAdd()}
      title={`${item.group === "Keys" ? `A key of ${item.label}` : `${item.item.kind === "action" ? item.item.action.do : ""} · ${item.label}`}`}
      className={`group inline-flex touch-none items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring ${isDragging ? "opacity-40" : "hover:brightness-125"} cursor-grab active:cursor-grabbing`}
    >
      <GripVertical className="-mr-0.5 size-3 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/70" />
      <Look item={item} />
    </button>
  );
}
