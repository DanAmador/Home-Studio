import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { picture, still } from "./media";

/**
 * Thumbnails for the shot grid, cut with ffmpeg and cached under .homestudio/.
 * A 4K clip is too heavy to let the browser open fifty of them for a poster.
 */
export class Thumbnails {
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly cacheDir: string,
    private readonly ffmpeg: string,
    private readonly limit = 3,
  ) {}

  /**
   * The path of a JPEG for `source`, cut `at` seconds in (ignored for stills), or
   * null when ffmpeg isn't there or can't read it. Cached by the source's size and mtime.
   */
  async get(producer: string, id: string, source: string, at: number): Promise<string | null> {
    const info = await stat(source);
    const key = `${producer}/${id.replace(/\//g, "__")}-${info.size}-${Math.floor(info.mtimeMs)}`;
    const out = path.join(this.cacheDir, "thumbs", `${key}.jpg`);
    try {
      await stat(out);
      return out;
    } catch {
      /* not cut yet */
    }
    let job = this.inFlight.get(key);
    if (!job) {
      job = this.cut(source, out, at).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, job);
    }
    return job;
  }

  private async cut(source: string, out: string, at: number | null): Promise<string | null> {
    await this.slot();
    try {
      if (/\.(png|jpe?g|webp|gif|avif|tiff?)$/i.test(source)) await picture(source, out, { within: 640, quality: 80 });
      else {
        // A video: ffmpeg grabs the frame, sharp shrinks it.
        const grab = `${out}.${process.pid}.grab.png`;
        try {
          await still(this.ffmpeg, source, at, grab);
          await picture(grab, out, { within: 640, quality: 80 });
        } finally {
          await rm(grab, { force: true });
        }
      }
      return out;
    } catch {
      return null;
    } finally {
      this.release();
    }
  }

  private slot(): Promise<void> {
    if (this.running < this.limit) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}
