/**
 * The films in the document a player shows, read from that document and not from the composition as the page has it: while an
 * edit is saved, or the next player loads, the two differ, and a time of the one is another clip in the other.
 */

const FRAME = 1 / 30;

/** Something in the document: when it plays, in seconds of the whole document. */
interface Place {
  start: number;
  end: number;
}

const HOST = "[data-composition-id]";
export const documentOf = (iframe: HTMLIFrameElement | null | undefined): Document | null => {
  try {
    return iframe?.contentDocument ?? null;
  } catch {
    return null;
  }
};
const numberOf = (el: Element, ...names: string[]): number | null => {
  for (const name of names) {
    const value = Number.parseFloat(el.getAttribute(name) ?? "");
    if (Number.isFinite(value)) return value;
  }
  return null;
};

/** When an element plays: its own times within those of each scene it is in. */
function placeOf(el: Element): Place {
  let [start, end] = [0, Number.POSITIVE_INFINITY];
  for (let at: Element | null = el; at; at = at.parentElement) {
    const from = numberOf(at, "data-start");
    if (from === null) continue;
    const seconds = numberOf(at, "data-hf-authored-duration", "data-duration") ?? Number.POSITIVE_INFINITY;
    [start, end] = [from + Math.max(0, start), from + Math.min(seconds, end)];
  }
  return { start, end };
}

const rateOf = (film: Element) => numberOf(film, "data-playback-rate") || 1;
const headOf = (film: Element) => numberOf(film, "data-media-start") ?? 0;

type Film = Place & { film: HTMLVideoElement };

/** Every film in the document, and when it plays. */
export const filmsIn = (iframe: HTMLIFrameElement | null | undefined): Film[] => [...(documentOf(iframe)?.querySelectorAll("video") ?? [])].map((film) => ({ film, ...placeOf(film) }));

/** Those playing at this second of the document, and the second of its own each is at. */
export function playingAt(films: Film[], time: number): { film: HTMLVideoElement; second: number }[] {
  return films.flatMap(({ film, start, end }) => {
    return time > start - FRAME / 2 && time < end - FRAME / 2 ? [{ film, second: headOf(film) + Math.max(0, time - start) * rateOf(film) }] : [];
  });
}

/** Where a clip is in the document, with its footage when it is that and nothing more; null for one it doesn't hold. */
export function clipInDocument(iframe: HTMLIFrameElement | null | undefined, slot: string): (Place & { footage: { film: HTMLVideoElement; head: number; rate: number } | null }) | null {
  const host = documentOf(iframe)?.querySelector(`[data-composition-id="${CSS.escape(slot)}"]`);
  if (!host) return null;
  const films = host.querySelectorAll("video");
  const film = films.length === 1 && !numberOf(films[0]!, "data-start") ? films[0]! : null;
  return { ...placeOf(host), footage: film && { film, head: headOf(film), rate: rateOf(film) } };
}

/** Winds a film to this second of it. The player's next seek takes it back to where the document has it. */
export function windTo(film: HTMLVideoElement, second: number): void {
  if (Math.abs(film.currentTime - second) > 1e-3) film.currentTime = second;
}

/**
 * After every seek of a film in this document, asks for its frame until the one it was taken to is on the screen. Chromium can leave
 * out that last paint when one seek follows another closely: the film says it is there, and the picture stays at the frame before
 * (Escape in a trim, about 1 time in 35). It never does while a frame is asked for.
 */
export function paintSeeks(doc: Document | null | undefined): void {
  const asking = new WeakSet<HTMLVideoElement>();
  doc?.addEventListener(
    "seeking",
    (e) => {
      const film = e.target as HTMLVideoElement;
      if (film.tagName !== "VIDEO" || !film.requestVideoFrameCallback || asking.has(film)) return;
      asking.add(film);
      const seen = (_: number, frame: { mediaTime: number }) => {
        if (film.paused && (film.seeking || Math.abs(frame.mediaTime - film.currentTime) > 1.5 * FRAME)) film.requestVideoFrameCallback(seen);
        else asking.delete(film);
      };
      film.requestVideoFrameCallback(seen);
    },
    // A film's events don't bubble.
    true,
  );
}

const visibility = (el: Element) => el.ownerDocument.defaultView?.getComputedStyle(el).visibility;

/**
 * Films kept painted though their clip isn't showing, too faint to see: one the browser hasn't painted is black for a frame
 * when the player goes to its clip.
 */
export class PaintedFilms {
  private kept = new Map<HTMLVideoElement, { opacity: string; painted: boolean; loadedAt: number | null }>();

  /** Keeps it painted, wound to `second` when that begins; true once going to its clip shows a picture at once. */
  keep(film: HTMLVideoElement, second: number): boolean {
    const host = film.closest(HOST);
    if (host && visibility(host) === "visible") {
      this.let(film, true);
      return true;
    }
    let state = this.kept.get(film);
    if (!state) {
      const begun = { opacity: film.style.opacity, painted: false, loadedAt: null };
      state = begun;
      this.kept.set(film, state);
      // One the player hasn't come to yet isn't loaded before it's asked for.
      if (film.readyState === film.HAVE_NOTHING) {
        film.preload = "auto";
        if (film.networkState !== film.NETWORK_LOADING) film.load();
      }
      windTo(film, second);
      // Loaded isn't painted: the browser says when it has put a frame of it on the screen.
      film.requestVideoFrameCallback(() => (begun.painted = true));
    }
    // The player hides it again whenever it draws the document.
    if (film.style.opacity !== "0.01") film.style.opacity = "0.01";
    if (film.style.visibility !== "visible" || !film.style.getPropertyPriority("visibility")) film.style.setProperty("visibility", "visible", "important");
    if (film.readyState < film.HAVE_CURRENT_DATA || film.seeking) state.loadedAt = null;
    else state.loadedAt ??= performance.now();
    // Asked again a frame later at the soonest; a film already on this frame may have no other to paint.
    const since = state.loadedAt === null ? 0 : performance.now() - state.loadedAt;
    return since > 0 && (state.painted || since > 250);
  }

  /** No longer kept: left visible for the player just about to go there, or hidden. */
  let(film: HTMLVideoElement, visible: boolean): void {
    const state = this.kept.get(film);
    if (!state) return;
    this.kept.delete(film);
    film.style.opacity = state.opacity;
    if (!visible) film.style.setProperty("visibility", "hidden", "important");
  }

  /** Only these are kept on; none of them, every one is let go. */
  only(films: Iterable<HTMLVideoElement>): void {
    const on = new Set(films);
    for (const film of [...this.kept.keys()]) if (!on.has(film)) this.let(film, false);
  }
}
