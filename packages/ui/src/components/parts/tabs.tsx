import type { ReactNode } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { FOCUS } from "./look";

export type TabItem<T extends string = string> = { id: T; label: string; count?: number; /** What it says on hover, when its label is short for something. */ title?: string };

/** Moves between the places of one page; `children` is the open place. Left, Right, Home and End move and open. To filter what is already on show, use `Switch`. */
export function Tabs<T extends string>({ items, value, onChange, children, ...props }: { items: readonly TabItem<T>[]; value: T; onChange: (id: T) => void; children?: ReactNode; "aria-label": string }) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={(id) => onChange(id as T)} className="w-full min-w-0 type-body">
      <TabsPrimitive.List aria-label={props["aria-label"]} className="mb-5 flex gap-6 overflow-x-auto border-b">
        {items.map(({ id, label, count }) => (
          <TabsPrimitive.Trigger
            key={id}
            value={id}
            className={cn(FOCUS, "shrink-0 border-b-2 border-transparent pt-2 pb-2.5 whitespace-nowrap text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 data-[state=active]:border-primary data-[state=active]:font-semibold data-[state=active]:text-foreground")}
          >
            {label}
            {count !== undefined && <span className="ml-1.5 font-normal text-muted-foreground">{count}</span>}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      <TabsPrimitive.Content value={value} className={FOCUS}>
        {children}
      </TabsPrimitive.Content>
    </TabsPrimitive.Root>
  );
}
