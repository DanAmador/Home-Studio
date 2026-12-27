import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAxis } from "../recipe-editor/timeline";

/**
 * Its dashed edge, as a picture of one dash repeated along each side. A dashed border is cut into its dashes for every piece of the
 * screen painted, and zoomed into a long show the row is as wide as 80 screens: that was most of the cost of a zoom step.
 */
const [ALONG, DOWN] = ["linear-gradient(90deg, var(--dash) 3px, transparent 3px)", "linear-gradient(var(--dash) 3px, transparent 3px)"];
const DASHES = {
  backgroundImage: [ALONG, ALONG, DOWN, DOWN].join(),
  backgroundSize: "6px 1px, 6px 1px, 1px 6px, 1px 6px",
  backgroundPosition: "0 0, 0 100%, 0 0, 100% 0",
  backgroundRepeat: "repeat-x, repeat-x, repeat-y, repeat-y",
};

/** What a row with nothing on it offers: one quiet dashed place across it, whose press starts it. Dragged from, it is empty timeline (pick-box.tsx). */
export function EmptyRow({ label, onPress, lit = false }: { label: string; onPress: () => void; /** Something that belongs here is held over it. */ lit?: boolean }) {
  const a = useAxis();
  return (
    <Button variant="ghost" data-empty-row onClick={onPress} aria-label={label} className={cn("absolute inset-x-3 inset-y-1 h-auto justify-start rounded-[5px] border-0 px-0 py-0 text-xs font-normal text-muted-foreground [--dash:var(--border)]", lit && "text-foreground [--dash:var(--primary)]")} style={DASHES}>
      {/* It stays in view while the row scrolls sideways. */}
      <span className="sticky px-2.5" style={{ left: a.gutter + 12 }}>
        {label}
      </span>
    </Button>
  );
}
