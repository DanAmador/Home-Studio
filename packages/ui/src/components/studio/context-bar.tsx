import { createPortal } from "react-dom";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { MenuItem, Tool } from "./studio-toolbar";
import { Tip } from "./tip";

/**
 * The bar over the picture for what's picked (a scene, a cue, an audio clip, an element): the actions on it, with the words
 * that used to sit on the timeline's row and in the scene inspector's head. Nothing picked, no bar. It is drawn into `host`,
 * a strip the monitor holds at its top, so it floats over the picture; each action is the timeline's own handler.
 */
export function ContextBar({ host, label, tools, more }: { host: HTMLElement | null; label: string; tools: Tool[]; more: MenuItem[] }) {
  if (!host) return null;
  return createPortal(
    <div role="toolbar" aria-label={`Actions on ${label}`} className="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full border bg-background/90 px-1.5 py-1 shadow-md backdrop-blur [scrollbar-width:none]">
      <span className="max-w-40 shrink-0 truncate px-2 text-[11px] text-muted-foreground">{label}</span>
      {tools.map((t) => {
        const Icon = t.icon;
        const button = (
          <Button size="sm" variant="ghost" className={cn("h-7 gap-1.5 rounded-full px-2 text-xs", t.danger && "hover:text-destructive")} disabled={t.disabled} onClick={t.run} aria-label={t.label}>
            <Icon className="size-3.5" /> {t.label}
          </Button>
        );
        return (
          <Tip key={t.id} label={t.tip} keys={t.keys}>
            {t.disabled ? <span className="inline-flex">{button}</span> : button}
          </Tip>
        );
      })}
      {more.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" className="size-7 rounded-full" aria-label="More actions">
              <Ellipsis className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            {more.map((m) => {
              const Icon = m.icon;
              return (
                <DropdownMenuItem key={m.id} variant={m.danger ? "destructive" : "default"} disabled={m.disabled} onSelect={m.run} className="text-xs">
                  {Icon && <Icon className="size-3.5" />}
                  {m.label}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>,
    host,
  );
}
