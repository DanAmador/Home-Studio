import { useCallback, useEffect, useState, type RefObject } from "react";
import { frameAt } from "@/lib/track";
import { useVideoFrame } from "./useVideoFrame";
import { useRefElement } from "./useRefElement";

export const RATES = [0.25, 0.5, 1, 2] as const;

/** Drives a frame-locked clip by frame number: what the data track needs, which a plain <video> doesn't offer. */
export function usePlayer(ref: RefObject<HTMLVideoElement | null>, fps: number, frames: number) {
  const frame = useVideoFrame(ref, fps, frames);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  // The clip mounts once its shot has loaded, after this hook's first effects: they follow the element, not the ref.
  const video = useRefElement(ref);

  useEffect(() => {
    if (!video) return;
    const sync = () => setPlaying(!video.paused && !video.ended);
    for (const e of ["play", "pause", "ended"]) video.addEventListener(e, sync);
    sync();
    return () => {
      for (const e of ["play", "pause", "ended"]) video.removeEventListener(e, sync);
    };
  }, [video]);

  useEffect(() => {
    if (video) video.loop = loop;
  }, [video, loop]);
  useEffect(() => {
    if (video) video.playbackRate = rate;
  }, [video, rate]);

  const seek = useCallback(
    (target: number) => {
      const video = ref.current;
      if (!video) return;
      const clamped = Math.min(Math.max(0, Math.round(target)), Math.max(0, frames - 1));
      // A quarter frame in: the picture is frame N, and frameAt still reads N back.
      video.currentTime = (clamped + 0.25) / fps;
    },
    [ref, fps, frames],
  );

  const step = useCallback(
    (by: number) => {
      const video = ref.current;
      if (!video) return;
      video.pause();
      seek(frameAt(video.currentTime, fps, frames) + by);
    },
    [ref, fps, frames, seek],
  );

  const toggle = useCallback(() => {
    const video = ref.current;
    if (!video) return;
    if (video.paused) void video.play();
    else video.pause();
  }, [ref]);

  return { frame, playing, loop, setLoop, rate, setRate, seek, step, toggle };
}

export type Player = ReturnType<typeof usePlayer>;
