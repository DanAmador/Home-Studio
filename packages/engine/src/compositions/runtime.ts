import { gzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * HyperFrames' runtime for the studio's player document. `@hyperframes/player` looks for `__player` in the
 * iframe a few times and, finding none, injects the runtime from jsDelivr (the version it was built with);
 * that is a CDN round trip and a second or so of polling on every load, and every edit reloads the player.
 * The engine serves the runtime it already depends on, once, under a URL that names its version, and the
 * player document loads it first, so the player finds it at its first look and asks nobody else.
 */

const require = createRequire(import.meta.url);

let found: { url: string; file: string } | null | undefined;

function located(): { url: string; file: string } | null {
  if (found !== undefined) return found;
  try {
    const file = require.resolve("@hyperframes/core/runtime");
    // …/@hyperframes/core/dist/hyperframe.runtime.iife.js: the package's own version names the URL.
    const { version } = require(path.join(path.dirname(file), "..", "package.json")) as { version: string };
    found = { url: `/api/runtime/hyperframes-core-${version}.js`, file };
  } catch {
    found = null;
  }
  return found;
}

/** The URL the runtime is served at, or null when the package isn't there (the player then fetches it as it did). */
export const runtimeUrl = (): string | null => located()?.url ?? null;

let body: Promise<{ plain: Buffer; gzip: Buffer }> | null = null;

/** The runtime's source, and it compressed, made once: half a megabyte of script is a second on a slow link. */
export async function runtimeSource(): Promise<{ plain: Buffer; gzip: Buffer } | null> {
  const at = located();
  if (!at) return null;
  body ??= readFile(at.file)
    .then((plain) => ({ plain, gzip: gzipSync(plain) }))
    .catch((error: unknown) => {
      body = null;
      throw error;
    });
  return body;
}

/** A document that already carries the runtime (a brought-in project's own, or one HyperFrames' tools wrote in). */
export const hasRuntime = (html: string): boolean => /hyperframe\.runtime|__hyperframeRuntime|hyperframes-preview-runtime/.test(html);

/**
 * Keeps a clip's film from loading until the runtime comes near it. A browser starts on every `<video>` the moment it is in the
 * page, and the runtime loads every one that doesn't say how long it plays, to learn it: 300 clips of one recording froze the whole
 * studio for seconds (editor-by-hand 845). So each is told to wait, and that it plays to the end of its scene (whose length the
 * runtime keeps under a name of its own once it is in the page). Only HomeStudio's own clips: another project's film may have no
 * scene that says. And only past the first 40 films: that many load at once without a hitch, and then a picture is there the moment
 * it is gone to, on opening too.
 */
export const FILMS_WAIT = `<script>new MutationObserver(function (all) {
  if (!all.some(function (m) { return m.addedNodes.length; })) return;
  if (document.getElementsByTagName("video").length <= 40) return;
  document.querySelectorAll("[data-hs-slot] video:not([preload]):not([data-duration])").forEach(function (film) {
    var slot = film.closest("[data-hs-slot]").getAttribute("data-hs-slot"), seconds = 0;
    for (var at = film.parentElement; at; at = at.parentElement) if (at.getAttribute("data-composition-id") === slot) seconds = Math.max(seconds, parseFloat(at.getAttribute("data-hf-authored-duration") || at.getAttribute("data-duration")) || 0);
    seconds -= parseFloat(film.getAttribute("data-start")) || 0;
    if (!(seconds > 0)) return;
    film.setAttribute("data-duration", String(seconds));
    film.preload = "none";
  });
}).observe(document, { childList: true, subtree: true });</script>`;
