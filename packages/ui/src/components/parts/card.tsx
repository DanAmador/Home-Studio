import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FOCUS, Opener, TIME, type Opens } from "./look";

/** A grid of `Card`s: as many beside each other as fit. */
export function Cards({ children, ...props }: { children: ReactNode; "aria-label": string }) {
  return (
    <ul aria-label={props["aria-label"]} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-5">
      {children}
    </ul>
  );
}

/** One thing you know by its picture: a project, a recording or a composition. The whole card opens it. `children` is its one line below: a `Status` or a `Progress`. It stands in `Cards`. */
export function Card({ title, picture, time, children, actions, ...opens }: Opens & { title: string; /** The picture's address, or what is drawn in its place (a sound's shape, a kit's colours). */ picture?: ReactNode; /** Its length, already written out. */ time?: string; children?: ReactNode; /** Its own buttons, under that line. */ actions?: ReactNode }) {
  return (
    <li className="relative min-w-0 type-body">
      <div className={cn("relative mb-2.5 aspect-video overflow-hidden rounded-lg bg-card", opens.selected && "outline-2 outline-offset-2 outline-primary")}>
        {typeof picture === "string" ? <img src={picture} alt="" loading="lazy" className="size-full object-cover object-[center_20%]" /> : picture}
        {time && <span className={cn(TIME, "absolute right-2 bottom-2 rounded-sm bg-black/72 px-1.5 py-0.5")}>{time}</span>}
      </div>
      {/* Its hit area and its focus ring are the card's. */}
      <Opener {...opens} className={cn("block w-full truncate text-left font-medium after:absolute after:inset-0 after:rounded-lg", FOCUS, "focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-primary")}>
        {title}
      </Opener>
      {children}
      {/* Above the opener's hit area, so they can be pressed. */}
      {actions && <div className="relative z-10 mt-1 flex flex-wrap items-center gap-1">{actions}</div>}
    </li>
  );
}
