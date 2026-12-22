import { cloneElement, createContext, Fragment, memo, type MouseEvent, type ReactElement, type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, type LucideIcon, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Keys } from "./command-palette";
import { Tip } from "./tip";

/**
 * The tool row both editors share (the composition studio and the recipe page): on the left a way back out
 * when there is one, then what acts on the cut (Split, Cut range, Delete), then Add ▾ with every kind that
 * can go over the picture, then the page's modes (Comments, Animation). Each tool says what it does, and its
 * key when it has one, in a tooltip. `ItemMenu` is the same actions on a right-click: inside an `ItemMenuHost`,
 * one menu for the whole page that opens with what was right-clicked, not one menu mounted on every row.
 */

/** A tool on the row: a ghost button with its icon and word. */
export interface Tool {
  id: string;
  label: string;
  icon: LucideIcon;
  /** What it does, said exactly: the tooltip. */
  tip: ReactNode;
  keys?: string;
  disabled?: boolean;
  /** It takes something away: red on hover. */
  danger?: boolean;
  run: () => void;
}

/** One thing Add ▾ puts at the playhead. */
export interface AddItem {
  id: string;
  label: string;
  icon: LucideIcon;
  color: string;
  keys?: string;
  disabled?: boolean;
  /** Said under the item when it can't be added, or what it adds. */
  hint?: string;
  count?: number;
  run: () => void;
}

export interface AddGroup {
  label?: string;
  items: AddItem[];
}

const Sep = () => <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />;

type ToolbarProps = { back?: ReactNode; tools: Tool[]; add?: AddGroup[] | (() => AddGroup[]); modes?: ReactNode };

/** The row is the same while its tools are (sameTool) and the nodes and the Add ▾ it was handed are the same ones. */
function sameToolbar(a: ToolbarProps, b: ToolbarProps) {
  return a.back === b.back && a.modes === b.modes && a.add === b.add && a.tools.length === b.tools.length && a.tools.every((t, i) => sameTool({ tool: t }, { tool: b.tools[i]! }));
}

/**
 * `add` as a function is made only as Add ▾ opens: what it offers depends on where the playhead is then.
 * Drawn again only when a tool changes, or a node it was handed (`useSameNode` keeps one while it's the same).
 */
export const StudioToolbar = memo(function StudioToolbar({ back, tools, add, modes }: ToolbarProps) {
  const groups = typeof add === "function" ? add : (add ?? []).filter((g) => g.items.length > 0);
  return (
    <>
      {back}
      {tools.map((t) => (
        <ToolButton key={t.id} tool={t} />
      ))}
      {(typeof groups === "function" || groups.length > 0) && (
        <>
          {tools.length > 0 && <Sep />}
          <AddMenu groups={groups} />
        </>
      )}
      {modes && (
        <>
          <Sep />
          {modes}
        </>
      )}
    </>
  );
}, sameToolbar);

/** A tool is the same while what it shows and does is: its `run` is the page's own stable function, the rest are words. */
function sameTool({ tool: a }: { tool: Tool }, { tool: b }: { tool: Tool }) {
  return a === b || (a.id === b.id && a.label === b.label && a.icon === b.icon && a.tip === b.tip && a.keys === b.keys && a.disabled === b.disabled && a.danger === b.danger && a.run === b.run);
}

/** Drawn again only when its own tool changes: a pick changes Delete's tooltip and nothing else on the row. */
const ToolButton = memo(function ToolButton({ tool: t }: { tool: Tool }) {
  const Icon = t.icon;
  const button = (
    // Icons alone, as an editor's toolbar has them: the label is the tooltip's, and the screen reader's.
    <Button size="icon-sm" variant="ghost" className={cn("size-7", t.danger && "hover:text-destructive")} disabled={t.disabled} onClick={t.run} aria-label={t.label}>
      <Icon className="size-3.5" />
    </Button>
  );
  // A disabled button takes no pointer: its tooltip hangs on a span around it.
  return (
    <Tip label={t.tip} keys={t.keys}>
      {t.disabled ? <span className="inline-flex">{button}</span> : button}
    </Tip>
  );
}, sameTool);

const AddMenu = memo(function AddMenu({ groups }: { groups: AddGroup[] | (() => AddGroup[]) }) {
  return (
    <DropdownMenu>
      <Tip label="Add something over the picture at the playhead: text, a zoom, a highlight, a camera move">
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" aria-label="Add">
            <Plus className="size-3.5" /> Add <ChevronDown className="size-3 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent className="min-w-56">
        <AddItems groups={groups} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

/** Add ▾'s items, made as it opens. */
function AddItems({ groups: made }: { groups: AddGroup[] | (() => AddGroup[]) }) {
  const groups = (typeof made === "function" ? made() : made).filter((g) => g.items.length > 0);
  return (
    <>
      {groups.map((g, i) => (
        <Fragment key={g.label ?? i}>
          {i > 0 && <DropdownMenuSeparator />}
          {g.label && <DropdownMenuLabel>{g.label}</DropdownMenuLabel>}
          {g.items.map((item) => {
            const Icon = item.icon;
            return (
              <DropdownMenuItem key={item.id} disabled={item.disabled} onSelect={item.run} title={item.hint} className="text-xs">
                <Icon className="size-3.5" style={{ color: item.color }} />
                <span>{item.label}</span>
                {item.count !== undefined && <span className="tc text-[12px] text-muted-foreground">{item.count}</span>}
                {item.keys && (
                  <DropdownMenuShortcut>
                    <Keys keys={item.keys} />
                  </DropdownMenuShortcut>
                )}
              </DropdownMenuItem>
            );
          })}
        </Fragment>
      ))}
    </>
  );
}

/** One action of a right-click menu. */
export interface MenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  keys?: string;
  danger?: boolean;
  disabled?: boolean;
  /** A line above it, setting it apart from the ones before. */
  apart?: boolean;
  run: () => void;
}

/** Opens the page's one right-click menu with `items`, where `e` was. */
type OpenMenu = (items: MenuItem[], e: MouseEvent) => void;
const MenuHostContext = createContext<OpenMenu | null>(null);

/**
 * The one right-click menu for everything under it that has an `ItemMenu`: a right-click on one puts its items
 * in this menu and opens it at the pointer, so the rows of a long list (the Script's, a lane's) each carry a
 * handler rather than a whole menu of their own.
 */
export function ItemMenuHost({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<MenuItem[]>([]);
  const trigger = useRef<HTMLSpanElement>(null);
  const open = useCallback<OpenMenu>((next, e) => {
    e.preventDefault();
    // The items are in the menu before it opens, at the pointer, as if the right-click had been on its trigger.
    flushSync(() => setItems(next));
    trigger.current?.dispatchEvent(new globalThis.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY }));
  }, []);
  return (
    <MenuHostContext.Provider value={open}>
      {children}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <span ref={trigger} aria-hidden className="pointer-events-none fixed left-0 top-0 size-0" />
        </ContextMenuTrigger>
        <MenuItems items={items} />
      </ContextMenu>
    </MenuHostContext.Provider>
  );
}

type Items = MenuItem[] | null | undefined;

/**
 * A right-click menu (shadcn `context-menu`) on one element of the timeline; with no items, the element alone.
 * Inside an `ItemMenuHost`, the host's menu, and `items` given as a function is made only when right-clicked.
 */
export function ItemMenu({ items: given, children }: { items: Items | (() => Items); children: ReactElement }) {
  const open = useContext(MenuHostContext);
  if (open && given) {
    const own = (children.props as { onContextMenu?: (e: MouseEvent) => void }).onContextMenu;
    return cloneElement(children as ReactElement<{ onContextMenu?: (e: MouseEvent) => void }>, {
      onContextMenu: (e: MouseEvent) => {
        own?.(e);
        const items = typeof given === "function" ? given() : given;
        if (items?.length) open(items, e);
      },
    });
  }
  const items = typeof given === "function" ? given() : given;
  if (!items?.length) return children;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <MenuItems items={items} />
    </ContextMenu>
  );
}

function MenuItems({ items }: { items: MenuItem[] }) {
  return (
    <ContextMenuContent className="min-w-48">
      {items.map((item, i) => {
        const Icon = item.icon;
        return (
          <Fragment key={item.id}>
            {item.apart && i > 0 && <ContextMenuSeparator />}
            <ContextMenuItem variant={item.danger ? "destructive" : "default"} disabled={item.disabled} onSelect={item.run} className="text-xs">
              {Icon && <Icon className="size-3.5" />}
              {item.label}
              {item.keys && (
                <ContextMenuShortcut>
                  <Keys keys={item.keys} />
                </ContextMenuShortcut>
              )}
            </ContextMenuItem>
          </Fragment>
        );
      })}
    </ContextMenuContent>
  );
}
