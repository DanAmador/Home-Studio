import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Crop, Link2, Shapes } from "lucide-react";
import type { CompositionDetail, CompositionShot, FilmJob } from "@homestudio/contract/api";
import { isHolding, placedLeaves } from "@homestudio/contract/scenes";
import { api } from "@/lib/api";
import { blockMark, sceneLabel } from "@/lib/hyperframes";
import { cn } from "@/lib/utils";
import { choiceCount } from "./alternatives";
import { footageOf, pictureOf } from "./composition-helpers";
import { shapeLabel } from "./project-panels";
import { clipKeeper, type MadeClip, type TrackClip } from "./tracks";
import { useRegistryTitles } from "./registry-titles";
import { everyClip, seamsOf } from "./scene-level";
import { missingFootage, sceneStatus, type SceneLevel as StatusLevel, type SceneStatus } from "./scene-status";
import { anchorTrouble, anchorWords } from "./words";

const DOT: Record<Exclude<StatusLevel, "ok">, string> = {
  bad: "bg-red-500",
  warn: "bg-amber-400",
  busy: "animate-pulse motion-reduce:animate-none bg-primary",
};

/** The one dot for a scene's footage: red, amber or pulsing, its tooltip every line of it. */
function StatusDot({ level, lines }: { level: Exclude<StatusLevel, "ok">; lines: string[] }) {
  return <span data-status={level} role="img" aria-label={lines.join(". ")} title={lines.join("\n")} className={cn("size-2 shrink-0 rounded-full ring-1 ring-black/40", DOT[level])} />;
}

const WORST: StatusLevel[] = ["bad", "warn", "busy", "ok"];

/**
 * The Scenes row's clips: each scene of the level the studio is at (`level`, the top level when it's gone into
 * none) end to end with its picture, named by its copy's title (its slot when it has none), and the tags that say
 * what's going on with it: the composition it plays, the word its start is held to, and one status dot for its
 * footage (a scene a block of HyperFrames' registry made is named by the block's title and carries one icon, the
 * rail's own for a block, HomeStudio#124; a component applied to it is in that icon's tooltip, never a mark of its
 * own), whose tooltip lists every issue (missing, marks changed, holding its last frame, outdated, filming)
 * and the facts (made from a recipe, framed apart in the other format). A scene that holds scenes is one block
 * with its first scene's picture, a cut drawn where its scenes meet and its scenes' issues on its dot; any scene
 * shows how many other films or cases its scenes could play.
 */
export function useSceneClips({
  detail,
  scenes,
  fps,
  jobOf,
  other,
  framedSlots,
  lostSlots,
}: {
  detail: CompositionDetail | undefined;
  /** The scenes drawn: a level's, placed, or the clips of the rows above. */
  scenes: readonly CompositionShot[] | undefined;
  fps: number;
  jobOf: (shot: string) => FilmJob | undefined;
  /** The format shown, when it isn't the composition's own. */
  other: { id: string } | null;
  /** The scenes framed apart in that format. */
  framedSlots: ReadonlySet<string>;
  /** The scenes where a crop of the wide film loses the action in that format, by slot, with how many places. */
  lostSlots: ReadonlyMap<string, number>;
}): TrackClip[] {
  // The same question the Project tab asks, so one answer serves both.
  const freshness = useQuery({ queryKey: ["composition", detail?.name, "outdated"], queryFn: () => api.outdated(detail!.name), staleTime: 5_000, enabled: !!detail });
  const freshData = freshness.data;
  // A block's scene reads as the block, by the registry's title (undefined until read, or for a composition with no such scene).
  const titles = useRegistryTitles(detail);
  // The clips as they were drawn last: a clip whose determinants are the same is the same object (clipKeeper).
  const [keep] = useState(clipKeeper);
  return useMemo<TrackClip[]>(() => {
    if (!detail || !scenes) return keep([]);
    const leaves = placedLeaves(everyClip(detail));
    const above = new Set(detail.above?.map((a) => a.slot));
    const missingSummary = missingFootage(detail.footage, leaves.length);
    const statusOf = (s: CompositionShot) => {
      const f = footageOf(detail, s);
      const job = f && jobOf(f.shot);
      const filming = job && !["done", "failed", "cancelled"].includes(job.state);
      const frames = job?.progress?.frames;
      const st = sceneStatus({
        missing: f ? !f.present : false,
        filming: filming ? { percent: job.state === "filming" && frames ? (frames.done / Math.max(1, frames.total)) * 100 : null } : null,
        marksChanged: s.marksChanged,
        hold: s.hold,
        outdated: (f && freshData?.find((o) => o.shot === f.shot)?.outdated) ?? null,
        recipe: f?.case ? (s.recipe ?? f.case.case) : null,
        framedIn: other && framedSlots.has(s.slot) ? shapeLabel(other.id) : null,
      });
      if (f && !f.present && !filming && missingSummary && missingSummary.missing > 1) {
        st.lines.push(`${missingSummary.missing} of ${missingSummary.of} scenes have no clip`);
      }
      return st;
    };
    const made = scenes.map((s): MadeClip => {
      // A holder shows its first scene's picture and footage, and its scenes' issues, each named.
      const inner = isHolding(s) ? leaves.filter((l) => l.path?.includes(s.slot)) : null;
      const first = inner?.[0] ?? s;
      const f = footageOf(detail, first);
      let status: SceneStatus = statusOf(s);
      if (inner) {
        // Its own (holding its last frame before the next scene's word), then each of its scenes', named.
        const each = [{ st: status, name: null as string | null }, ...inner.map((l) => ({ st: statusOf(l), name: l.copy?.title?.trim() || l.slot }))];
        const worst = WORST.find((w) => each.some((x) => x.st.level === w)) ?? "ok";
        status = { level: worst, lines: each.flatMap(({ st, name }) => (st.level === "ok" ? [] : st.lines.map((line) => (name ? `${name}: ${line}` : line)))) };
      }
      const picture = pictureOf(detail, first, f);
      const label = sceneLabel(s, titles);
      const block = blockMark(s, titles);
      const from = Math.round(s.start * fps);
      const to = Math.round((s.start + s.seconds) * fps);
      // A head drag lets out as much footage as there is before its (first scene's) start; a clip above starts earlier by it, at 0 at the earliest.
      const head = Math.round((first.head / (first.rate || 1)) * fps);
      const before = above.has(s.slot) ? Math.min(head, from) : head;
      // An end drag lets out what its (last scene's) footage has left; how long that is may not be known.
      const last = inner?.at(-1) ?? s;
      const after = last.footageSeconds === undefined ? undefined : Math.max(0, Math.floor(((last.footageSeconds - last.head) / (last.rate || 1) - last.seconds) * fps + 1e-3));
      const missing = inner ? inner.some((l) => footageOf(detail, l)?.present === false) : f ? !f.present : false;
      const lost = other ? (lostSlots.get(s.slot) ?? 0) : 0;
      const seams = seamsOf(s, fps);
      const choices = choiceCount(s, freshData);
      // Everything its clip is made of, in one string (its seams and choices are kept apart).
      const sig = JSON.stringify([label, from, to, picture, missing, before, after ?? null, status.level, status.lines, block, s.composition ?? null, s.anchor ? [anchorWords(s.anchor), s.anchor.flag ?? null, anchorTrouble(s.anchor)] : null, lost, lost > 0 ? other?.id : null, s.joint?.transition ?? null, s.joint?.blend ?? null]);
      return {
        key: s.slot,
        sig,
        seams,
        choices,
        make: () =>
          ({
            key: s.slot,
            label,
            from,
            to,
            picture,
            missing,
            room: { before, after },
            ...(seams.length ? { seams } : {}),
            ...(choices ? { choices } : {}),
            ...(s.joint?.transition || s.joint?.blend !== undefined ? { joint: { transition: s.joint.transition, blend: s.joint.blend } } : {}),
            tags: (
              <>
                {status.level !== "ok" && <StatusDot level={status.level} lines={status.lines} />}
                {/* A block's scene, marked as the rail marks a block: one icon, its words in the tooltip (the components applied are in them, not on the clip). */}
                {block && (
                  <span data-block className="shrink-0 text-[var(--chart-1)]" title={block}>
                    <Shapes className="size-3" />
                  </span>
                )}
                {lost > 0 && other && (
                  <span data-lost-action className="shrink-0 text-amber-400" title={`Crop loses the action in ${shapeLabel(other.id)}: film a tall pass from Framing`}>
                    <Crop className="size-3" />
                  </span>
                )}
                {s.composition && (
                  <span data-composition className="tc shrink-0 rounded bg-primary/80 px-1 text-[12px] text-primary-foreground" title={`Plays the composition ${s.composition}: double-click to edit it from inside`}>
                    {s.composition}
                  </span>
                )}
                {/* Its start held to a word of the voice (HomeStudio#106). */}
                {s.anchor && (
                  <span data-anchored className={cn("tc flex shrink-0 items-center gap-0.5 rounded px-1 text-[12px]", s.anchor.flag ? "bg-amber-300/90 text-black" : "bg-[var(--chart-5)]/85 text-black")} title={`Starts on ${anchorWords(s.anchor)}${anchorTrouble(s.anchor) ? `: ${anchorTrouble(s.anchor)}` : ""}`}>
                    <Link2 className="size-2.5" /> {anchorWords(s.anchor)}
                  </span>
                )}
              </>
            ),
          }) satisfies TrackClip,
      };
    });
    return keep(made);
    // The inputs may be new objects each render; what comes of them is what the signatures compare.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, scenes, fps, jobOf, other, framedSlots, lostSlots, freshData, titles]);
}
