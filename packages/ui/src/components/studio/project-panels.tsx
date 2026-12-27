import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import "@hyperframes/player";
import { ArrowUpRight, ChevronRight, Clapperboard, Film, MoreHorizontal, Play, RotateCcw } from "lucide-react";
import { ShipsBadge, useDelivery, useSetDelivery } from "../composition/delivery";
import type { CompositionDetail, DeterminismReport, FilmJob, LinkedFootage, PlayerDocument, Refilm, RenderQuality, RenderRecord, TimeRange } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RunStart } from "@/components/workflows/RunStart";
import { compositionInputs } from "@/components/workflows/RunOnComposition";
import { api, explain, retryReach } from "@/lib/api";
import { useStudio } from "./studio-context";
import { describeJob, problemsOf, recordJob, skippedSaid } from "@/lib/films";
import { bytes, FORMATS, relativeTime } from "@/lib/format";
import { exportError, splitFormat } from "@/lib/exports";
import { languageName } from "@/lib/language-name";
import { exportsHref, runExportsHref } from "@/lib/route";
import { cn } from "@/lib/utils";
import { clock } from "./script-lines";
import { FPS } from "./composition-helpers";
import { documentOf, paintSeeks } from "./films";
import { pickable } from "@/components/workflows/graph";

/**
 * A composition's own panels, moved here from its old page: its HyperFrames player, where a brought-in
 * one came from, its footage and the cases it's filmed from, the same-twice check, and its renders.
 */

/** The `<hyperframes-player>` element, as far as HomeStudio uses it. */
export type PlayerElement = HTMLElement & { seek(t: number): void; play(): void; pause(): void; currentTime: number; paused: boolean; muted: boolean; iframeElement: HTMLIFrameElement | null };

/** How long a new player may take to paint before it's shown anyway: a composition that never settles still replaces the old one. */
const PAINT_WAIT = 6000;
/** How long a swapped-in player is given to paint the moment it was taken to. */
const SEEK_PAINT = 80;
/** How close a reported time must be to the sought moment to count as landed (one frame, with float slack). */
const SEEK_TOLERANCE = 1 / FPS + 1e-6;
/** How long to hold out stale times after a seek before giving up so the playhead can never freeze. */
const SEEK_SETTLE_WAIT = 1000;

/**
 * A sound played to the end of its file reads as having all its data, as Chrome has it. Firefox says
 * HAVE_CURRENT_DATA, and HyperFrames' runtime (0.8.106) holds the clock for a paused sound inside its
 * clip with less than HAVE_FUTURE_DATA, as if it were still loading; a sound that runs out a moment
 * before its clip does (its element plays a little ahead of the clock) stopped the player there for good.
 */
function endedMediaIsLoaded(win: Window | null | undefined) {
  const media = (win as (Window & typeof globalThis) | null | undefined)?.HTMLMediaElement;
  const own = media && Object.getOwnPropertyDescriptor(media.prototype, "readyState");
  if (!media || !own?.get || own.get.name === "endedReadyState") return;
  const read = own.get;
  Object.defineProperty(media.prototype, "readyState", {
    ...own,
    get: function endedReadyState(this: HTMLMediaElement) {
      const state = read.call(this) as number;
      return this.ended && state < media.HAVE_FUTURE_DATA ? media.HAVE_ENOUGH_DATA : state;
    },
  });
}

/**
 * HyperFrames' controls are one row under the picture, as wide as it is: under a tall picture they don't fit, and the speed
 * button is cut off. A narrow player closes them up, then leaves out the time (the timeline shows it) and its own full screen
 * button (F does that), and narrower still the sound button, so what's left is inside it.
 */
const NARROW_CONTROLS = `
  :host { container-type: inline-size; }
  @container (max-width: 360px) { .hfp-controls.hfp-controls { gap: 6px; padding: 8px 6px; } }
  @container (max-width: 300px) { .hfp-controls .hfp-time, .hfp-controls .hfp-fullscreen-btn { display: none; } }
  @container (max-width: 180px) { .hfp-controls .hfp-volume-wrap { display: none; } }
`;

/**
 * The composition's HyperFrames player; it reports its time as it plays. A new src (an edit, Claude's
 * or the owner's) loads a second player beneath the one showing, takes it to the same moment, and
 * swaps them once its picture is painted, so the monitor never goes black while the project reloads.
 */
export function HfPlayer({
  src,
  width,
  height,
  size,
  onTime,
  header,
  safe,
  startAt,
  onPlayer,
  bare,
}: {
  src: string;
  width: number;
  height: number;
  size?: { w: number; h: number };
  onTime: (t: number) => void;
  header?: ReactNode;
  /** Draws HyperFrames Studio's safe boxes over the picture: action-safe 90%, title-safe 80%. Never part of the composition. */
  safe?: boolean;
  /** Where a new player starts, once it's ready: the playhead the last one left, so a switch of format keeps the moment. */
  startAt?: { current: number };
  /** The player showing now, once it's ready, and each one that takes over from it: what reads the composition's live timeline, and what a seek tells (usePlayhead). */
  onPlayer?: (player: PlayerElement) => void;
  /** Leaves HyperFrames' own controls out: the caller draws its own (the cuts page counts the cut's time, not the show's). */
  bare?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const player = useRef<PlayerElement | null>(null);
  const latest = useRef({ onTime, onPlayer, startAt });
  latest.current = { onTime, onPlayer, startAt };
  useEffect(() => {
    const host = box.current;
    if (!host) return;
    const el = document.createElement("hyperframes-player") as PlayerElement;
    el.setAttribute("src", src);
    el.setAttribute("width", String(width));
    el.setAttribute("height", String(height));
    if (!bare) el.setAttribute("controls", "");
    // The speed button shows "1x" but is named "Playback speed": someone asking for it by what they see would miss it.
    const speed = el.shadowRoot?.querySelector(".hfp-speed-btn");
    speed?.removeAttribute("aria-label");
    speed?.setAttribute("title", "Playback speed");
    const narrow = document.createElement("style");
    narrow.textContent = NARROW_CONTROLS;
    el.shadowRoot?.appendChild(narrow);
    Object.assign(el.style, { display: "block", position: "absolute", inset: "0", width: "100%", height: "100%", zIndex: "0" });
    const at = () => latest.current.startAt?.current ?? 0;
    // Until it's ready, a player's time is its own 0, not the playhead. Once ready, any seek (at ready,
    // on swap in `show`, or later) holds out stale times until the player reports the moment it was
    // taken to (within a frame), with a fallback timer so a seek that never lands can't freeze it.
    let ready = false;
    let seekingTo: number | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let swapTimer: ReturnType<typeof setTimeout> | undefined;
    const clearSettle = () => {
      seekingTo = null;
      clearTimeout(settleTimer);
      settleTimer = undefined;
    };
    const rawSeek = typeof el.seek === "function" ? el.seek.bind(el) : null;
    el.seek = ((t: number, ...rest: unknown[]) => {
      seekingTo = t;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        seekingTo = null;
        settleTimer = undefined;
      }, SEEK_SETTLE_WAIT);
      (rawSeek as ((t: number, ...rest: unknown[]) => void) | null)?.(t, ...rest);
    }) as PlayerElement["seek"];
    const tick = () => {
      if (!ready) return;
      const now = el.currentTime ?? 0;
      if (seekingTo !== null) {
        if (Math.abs(now - seekingTo) > SEEK_TOLERANCE) return;
        clearSettle();
      }
      if (player.current === el) latest.current.onTime(now);
    };
    const old = player.current;
    let shown = false;
    const show = () => {
      if (shown) return;
      shown = true;
      clearTimeout(timer);
      // Whatever the playhead did while it loaded, the new player takes it up there; a playing one keeps playing.
      const playing = old ? old.paused === false : false;
      const target = at();
      if (seekingTo !== null || Math.abs((el.currentTime ?? 0) - target) > SEEK_TOLERANCE || (!ready && target > 0)) {
        el.seek(target);
      }
      // A moment for the sought frame to paint; a timer, not a frame callback, so a page in the background swaps too.
      let told = target;
      let waits = 0;
      const swap = () => {
        if (!el.isConnected) return;
        // The playhead was moved meanwhile, and only the old player told: this one goes there as well, and is given its moment.
        // A few times, not for as long as a scrub lasts.
        const now = at();
        if (!playing && Math.abs(now - told) > SEEK_TOLERANCE) {
          told = now;
          el.seek(now);
          if (waits++ < 3) return void (swapTimer = setTimeout(swap, SEEK_PAINT));
        }
        el.style.zIndex = "1";
        player.current = el;
        old?.remove();
        if (playing) el.play();
        latest.current.onPlayer?.(el);
      };
      swapTimer = setTimeout(swap, SEEK_PAINT);
    };
    // A click on the picture gives the player's frame the focus; the studio's keys (Space above all) still reach the page.
    const forward = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? "")) return;
      const again = new KeyboardEvent("keydown", { key: e.key, code: e.code, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, cancelable: true });
      window.dispatchEvent(again);
      if (again.defaultPrevented) e.preventDefault();
    };
    const resume = () => {
      endedMediaIsLoaded(el.iframeElement?.contentWindow);
      paintSeeks(documentOf(el.iframeElement));
      el.iframeElement?.contentWindow?.addEventListener("keydown", forward);
      ready = true;
      const target = at();
      if (target > 0) el.seek(target);
      if (!old) latest.current.onPlayer?.(el);
    };
    const timer = old ? setTimeout(show, PAINT_WAIT) : undefined;
    el.addEventListener("timeupdate", tick);
    el.addEventListener("seeked", tick);
    el.addEventListener("ready", resume, { once: true });
    if (old) {
      el.addEventListener("painted", show, { once: true });
      el.addEventListener("error", show, { once: true });
    }
    // Beneath the one showing until it's painted; the first player shows at once.
    host.appendChild(el);
    if (!old) {
      player.current = el;
      el.style.zIndex = "1";
    }
    return () => {
      clearTimeout(timer);
      clearTimeout(swapTimer);
      clearSettle();
      el.removeEventListener("timeupdate", tick);
      el.removeEventListener("seeked", tick);
      el.removeEventListener("ready", resume);
      el.removeEventListener("painted", show);
      el.removeEventListener("error", show);
      // Replaced before it showed: the one showing stays until the next is painted.
      if (player.current !== el) el.remove();
    };
  }, [src, width, height, bare]);
  // Gone with the page: whatever player is showing goes too.
  useEffect(
    () => () => {
      player.current?.remove();
      player.current = null;
    },
    [],
  );
  return (
    <section aria-label="Player" className="shrink-0">
      {header && <div className="mb-1.5 flex items-center gap-1.5">{header}</div>}
      <div className="relative" style={size ? { width: size.w, height: size.h + (bare ? 0 : 44) } : undefined}>
        <div ref={box} className="relative h-full overflow-hidden rounded-lg bg-black" style={size ? undefined : { aspectRatio: `${width} / ${height}` }} />
        {/* Over the players, which stack at z-index 1 inside the box. */}
        {safe && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10" style={{ height: size ? size.h : bare ? "100%" : "calc(100% - 44px)" }} aria-hidden>
            <div className="absolute inset-[5%] border border-dashed border-white/60" title="Action-safe, 90%" />
            <div className="absolute inset-[10%] border border-dashed border-amber-300/80" title="Title-safe, 80%" />
          </div>
        )}
      </div>
    </section>
  );
}

/** A timed element's timing attributes as they are now, null for one it no longer has. */
export type TimingChange = { scope: string; id: string; attrs: Record<string, string | null> };

/**
 * What changed from one version of the player document to the next, when only times did (the two have one shape,
 * `PlayerDocument`): each timed element whose times moved, with them as they are now. Null when anything else changed.
 */
export function timingChanges(from: PlayerDocument, to: PlayerDocument): TimingChange[] | null {
  if (from.shape !== to.shape || from.times.length !== to.times.length) return null;
  const before = new Map(from.times.map((t) => [`${t.scope}#${t.id}`, t.attrs]));
  const changes: TimingChange[] = [];
  for (const t of to.times) {
    const was = before.get(`${t.scope}#${t.id}`);
    if (!was) return null;
    const attrs: Record<string, string | null> = {};
    for (const k of new Set([...Object.keys(was), ...Object.keys(t.attrs)])) if (was[k] !== t.attrs[k]) attrs[k] = t.attrs[k] ?? null;
    if (Object.keys(attrs).length > 0) changes.push({ scope: t.scope, id: t.id, attrs });
  }
  return changes;
}

type Timeline = { kill?: () => void; getChildren?: (nested: boolean) => { targets?: () => unknown[] }[] };
type PlayerWindow = Window & {
  __timelines?: Record<string, Timeline | undefined>;
  __player?: { seek?: (t: number) => void };
  __hfForceTimelineRebind?: () => void;
  __hfSuppressSceneMutations?: <T>(fn: () => T) => T;
};

/** What HyperFrames' runtime keeps a mounted host's own times under, once its scene's root is folded into it. */
const AUTHORED: Record<string, string> = { "data-duration": "data-hf-authored-duration", "data-end": "data-hf-authored-end" };

/**
 * Patches a timing edit into the player's live document instead of loading it again, as HyperFrames Studio does with its
 * own (`applySoftReloadFinalization`): each element's times set where HyperFrames' runtime reads them, the timeline of
 * each scene whose own elements moved built again by its script (scenes draw their cues from their times as their
 * timeline is made), then the player taken to `time` and its timelines bound again to the times now. A scene whose
 * timeline animates elements is never rebuilt (a tween made again over what one left would keep it), nor is one an
 * element of isn't found once: false says so, and the document is loaded again.
 */
export function patchTimes(iframe: HTMLIFrameElement | null | undefined, changes: TimingChange[], time: number): boolean {
  let win: PlayerWindow | null = null;
  let doc: Document | null = null;
  try {
    win = (iframe?.contentWindow as PlayerWindow | null) ?? null;
    doc = iframe?.contentDocument ?? null;
  } catch {
    return false;
  }
  if (!win || !doc || !win.__hfForceTimelineRebind) return false;
  const one = (within: ParentNode, selector: string) => {
    const found = within.querySelectorAll<HTMLElement>(selector);
    return found.length === 1 ? found[0]! : null;
  };
  const patches: [HTMLElement, Record<string, string | null>][] = [];
  for (const c of changes) {
    const host = c.scope ? one(doc, `[data-composition-id="${CSS.escape(c.scope)}"]`) : doc;
    const el = host && (one(host, `[id="${CSS.escape(c.id)}"]`) ?? (c.scope ? one(host, `[data-hf-authored-id="${CSS.escape(c.id)}"]`) : null));
    if (!el) return false;
    patches.push([el, c.attrs]);
  }
  const rebuilt: { slot: string; timeline: Timeline; script: HTMLScriptElement }[] = [];
  for (const slot of new Set(changes.map((c) => c.scope).filter((s) => s !== ""))) {
    const timeline = win.__timelines?.[slot];
    const scripts = [...doc.querySelectorAll<HTMLScriptElement>("script:not([src])")].filter((s) => {
      const text = s.textContent ?? "";
      return text.includes(`__timelines["${slot}"]`) || text.includes(`__timelines['${slot}']`);
    });
    if (!timeline || scripts.length !== 1) return false;
    try {
      if ((timeline.getChildren?.(true) ?? []).some((c) => (c.targets?.() ?? []).some((t) => (t as Node | null)?.nodeType === 1))) return false;
    } catch {
      return false;
    }
    rebuilt.push({ slot, timeline, script: scripts[0]! });
  }
  const w = win;
  const d = doc;
  const apply = () => {
    for (const [el, attrs] of patches)
      for (const [name, value] of Object.entries(attrs)) {
        const at = AUTHORED[name] && el.hasAttribute(AUTHORED[name]) ? AUTHORED[name] : name;
        if (value === null) el.removeAttribute(at);
        else el.setAttribute(at, value);
      }
    for (const { slot, timeline, script } of rebuilt) {
      timeline.kill?.();
      delete w.__timelines![slot];
      const again = d.createElement("script");
      again.textContent = script.textContent;
      script.replaceWith(again);
      if (!w.__timelines?.[slot]) throw new Error(`${slot}'s timeline wasn't made again`);
    }
    // The moment first, then the binding: the runtime's rebind draws its new timeline where its clock already is.
    w.__player?.seek?.(time);
    w.__hfForceTimelineRebind!();
  };
  try {
    if (w.__hfSuppressSceneMutations) w.__hfSuppressSceneMutations(apply);
    else apply();
    return true;
  } catch {
    return false;
  }
}

/** Shapes a composition can add: the one formats list (lib/format.ts). */
export const SHAPES = FORMATS;
const shapeBase = (id: string) => SHAPES.find((s) => s.id === id)?.label ?? id.replace("x", ":");
/** A format's label; with a language (`16x9.es`, ADR 0008) its name too. */
export const shapeLabel = (key: string) => {
  const { format, language } = splitFormat(key);
  return language ? `${shapeBase(format)} · ${languageName(language)}` : shapeBase(format);
};


/** A project brought in from a producer as it was: where it came from, and where it's edited. */
export function SourceNote({ detail }: { detail: CompositionDetail }) {
  const source = detail.source!;
  return (
    <section aria-label="Where it came from" className="space-y-1 border-b px-3.5 py-3 text-xs">
      <h2 className="legend">Brought in from {source.producer}</h2>
      <p className="tc break-all text-muted-foreground">
        {source.path}
        {source.commit && ` @ ${source.commit.slice(0, 9)}`}
      </p>
    </section>
  );
}

/**
 * The shots the composition plays (issue #47): each one's file there or not, and the case it can be
 * filmed again from. Footage is made from cases (ADR 0002), so a missing shot is one press away,
 * and present footage can be refilmed from its case to overwrite it. A format besides the
 * composition's own can have its own pass of a clip (ADR 0003), filmed from the same case through
 * the view for its shape and framed for it; without one, it crops the film. A shot whose recipe's file
 * (or its app) changed since its film is outdated (HomeStudio#82): Refilm outdated films each again
 * beside the one it plays, and the newer film is offered, never put in until someone takes it. Use newer
 * puts it in beside the one it plays, which stays among the scene's choices (scene-choices.tsx).
 */
export function FootagePanel({
  detail,
  onRefilm,
  jobOf,
}: {
  detail: CompositionDetail;
  onRefilm: (shots?: string[], overwrite?: boolean, format?: string, outdated?: boolean) => Promise<Refilm>;
  /** A shot's film job, or its pass's in a format (`<shot>@<format>`). */
  jobOf: (shot: string) => FilmJob | undefined;
}) {
  const queryClient = useQueryClient();
  const freshness = useQuery({ queryKey: ["composition", detail.name, "outdated"], queryFn: () => api.outdated(detail.name), staleTime: 5_000 });
  const outdatedOf = new Map((freshness.data ?? []).map((o) => [o.shot, o]));
  // Outdated, with no newer film that isn't: what Refilm outdated films.
  const stale = (freshness.data ?? []).filter((o) => o.outdated && !(o.newer && !o.newer.outdated));
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  /** Refilming every shot overwrites the footage and takes the worker for each: it asks first. */
  const [confirmAll, setConfirmAll] = useState(false);
  const footage = detail.footage;
  const missing = footage.filter((f) => !f.present);
  const filmable = missing.filter((f) => f.case);
  const cased = footage.filter((f) => f.case);
  const uncased = footage.filter((f) => !f.case && f.media === "clip");
  const present = footage.length - missing.length;
  // What the authored scenes play by their case (`data-case`): one row a case, however many scenes play it.
  const linked = casesInCut(detail);
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const caseJob = (c: CaseInCut) => films.data?.find((j) => !j.dry && j.producer === c.producer && j.shot.startsWith(`${c.case.experiment}/${c.case.case}`) && ["queued", "checking", "filming"].includes(j.state));
  const behind = linked.flatMap((c) => c.plays.filter((p) => p.newest).map((p) => ({ c, p })));
  /** Films a case again through the first scene that plays it; the engine puts the film in every scene that plays it as it lands. */
  const filmCase = async (c: CaseInCut) => {
    const answer = await api.refilmFootage(detail.name, c.plays[0]!.slot, c.ref);
    if (!answer.job) return false;
    recordJob(queryClient, answer.job);
    return true;
  };

  const runFilmCase = async (c: CaseInCut) => {
    setBusy(`case:${c.ref}`);
    setSaid(null);
    try {
      if (await filmCase(c)) setSaid(`Filming ${c.case.case} from its case; it goes into ${c.plays.length === 1 ? c.plays[0]!.slot : `${c.plays.map((p) => p.slot).join(", ")}`} as it lands.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  const runUseNewer = async (only?: CaseInCut) => {
    const these = only ? behind.filter((b) => b.c === only) : behind;
    setBusy(only ? `use:${only.ref}` : "newer");
    setSaid(null);
    try {
      for (const { c, p } of these) await api.useFootageFilm(detail.name, p.slot, c.ref, p.newest!);
      await queryClient.invalidateQueries({ queryKey: ["composition", detail.name] });
      setSaid(these.length === 1 ? `${these[0]!.p.slot} plays ${these[0]!.p.newest} now.` : `${these.length} scenes play their newest film now.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  const runMissing = async () => {
    setBusy("missing");
    setSaid(null);
    try {
      // No list: the engine puts each missing shot back from an earlier film of its case first, and
      // films only the rest. A list means "film these again", which would never reuse a film.
      const answer = await onRefilm(undefined, false);
      setSaid(`${answer.copied.length} put back from earlier films, ${answer.queued.length} filming${answer.uncased.length ? `, ${answer.uncased.length} with no case` : ""}.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  const runOutdated = async () => {
    setBusy("outdated");
    setSaid(null);
    try {
      const answer = await onRefilm(undefined, false, undefined, true);
      setSaid(`${answer.queued.length} recording again${answer.uncased.length ? `, ${answer.uncased.length} with no case` : ""}. Each new film is offered here as it lands; the footage stays as it is until you use it.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  const useNewer = async (shot: string, film: string) => {
    setBusy(`use:${shot}`);
    setSaid(null);
    try {
      await api.useFootage(detail.name, shot, film);
      await queryClient.invalidateQueries({ queryKey: ["composition", detail.name] });
      setSaid(`${shot} plays ${film} now, beside the one it played.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  /** Everything the cut plays, filmed again from its case: the composition's shots (overwritten) and each case its authored scenes play. */
  const runRefilmAll = async () => {
    setBusy("all");
    setSaid(null);
    let queued = 0;
    const refused: string[] = [];
    try {
      if (cased.length > 0) {
        const answer = await onRefilm(undefined, true);
        queued += answer.queued.length;
      }
      for (const c of linked) {
        try {
          if (await filmCase(c)) queued++;
        } catch (e) {
          refused.push(`${c.case.case} (${explain(e).detail})`);
        }
      }
      setSaid(`${queued} filming, one after another; each goes in as it lands.${refused.length ? ` Not filmed: ${refused.join("; ")}.` : ""}`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };
  const everything = cased.length + linked.length;

  const runRefilmShot = async (shot: string) => {
    setBusy(shot);
    setSaid(null);
    try {
      const answer = await onRefilm([shot], true);
      if (answer.queued.length > 0) {
        setSaid(`Filming ${shot} from its case…`);
      } else if (answer.uncased.length > 0) {
        setSaid(`${shot} has no case to film.`);
      }
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  // A format's own pass of a shot: its case filmed through the view for that shape, which that format plays.
  const runPass = async (shot: string, format: string) => {
    setBusy(`${shot}@${format}`);
    setSaid(null);
    try {
      const answer = await onRefilm([shot], true, format);
      if (answer.queued.length > 0) setSaid(`Filming ${shot} for ${shapeLabel(format)} from its case, through its ${format === "1x1" ? "square" : "tall"} view…`);
      else if (answer.uncased.length > 0) setSaid(`${shot} has no case to film.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  const runCases = async () => {
    setBusy("cases");
    setSaid(null);
    try {
      const answer = await api.compositionCases(detail.name);
      const failed = answer.experiments.flatMap((e) => e.failed.map((f) => f.case));
      setSaid(`${answer.experiments.reduce((n, e) => n + e.added.length, 0)} cases saved${failed.length ? `; ${failed.length} fail their check: ${failed.join(", ")}` : ""}.`);
      await queryClient.invalidateQueries({ queryKey: ["composition", detail.name] });
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setBusy(null);
    }
  };

  if (footage.length === 0 && linked.length === 0) return null;
  return (
    <section aria-label="Footage" className="space-y-2 border-b px-3.5 py-3 text-xs">
      <h2 className="legend flex items-center gap-1.5">
        <Film className="size-3.5" /> Footage
        <span className="tc ml-auto normal-case tracking-normal text-muted-foreground">
          {footage.length + linked.length} in the video{missing.length > 0 ? `, ${missing.length} missing` : ""}
        </span>
      </h2>
      <div className="flex flex-wrap gap-2">
        {filmable.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={busy !== null}
            onClick={() => void runMissing()}
          >
            {busy === "missing" ? "Asking…" : `Film missing (${filmable.length})`}
          </Button>
        )}
        {stale.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={busy !== null}
            onClick={() => void runOutdated()}
          >
            {busy === "outdated" ? "Asking…" : `Record outdated again (${stale.length})`}
          </Button>
        )}
        {behind.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={busy !== null}
            onClick={() => void runUseNewer()}
          >
            {busy === "newer" ? "Putting in…" : `Use newer (${behind.length})`}
          </Button>
        )}
        {everything > 0 && !confirmAll && (
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={busy !== null}
            onClick={() => setConfirmAll(true)}
          >
            {busy === "all" ? "Asking…" : `Film everything fresh (${everything})…`}
          </Button>
        )}
        {uncased.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={busy !== null}
            onClick={() => void runCases()}
          >
            Save cases ({uncased.length})
          </Button>
        )}
      </div>
      {confirmAll && (
        <div role="alertdialog" aria-label="Record the footage again" className="space-y-2 rounded-md border border-primary/50 bg-primary/[0.06] p-2.5">
          <p>
            Films {everything === 1 ? "the 1 take" : `all ${everything} takes`} the video plays again from their cases, one after another
            {cased.length > 0 && linked.length > 0 ? ` (${cased.length} ${cased.length === 1 ? "shot" : "shots"}, ${linked.length} ${linked.length === 1 ? "case" : "cases"} its scenes play)` : ""}, and puts
            each new film in as it lands. Shots' films are overwritten; a case's new film goes in beside the one it played,
            into every scene that plays it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              className="h-7"
              onClick={() => {
                setConfirmAll(false);
                void runRefilmAll();
              }}
            >
              Film {everything} fresh
            </Button>
            <Button size="sm" variant="ghost" className="h-7" autoFocus onClick={() => setConfirmAll(false)}>
              Not now
            </Button>
          </div>
        </div>
      )}
      {said && <p className="text-muted-foreground">{said}</p>}
      <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
        {footage.map((f) => {
          const job = jobOf(f.shot);
          const isFilming = Boolean(job && !["done", "failed", "cancelled", "refused"].includes(job.state));
          const failed = job?.state === "failed" || job?.state === "refused";
          const failureWhy = failed ? (problemsOf(job).map((p) => p.message).join(" ") || (job.outcome?.state === "failed" ? job.outcome.message : undefined) || describeJob(job).detail || "Filming failed.") : undefined;
          const state = isFilming
            ? (job!.state === "filming" && job!.progress?.frames
                ? `filming ${Math.round((job!.progress.frames.done / Math.max(1, job!.progress.frames.total)) * 100)}%`
                : job!.state)
            : failed
              ? "failed"
              : f.present
                ? (outdatedOf.get(f.shot)?.playing ? takeOf(outdatedOf.get(f.shot)!.playing) : "here")
                : f.case
                  ? "missing"
                  : f.media === "still"
                    ? "still, no recipe yet"
                    : "missing, no case";
          const fresh = outdatedOf.get(f.shot);
          return (
            <li key={f.shot} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", isFilming ? "bg-primary animate-[tally_1.2s_ease-in-out_infinite] motion-reduce:animate-none" : failed ? "bg-destructive" : f.present ? "bg-ok" : "bg-muted-foreground/40")} />
              <span className="tc min-w-0 flex-1 truncate" title={fresh?.playing ? `${f.shot}: plays ${fresh.playing}` : f.shot}>
                {f.shot}
              </span>
              {fresh?.outdated && (
                <span className="tc shrink-0 rounded border border-primary/50 px-1 text-[12px] text-primary" title={fresh.outdated}>
                  outdated
                </span>
              )}
              {fresh?.newer && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-5 shrink-0 px-1.5 text-[12px]"
                  disabled={busy !== null}
                  onClick={() => void useNewer(f.shot, fresh.newer!.shot)}
                  title={`${fresh.newer.shot}, filmed ${fresh.newer.filmedAt ? relativeTime(fresh.newer.filmedAt) : "since"}${fresh.newer.outdated ? ", outdated too" : ""}`}
                >
                  <ArrowUpRight className="mr-0.5 size-2.5" />
                  {busy === `use:${f.shot}` ? "Putting in…" : "Use newer"}
                </Button>
              )}
              <span className={cn("tc shrink-0 text-[12px]", failed ? "text-destructive" : "text-muted-foreground")} title={failureWhy ?? (f.case ? `case ${f.case.case} of ${f.case.experiment}${fresh?.playing ? `, playing ${fresh.playing}` : ""}` : undefined)}>
                {state}
              </span>
              {f.case &&
                f.media === "clip" &&
                f.passes.map((p) => {
                  const pj = jobOf(`${f.shot}@${p.format}`);
                  const passFilming = Boolean(pj && !["done", "failed", "cancelled"].includes(pj.state));
                  const pct = passFilming && pj!.state === "filming" && pj!.progress?.frames ? Math.round((pj!.progress.frames.done / Math.max(1, pj!.progress.frames.total)) * 100) : null;
                  return (
                    <button
                      key={p.format}
                      type="button"
                      disabled={busy !== null || passFilming}
                      onClick={() => void runPass(f.shot, p.format)}
                      title={p.present ? `${shapeLabel(p.format)} has its own ${f.shot} pass` : `${shapeLabel(p.format)} crops ${f.shot}`}
                      className={cn(
                        "tc inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1 text-[12px] transition-colors",
                        p.present ? "border-ok/50 text-ok" : "border-dashed text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                        passFilming && "border-primary text-primary",
                      )}
                    >
                      {shapeLabel(p.format)}
                      <span>{passFilming ? (pct !== null ? `${pct}%` : "…") : p.present ? "✓" : "+"}</span>
                    </button>
                  );
                })}
              {f.case && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="h-5 px-1.5 text-[12px] text-muted-foreground hover:text-foreground"
                  disabled={busy !== null || isFilming}
                  onClick={() => void runRefilmShot(f.shot)}
                  title={f.present ? `Record ${f.shot} again from case ${f.case.case} and overwrite this footage` : `Film ${f.shot} from case ${f.case.case}`}
                >
                  <RotateCcw className="mr-1 size-2.5" />
                  {f.present ? "Record again" : "Film"}
                </Button>
              )}
              {failureWhy && <p className="basis-full pl-3.5 text-[12px] leading-snug text-destructive">{failureWhy}</p>}
              {skippedSaid(job) && <p className="basis-full pl-3.5 text-[12px] leading-snug text-amber-300">{skippedSaid(job)}</p>}
            </li>
          );
        })}
        {linked.map((c) => {
          const job = caseJob(c);
          const pct = job?.state === "filming" && job.progress?.frames ? Math.round((job.progress.frames.done / Math.max(1, job.progress.frames.total)) * 100) : null;
          const takes = [...new Set(c.plays.map((p) => takeOf(p.playing)))];
          const newer = c.plays.filter((p) => p.newest);
          const stale = c.plays.filter((p) => p.outdated);
          return (
            <li key={c.ref} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", job ? "bg-primary animate-[tally_1.2s_ease-in-out_infinite] motion-reduce:animate-none" : "bg-ok")} />
              <span className="tc min-w-0 flex-1 truncate" title={`${c.ref}${c.recipe ? `, filmed by ${c.recipe}` : ", no case saved"}; in ${c.plays.map((p) => p.slot).join(", ")}`}>
                {c.case.case}
                <span className="ml-1.5 text-[12px] text-muted-foreground">{c.plays.map((p) => p.slot).join(" · ")}</span>
              </span>
              {stale.length > 0 && (
                <span
                  className="tc shrink-0 rounded border border-primary/50 px-1 text-[12px] text-primary"
                  title={stale.length < c.plays.length || new Set(stale.map((p) => p.outdated)).size > 1 ? stale.map((p) => `${p.slot}: ${p.outdated}`).join("\n") : (stale[0]!.outdated ?? undefined)}
                >
                  outdated
                </span>
              )}
              {newer.length > 0 && (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-5 shrink-0 px-1.5 text-[12px]"
                  disabled={busy !== null}
                  onClick={() => void runUseNewer(c)}
                  title={`Put in ${newer.map((p) => `${p.newest} in ${p.slot}`).join(", ")}`}
                >
                  <ArrowUpRight className="mr-0.5 size-2.5" />
                  {busy === `use:${c.ref}` ? "Putting in…" : "Use newer"}
                </Button>
              )}
              <span
                className={cn("tc shrink-0 text-[12px]", takes.length > 1 ? "text-primary" : "text-muted-foreground")}
                title={c.plays.map((p) => `${p.slot} plays ${p.playing ?? "a copy in the composition's folder"}`).join("\n")}
              >
                {job ? (pct !== null ? `filming ${pct}%` : job.state) : takes.length === 1 ? takes[0] : `${takes.length} takes`}
              </span>
              <Button
                size="xs"
                variant="ghost"
                className="h-5 px-1.5 text-[12px] text-muted-foreground hover:text-foreground"
                disabled={busy !== null || !!job || !c.recipe}
                onClick={() => void runFilmCase(c)}
                title={c.recipe ? `Record ${c.case.case} again and put it in` : `${c.ref} has no case saved to record`}
              >
                <RotateCcw className="mr-1 size-2.5" />
                Record again
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A case an authored scene plays, once however many scenes play it, and what each of those plays. */
type CaseInCut = Pick<LinkedFootage, "ref" | "producer" | "case" | "recipe" | "media"> & { plays: { slot: string; playing: string | null; newest: string | null; outdated: string | null }[] };

function casesInCut(detail: CompositionDetail): CaseInCut[] {
  const byRef = new Map<string, CaseInCut>();
  for (const scene of detail.shotsInOrder) {
    for (const l of scene.footage ?? []) {
      const c = byRef.get(l.ref) ?? { ref: l.ref, producer: l.producer, case: l.case, recipe: l.recipe, media: l.media, plays: [] };
      c.plays.push({ slot: scene.slot, playing: l.playing, newest: l.newest, outdated: l.outdated });
      byRef.set(l.ref, c);
    }
  }
  return [...byRef.values()];
}

/** The take a film is, as a row says it: `playtest/open-title-2` is open-title-2; none is a copy in the composition's folder. */
const takeOf = (playing: string | null) => (playing ? playing.slice(playing.lastIndexOf("/") + 1) : "copy");

/**
 * Does each recipe film the same twice (issue #49)? A second film of every clip, filmed beside its first
 * from its case, then both compared: the data tracks within a millimetre, the clips at SSIM 0.99.
 */
export function SameTwicePanel({ detail }: { detail: CompositionDetail }) {
  const cased = detail.footage.filter((f) => f.case && f.media === "clip");
  const [step, setStep] = useState<"idle" | "confirm" | "filming" | "comparing">("idle");
  const [said, setSaid] = useState<string | null>(null);
  const [reports, setReports] = useState<DeterminismReport[] | null>(null);
  if (cased.length === 0) return null;

  const film = async () => {
    setStep("filming");
    try {
      const answer = await api.secondFilms(detail.name);
      setSaid(`${answer.queued.length} second films queued${answer.uncased.length ? `; ${answer.uncased.length} with no case` : ""}. Compare once they've landed.`);
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setStep("idle");
    }
  };
  const compare = async () => {
    setStep("comparing");
    setSaid(null);
    try {
      const byProducer = new Map<string, Set<string>>();
      for (const f of cased) byProducer.set(f.producer, (byProducer.get(f.producer) ?? new Set()).add(f.case!.experiment));
      setReports(await Promise.all([...byProducer].map(([producer, experiments]) => api.determinism(producer, [...experiments]))));
    } catch (e) {
      setSaid(explain(e).detail);
    } finally {
      setStep("idle");
    }
  };
  const cases = reports?.flatMap((r) => r.cases) ?? [];
  const once = reports?.flatMap((r) => r.once) ?? [];
  return (
    <details aria-label="Advanced" className="group border-b px-3.5 py-3 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] text-muted-foreground outline-none select-none hover:text-foreground focus-visible:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3 transition-transform group-open:rotate-90" />
        Advanced
      </summary>
      <section aria-label="Same twice" className="mt-2.5 space-y-2">
        <h2 className="legend">Same twice?</h2>
        <div className="flex flex-wrap gap-2">
          {step === "confirm" ? (
            <>
              <Button size="sm" className="h-7" onClick={() => void film()}>
                Film {cased.length} second films in the Editor
              </Button>
              <Button size="sm" variant="ghost" className="h-7" onClick={() => setStep("idle")}>
                Not now
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" className="h-7" disabled={step !== "idle"} onClick={() => setStep("confirm")}>
              {step === "filming" ? "Queuing…" : "Film a second time"}
            </Button>
          )}
          <Button size="sm" variant="outline" className="h-7" disabled={step !== "idle"} onClick={() => void compare()}>
            {step === "comparing" ? "Comparing…" : "Compare the films"}
          </Button>
        </div>
        {said && <p className="text-muted-foreground">{said}</p>}
        {reports && (
          <div className="space-y-1">
            <p>
              {cases.length === 0 ? "No case has two films yet." : `${cases.filter((c) => c.passed).length} of ${cases.length} cases film the same.`}
              {once.length > 0 && <span className="text-muted-foreground"> {once.length} filmed once.</span>}
            </p>
            <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">
              {cases.map((c) => {
                const worst = c.comparisons.find((x) => !x.passed) ?? c.comparisons[0];
                const frames = worst && "ssim" in worst.frames ? `SSIM ${worst.frames.ssim.toFixed(3)}` : worst && "error" in worst.frames ? worst.frames.error : worst && "skipped" in worst.frames ? `view check: ${worst.views?.a ?? "none"} and ${worst.views?.b ?? "none"}` : "";
                const drift = worst && "drift" in worst.data ? worst.data.drift : [];
                return (
                  <li key={c.case} className="space-y-0.5 px-2.5 py-1.5">
                    <div className="flex items-baseline gap-2">
                      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", c.passed ? "bg-ok" : "bg-destructive")} />
                      <span className="tc truncate">{c.case}</span>
                      <span className="shrink-0 text-muted-foreground">{c.passed ? "passed" : "failed"}</span>
                      <span className="tc ml-auto shrink-0 text-[12px] text-muted-foreground">{frames}</span>
                    </div>
                    {drift.length > 0 && <p className="tc pl-3.5 text-[12px] text-muted-foreground">drifts: {drift.slice(0, 4).map((d) => `${d.name} from frame ${d.firstFrame}`).join(", ")}{drift.length > 4 ? "…" : ""}</p>}
                  </li>
                );
              })}
            </ul>
            {reports.map((r) => r.file && <p key={r.file} className="tc text-[12px] text-muted-foreground">Kept as {r.file}</p>)}
          </div>
        )}
      </section>
    </details>
  );
}

export const QUALITY: Record<RenderQuality, string> = { draft: "Draft", looks: "Final", delivery: "Final" };
/** The two qualities shown on screen: Draft is `draft`, Final is `looks` (what the studio exports at today); `delivery` stays an engine and API value. */
const FINAL_OR_DRAFT: Partial<Record<RenderQuality, string>> = { draft: "Draft", looks: "Final" };

/**
 * What the Render panel can render besides the whole cut, in seconds of the composition: the scenes picked on the timeline, from the first's start to the last's end,
 * and the range marked (I and O); and the cut picked on the Cuts lane (415), which Each cut opens on, ticked.
 */
export interface RenderSpans {
  picked: { start: number; end: number; label: string } | null;
  marked: TimeRange | null;
  cut?: string | null;
}

/** What the panel exports one file each of (415): the composition's cuts (its ranges, a rejected one left out) or its scenes. */
type Each = "cuts" | "scenes";
type Span = "whole" | "picked" | "marked" | Each;
const SPANS: { id: Span; word: string }[] = [
  { id: "whole", word: "Whole video" },
  { id: "picked", word: "Picked scenes" },
  { id: "marked", word: "Marked (I–O)" },
  { id: "cuts", word: "Each clip" },
  { id: "scenes", word: "Each scene" },
];
/** One file of Each cut or Each scene: its id (the range's, the scene's slot), its name and its stretch of the composition. */
interface Piece {
  id: string;
  label: string;
  from: number;
  to: number;
}

/** A stretch as the panel says it: `0:42.0 – 1:10.5`. */
const stretch = (from: number, to: number) => `${clock(from)} – ${clock(to)}`;

/** A render as its row names it: its label, else what of the composition it shows. */
const renderName = (r: RenderRecord) => r.label ?? (r.range ? stretch(r.range.from, r.range.to) : "Whole video");

/** The renders of one request (its formats, in the composition's order), newest request first; one made before batches is a request of its own. */
function batchesOf(records: RenderRecord[], formats: string[]): RenderRecord[][] {
  const batches = new Map<string, RenderRecord[]>();
  for (const r of records) {
    const key = r.batch ?? `${r.format ?? ""}/${r.id}`;
    batches.set(key, [...(batches.get(key) ?? []), r]);
  }
  const order = (r: RenderRecord) => (r.format ? formats.indexOf(splitFormat(r.format).format) : -1);
  return [...batches.values()].map((batch) => batch.sort((a, b) => order(a) - order(b)));
}

/** A request's key among the renders listed: its batch, else its one render. */
const batchKey = (first: RenderRecord) => first.batch ?? `${first.format ?? ""}/${first.id}`;
/** A render's mp4, as the engine serves it. */
const mp4Of = (name: string, r: RenderRecord) => `/api/renders/${[name, r.format, r.id].filter(Boolean).map((x) => encodeURIComponent(x!)).join("/")}/render.mp4`;
/** A render's id on the Exports page. */
const exportIdOf = (name: string, r: RenderRecord) => [name, r.format, r.id].filter(Boolean).join("/");

/** The renders listed before "Show older". */
const SHOWN = 3;

/** One of a row of words to pick from, the picked one filled. */
function Choice({ on, onClick, children, label }: { on: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" aria-pressed={on} aria-label={label} onClick={onClick} className={cn("h-7 rounded-md px-2 text-[12px] transition-colors", on ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
      {children}
    </button>
  );
}

/** The languages to export, all ticked until one is put down; a composition of one language shows none. Its own control, for the Export dialog to take. */
function LanguageChoice({ languages, off, setOff }: { languages: string[]; off: string[]; setOff: (off: string[]) => void }) {
  return (
    <div role="group" aria-label="Languages to export" className="flex items-center">
      {languages.map((l) => (
        <Choice key={l} on={!off.includes(l)} label={`Export in ${languageName(l)}`} onClick={() => setOff(off.includes(l) ? off.filter((x) => x !== l) : [...off, l])}>
          {languageName(l)}
        </Choice>
      ))}
    </div>
  );
}

/**
 * Render the composition to an mp4 through the queue's render lane (issue #31): the whole cut, the scenes
 * picked or the range marked, in each format chosen, at a quality; the render running now with its
 * progress; and the renders kept, one row per request, newest first, each format opening its mp4.
 */
export function RenderPanel({ name, formats, languages = [], seconds, spans, ask = 0, dialog }: { name: string; formats: string[]; /** The composition's languages, its own first; one or none says nothing to pick. */ languages?: string[]; /** The composition's length. */ seconds: number; spans: RenderSpans; /** Changes when Export asks for it: the panel scrolls into view and its Export button takes the focus. */ ask?: number; /** The Export dialog's shape of the panel: every shape as a chip (ticking one the composition lacks adds it, and offers its framing), Draft and Final, the last 3 exports and a link to all. */ dialog?: { onFraming: (format: string) => void } }) {
  const { run, detail } = useStudio();
  const [added, setAdded] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!ask) return;
    section.current?.scrollIntoView({ block: "start" });
    button.current?.focus({ preventScroll: true });
    // The sheet slides in and the panels above settle their height after it opens: once they have, Render is taken to the top again.
    const settle = setTimeout(() => section.current?.scrollIntoView({ block: "start" }), 400);
    return () => clearTimeout(settle);
  }, [ask]);
  // The cut picked, else what's marked, else what's picked, is likely what's wanted: the panel opens on it.
  const [span, setSpan] = useState<Span>(() => (spans.cut ? "cuts" : spans.marked ? "marked" : spans.picked ? "picked" : "whole"));
  const cuts = useQuery({ queryKey: ["cuts", name], queryFn: () => api.cuts(name), retry: retryReach });
  const pieces: Record<Each, Piece[]> = {
    cuts: (cuts.data?.ranges ?? []).filter((r) => r.state !== "rejected").map((r) => ({ id: r.id, label: r.name, from: r.start ?? r.from, to: seconds > 0 ? Math.min(r.to, seconds) : r.to })),
    scenes: (detail.shotsInOrder ?? []).map((s) => ({ id: s.slot, label: s.slot, from: s.start, to: s.start + s.seconds })),
  };
  // Each cut shows once there are cuts, Each scene once there are two scenes.
  const spansShown = SPANS.filter(({ id }) => (id === "cuts" ? pieces.cuts.length > 0 || span === "cuts" : id === "scenes" ? pieces.scenes.length > 1 : true));
  const [ticked, setTicked] = useState<Record<Each, string[]>>(() => ({ cuts: spans.cut ? [spans.cut] : [], scenes: [] }));
  const each: Each | null = span === "cuts" || span === "scenes" ? span : null;
  const tickedPieces = each ? pieces[each].filter((p) => ticked[each].includes(p.id)) : [];
  const tickPiece = (id: string) => each && setTicked((t) => ({ ...t, [each]: t[each].includes(id) ? t[each].filter((x) => x !== id) : [...t[each], id] }));
  // With a workflow (415): on Each cut, the workflows that take a cut, run on the cuts ticked, one item each; else those that take a composition, run on this one.
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, enabled: !!dialog });
  const runnable = pickable(workflows.data ?? []).filter((w) => Object.values(w.inputs ?? {}).includes(span === "cuts" ? "cut" : "composition"));
  const [picking, setPicking] = useState(false);
  const [started, setStarted] = useState<{ workflow: string; run: string } | null>(null);
  const [quality, setQuality] = useState<RenderQuality>("looks");
  const [off, setOff] = useState<string[]>([]);
  const chosen = formats.filter((f) => !off.includes(f));
  // The dialog shows every shape; the ones the composition lacks are put down until one is ticked (which adds it).
  const chips = dialog ? [...SHAPES.map((s) => s.id as string), ...formats.filter((f) => !SHAPES.some((s) => s.id === f))] : formats;
  const tick = (f: string) => {
    const shape = SHAPES.find((s) => s.id === f);
    if (!formats.includes(f) && shape) void run(() => api.addFormat(name, shape.width, shape.height)).then((d) => d && setAdded(f));
    else setOff((o) => (o.includes(f) ? o.filter((x) => x !== f) : [...o, f]));
  };
  const [offLanguages, setOffLanguages] = useState<string[]>([]);
  const chosenLanguages = languages.filter((l) => !offLanguages.includes(l));
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<RenderRecord[] | null>(null);
  const [older, setOlder] = useState(false);
  const jobs = useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: (q) => (q.state.data?.lanes.renders.length ? 3000 : false) });
  const renders = useQuery({ queryKey: ["renders", name], queryFn: () => api.renders(name) });
  // Which take goes out, per format: the badge on a row and what its menu ships or stops shipping.
  const delivery = useDelivery(name);
  const ships = delivery.data?.ships ?? {};
  const ship = useSetDelivery(name, setError);
  const live = jobs.data?.lanes.renders.filter((j) => j.composition === name) ?? [];
  // Only while the latest render ended failed or cancelled: a later one that went through leaves nothing to say.
  const last = jobs.data?.ended.find((j) => j.kind === "render" && j.composition === name);
  const failed = last && (last.state === "failed" || last.state === "cancelled") ? last : undefined;
  const failedProblem = failed?.kind === "render" && live.length === 0 ? exportError(failed) : null;
  const [retrying, setRetrying] = useState(false);
  const retryFailed = async (id: string) => {
    if (retrying) return;
    setRetrying(true);
    try {
      await api.retryRender(id);
      setError(null);
      await jobs.refetch();
    } catch (e) {
      setError(explain(e).detail);
    } finally {
      setRetrying(false);
    }
  };

  const range = span === "picked" && spans.picked ? { from: spans.picked.start, to: spans.picked.end } : span === "marked" && spans.marked ? { from: spans.marked.start, to: spans.marked.end } : null;
  // The same span already rendering, in a format chosen: Render waits for it rather than queue it twice.
  const [sending, setSending] = useState(false);
  // Held at once, before the button is drawn disabled: a fast double click sends one render.
  const inFlight = useRef(false);
  const twice = live.some((j) => (j.range?.from ?? null) === (range?.from ?? null) && (j.range?.to ?? null) === (range?.to ?? null) && (!j.format || chosen.includes(splitFormat(j.format).format)));
  const files = (each ? tickedPieces.length : 1) * chosen.length * (languages.length > 1 ? chosenLanguages.length : 1);
  const ready = chosen.length > 0 && (languages.length < 2 || chosenLanguages.length > 0) && (span === "whole" || range !== null || tickedPieces.length > 0) && !sending && (!!each || !twice);
  const says =
    span === "whole"
      ? `Whole video · ${clock(seconds)}`
      : range
        ? `${span === "picked" && spans.picked ? `${spans.picked.label} · ` : ""}${stretch(range.from, range.to)} (${(range.to - range.from).toFixed(1)} s)`
        : span === "picked"
          ? "Pick a scene on the timeline, ⇧-click for more"
          : "Mark a range on the timeline with I and O";

  const render = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const spoken = languages.length > 1 ? { languages: chosenLanguages } : {};
      // Each cut renders each from its source as its own button does, linked to it; Each scene renders each scene's stretch, named by it.
      if (span === "cuts") for (const p of tickedPieces) await api.renderCutRange(name, p.id, { quality, formats: chosen, ...spoken });
      else if (span === "scenes") for (const p of tickedPieces) await api.render({ composition: name, quality, formats: chosen, ...spoken, range: { from: p.from, to: p.to }, label: p.label });
      else await api.render({ composition: name, quality, formats: chosen, ...spoken, ...(range ? { range } : {}) });
      setError(null);
      await jobs.refetch();
    } catch (e) {
      setError(explain(e).detail);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  const remove = async (batch: RenderRecord[]) => {
    setDeleting(null);
    try {
      for (const r of batch) await api.deleteRender(name, r.format, r.id);
      setError(null);
    } catch (e) {
      setError(explain(e).detail);
    }
    void renders.refetch();
  };
  // A render that ends leaves the lane: the list is asked again, and the requests new to it say Rendered.
  const liveCount = live.length;
  const wasLive = useRef(liveCount);
  useEffect(() => {
    if (liveCount < wasLive.current) void renders.refetch();
    wasLive.current = liveCount;
  }, [liveCount, renders.refetch]);
  const known = useRef<Set<string> | null>(null);
  const [finished, setFinished] = useState<string[]>([]);
  useEffect(() => {
    if (!renders.data) return;
    const keys = batchesOf(renders.data, formats).map((b) => batchKey(b[0]!));
    if (known.current) {
      const added = keys.filter((k) => !known.current!.has(k));
      if (added.length) setFinished((f) => [...f, ...added]);
    }
    known.current = new Set(keys);
  }, [renders.data, formats]);
  const batches = batchesOf(renders.data ?? [], formats);
  const shown = older && !dialog ? batches : batches.slice(0, SHOWN);
  return (
    <section ref={section} aria-label="Export" className={cn("scroll-mt-2 min-w-0 space-y-2.5 text-xs", !dialog && "border-b px-3.5 py-3")}>
      <h2 className={cn("legend flex items-center gap-1.5", dialog && "sr-only")}>
        <Clapperboard className="size-3.5" /> Export
      </h2>
      <div role="radiogroup" aria-label="What to export" className="grid auto-cols-fr grid-flow-col overflow-hidden rounded-md border">
        {spansShown.map(({ id, word }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={span === id}
            onClick={() => setSpan(id)}
            className={cn("h-7 border-l text-[12px] transition-colors first:border-l-0", span === id ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
          >
            {word}
          </button>
        ))}
      </div>
      {each ? (
        <ul aria-label={each === "cuts" ? "Clips to export" : "Scenes to export"} className="max-h-48 divide-y overflow-y-auto rounded-md border">
          <li>
            <label className="flex items-center gap-2 px-2.5 py-1 text-muted-foreground">
              <input type="checkbox" aria-label="All" checked={pieces[each].length > 0 && tickedPieces.length === pieces[each].length} onChange={() => setTicked((t) => ({ ...t, [each]: tickedPieces.length === pieces[each].length ? [] : pieces[each].map((p) => p.id) }))} />
              All
            </label>
          </li>
          {pieces[each].map((p) => (
            <li key={p.id}>
              <label className="flex items-center gap-2 px-2.5 py-1">
                <input type="checkbox" aria-label={p.label} checked={ticked[each].includes(p.id)} onChange={() => tickPiece(p.id)} />
                <span className="tc min-w-0 flex-1 truncate">{p.label}</span>
                <span className="tc shrink-0 text-muted-foreground">{clock(p.to - p.from)}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className={cn("tc truncate text-[12px]", range || span === "whole" ? "text-muted-foreground" : "text-muted-foreground")}>{says}</p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {(formats.length > 1 || dialog) &&
          chips.map((f) => (
            <Choice key={f} on={formats.includes(f) && !off.includes(f)} label={`Export in ${shapeLabel(f)}`} onClick={() => tick(f)}>
              <span className="tc">{shapeLabel(f)}</span>
            </Choice>
          ))}
        {languages.length > 1 && <LanguageChoice languages={languages} off={offLanguages} setOff={setOffLanguages} />}
        <div role="group" aria-label="Quality" className="ml-auto flex items-center">
          {Object.entries(FINAL_OR_DRAFT).map(([value, word]) => (
            <Choice key={value} on={quality === value} onClick={() => setQuality(value as RenderQuality)}>
              {word}
            </Choice>
          ))}
        </div>
      </div>
      {dialog && added && formats.includes(added) && (
        <p className="text-[12px] text-muted-foreground">
          Added {shapeLabel(added)}.{" "}
          <button type="button" className="underline hover:text-foreground" onClick={() => dialog.onFraming(added)}>
            Check framing
          </button>
        </p>
      )}
      <Button ref={button} size="sm" className="h-8 w-full" disabled={!ready} onClick={() => void render()}>
        {twice ? "Exporting…" : `Export${files > 1 ? ` ${files}` : ""}`}
      </Button>
      {dialog && runnable.length > 0 && (
        // One Run button (499): the Run picker holds the workflows that take what Export is on (the cuts ticked, else this composition) and opens the picked one's Run sheet.
        <Button size="sm" variant="outline" className="h-7 w-full text-[12px]" disabled={span === "cuts" && tickedPieces.length === 0} onClick={() => setPicking(true)}>
          <Play className="size-3" /> With a workflow, {span === "cuts" ? `on ${tickedPieces.length === 1 ? "this clip" : `these ${tickedPieces.length} clips`}` : "on this composition"}…
        </Button>
      )}
      <RunStart
        title={span === "cuts" ? `Run a workflow on ${tickedPieces.length === 1 ? "this clip" : `these ${tickedPieces.length} clips`}` : "Run a workflow on this composition"}
        about={span === "cuts" ? "Pick one. Its Run sheet opens with the ticked clips already in, one item each." : "Pick one. Its Run sheet opens with this composition already in."}
        fits={(w) => runnable.some((x) => x.id === w.id)}
        inputOf={(w) => compositionInputs(w.inputs, name, null, span === "cuts" ? tickedPieces.map((p) => ({ id: p.id, name: p.label })) : [])}
        open={picking}
        onOpenChange={setPicking}
        onRun={(w, made) => {
          setStarted({ workflow: w.name, run: made.id });
          setPicking(false);
        }}
      />
      {started && (
        <p role="status" className="text-[12px] text-muted-foreground">
          {started.workflow} started.{" "}
          <a href={runExportsHref(started.run)} className="underline hover:text-foreground">
            Its exports
          </a>
        </p>
      )}
      {error && <p className="text-destructive">{error}</p>}
      {live.map((job) => (
        <div key={job.id} className="space-y-1 rounded-md border px-2.5 py-2">
          <div className="flex items-center gap-2">
            {job.format && <span className="tc rounded border px-1 text-[12px]">{shapeLabel(job.format)}</span>}
            <span className="flex-1 truncate">
              {job.state === "queued" ? "Waiting" : (job.progress?.phase === "Rendering" ? "Exporting" : (job.progress?.phase ?? "Exporting"))}
              {job.range && <span className="tc text-muted-foreground"> · {stretch(job.range.from, job.range.to)}</span>}
            </span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-muted-foreground hover:text-destructive" onClick={() => void api.cancelRender(job.id).then(() => jobs.refetch())}>
              Cancel
            </Button>
          </div>
          <div role="progressbar" aria-label="Exported" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progress?.percent ?? 0} className="h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${job.progress?.percent ?? 0}%` }} />
          </div>
          {job.warning && <p role="alert" className="text-amber-200">{job.warning}</p>}
        </div>
      ))}
      {failed && failedProblem && (
        <div role="alert" className={cn("space-y-2 rounded-md border p-2.5", failed.state === "failed" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-border bg-muted/40 text-muted-foreground")}>
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 flex-1">{failedProblem.line}</p>
            <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs text-foreground" disabled={retrying} onClick={() => void retryFailed(failed.id)}>
              <RotateCcw className="size-3.5" /> Try again
            </Button>
          </div>
          {failedProblem.details && (
            <details>
              <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Details</summary>
              <pre className="mt-1.5 whitespace-pre-wrap break-words text-muted-foreground">{failedProblem.details}</pre>
            </details>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <ul aria-label="Exports" className="divide-y rounded-md border">
          {shown.map((batch) => {
            const first = batch[0]!;
            const playable = batch.find((r) => r.file);
            return (
              <li key={`${first.format ?? ""}/${first.id}`} className="flex items-center gap-2 py-1 pr-1 pl-2.5">
                <span className="min-w-0 flex-1 truncate" title={batch.map((r) => `${r.id}, ${new Date(r.startedAt).toLocaleString()}`).join("\n")}>
                  <span className="tc">{renderName(first)}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {relativeTime(first.startedAt)}
                    {first.quality !== "looks" && ` · ${QUALITY[first.quality].toLowerCase()}`}
                  </span>
                </span>
                {batch.some((r) => r.warning) && (
                  <span role="alert" className="shrink-0 rounded border border-amber-300/40 px-1 text-[12px] text-amber-200" title={batch.find((r) => r.warning)!.warning}>
                    Check captions
                  </span>
                )}
                {finished.includes(batchKey(first)) && (
                  <span role="status" className="shrink-0 text-[12px] font-medium text-ok">
                    Exported
                  </span>
                )}
                {batch.some((r) => r.format && ships[r.format] === r.id) && (
                  <ShipsBadge className="inline-flex shrink-0 items-center gap-1 rounded-full border border-ok/50 px-1.5 text-[12px] leading-4 text-ok" />
                )}
                {batch.map((r) => (
                  <span
                    key={`${r.format ?? ""}/${r.id}`}
                    className={cn("tc shrink-0 rounded border px-1 text-[12px]", r.file ? "text-muted-foreground" : "text-muted-foreground line-through")}
                    title={r.file ? `${r.format ? shapeLabel(r.format) : "mp4"}, ${bytes(r.bytes)}` : "Its mp4 was pruned; its record is kept"}
                  >
                    {r.format ? shapeLabel(r.format) : "mp4"}
                  </span>
                ))}
                {playable && (
                  <Button size="xs" variant="outline" className="h-6 shrink-0 px-1.5 text-[12px]" asChild>
                    <a href={mp4Of(name, playable)} target="_blank" rel="noreferrer" title={`Play the ${playable.format ? shapeLabel(playable.format) : ""} mp4, ${bytes(playable.bytes)}`}>
                      <Play className="size-3" /> Play
                    </a>
                  </Button>
                )}
                <Button size="xs" variant="ghost" className="h-6 shrink-0 px-1.5 text-[12px] text-muted-foreground hover:text-foreground" asChild>
                  <a href={exportsHref(exportIdOf(name, first))} title="Open in Exports">
                    <ArrowUpRight className="size-3" /> Open in Exports
                  </a>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon-xs" variant="ghost" className="shrink-0 text-muted-foreground" aria-label={`More for ${renderName(first)}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {batch
                      .filter((r) => r.file && r !== playable)
                      .map((r) => (
                        <DropdownMenuItem key={`${r.format ?? ""}/${r.id}`} className="text-xs" asChild>
                          <a href={mp4Of(name, r)} target="_blank" rel="noreferrer">
                            Play {r.format ? shapeLabel(r.format) : "mp4"}
                          </a>
                        </DropdownMenuItem>
                      ))}
                    {batch
                      .filter((r) => r.file && r.format)
                      .map((r) => {
                        const shipping = ships[r.format!] === r.id;
                        return (
                          <DropdownMenuItem key={`ship/${r.format!}`} className="text-xs" disabled={ship.isPending} onSelect={() => ship.mutate({ ships: { [r.format!]: shipping ? null : r.id } })}>
                            {shipping ? `Drop the ${shapeLabel(r.format!)} choice` : `Choose ${shapeLabel(r.format!)}`}
                          </DropdownMenuItem>
                        );
                      })}
                    <DropdownMenuItem className="text-xs" asChild>
                      <a href={exportsHref(exportIdOf(name, first))}>Open in Exports</a>
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-xs text-destructive" onSelect={() => setDeleting(batch)}>
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            );
          })}
        </ul>
      )}
      {dialog && batches.length > 0 && (
        <a href={exportsHref(null, { composition: name })} className="block text-[12px] text-muted-foreground hover:text-foreground">
          See all
        </a>
      )}
      {!dialog && batches.length > SHOWN && (
        <button type="button" className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setOlder((o) => !o)}>
          {older ? "Show fewer" : `Show ${batches.length - SHOWN} older`}
        </button>
      )}
      {deleting && (
        <div role="alertdialog" aria-label="Delete the export" className="space-y-2 rounded-md border border-destructive/50 bg-destructive/[0.06] p-2.5">
          <p className="break-words">
            Deletes the export <span className="tc font-medium">{renderName(deleting[0]!)}</span>
            {deleting.some((r) => r.format) && ` in ${deleting.map((r) => (r.format ? shapeLabel(r.format) : "mp4")).join(" and ")}`} ({deleting.map((r) => r.id).join(", ")}): {deleting.length > 1 ? "their mp4s and records go" : "its mp4 and its record go"} from the store. {deleting.length > 1 ? "They" : "It"} can't be played or downloaded again.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" className="h-7" onClick={() => void remove(deleting)}>
              Delete export
            </Button>
            <Button size="sm" variant="ghost" className="h-7" autoFocus onClick={() => setDeleting(null)}>
              Not now
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
