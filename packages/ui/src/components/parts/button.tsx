import type { ComponentProps } from "react";
import { Button as Base } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FOCUS } from "./look";

const LOOKS = {
  /** Yellow: the one thing this screen is for. One per screen. */
  main: { variant: "default", className: "bg-clip-border font-semibold" },
  plain: { variant: "secondary", className: "border-border" },
  /** No box: Cancel, Edit, and what stands beside two real buttons. */
  bare: { variant: "ghost", className: "text-muted-foreground" },
} as const;

/** A button, 32 px high. `asChild` gives its look to the link inside it. */
export function Button({ look = "plain", className, ...props }: Omit<ComponentProps<typeof Base>, "variant" | "size"> & { look?: keyof typeof LOOKS }) {
  return <Base type={props.asChild ? undefined : "button"} variant={LOOKS[look].variant} className={cn(FOCUS, "rounded-md px-3.5 type-body focus-visible:ring-0", LOOKS[look].className, className)} {...props} />;
}
