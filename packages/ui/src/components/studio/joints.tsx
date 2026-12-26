import { Blend } from "lucide-react";
import { memo, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { SceneTransition, SetSceneJoint } from "@homestudio/contract/api";
import { Button, Field } from "@/components/parts";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useAxis, useScale } from "../recipe-editor/timeline";
import { BlendSlope } from "./blend-slope";
import { keysOf } from "./keys";
import type { TrackClip } from "./tracks";

/**
 * The cuts of a row of clips: where each meets the one before it. A cut shows a small mark while the row is pointed at, and
 * always once it has a transition. A click opens the kinds and the length; the slope's side drags the length; ⌫ takes it
 * away. ⇧ or ⌘ click picks more cuts, and so do picked neighbours: a choice on one of them sets them all, as one change.
 */

const TRANSITIONS: [SceneTransition, string][] = [
  ["cut", "Cut"],
  ["crossfade", "Crossfade"],
  ["slide-left", "Slide left"],
  ["slide-right", "Slide right"],
  ["push", "Push"],
];
const labelOf = (kind: SceneTransition) => TRANSITIONS.find(([id]) => id === kind)![1];
/** The length a transition that says none plays for, as the runtime does. */
const LENGTH = 0.4;
const tenth = (seconds: number) => Math.max(0.1, Math.round(seconds * 10) / 10);

const ASK = "homestudio:transition";
/** The page's key: opens the picked cuts, else the cut nearest `frame`. */
export const askForTransition = (frame: number) => window.dispatchEvent(new CustomEvent(ASK, { detail: frame }));

type Joint = NonNullable<TrackClip["joint"]>;
/** Changes the joints of these clips, all in one; an answer of null says it wasn't made. */
export type OnJoint = (clips: TrackClip[], change: SetSceneJoint) => void | Promise<unknown>;

export const Joints = memo(function Joints({
  clips,
  shown,
  selected,
  picked,
  onJoint,
}: {
  clips: TrackClip[];
  /** The clips drawn now, by key. */
  shown: ReadonlySet<string>;
  selected: string | null;
  picked?: ReadonlySet<string>;
  /** Unsaid, the joints are only shown. */
  onJoint?: OnJoint;
}) {
  const scale = useScale();
  const [open, setOpen] = useState<string | null>(null);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  // What was chosen and isn't answered yet, drawn at once.
  const [sent, setSent] = useState<Record<string, Joint>>({});
  const saved = JSON.stringify(clips.map((c) => [c.key, c.joint]));
  useEffect(() => setSent({}), [saved]);

  const cuts = clips.slice(1);
  const isPicked = (key: string) => selected === key || !!picked?.has(key);
  /** The cuts picked: the marks ⇧ clicked, and those between two picked clips. */
  const pickedCuts = clips.flatMap((c, i) => (i > 0 && (marked.has(c.key) || (isPicked(c.key) && isPicked(clips[i - 1]!.key))) ? [c] : []));
  /** What a choice on this cut sets. */
  const targets = (clip: TrackClip) => (pickedCuts.some((c) => c.key === clip.key) ? pickedCuts : [clip]);
  const jointOf = (c: TrackClip): Joint => sent[c.key] ?? c.joint ?? {};
  const kindOf = (c: TrackClip) => jointOf(c).transition ?? "cut";

  const send = (to: TrackClip[], change: SetSceneJoint) => {
    if (!onJoint || !to.length) return;
    const drawn = to.map((c) => {
      const j: Joint = { ...jointOf(c) };
      if (change.transition !== undefined) j.transition = change.transition ?? undefined;
      if (change.blend !== undefined) j.blend = change.blend ?? undefined;
      return [c.key, j] as const;
    });
    setSent((was) => ({ ...was, ...Object.fromEntries(drawn) }));
    const answer = onJoint(to, change);
    void Promise.resolve(answer).then((r) => r === null && setSent({}), () => setSent({}));
    return answer;
  };
  const choose = (clip: TrackClip, kind: SceneTransition) => {
    const to = targets(clip);
    if (to.every((c) => kindOf(c) === kind)) return;
    send(to, kind === "cut" || to.every((c) => jointOf(c).blend !== undefined) ? { transition: kind } : { transition: kind, blend: jointOf(clip).blend ?? LENGTH });
  };
  const setLength = (clip: TrackClip, seconds: number) => send(targets(clip).filter((c) => kindOf(c) !== "cut"), { blend: tenth(seconds) });
  const takeAway = (clip: TrackClip) => send(targets(clip).filter((c) => kindOf(c) !== "cut"), { transition: null, blend: null });

  // The page's key.
  const ask = useRef<(frame: number) => void>(null);
  ask.current = (frame) => {
    const far = (c: TrackClip) => Math.abs(c.from - frame);
    const at = pickedCuts[0] ?? [...cuts].sort((x, y) => far(x) - far(y))[0];
    if (at) setOpen(at.key);
  };
  const can = !!onJoint;
  useEffect(() => {
    if (!can) return;
    const heard = (e: Event) => ask.current?.((e as CustomEvent<number>).detail);
    window.addEventListener(ASK, heard);
    return () => window.removeEventListener(ASK, heard);
  }, [can]);

  // A press anywhere else lets go of the cuts picked.
  useEffect(() => {
    if (!marked.size) return;
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest("[data-joint], [data-joint-menu], [data-blend-handle]"))) setMarked(new Set());
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [marked.size]);

  return (
    <div className="group/cuts contents">
      <div className="pointer-events-none absolute inset-0 z-20">
        {cuts.map((clip) =>
          shown.has(clip.key) || open === clip.key ? (
            <Cut
              key={clip.key}
              clip={clip}
              x={scale.at(clip.from)}
              max={Math.min(30, Math.max(0.1, (clip.to - clip.from) / scale.fps))}
              kind={kindOf(clip)}
              seconds={jointOf(clip).blend ?? LENGTH}
              on={open === clip.key || pickedCuts.some((c) => c.key === clip.key)}
              open={open === clip.key}
              among={targets(clip).map((c) => ({ kind: kindOf(c) }))}
              live={can}
              onOpen={(next) => {
                if (next && !pickedCuts.some((c) => c.key === clip.key)) setMarked(new Set());
                setOpen((was) => (next ? clip.key : was === clip.key ? null : was));
              }}
              onMark={() =>
                setMarked((was) => {
                  const next = new Set(was);
                  if (!next.delete(clip.key)) next.add(clip.key);
                  return next;
                })
              }
              onLetGo={marked.size ? () => setMarked(new Set()) : undefined}
              onChoose={(kind) => choose(clip, kind)}
              onLength={(v) => setLength(clip, v)}
              onRemove={() => takeAway(clip)}
            />
          ) : null,
        )}
      </div>
    </div>
  );
});

/** A transition's slope, as long as it plays on the axis as it is zoomed: it alone follows the zoom, not its cut. */
function Slope({ from, ...props }: { from: number } & Omit<Parameters<typeof BlendSlope>[0], "pxPerSecond" | "left">) {
  const a = useAxis();
  return <BlendSlope {...props} left={a.x(from)} pxPerSecond={a.pxPerFrame * a.fps} />;
}

function Cut({
  clip,
  x,
  max,
  kind,
  seconds,
  on,
  open,
  among,
  live,
  onOpen,
  onMark,
  onLetGo,
  onChoose,
  onLength,
  onRemove,
}: {
  clip: TrackClip;
  /** Its place on the plot, as CSS. */
  x: string;
  max: number;
  kind: SceneTransition;
  seconds: number;
  on: boolean;
  open: boolean;
  /** The cuts a choice here sets, this one among them. */
  among: { kind: SceneTransition }[];
  live: boolean;
  onOpen: (open: boolean) => void;
  onMark: () => void;
  onLetGo?: () => void;
  onChoose: (kind: SceneTransition) => void;
  onLength: (seconds: number) => void | Promise<unknown>;
  onRemove: () => void;
}) {
  const mark = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const escaped = useRef(false);
  // Its menu is made the first time it opens: a long show has hundreds of cuts.
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  const set = kind !== "cut";
  const said = set ? `${labelOf(kind)}, ${seconds} s` : "Cut";
  const takes = (e: KeyboardEvent) => e.key === "Delete" || e.key === "Backspace";
  const swallow = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      {set && (
        <Slope
          seconds={seconds}
          max={max}
          from={clip.from}
          top={3}
          height={16}
          // Its handle stays clear of the mark, however short the transition.
          minWidth={18}
          grip
          color="var(--primary)"
          title={`${labelOf(kind)} over ${seconds} s${live ? "; drag its side to change it" : ""}`}
          onCommit={live ? onLength : undefined}
        />
      )}
      {live && (
        <button
          ref={mark}
          type="button"
          data-joint={clip.key}
          aria-label={`Transition before ${clip.label}: ${said}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={`${said}. Click to change it (${keysOf("transition")})`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.shiftKey || e.metaKey || e.ctrlKey) onMark();
            else onOpen(!open);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onOpen(true);
          }}
          onKeyDown={(e) => {
            if (takes(e)) {
              swallow(e);
              onRemove();
            } else if (e.key === "Escape" && onLetGo) {
              swallow(e);
              onLetGo();
            }
          }}
          className={cn(
            "pointer-events-auto absolute top-[2px] z-[3] flex size-[18px] -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border shadow-sm outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
            set ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground opacity-0 hover:opacity-100 group-hover/cuts:opacity-80",
            on && "opacity-100 ring-2 ring-foreground",
          )}
          style={{ left: x }}
        >
          <Blend aria-hidden className="size-3" />
        </button>
      )}
      {live && opened && (
        <Popover open={open} onOpenChange={onOpen}>
          <PopoverAnchor virtualRef={mark as RefObject<HTMLButtonElement>} />
          <PopoverContent
            ref={menu}
            data-joint-menu
            side="top"
            className="w-[26rem]"
            aria-label="Transition"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              escaped.current = false;
              mark.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
              menu.current?.querySelector<HTMLElement>(`[data-kind="${kind}"]`)?.focus();
            }}
            onEscapeKeyDown={() => (escaped.current = true)}
            // Back to the mark after Escape, so ⌫ and Enter go on from there.
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              if (escaped.current) mark.current?.focus();
            }}
            onKeyDown={(e) => {
              // ⌘Z stays the page's; every other key is this list's while it's open.
              if (e.metaKey || e.ctrlKey) return;
              e.stopPropagation();
              if (takes(e) && !(e.target instanceof HTMLInputElement)) {
                e.preventDefault();
                onRemove();
                escaped.current = true;
                onOpen(false);
              }
            }}
          >
            <p className="type-small text-muted-foreground">{among.length > 1 ? `Transition on ${among.length} cuts` : `Transition before ${clip.label}`}</p>
            <Kinds now={among.every((c) => c.kind === among[0]!.kind) ? among[0]!.kind : null} seconds={seconds} onChoose={onChoose} />
            <div className="flex items-end gap-2">
              <Length seconds={seconds} max={max} disabled={among.every((c) => c.kind === "cut")} onLength={onLength} />
              <Button look="bare" disabled={among.every((c) => c.kind === "cut")} onClick={onRemove}>
                Remove (⌫)
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}

/** The five kinds, each shown playing. ← and → go along them. */
function Kinds({ now, seconds, onChoose }: { now: SceneTransition | null; seconds: number; onChoose: (kind: SceneTransition) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label="Kind"
      className="grid grid-cols-5 gap-1"
      onKeyDown={(e) => {
        const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
        all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus();
      }}
    >
      {TRANSITIONS.map(([id, label]) => (
        <Button key={id} look="bare" role="radio" aria-checked={now === id} data-kind={id} onClick={() => onChoose(id)} className={cn("h-auto flex-col gap-1 px-0.5 py-1.5", now === id && "bg-muted text-foreground ring-1 ring-primary")}>
          <Preview kind={id} seconds={seconds} />
          <span className="type-small">{label}</span>
        </Button>
      ))}
    </div>
  );
}

/** The clip before (grey) giving way to the one after (yellow), over the length set, again and again. */
function Preview({ kind, seconds }: { kind: SceneTransition; seconds: number }) {
  const before = useRef<HTMLSpanElement>(null);
  const after = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const hold = 0.7;
    const total = seconds + 2 * hold;
    const [from, to] = [hold / total, (hold + seconds) / total];
    /** Held at `a`, gone to `b` over the transition (at once for a cut), held there. */
    const play = (el: HTMLElement | null, a: Keyframe, b: Keyframe) =>
      el?.animate?.(
        [
          { ...a, offset: 0 },
          { ...a, offset: kind === "cut" ? 0.5 : from },
          { ...b, offset: kind === "cut" ? 0.5 : to },
          { ...b, offset: 1 },
        ],
        { duration: total * 1000, iterations: Infinity },
      );
    const moving =
      kind === "slide-left" || kind === "push"
        ? play(after.current, { transform: "translateX(100%)" }, { transform: "translateX(0%)" })
        : kind === "slide-right"
          ? play(after.current, { transform: "translateX(-100%)" }, { transform: "translateX(0%)" })
          : play(after.current, { opacity: 0 }, { opacity: 1 });
    const leaving = kind === "push" ? play(before.current, { transform: "translateX(0%)" }, { transform: "translateX(-100%)" }) : undefined;
    return () => {
      moving?.cancel();
      leaving?.cancel();
    };
  }, [kind, seconds]);
  return (
    <span aria-hidden className="relative block h-9 w-16 overflow-hidden rounded-sm border border-border">
      <span ref={before} className="absolute inset-0 flex items-center justify-center bg-muted-foreground type-small text-background">
        A
      </span>
      <span ref={after} className="absolute inset-0 flex items-center justify-center bg-primary type-small text-primary-foreground">
        B
      </span>
    </span>
  );
}

/** The length in seconds, typed: set on Enter or on leaving the field. */
function Length({ seconds, max, disabled, onLength }: { seconds: number; max: number; disabled: boolean; onLength: (seconds: number) => void | Promise<unknown> }) {
  const [typed, setTyped] = useState<string | null>(null);
  const commit = () => {
    const v = Number(typed);
    setTyped(null);
    if (typed !== null && typed.trim() !== "" && Number.isFinite(v) && v > 0 && tenth(Math.min(max, v)) !== seconds) void onLength(Math.min(max, v));
  };
  return (
    <Field
      label="Length in seconds"
      type="number"
      min={0.1}
      step={0.1}
      disabled={disabled}
      value={typed ?? String(seconds)}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}
