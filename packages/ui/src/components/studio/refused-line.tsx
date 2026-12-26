import { Button } from "@/components/parts";

/** Why the last edit wasn't made, in one line over the timeline's lower edge: nothing under the hand moves for it. The next edit lets go of it. */
export function RefusedLine({ why, way, onDismiss }: { why: string; /** The way on, when there is one. */ way?: { label: string; go: () => void }; onDismiss: () => void }) {
  return (
    <div role="alert" className="absolute inset-x-0 bottom-0 z-30 flex items-center gap-3 border-t bg-background px-4 py-1.5 type-body">
      <p className="min-w-0 truncate" title={why}>
        {why}
      </p>
      {way && (
        <Button className="shrink-0" onClick={way.go}>
          {way.label}
        </Button>
      )}
      <Button look="bare" className="ml-auto shrink-0" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}
