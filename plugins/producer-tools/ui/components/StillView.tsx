import { useState } from "react";
import type { ShotSummary } from "@homestudio/contract/api";
import type { DataRow } from "@homestudio/contract";
import { mediaUrl } from "@/lib/api";
import { cn } from "@/lib/utils";

type Rect = [number, number, number, number];
const isRect = (v: unknown): v is Rect => Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number");

/**
 * A UI shot is one still plus the rectangles of what is on it. The data track has no time axis
 * here: its one row names the regions (a card, a cell) so a composition can zoom to them.
 */
export function StillView({ shot, rows }: { shot: ShotSummary; rows: DataRow[] | undefined }) {
  const [active, setActive] = useState<string | null>(null);
  const regions = Object.entries((rows?.[0]?.regions ?? {}) as Record<string, unknown>).flatMap(([name, r]) => (isRect(r) ? [{ name, r }] : []));
  const w = shot.width ?? 1;
  const h = shot.height ?? 1;

  return (
    <div className="space-y-5">
      <div className="overflow-hidden rounded-xl border bg-well">
        <div className="relative mx-auto max-h-[62vh]" style={{ aspectRatio: `${w} / ${h}` }}>
          <img src={mediaUrl("still", shot.producer, shot.id, shot.filmedAt)} alt={shot.name} className="absolute inset-0 size-full object-contain" />
          <svg viewBox={`0 0 ${w} ${h}`} className="absolute inset-0 size-full" preserveAspectRatio="xMidYMid meet">
            {regions.map(({ name, r: [x, y, rw, rh] }) => (
              <rect
                key={name}
                x={x}
                y={y}
                width={rw}
                height={rh}
                rx={6}
                fill={active === name ? "var(--primary)" : "transparent"}
                fillOpacity={0.14}
                stroke="var(--primary)"
                strokeWidth={active === name ? 5 : 2}
                strokeOpacity={active === name ? 1 : 0.35}
                vectorEffect="non-scaling-stroke"
                onPointerEnter={() => setActive(name)}
                onPointerLeave={() => setActive(null)}
              />
            ))}
          </svg>
        </div>
      </div>

      <section aria-label="Regions" className="rounded-xl border bg-card/50">
        <div className="flex items-baseline gap-3 border-b px-4 py-2.5">
          <h2 className="legend">Regions</h2>
          <span className="tc text-[10px] text-muted-foreground">{regions.length} on this still, in pixels</span>
        </div>
        {regions.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">This still has no regions in its data.</p>
        ) : (
          <ul className="grid gap-px sm:grid-cols-2 xl:grid-cols-3">
            {regions.map(({ name, r }) => (
              <li
                key={name}
                onPointerEnter={() => setActive(name)}
                onPointerLeave={() => setActive(null)}
                className={cn("flex items-baseline justify-between gap-3 px-4 py-2 transition-colors", active === name && "bg-primary/10")}
              >
                <span className="tc truncate text-[11px] text-foreground/90">{name}</span>
                <span className="tc shrink-0 text-[10px] text-muted-foreground">{r.join(" · ")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
