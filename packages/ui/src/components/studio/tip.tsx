import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Keys } from "./command-palette";

/**
 * A tool's tooltip: what it does and, in a key cap, the key that does it too. Wraps the one element that
 * triggers it; that element keeps its own `aria-label` for screen readers.
 */
export function Tip({ label, keys, children }: { label: ReactNode; keys?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>
        {label}
        {keys && <Keys keys={keys} />}
      </TooltipContent>
    </Tooltip>
  );
}
