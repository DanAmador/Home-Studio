import { once } from "node:events";
import type { Writable } from "node:stream";
import { encode } from "@homestudio/engine/media";
import { FPS } from "./camera";

/** The least time a clip's ffmpeg gets: frames arrive as fast as the page films them, which is slower than they play. */
const LEAST_MS = 2 * 3600_000;

/**
 * How long a clip's ffmpeg may run: a minute for each second of the shot when it says how long it is, never less than 2 hours.
 * ponytail: a backstop past the camera's own FilmTimeout, so a hung ffmpeg is stopped; a shot filmed slower than 1/60 of real time past 2 hours would be cut.
 */
export const encoderTimeout = (seconds?: number | null): number => Math.max(LEAST_MS, (seconds ?? 0) * 60_000);

/**
 * One ffmpeg per clip, taking a PNG a frame on its stdin: every PNG is one frame at a constant
 * 30 fps, so the mp4's frame count equals the data track's row count. Run by the media module's
 * `encode`, fed through its pipe: no window on Windows, a time limit, and a stop that ends it whole.
 */
export class Encoder {
  private stdin!: Writable;
  private failed: Error | null = null;
  private readonly stop = new AbortController();
  /** Settles once ffmpeg has exited, `failed` set when it failed. */
  private readonly exited: Promise<void>;

  constructor(ffmpeg: string, file: string, timeoutMs = LEAST_MS) {
    const done = encode(
      ffmpeg,
      [
        "-loglevel", "error", "-y",
        "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
        "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
        "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-g", String(FPS),
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
        "-fps_mode", "cfr", "-r", String(FPS), "-movflags", "+faststart",
        file,
      ],
      // `encode` calls `feed` as it starts ffmpeg, so the pipe is here before the constructor returns; the frames come through `write`.
      { timeoutMs, signal: this.stop.signal, feed: (stdin) => void (this.stdin = stdin) },
    );
    this.exited = done.then(
      () => undefined,
      (error: unknown) => void (this.failed = error instanceof Error ? error : new Error(String(error))),
    );
  }

  async write(png: Buffer): Promise<void> {
    if (this.failed) throw this.error();
    if (!this.stdin.write(png)) await Promise.race([once(this.stdin, "drain"), this.exited]);
    if (this.failed) throw this.error();
  }

  /** Ends the clip and waits for ffmpeg to finish writing it. */
  async close(): Promise<void> {
    this.stdin.end();
    await this.exited;
    if (this.failed) throw this.error();
  }

  /** Stops ffmpeg without a clip. */
  kill(): void {
    this.stdin.destroy();
    this.stop.abort();
  }

  private error(): Error {
    const said = (this.failed?.message ?? "").trim().split("\n").slice(-3).join(" ");
    return new Error(`ffmpeg couldn't write the clip${said ? `: ${said}` : ""}`);
  }
}
