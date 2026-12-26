import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FOCUS, Opener, TIME, type Opens } from "./look";

const STEP: Record<string, (at: number, last: number) => number> = {
  ArrowDown: (at, last) => Math.min(at + 1, last),
  ArrowUp: (at) => Math.max(at - 1, 0),
  Home: () => 0,
  End: (_at, last) => last,
};

function move(e: KeyboardEvent<HTMLUListElement>) {
  const step = STEP[e.key];
  if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const openers = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-row] > :is(a, button)")];
  // From a row's own actions the arrows stay theirs (a menu, a field).
  const at = openers.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  openers[step(at, openers.length - 1)]!.focus();
}

/** A list of `Row`s. Up, Down, Home and End move between them; Enter opens the one in focus. */
export function Rows({ children, ...props }: { children: ReactNode; "aria-label": string }) {
  return (
    <ul aria-label={props["aria-label"]} onKeyDown={move} className="min-w-0">
      {children}
    </ul>
  );
}

/** One line of a list, 40 px high: a clip, a run, an export or a file. It stands in `Rows`. With a `picture` or a second line it is as high as they are. */
export function Row({ title, sub, picture, lead, time, status, actions, ...opens }: Opens & { title: string; /** A second, quieter line under the title. */ sub?: string; /** What it is known by, before the title; opening it opens the row. */ picture?: ReactNode; /** A tick box, outside what opens the row. */ lead?: ReactNode; /** Its length or its hour, already written out. */ time?: string; /** A `Status`. */ status?: ReactNode; /** Its own buttons, beside what opens it; under it where there is no room. */ actions?: ReactNode }) {
  const pressable = opens.href !== undefined || !!opens.onSelect;
  return (
    <li data-row className={cn("flex flex-wrap items-center rounded-md type-body", opens.selected ? "bg-secondary" : pressable && "hover:bg-card")}>
      {lead && <span className="flex shrink-0 items-center pl-2.5">{lead}</span>}
      <Opener {...opens} className={cn(FOCUS, "flex min-h-10 min-w-0 flex-[1_1_12rem] items-center gap-2.5 rounded-md px-2.5 text-left focus-visible:-outline-offset-2", picture && "py-1.5")}>
        {picture}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{title}</span>
          {sub && <span className="block truncate type-small text-muted-foreground">{sub}</span>}
        </span>
        {status}
        {time && <span className={cn(TIME, "shrink-0 text-muted-foreground")}>{time}</span>}
      </Opener>
      {actions && <span className="flex max-w-full shrink-0 items-center gap-1 px-1">{actions}</span>}
    </li>
  );
}
