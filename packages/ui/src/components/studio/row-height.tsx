import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useRef } from "react";
import { liveValue, type LiveValue, useLiveSelect } from "@/lib/live-value";

/**
 * The timeline's rows grow into the height it has over, each by its weight, so nothing is left empty under the last
 * one. A row says how low it can be and what share of the rest it takes (`useRowHeight`); `RowFill` measures what is
 * over. With no `RowFill` around it (the recipe page's timeline), or no height over, a row is as low as it can be.
 */

interface RowSize {
  base: number;
  weight: number;
  /** How many rows of this size. */
  count: number;
}

/** How high a row is where one unit of weight is `share` pixels: whole pixels, so its blocks' edges stay sharp. */
export const rowHeight = (base: number, weight: number, share: number): number => Math.floor(base + share * weight);

/** The pixels a unit of weight gets: `room` is what is on screen, `drawn` what everything takes at `share` now. */
export function shareOf(rows: Iterable<RowSize>, share: number, room: number, drawn: number): number {
  let grown = 0;
  let weights = 0;
  for (const { base, weight, count } of rows) {
    grown += count * (rowHeight(base, weight, share) - base);
    weights += count * weight;
  }
  return weights ? Math.max(0, (room - (drawn - grown)) / weights) : 0;
}

interface Fill {
  share: LiveValue<number>;
  join: (row: RowSize) => () => void;
}
const FillContext = createContext<Fill | null>(null);
const NONE = liveValue(0);

/** This row's height: at least `base`, and `weight` shares of the height over. `count`: that many rows of it, none is 0. */
export function useRowHeight(base: number, weight: number, count = 1): number {
  const fill = useContext(FillContext);
  useLayoutEffect(() => (count ? fill?.join({ base, weight, count }) : undefined), [fill, base, weight, count]);
  return useLiveSelect(fill?.share ?? NONE, (share) => rowHeight(base, weight, share));
}

/** The rows inside share the height of the timeline they are in. */
export function RowFill({ children }: { children: ReactNode }) {
  const here = useRef<HTMLSpanElement>(null);
  const { fill, share, rows, changed } = useMemo(() => {
    const share = liveValue(0);
    const rows = new Set<RowSize>();
    const changed = { current: () => {} };
    const join = (row: RowSize) => {
      rows.add(row);
      changed.current();
      return () => {
        rows.delete(row);
        changed.current();
      };
    };
    return { fill: { share, join } satisfies Fill, share, rows, changed };
  }, []);
  useLayoutEffect(() => {
    const scroller = here.current?.closest<HTMLElement>("[data-timeline-scroller]");
    const inner = scroller?.firstElementChild as HTMLElement | null | undefined;
    if (!scroller || !inner) return;
    const measure = () => {
      // While something is carried along the rows none of them moves from under the hand.
      if (scroller.dataset.carrying === undefined) share.set(shareOf(rows, share.get(), scroller.clientHeight, inner.offsetHeight));
    };
    // Rows come and go together: measured once they all have, before the page is painted.
    let asked = false;
    let gone = false;
    changed.current = () => {
      if (asked) return;
      asked = true;
      queueMicrotask(() => {
        asked = false;
        if (!gone) measure();
      });
    };
    measure();
    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const sized = new ResizeObserver(soon);
    sized.observe(scroller);
    sized.observe(inner);
    const carried = new MutationObserver(soon);
    carried.observe(scroller, { attributes: true, attributeFilter: ["data-carrying"] });
    return () => {
      gone = true;
      changed.current = () => {};
      cancelAnimationFrame(frame);
      sized.disconnect();
      carried.disconnect();
    };
  }, [share, rows, changed]);
  return (
    <FillContext.Provider value={fill}>
      <span ref={here} hidden />
      {children}
    </FillContext.Provider>
  );
}
