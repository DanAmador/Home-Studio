/**
 * What HomeStudio puts in every page it films, before the page's own scripts, after Playwright's
 * fake clock. Plain JavaScript source, so nothing a TypeScript transform adds can leak into the page.
 *
 * - Smooth scrolling lands at once, so a scroll is where page time says it is.
 * - `requestAnimationFrame` forwards to the fake clock until the camera opens; from then on its
 *   callbacks wait in a queue that `__homestudio.paint()` runs once per frame, with the frame's
 *   time. The fake clock's own rAF falls on a 16 ms grid, two or three a film frame.
 * - CSS animations, CSS transitions and Web Animations run on the document timeline, not the
 *   clock. `__homestudio.animate()` pauses each one it hasn't seen and seeks every one it has to
 *   page time, so they move 33 or 34 ms a frame like everything else.
 * - No pointer is drawn: the picture stays clean, and the data track's `pointer` is drawn over it by
 *   a composition's cursor cue, so it can be restyled, hidden, or grown with a zoom.
 */
export const HARNESS = String.raw`
(() => {
  if (window.__homestudio) return;
  // A recipe's read() comes through tsx, which may name its functions with __name.
  window.__name = window.__name || ((f) => f);

  const style = () => {
    const s = document.createElement("style");
    s.textContent = "*, *::before, *::after { scroll-behavior: auto !important; }";
    (document.head || document.documentElement).appendChild(s);
  };
  if (document.documentElement) style();
  else document.addEventListener("DOMContentLoaded", style, { once: true });

  const clockRaf = window.requestAnimationFrame.bind(window);
  const clockCancel = window.cancelAnimationFrame.bind(window);
  let manual = false;
  let nextId = 1;
  let queue = new Map();
  window.requestAnimationFrame = (callback) => {
    if (!manual) return clockRaf(callback);
    const id = -(nextId++);
    queue.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (queue.has(id)) queue.delete(id);
    else clockCancel(id);
  };

  // Each animation's start in page time, so its currentTime is page time since then.
  const adopted = new WeakMap();
  const animate = () => {
    const now = performance.now();
    for (const animation of document.getAnimations()) {
      let start = adopted.get(animation);
      if (start === undefined) {
        start = now - (Number(animation.currentTime) || 0);
        adopted.set(animation, start);
        try { animation.pause(); } catch {}
      }
      const at = now - start;
      const end = animation.effect ? animation.effect.getComputedTiming().endTime : Infinity;
      try {
        if (Number.isFinite(end) && at >= end) animation.finish();
        else animation.currentTime = at;
      } catch {}
    }
  };

  window.__homestudio = {
    /** The camera opens: rAF waits for the frames from now on. */
    open() {
      manual = true;
      animate();
    },
    animate,
    /** Runs every rAF callback queued since the last frame, once, with the frame's time. */
    paint() {
      const callbacks = [...queue.values()];
      queue = new Map();
      const now = performance.now();
      for (const callback of callbacks) {
        try { callback(now); } catch (error) { reportError(error); }
      }
    },
  };
})();
`;
