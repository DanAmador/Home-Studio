import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

/**
 * A block of a long list that is drawn only while it is near the scroller's view: a list of thousands of lines (the Script,
 * the running text of a transcript) costs the page its nodes and its renders for every one of them otherwise. Out of view it is
 * an empty box as high as it last was (its height as it left the view, or `estimate` until it has been seen), so the
 * scrollbar and the places of what's drawn stay where they were. `keep` draws it wherever it is (it holds the line being
 * followed, or what's picked); `eager` is its first draw, before the scroller says what's in view.
 */
export function LazyBlock({ id, root, estimate, keep, eager, heights, children }: { id: string; root: RefObject<HTMLElement | null>; estimate: number; keep?: boolean; eager?: boolean; heights: Map<string, number>; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(!!eager);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return setNear(true);
    const watch = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (!last) return;
        // Its height as it goes out of view, which the empty box then keeps.
        if (!last.isIntersecting && el.firstElementChild) heights.set(id, el.offsetHeight);
        setNear(last.isIntersecting);
      },
      { root: root.current, rootMargin: "700px 0px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [id, root, heights]);
  const shown = near || !!keep;
  return (
    <div ref={box} data-lazy-block={id} style={shown ? undefined : { height: heights.get(id) ?? estimate }}>
      {shown ? children : null}
    </div>
  );
}
