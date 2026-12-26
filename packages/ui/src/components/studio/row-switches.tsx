import type { ReactNode } from "react";
import { Eye, EyeOff, Lock, LockOpen } from "lucide-react";
import type { SetRow } from "@homestudio/contract/api";
import { canHide, type RowName, rowTitle } from "@homestudio/contract/rows";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useStudio } from "./studio-context";

/** A small switch in a row's label: lit while on. */
export function Toggle({ on, onClick, label, title, tone }: { on: boolean; onClick: () => void; label: ReactNode; title: string; tone: "destructive" | "amber" | "violet" | "sky" }) {
  const tones = { destructive: "bg-destructive/80 text-white", amber: "bg-amber-300 text-black", violet: "bg-[var(--chart-5)] text-black", sky: "bg-[var(--chart-2)] text-black" } as const;
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={title} className={cn("tc grid size-[18px] shrink-0 place-items-center rounded text-[12px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", on ? tones[tone] : "border border-white/10 text-muted-foreground hover:text-foreground")}>
      {label}
    </button>
  );
}

/** A row's eye and lock, in its label: the rows above and text have both, the main row and sound only the lock. */
export function RowSwitches({ row }: { row: RowName }) {
  const { name, detail, run } = useStudio();
  // A video imported as it was takes no change to its rows.
  if (detail.source) return null;
  const locked = !!detail.rows?.locked?.includes(row);
  const hidden = !!detail.rows?.hidden?.includes(row);
  const set = (change: SetRow) => void run(() => api.setRow(name, row, change));
  return (
    <span className="ml-auto flex shrink-0 gap-1">
      {canHide(row) && <Toggle on={hidden} onClick={() => set({ hidden: !hidden })} label={hidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />} title={hidden ? `Show ${rowTitle(row)}` : `Hide ${rowTitle(row)}: out of the picture and the export`} tone="amber" />}
      <Toggle on={locked} onClick={() => set({ locked: !locked })} label={locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />} title={locked ? `Unlock ${rowTitle(row)}` : `Lock ${rowTitle(row)}: nothing on it moves`} tone="sky" />
    </span>
  );
}
