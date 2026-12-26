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
}

/**
 * Tells the player where to go at most once a frame (a scrub's pointer moves faster than it paints): the
 * first seek at once, then the latest of those that came while the frame passed. A timer stands in for
 * the frame, as a page in the background has none.
 */
export function frameTeller(target: () => Seekable | null) {
  let pending: number | null = null;
  let waiting = false;
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    waiting = false;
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
    waiting = true;
    raf = requestAnimationFrame(flush);
    timer = setTimeout(flush, 50);
  };
  return {
    tell(at: number) {
      pending = at;
      if (!waiting) flush();
    },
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
  const [teller] = useState(() => frameTeller(() => player.current));
  useEffect(() => teller.stop, [teller]);
  const bounds = useRef({ outerSeconds, loop, shift });
  useLayoutEffect(() => {
    bounds.current = { outerSeconds, loop, shift };
  }, [outerSeconds, loop, shift]);

  const seek = useCallback(
    (frame: number) => {
      const t = frame / fps;
      time.set(t);
      startAt.current = t;
      teller.tell(t + bounds.current.shift);
    },
    [fps, time, teller],
  );

  /** Puts it at a frame of a document still to load: its player starts there, and the one showing keeps its picture until then. */
  const hold = useCallback(
    (frame: number) => {
      teller.stop();
      startAt.current = frame / fps;
      time.set(frame / fps);
    },
    [fps, time, teller],
  );

  /**
   * Shows another frame while the playhead stays where it is: the one at an edge being dragged. The player's times aren't the
   * playhead's until `peek(null)` takes it back there.
   */
  const peeking = useRef<number | null>(null);
  const peek = useCallback(
    (frame: number | null) => {
      if (frame === peeking.current) return;
      peeking.current = frame;
      // A player loaded meanwhile starts there too.
      startAt.current = frame === null ? time.get() : frame / fps;
      teller.tell(startAt.current + bounds.current.shift);
    },
    [fps, time, teller],
  );

  const onTime = useCallback(
    (at: number) => {
      if (peeking.current !== null || teller.hasPending()) return;
      const { outerSeconds, loop, shift } = bounds.current;
      const t = at - shift;
      if (outerSeconds !== null && (t >= outerSeconds - 0.5 / fps || t < -0.25)) return seek(0);
      if (loop && t >= loop.to - 0.5 / fps && t < loop.to + 0.25) {
        // Round to the loop's start and keep playing: HyperFrames' seek pauses the player.
        const from = Math.round(loop.from * fps) / fps;
        time.set(from);
        startAt.current = from;
        teller.stop();
        player.current?.seek(from + shift);
        player.current?.play?.();
        return;
      }
      startAt.current = t;
      time.set(t);
    },
    [fps, seek, time, teller],
  );

  /**
   * Space: pauses a playing player, or plays a paused one. With a loop (a range marked, or a scene gone
   * into) and the playhead outside it or at its end, it plays from the loop's start, so it replays it.
   */
  const toggle = useCallback(() => {
    const p = player.current;
    if (!p?.play || !p.pause) return;
    if (p.paused === false) return p.pause();
    const { loop } = bounds.current;
    const t = time.get();
    if (loop && (t < loop.from || t >= loop.to - 0.5 / fps)) seek(Math.round(loop.from * fps));
    p.play();
  }, [fps, seek, time]);

  /** The player showing now, as HfPlayer hands each one over: what a seek tells. */
  const onPlayer = useCallback((p: Seekable) => {
    player.current = p;
  }, []);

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
  return { playhead, seek, hold, peek, toggle, player: { startAt: playerStartAt, onTime, onPlayer } };
}
