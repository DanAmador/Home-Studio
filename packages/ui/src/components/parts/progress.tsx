import { useId } from "react";
import { Progress as ProgressPrimitive } from "radix-ui";

/** Work under way: what is happening, in words, over a bar. `value` is 0 to 100; null while nobody knows how far it is. */
export function Progress({ label, value }: { label: string; value: number | null }) {
  const id = useId();
  const at = value === null || !Number.isFinite(value) ? null : Math.min(100, Math.max(0, value));
  return (
    <div className="w-full min-w-0 type-body">
      <span id={id} className="block truncate">{label}</span>
      <ProgressPrimitive.Root value={at} aria-labelledby={id} className="relative mt-2 h-1 overflow-hidden rounded-full bg-secondary">
        {at === null ? (
          <ProgressPrimitive.Indicator className="absolute inset-y-0 left-1/3 w-1/3 bg-primary motion-safe:animate-[words-run_1.6s_linear_infinite]" />
        ) : (
          <ProgressPrimitive.Indicator className="h-full bg-primary transition-[width]" style={{ width: `${at}%` }} />
        )}
      </ProgressPrimitive.Root>
    </div>
  );
}
