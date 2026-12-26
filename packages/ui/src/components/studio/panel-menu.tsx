import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/parts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** The place beside a side panel's heading, where its menu goes. */
export const PanelHeadSlot = createContext<HTMLElement | null>(null);

/** What a panel is used for rarely, behind one ⋯ beside its heading (in place, where a panel is drawn without one). */
export function PanelMenu({ label, children }: { label: string; children: ReactNode }) {
  const slot = useContext(PanelHeadSlot);
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button look="bare" className="size-8 p-0" aria-label={label} title={label}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return slot ? createPortal(menu, slot) : <div className="flex justify-end">{menu}</div>;
}
