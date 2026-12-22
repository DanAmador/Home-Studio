import { useEffect, useState, type RefObject } from "react";
import { frameAt } from "@/lib/track";
import { useRefElement } from "./useRefElement";

/**
 * The frame a <video> is showing. Frame-locked footage maps time to frame as time × fps, and
 * `requestVideoFrameCallback` reports the presented frame's own media time, so the data track
 * can't drift a frame from the picture the way a `timeupdate` poll would.
 */
export function useVideoFrame(ref: RefObject<HTMLVideoElement | null>, fps: number, frames: number): number {
  const [frame, setFrame] = useState(0);
  const video = useRefElement(ref);

  useEffect(() => {
    if (!video) return;
    const sync = () => setFrame(frameAt(video.currentTime, fps, frames));
    let handle = 0;
    let raf = 0;

    if ("requestVideoFrameCallback" in video) {
      const tick: VideoFrameRequestCallback = (_now, meta) => {
        setFrame(frameAt(meta.mediaTime, fps, frames));
        handle = video.requestVideoFrameCallback(tick);
      };
      handle = video.requestVideoFrameCallback(tick);
    } else {
      const loop = () => {
        sync();
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    }
    // A seek while paused still has to move the playhead.
    video.addEventListener("seeked", sync);
    video.addEventListener("loadeddata", sync);
    sync();
    return () => {
      if (handle && "cancelVideoFrameCallback" in video) video.cancelVideoFrameCallback(handle);
      cancelAnimationFrame(raf);
      video.removeEventListener("seeked", sync);
      video.removeEventListener("loadeddata", sync);
    };
  }, [video, fps, frames]);

  return frame;
}
