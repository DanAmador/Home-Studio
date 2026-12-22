import { Shapes } from "lucide-react";
import type { CompositionDetail, CompositionShot, MountedOverlay } from "@homestudio/contract/api";
import { overlaysOf, overlayLabel, type Titles } from "@/lib/hyperframes";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { TrackLabel } from "./tracks";

/**
 * The blocks of HyperFrames' registry mounted **over** scenes, on their own row (HomeStudio#145).
 *
 * **Why a row and not a mark on the covered clip.** HomeStudio#124 gave a component no mark, because a
 * component is a matter of a scene's inside — it changes how the scene animates — and a clip is read at a
 * glance, so a second mark cost more than it told. An overlay is not inside anything: it has a host of its
 * own, a file of its own, a length of its own and a lane of its own (4, over the scenes and under the
 * captions), and it covers part of the picture for part of a scene. That is a thing on the cut with a start
 * and a length, which is what a clip is. Drawing none of it would leave the player showing a follow badge
 * that nothing on the timeline accounts for, which is worse than a row.
 *
 * **Why "Blocks" and not "Overlays".** *Overlays* is taken and on screen: the Camera and Text & effects
 * lanes are drawn as one group under that name (`lanes.tsx`). A second meaning for a word already in the
 * timeline is the second vocabulary HomeStudio#123 ruled out. The registry's own words are *block* and
 * *component* with no umbrella over them, and what this row holds is blocks — so it is said in the word the
 * rail already uses for them. A block that became a scene of its own is on the Scenes row and reads as a
 * scene (#124); only a block that covers a scene has nowhere else to be, which is exactly this row's set.
 *
 * They follow the scene they are over, so they are shown and not dragged: a pick seeks to where one begins.
 * Moving or taking one away is the inspector's, once it has them.
 */
export function BlocksRow({ detail, fps, seek, titles }: { detail: CompositionDetail; fps: number; seek: (frame: number) => void; titles?: Titles }) {
  const a = useAxis();
  const span = useViewSpan();
  const mounted = overlaysOf(detail.shotsInOrder);
  if (mounted.length === 0) return null;
  const shown = span.to === Infinity ? mounted : mounted.filter((o) => inSpan(a, span, Math.round(o.start * fps), Math.round((o.start + o.seconds) * fps)));
  return (
    <Row
      h={26}
      group="Scenes"
      label={
        <TrackLabel icon={Shapes} hint="Blocks of HyperFrames' registry laid over the scenes they cover, each from the second of its scene it begins at">
          Blocks
        </TrackLabel>
      }
    >
      {shown.map((o) => {
        const from = Math.round(o.start * fps);
        const left = a.x(from);
        const width = Math.max(8, a.x(Math.round((o.start + o.seconds) * fps)) - left);
        const title = overlayLabel(o, titles);
        return (
          <button
            key={o.slot}
            type="button"
            data-overlay={o.slot}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => seek(from)}
            title={`${title} over ${o.over}, ${o.at} s in, for ${o.seconds} s`}
            className={cn("tc absolute top-[3px] h-5 truncate rounded-[4px] border border-primary/35 bg-primary/15 px-1.5 text-left text-[12px] leading-[18px] text-foreground/85 outline-none hover:bg-primary/25 focus-visible:ring-2 focus-visible:ring-ring")}
            style={{ left, width }}
          >
            {title}
          </button>
        );
      })}
    </Row>
  );
}
