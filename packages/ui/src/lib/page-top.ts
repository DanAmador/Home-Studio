import { pageOf, parseHash, projectTabOf } from "@/lib/route";

/**
 * Where the window stands as pages change: a new page opens at its top, and Back and Forward return to where you were.
 * Every visit (an entry of the browser's history) carries a mark in `history.state`: an address that arrives with its mark
 * was visited before, one without is new.
 */
const MARK = "homestudioVisit";
const KEPT = "homestudio:tops";
/** How long Back waits for a page still being read to grow tall enough, and how often it looks. */
const WAIT = 5_000;
const LOOK = 50;
/** The looks in a row the place must hold before it counts as reached: the page may still be redrawn. */
const HOLD = 10;

/** The place an address opens. What only picks or filters on an open page (a clip, an export, a search) is no new place, so it leaves the window be. */
export function placeOf(hash: string): string {
  const route = parseHash(hash);
  const own = route.page === "compositions" ? [route.params.get("project"), projectTabOf(route.params), route.params.get("source")] : [];
  return JSON.stringify([pageOf(route)?.key?.(route) ?? route.page, route.producer, ...own]);
}

const markOf = (): string | undefined => (history.state as Record<string, string> | null)?.[MARK];

const keptTops = (): Record<string, number> => {
  try {
    return JSON.parse(sessionStorage.getItem(KEPT) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
};

/** Scrolls to `top` once the page is tall enough for it; anything the person does meanwhile wins. Returns what stops it. */
function returnTo(top: number): () => void {
  const end = Date.now() + WAIT;
  const acts = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let held = 0;
  const stop = () => {
    clearTimeout(timer);
    for (const act of acts) window.removeEventListener(act, stop, true);
  };
  const look = () => {
    window.scrollTo(0, top);
    held = Math.abs(window.scrollY - top) <= 1 ? held + 1 : 0;
    if (held >= HOLD || Date.now() > end) stop();
    else timer = setTimeout(look, LOOK);
  };
  for (const act of acts) window.addEventListener(act, stop, true);
  look();
  return stop;
}

/** Keeps every visit's place until the returned function is called. The app calls it once. */
export function keepPageTops(): () => void {
  const before = history.scrollRestoration;
  // The browser's own restoring moves the page before it is known which one is being left.
  history.scrollRestoration = "manual";
  const tops = keptTops();
  let made = 0;
  const mark = (id: string) => {
    if (markOf() !== id) history.replaceState({ ...(history.state as object | null), [MARK]: id }, "");
    return id;
  };
  const fresh = () => mark(`${Date.now()}-${made++}`);
  const known = markOf();
  let visit = known ?? fresh();
  let place = placeOf(window.location.hash);
  let stop = known !== undefined ? returnTo(tops[known] ?? 0) : () => {};

  const moved = () => {
    stop();
    stop = () => {};
    // The page being left is still drawn here: this runs before the route's own listeners.
    tops[visit] = window.scrollY;
    const next = placeOf(window.location.hash);
    const same = next === place;
    place = next;
    const back = markOf();
    visit = back ?? fresh();
    if (back !== undefined) stop = returnTo(tops[back] ?? 0);
    else if (!same) window.scrollTo(0, 0);
  };
  // A page that writes its picks into the address (history.replaceState) can drop the mark: a click puts it back before it leads away.
  const remark = () => void mark(visit);
  const leave = () => {
    try {
      sessionStorage.setItem(KEPT, JSON.stringify({ ...tops, [visit]: window.scrollY }));
    } catch {
      // no storage: a reload opens at the top
    }
  };
  window.addEventListener("hashchange", moved, true);
  window.addEventListener("click", remark, true);
  window.addEventListener("pagehide", leave);
  return () => {
    stop();
    history.scrollRestoration = before;
    window.removeEventListener("hashchange", moved, true);
    window.removeEventListener("click", remark, true);
    window.removeEventListener("pagehide", leave);
  };
}
