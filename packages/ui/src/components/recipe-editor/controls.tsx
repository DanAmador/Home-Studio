import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Small controls the editor's panels share. */

/** Whether a key press is going into a text field, so the editor's shortcuts leave it alone. */
/** Someone typing in a field, or working in a sheet, dialog or menu, whose keys are its own (Esc closes it, and nothing more): the page's shortcuts leave the key alone. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable) return true;
  return typeof t.closest === "function" && !!t.closest('[role="dialog"], [role="alertdialog"], [role="menu"]');
}

export function Keycap({ children }: { children: ReactNode }) {
  return <kbd className="tc grid h-[18px] min-w-[18px] place-items-center rounded border border-foreground/20 bg-background/60 px-1 text-[10px] leading-none text-muted-foreground">{children}</kbd>;
}

/** A small segmented control, for choices that exclude each other. */
export function Seg<T extends string>({
  options,
  value,
  onChange,
  className,
}: {
  options: { value: T; label: ReactNode; title?: string; disabled?: boolean }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div role="group" className={cn("inline-flex rounded-lg border bg-card/50 p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          disabled={o.disabled}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35",
            o.value === value ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A whole number with its name beside it: a frame. */
export function NumField({ label, value, onChange, min = 0, max, className }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; className?: string }) {
  return (
    <label className={cn("flex items-center gap-1.5", className)}>
      <span className="legend">{label}</span>
      <Input
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(e) => e.target.value !== "" && onChange(Math.min(max ?? Infinity, Math.max(min, Math.round(Number(e.target.value)))))}
        className="tc h-7 w-[4.25rem] px-2 text-xs md:text-xs"
      />
    </label>
  );
}
