import { useState } from "react";
import { Captions } from "lucide-react";
import type { CaptionTrack } from "@homestudio/contract/api";
import { cn } from "@/lib/utils";
import { inSpan, Row, useAxis, useViewSpan } from "../recipe-editor/timeline";
import { TrackLabel } from "./tracks";
import { rove } from "./words";

/**
 * The composition's captions on its timeline (HomeStudio#106): the groups HomeStudio makes from the
 * voice's words, one caption track over the whole cut, each group where it's on screen. They follow
 * the words, so they're shown, not dragged; a pick seeks to one. Hiding a word or breaking a group is
 * the word editor's.
 */
export function CaptionRow({ captions, fps, seek }: { captions: CaptionTrack | null; fps: number; seek: (frame: number) => void }) {
  const a = useAxis();
  const span = useViewSpan();
  const groups = captions?.groups;
  // Only the groups in view (a screen either side).
  const shown = !groups ? [] : span.to === Infinity ? groups : groups.filter((g) => inSpan(a, span, Math.round(g.start * fps), Math.round(g.end * fps)));
  // One tab stop for the band: the chip last focused (else the first in view); ←/→ walk the rest.
  const [last, setLast] = useState<string>();
  const stop = shown.some((g) => g.id === last) ? last : shown[0]?.id;
  if (!captions || captions.groups.length === 0) return null;
  return (
    <Row h={26} group="Captions" label={<TrackLabel icon={Captions} hint="What the composition shows of its voice's words, on the rail: grouped from the words every time they change">{captions.hidden ? "Captions · hidden" : "Captions"}</TrackLabel>}>
      {shown.map((g) => {
        const from = Math.round(g.start * fps);
        const left = a.x(from);
        const width = Math.max(8, a.x(Math.round(g.end * fps)) - left);
        return (
          <button
            key={g.id}
            type="button"
            data-caption-group={g.id}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => seek(from)}
            tabIndex={g.id === stop ? 0 : -1}
            onFocus={() => setLast(g.id)}
            onKeyDown={(e) => {
              const chips = [...e.currentTarget.parentElement!.querySelectorAll<HTMLElement>("[data-caption-group]")];
              const to = rove(e.key, chips.indexOf(e.currentTarget), chips.length);
              if (to === null) return;
              e.preventDefault();
              e.stopPropagation();
              chips[to]?.focus();
            }}
            title={`${g.text} · ${g.start.toFixed(2)}–${g.end.toFixed(2)}s`}
            className={cn("tc absolute top-[3px] h-5 truncate rounded-[4px] border border-white/15 bg-white/[0.07] px-1.5 text-left text-[10px] leading-[18px] text-foreground/85 outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-ring", captions.hidden && "opacity-50")}
            style={{ left, width }}
          >
            {g.text}
          </button>
        );
      })}
    </Row>
  );
}
