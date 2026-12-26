import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { FOCUS } from "./look";
import type { TabItem } from "./tabs";

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Filters what is on the page: one choice of a few, always one chosen. The arrow keys move and choose. To go to another place, use `Tabs`. */
export function Switch<T extends string>({ items, value, onChange, ...props }: { items: readonly TabItem<T>[]; value: T; onChange: (id: T) => void; "aria-label": string }) {
  const chosen = items.findIndex((item) => item.id === value);
  // Not Radix's radio group: it chooses only while the arrow is still held when its timer fires, so a quick tap moved the focus and chose nothing.
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[e.key];
    if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const radios = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
    const next = (radios.indexOf(e.target as HTMLElement) + step + items.length) % items.length;
    e.preventDefault();
    radios[next]!.focus();
    onChange(items[next]!.id);
  };
  return (
    <div role="radiogroup" aria-label={props["aria-label"]} onKeyDown={move} className="inline-flex max-w-full overflow-x-auto rounded-md bg-card p-0.5 type-body">
      {items.map(({ id, label, count, title }, i) => (
        <button
          key={id}
          type="button"
          role="radio"
          title={title}
          aria-checked={i === chosen}
          tabIndex={i === Math.max(chosen, 0) ? 0 : -1}
          onClick={() => i !== chosen && onChange(id)}
          className={cn(FOCUS, "shrink-0 rounded-sm px-3 py-[5px] whitespace-nowrap text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 aria-checked:bg-secondary aria-checked:text-foreground")}
        >
          {label}
          {count !== undefined && ` ${count}`}
        </button>
      ))}
    </div>
  );
}
