import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAxis } from "../recipe-editor/timeline";

/** What a row with nothing on it offers: one quiet dashed place across it, whose press starts it. Dragged from, it is empty timeline (pick-box.tsx). */
export function EmptyRow({ label, onPress, lit = false }: { label: string; onPress: () => void; /** Something that belongs here is held over it. */ lit?: boolean }) {
  const a = useAxis();
  return (
    <Button variant="ghost" data-empty-row onClick={onPress} aria-label={label} className={cn("absolute inset-x-3 inset-y-1 h-auto justify-start rounded-[5px] border border-dashed border-border px-0 py-0 text-xs font-normal text-muted-foreground", lit && "border-primary text-foreground")}>
      {/* It stays in view while the row scrolls sideways. */}
      <span className="sticky px-2.5" style={{ left: a.gutter + 12 }}>
        {label}
      </span>
    </Button>
  );
}
