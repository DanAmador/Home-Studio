import { useEffect, useState } from "react";

/**
 * A still from a video, taken once and kept: what a clip's block on the timeline shows, so a brought-in project's scenes
 * don't each open their file as a video element to draw one frame. A frame is the browser's own (a hidden video seeked and
 * drawn on a canvas), a couple at a time; `null` says none could be taken (the page then shows the video as it did).
 */

/** Takes the frame at `at` seconds of the video at `src`, as an object URL; null when it can't. */
export type GrabFrame = (src: string, at: number, key?: string) => Promise<string | null>;

export interface Posters {
  /** The frame as it's known now: its URL, null when it can't be taken, undefined when it isn't taken yet. */
  peek: (src: string, stamp?: string | number | null) => string | null | undefined;
  /** The frame, taken now or when a place is free. One request for a source however often it's asked. */
  get: (src: string, at?: number, stamp?: string | number | null) => Promise<string | null>;
}

/** The browser's Cache Storage as the posters use it. */
export type PosterCache = Pick<Cache, "keys" | "match" | "put">;
const SRC = "x-poster-src";

/** Every frame kept in `cache`, as an object URL by the source it was taken from. */
export async function readCache(cache: PosterCache, toUrl: (b: Blob) => string = (b) => URL.createObjectURL(b)): Promise<Map<string, string>> {
  const kept = new Map<string, string>();
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    const src = res?.headers.get(SRC);
    if (res && src) kept.set(src, toUrl(await res.blob()));
  }
  return kept;
}

/** How many frames are kept, in memory and in the cache: the least recently used go first. */
export const KEEP = 300;

/** A frame's key: its source, and the file's stamp (its modified time or size) when the caller knows one, so a file replaced under the same URL is taken again. */
export const keyOf = (src: string, stamp?: string | number | null): string => (stamp === undefined || stamp === null || stamp === "" ? src : `${src}#stamp=${stamp}`);

/** Keeps a frame under `key` in `cache`, for the next load, and drops the oldest past `keep`. */
export async function writeCache(cache: PosterCache & Partial<Pick<Cache, "delete">>, key: string, blob: Blob, keep = KEEP) {
  await cache.put(key, new Response(blob, { headers: { [SRC]: key, "content-type": blob.type } }));
  if (!cache.delete) return;
  const keys = await cache.keys();
  // `keys` is in insertion order: the oldest first. A key put again is moved to the end by delete-then-put.
  for (const req of keys.slice(0, Math.max(0, keys.length - keep))) await cache.delete(req);
}

/**
 * Posters taking at most `limit` frames at once, each source once, whatever `grab` is. `kept` are the frames of an earlier load
 * (`readCache`): they're peeked as soon as they're read, and a source among them is never grabbed again.
 */
export function makePosters(grab: GrabFrame, limit = 4, kept?: Promise<Map<string, string>>, keep = KEEP, release: (url: string) => void = (u) => URL.revokeObjectURL(u)): Posters {
  const map = new Map<string, string | null>();
  // A Map in recency order: reading moves a key to the end, setting past `keep` lets go of the first (and its object URL).
  const done = {
    has: (k: string) => map.has(k),
    get: (k: string) => {
      const v = map.get(k);
      if (v !== undefined) {
        map.delete(k);
        map.set(k, v);
      }
      return v;
    },
    set: (k: string, v: string | null) => {
      map.delete(k);
      map.set(k, v);
      while (map.size > keep) {
        const [old, url] = map.entries().next().value!;
        map.delete(old);
        if (url) release(url);
      }
    },
  };
  let hydrated = !kept;
  const hydrate = kept?.then((m) => {
    for (const [src, url] of m) if (!done.has(src)) done.set(src, url);
    hydrated = true;
  });
  const asked = new Map<string, Promise<string | null>>();
  const waiting: (() => void)[] = [];
  let running = 0;
  const next = () => {
    while (running < limit && waiting.length > 0) waiting.shift()!();
  };
  return {
    peek: (src, stamp) => done.get(keyOf(src, stamp)),
    get(srcOnly, at = 0.4, stamp) {
      const src = keyOf(srcOnly, stamp);
      if (done.has(src)) return Promise.resolve(done.get(src)!);
      let p = asked.get(src);
      if (!p) {
        p = new Promise<string | null>((resolve) => {
          const start = () => {
            if (done.has(src)) return resolve(done.get(src)!);
            waiting.push(() => {
              running++;
              grab(srcOnly, at, src)
                .catch(() => null)
                .then((url) => {
                  done.set(src, url);
                  running--;
                  resolve(url);
                  next();
                });
            });
            next();
          };
          if (hydrated) start();
          else void hydrate!.catch(() => {}).then(start);
        });
        asked.set(src, p);
      }
      return p;
    },
  };
}

/** One frame of a video, by a hidden video element and a canvas; gives up after `TIMEOUT` ms. */
const TIMEOUT = 20_000;
export const grabFrame: GrabFrame = (src, at, key) =>
  new Promise((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const finish = (url: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolve(url);
    };
    const timer = setTimeout(() => finish(null), TIMEOUT);
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    video.onerror = () => finish(null);
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(at, Math.max(0, (video.duration || at) / 2));
    };
    video.onseeked = () => {
      try {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!w || !h) return finish(null);
        const scale = Math.min(1, 240 / h, 480 / w);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            if (blob && cache) void cache.then((c) => c && writeCache(c, key ?? src, blob)).catch(() => {});
            finish(blob ? URL.createObjectURL(blob) : null);
          },
          "image/jpeg",
          0.7,
        );
      } catch {
        finish(null);
      }
    };
    video.src = src;
  });

/** The cache of frames, or null where the browser has none (a private window, a page not served securely): then frames live for the page only. */
const cache: Promise<PosterCache | null> | null = typeof caches === "undefined" ? null : caches.open("homestudio-posters").catch(() => null);
const posters = makePosters(grabFrame, 4, cache ? cache.then((c) => (c ? readCache(c) : new Map<string, string>())).catch(() => new Map<string, string>()) : undefined);

/** The still of the video at `src`: undefined while it's taken, null if it can't be, else an image's URL. While `!enabled`, only a frame already kept is returned and `src` is not fetched. */
export function usePoster(src: string, enabled = true, stamp?: string | number | null): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(() => posters.peek(src, stamp));
  useEffect(() => {
    let live = true;
    setUrl(posters.peek(src, stamp));
    if (enabled) void posters.get(src, undefined, stamp).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [src, enabled, stamp]);
  return url;
}
