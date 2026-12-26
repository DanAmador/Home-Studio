import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { liveValue, type LiveValue } from "@/lib/live-value";

/** The playhead, in seconds of the composition edited: `get()` where it's read when acting, a subscription where it's shown. */
export type Playhead = LiveValue<number>;

/** What a seek tells: the player showing, as HfPlayer hands each one over. */
export interface Seekable {
  seek(t: number): void;
  /** What Space asks of it, when it has them (HfPlayer's does). */
  play?(): void;
  pause?(): void;
  paused?: boolean;
  /** How fast it plays: 1 is as it is. */
  playbackRate?: number;
  /** HfPlayer's says "play", "pause" and "ended". */
  addEventListener?(type: string, listener: () => void): void;
}

/** The fastest J and L go, in times as fast. */
const FASTEST = 8;
/** How fast to play after J (`way` -1) or L (1) at `now`, below 0 playing back: twice as fast the same way, else at 1. */
export const faster = (now: number, way: 1 | -1): number => (Math.sign(now) === way ? way * Math.min(FASTEST, Math.abs(now) * 2) : way);

/**
 * Tells the player where to go at most once a frame (a scrub's pointer moves faster than it paints): the
 * first seek at once, then the latest of those that came while the frame passed. A timer stands in for
 * the frame, as a page in the background has none.
 *
 * `soon` lets the page paint first: a long show's player takes up to a quarter of a second to go somewhere, and the line is
 * where it was clicked by then.
 */
export function frameTeller(target: () => Seekable | null) {
  let pending: number | null = null;
  let waiting = false;
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let painted: ReturnType<typeof setTimeout> | undefined;
  /** Whether what's pending waits for the paint, not only for the frame. */
  let afterPaint = false;
  const cancel = () => {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    clearTimeout(painted);
    waiting = afterPaint = false;
  };
  const stop = () => {
    cancel();
    pending = null;
  };
  const flush = () => {
    cancel();
    if (pending === null) return;
    const at = pending;
    pending = null;
    target()?.seek(at);
    wait(50);
  };
  const wait = (atMost: number) => {
    waiting = true;
    raf = requestAnimationFrame(() => {
      if (afterPaint) painted = setTimeout(flush);
      else flush();
    });
    timer = setTimeout(flush, atMost);
  };
  return {
    tell(at: number) {
      pending = at;
      if (!waiting) flush();
    },
    soon(at: number) {
      pending = at;
      afterPaint = true;
      if (!waiting) wait(100);
    },
    /** Tells what's pending at once: before it plays, as a seek pauses it. */
    flush: () => pending !== null && flush(),
    hasPending: () => pending !== null,
    stop,
  };
}

/**
 * The composition studio's playhead: where it is, in seconds of the composition edited, how the page sends
 * it somewhere, and what the player is told. Inside a composition another holds (HomeStudio#115) the
 * player plays the open one, so what it's told is `shift` later, and playing past what the edited one
 * plays there goes round to its start again; inside a scene (`loop`), playing past the scene's end goes
 * round to its start. The playhead is a live value, not state, and a seek tells the player itself
 * (`frameTeller`): moving it renders only what shows it, never the page holding it.
 */
export function usePlayhead({ fps, shift, outerSeconds, loop }: { fps: number; shift: number; outerSeconds: number | null; loop: { from: number; to: number } | null }) {
  const [time] = useState(() => liveValue(0));
  const startAt = useRef(0);
  const player = useRef<Seekable | null>(null);
  /** Whether it plays, forward or back: what the timeline follows. A loop going round is no new play. */
  const [playing] = useState(() => liveValue(false));
  const listened = useRef(new WeakSet<Seekable>());
  const wrapping = useRef(false);
  /** How fast Space plays: what the speed under the picture says. J and L go faster from there, until the next play. */
  const pace = useRef(1);
  const [teller] = useState(() => frameTeller(() => player.current));
  useEffect(() => teller.stop, [teller]);
  const bounds = useRef({ outerSeconds, loop, shift });
  useLayoutEffect(() => {
    bounds.current = { outerSeconds, loop, shift };
  }, [outerSeconds, loop, shift]);

  /** Playing back, which the player can't: how fast (below 0), and the frame asked for that goes on with it. */
  const back = useRef<{ speed: number; raf: number } | null>(null);
  const stopBack = useCallback(() => {
    if (back.current) cancelAnimationFrame(back.current.raf);
    if (back.current) playing.set(false);
    back.current = null;
  }, [playing]);
  useEffect(() => stopBack, [stopBack]);

  const go = useCallback(
    (frame: number, how: "tell" | "soon" = "tell") => {
      const t = frame / fps;
      time.set(t);
      startAt.current = t;
      teller[how](t + bounds.current.shift);
    },
    [fps, time, teller],
  );
  const seek = useCallback(
    (frame: number) => {
      stopBack();
      // HyperFrames' seek pauses the player without saying so.
      playing.set(false);
      go(frame, "soon");
    },
    [stopBack, go, playing],
  );

  /** Puts it at a frame of a document still to load: its player starts there, and the one showing keeps its picture until then. */
  const hold = useCallback(
    (frame: number) => {
      stopBack();
      teller.stop();
      playing.set(false);
      startAt.current = frame / fps;
      time.set(frame / fps);
    },
    [fps, time, teller, stopBack, playing],
  );

  /**
   * Shows another frame while the playhead stays where it is: the one at an edge being dragged. The player's times aren't the
   * playhead's until `peek(null)` takes it back there.
   */
  const peeking = useRef<number | null>(null);
  const peek = useCallback(
    (frame: number | null) => {
      if (frame === peeking.current) return;
      stopBack();
      peeking.current = frame;
      // A player loaded meanwhile starts there too.
      startAt.current = frame === null ? time.get() : frame / fps;
      teller.tell(startAt.current + bounds.current.shift);
    },
    [fps, time, teller, stopBack],
  );

  const onTime = useCallback(
    (at: number) => {
      if (back.current || peeking.current !== null || teller.hasPending()) return;
      const { outerSeconds, loop, shift } = bounds.current;
      const t = at - shift;
      if (outerSeconds !== null && (t >= outerSeconds - 0.5 / fps || t < -0.25)) return seek(0);
      if (loop && t >= loop.to - 0.5 / fps && t < loop.to + 0.25) {
        // Round to the loop's start and keep playing: HyperFrames' seek pauses the player.
        const from = Math.round(loop.from * fps) / fps;
        time.set(from);
        startAt.current = from;
        teller.stop();
        wrapping.current = true;
        player.current?.seek(from + shift);
        player.current?.play?.();
        wrapping.current = false;
        return;
      }
      // Stopped by its own scrubber, which says nothing either.
      if (!wrapping.current && player.current?.paused === true) playing.set(false);
      startAt.current = t;
      time.set(t);
    },
    [fps, seek, time, teller, playing],
  );

  /**
   * Space: pauses a playing player, or plays a paused one. With a loop (a range marked, or a scene gone
   * into) and the playhead outside it or at its end, it plays from the loop's start, so it replays it.
   */
  const toggle = useCallback(() => {
    const p = player.current;
    if (!p?.play || !p.pause) return;
    if (back.current) return stopBack();
    if (p.paused === false) {
      p.pause();
      p.playbackRate = pace.current;
      return;
    }
    p.playbackRate = pace.current;
    const { loop } = bounds.current;
    const t = time.get();
    if (loop && (t < loop.from || t >= loop.to - 0.5 / fps)) go(Math.round(loop.from * fps));
    teller.flush();
    p.play();
  }, [fps, go, time, stopBack, teller]);

  /** J, K and L: plays back (-1) or on (1), twice as fast on each press the same way, or stops (0). */
  const shuttle = useCallback(
    (way: -1 | 0 | 1) => {
      const p = player.current;
      if (!p?.play || !p.pause) return;
      const now = back.current?.speed ?? (p.paused === false ? (p.playbackRate ?? 1) : 0);
      stopBack();
      if (way === 1) {
        if (now <= 0) toggle();
        p.playbackRate = faster(now, 1);
        return;
      }
      if (now > 0) p.pause();
      p.playbackRate = pace.current;
      if (way === 0) return;
      const speed = faster(now, -1);
      const { loop } = bounds.current;
      let at = time.get();
      // Inside the range or the scene it plays round, it stops at its start.
      const first = loop && at > loop.from ? loop.from : 0;
      let last = performance.now();
      const tick = (t: number) => {
        at = Math.max(first, at + (speed * Math.max(0, t - last)) / 1000);
        last = t;
        const frame = Math.round(at * fps);
        if (frame !== Math.round(time.get() * fps)) go(frame);
        back.current = at > first ? { speed, raf: requestAnimationFrame(tick) } : null;
        if (!back.current) playing.set(false);
      };
      back.current = { speed, raf: requestAnimationFrame(tick) };
      playing.set(true);
    },
    [fps, go, time, toggle, stopBack, playing],
  );

  /** Plays at `speed` from now on, going at it at once if it's playing. */
  const setPace = useCallback((speed: number) => {
    pace.current = speed;
    if (player.current) player.current.playbackRate = speed;
  }, []);

  /** The player showing now, as HfPlayer hands each one over: what a seek tells. */
  const onPlayer = useCallback((p: Seekable) => {
    // One that takes over while it plays goes on as fast.
    if (player.current && player.current !== p) p.playbackRate = player.current.playbackRate ?? 1;
    player.current = p;
    if (!listened.current.has(p)) {
      listened.current.add(p);
      // Only the one showing is heard: the one it replaced may still pause as it goes.
      const hear = (on: boolean) => () => player.current === p && !back.current && playing.set(on);
      p.addEventListener?.("play", hear(true));
      p.addEventListener?.("pause", hear(false));
      p.addEventListener?.("ended", hear(false));
    }
  }, [playing]);

  // Where a new player starts: the open composition's time, `shift` on from the edited one's.
  const playerStartAt = useMemo(
    () => ({
      get current() {
        return startAt.current + shift;
      },
      set current(v: number) {
        startAt.current = v - shift;
      },
    }),
    [shift],
  );

  const playhead: Playhead = time;
  return { playhead, playing, seek, hold, peek, toggle, shuttle, setPace, player: { startAt: playerStartAt, onTime, onPlayer } };
}
