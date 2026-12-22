import { useRef, useState, type ComponentProps } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { filterElements, hashParts, hashQuery, type HashElement } from "./comments";

/**
 * A comment's `#id`s (HomeStudio#113): typing `#` in its words offers the elements on in its span, and
 * picking one writes `#id` and pins the comment to it; the words show each `#id` as a chip.
 */

const t = (n: number) => `${Math.round(n * 10) / 10}`;

/** A comment's words with each `#id` as a chip; the one it is pinned to is filled. */
export function CommentWords({ words, pinned, className }: { words: string; pinned?: string; className?: string }) {
  return (
    <span className={className}>
      {hashParts(words).map((p, i) =>
        p.id ? (
          <span key={i} data-hash-chip={p.id} className={cn("tc rounded px-0.5 text-[0.95em]", p.id === pinned ? "bg-primary/25 text-primary" : "bg-current/10 ring-1 ring-inset ring-current/25")}>
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </span>
  );
}

/** The element a comment is pinned to, as a chip: its `#id`, scene and times. */
export function ElementChip({ element, found, onClear }: { element: { slot: string; id: string }; found?: HashElement; onClear?: () => void }) {
  return (
    <span data-element-pin={element.id} className="tc inline-flex max-w-full items-center gap-1 rounded-full border border-primary/40 bg-primary/10 py-px pl-2 pr-1 text-[11px] text-primary" title={found?.text ?? undefined}>
      <span className="truncate">#{element.id}</span>
      <span className="shrink-0 text-[10px] text-muted-foreground">
        {element.slot}
        {found ? ` · ${t(found.start)}–${t(found.end)} s` : ""}
      </span>
      {onClear && (
        <button type="button" className="rounded-full px-1 text-muted-foreground hover:text-foreground" onClick={onClear} aria-label={`Unpin from #${element.id}`} title="Unpin it from this element">
          ×
        </button>
      )}
    </span>
  );
}

/** The words of a comment in a textarea where `#` offers `elements`: picking one writes `#id` and calls `onElement`. */
export function HashTextarea({
  value,
  onValue,
  elements,
  onElement,
  onKeyDown,
  ...rest
}: Omit<ComponentProps<typeof Textarea>, "value" | "onChange" | "ref"> & { value: string; onValue: (text: string) => void; elements: readonly HashElement[]; onElement: (e: HashElement) => void }) {
    const input = useRef<HTMLTextAreaElement>(null);
    const [caret, setCaret] = useState(0);
    const [active, setActive] = useState(0);
    // The `#` whose list was closed (a choice made, or Escape): it stays closed until a new `#` starts.
    const [closed, setClosed] = useState<number | null>(null);
    const at = hashQuery(value, caret);
    const options = at ? filterElements(elements, at.query).slice(0, 8) : [];
    const picking = at !== null && options.length > 0 && at.from !== closed;
    const choose = (e: HashElement) => {
      if (!at) return;
      const after = value.slice(caret);
      const space = /^\s/.test(after) ? "" : " ";
      const head = `${value.slice(0, at.from)}#${e.id}${space}`;
      onValue(head + after);
      onElement(e);
      setClosed(at.from);
      setActive(0);
      const to = head.length + (space ? 0 : 1);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(to, to);
        setCaret(to);
      });
    };
    return (
      <div className="relative">
        {picking && (
          <ul role="listbox" aria-label="Elements in the comment's span" className="absolute left-0 top-full z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-md" data-hash-picker>
            {options.map((e, i) => (
              <li key={`${e.slot}/${e.id}`} role="option" aria-selected={i === Math.min(active, options.length - 1)}>
                <button
                  type="button"
                  data-hash-option={e.id}
                  className={cn("tc flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs", i === Math.min(active, options.length - 1) && "bg-accent")}
                  onMouseDown={(ev) => ev.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(e)}
                >
                  <span className="shrink-0">#{e.id}</span>
                  {e.text && <span className="truncate text-muted-foreground">{e.text}</span>}
                  <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                    {e.tag} · {t(e.start)}–{t(e.end)} s
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Textarea
          {...rest}
          ref={input}
          value={value}
          onChange={(e) => {
            onValue(e.target.value);
            setCaret(e.target.selectionStart);
            setActive(0);
            if (closed !== null && hashQuery(e.target.value, e.target.selectionStart)?.from !== closed) setClosed(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (picking && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                return setActive((a) => (Math.min(a, options.length - 1) + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
              }
              if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") {
                e.preventDefault();
                return choose(options[Math.min(active, options.length - 1)]!);
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                return setClosed(at!.from);
              }
            }
            onKeyDown?.(e);
          }}
        />
      </div>
    );
}
