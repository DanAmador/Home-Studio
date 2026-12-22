import { leavesOf } from "@homestudio/contract/scenes";
import { clipRefOf } from "../refs";
import { LibraryError, type Library } from "../library";
import { r3, type CompositionFolders, type CompositionRecord } from "./record";
import { sceneRel } from "./root";

/**
 * A library recording's film in the scenes that play it (prep-recipes#171). The recording keeps one script of its
 * whole film beside it (`Library.filmScript`, `.meta/<file>.film.js`: its rate, picture size, frames and the rows the
 * people module found); a scene that plays it, or any piece of it, loads that script by reference and its own
 * `shots/<slot>/data.js` is one line saying "my data is that film", so every piece of a cut scene shares one parsed
 * film, a retime or a split copies a line and not rows, and a prep that finds people lands in every scene at once.
 */

/** The reference a scene loads a recording's film script by: `refs/library/<folder>/.meta/<file>.film.js`. */
export function filmSrc(recording: string): string {
  const [folder, file] = recording.split("/");
  return `refs/library/${folder}/.meta/${file}.film.js`;
}

/** What a scene's data track says when its film script isn't loaded (a scene restored by Undo without the script tag, or a page that can't reach it): the recording's own rate, size and frames, with no rows. */
export interface OwnFilm {
  fps: number;
  width: number;
  height: number;
  frames: number;
}

/**
 * A recording scene's `shots/<slot>/data.js`: `window.__homestudioData[slot]` is the recording's film, from the script
 * `filmSrc` loads, or `own` when that script isn't there. A page that loads the script before this reads it as the same
 * object for every slot that plays the recording.
 */
export function filmPointer(slot: string, recording: string, own: OwnFilm): string {
  return `window.__homestudioData = window.__homestudioData || {};\nwindow.__homestudioData[${JSON.stringify(slot)}] = (window.__homestudioFilms || {})[${JSON.stringify(recording)}] || ${JSON.stringify({ ...own, rows: [] })};\n`;
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The scene's HTML with its film script loaded just ahead of its data track's, unchanged when it loads it or has no data script. */
export function withFilmScript(html: string, slot: string, recording: string): string {
  const src = filmSrc(recording);
  if (html.includes(`"${src}"`)) return html;
  return html.replace(new RegExp(`([ \\t]*)(<script src="[^"]*\\bshots/${escaped(slot)}/data\\.js"></script>)`), `$1<script src="${src}"></script>\n$1$2`);
}

/**
 * Every scene of the composition that plays a library recording made to load that recording's film: its script made (or
 * found made), its HTML loading it, its data track pointing at it. This corrects the scenes made before the film was shared
 * (their data track says 30 frames a second and no frames, and no rows) and finishes one just added. Inside a change the
 * caller commits: answers how many scene files it rewrote, which are what the change's history holds (a data track is git-ignored).
 */
export async function settleFilmsIn(io: CompositionFolders, library: Library, name: string, record: CompositionRecord): Promise<number> {
  if (record.source) return 0;
  let rewritten = 0;
  for (const { scene } of leavesOf(record.shots)) {
    if (!scene.recording) continue;
    const rel = await sceneRel(io, name, scene.slot);
    const html = await io.store.readText(rel);
    const ref = html ? clipRefOf(html) : null;
    const recording = ref?.startsWith("refs/library/") ? ref.slice("refs/library/".length) : null;
    if (!html || !recording) continue;
    const made = await ensure(library, recording);
    if (!made) continue;
    const next = withFilmScript(html, scene.slot, recording);
    if (next !== html) {
      await io.store.writeText(rel, next);
      rewritten++;
    }
    const data = io.rel(name, `shots/${scene.slot}/data.js`);
    if (!(await io.store.readText(data))?.includes("__homestudioFilms")) {
      const fps = await library.fpsOf(recording);
      await io.store.writeText(data, filmPointer(scene.slot, recording, { fps, width: made.width ?? 0, height: made.height ?? 0, frames: Math.round(r3(made.seconds ?? 0) * fps) }));
    }
  }
  return rewritten;
}

/** The recording's script made, and what the recording is; null for one the library no longer has. */
async function ensure(library: Library, recording: string) {
  try {
    const read = await library.read(recording);
    return read.kind === "video" && !read.missing ? read : null;
  } catch (error) {
    if (error instanceof LibraryError) return null;
    throw error;
  }
}

/**
 * `settleFilmsIn` on its own, in the composition's queue: one follow when a scene file was rewritten, so the log accounts for
 * it and Undo passes over it (it is the engine's, not anyone's change to take back, and an Undo that took it back would see it
 * made again the next time the player reads the composition, clearing Redo), and nothing at all when every scene already loads
 * its film. Run when a composition is opened, rendered or checked, so a scene made before the film was shared is corrected the
 * first time anything plays it.
 */
export function settleFilms(io: CompositionFolders, library: Library, name: string): Promise<void> {
  return io.one(name, async () => {
    const record = await io.record(name).catch(() => null);
    if (!record || record.source || !leavesOf(record.shots).some((l) => l.scene.recording)) return;
    if ((await settleFilmsIn(io, library, name, record)) > 0) await io.edit(name, `Composition: ${name}, its recordings' films by reference`, { follow: true });
  });
}
