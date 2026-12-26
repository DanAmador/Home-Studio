import { Fragment, memo, useMemo } from "react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { available, GROUP_NAMES, isMac, keycaps, type PaletteEntry } from "./palette-entries";

/** A key written for people as key caps: "⌘Z" is ⌘ and Z, "I / O" is I or O. */
export function Keys({ keys }: { keys: string }) {
  const alts = useMemo(() => keycaps(keys, isMac()), [keys]);
  return (
    <KbdGroup>
      {alts.map((caps, i) => (
        <Fragment key={i}>
          {i > 0 && keys.includes(" / ") && <span className="text-[12px] text-muted-foreground">/</span>}
          <KbdGroup>
            {caps.map((c, j) => (
              <Kbd key={j}>{c}</Kbd>
            ))}
          </KbdGroup>
        </Fragment>
      ))}
    </KbdGroup>
  );
}

/**
 * ⌘K (and ?): every action the studio has, from the page's keymap and the few that have no key, each with
 * its key on the right. Only what applies now is listed (a range marked, words picked). Enter runs the one
 * highlighted, after the palette has closed so what it opens (the project sheet, the drawer) keeps the focus.
 */
export const CommandPalette = memo(function CommandPalette({ open, onOpenChange, entries }: { open: boolean; onOpenChange: (open: boolean) => void; entries: PaletteEntry[] }) {
  // Read as the palette opens, so "applies now" is as things are now.
  const groups = open ? available(entries) : [];
  const runEntry = (entry: PaletteEntry) => {
    onOpenChange(false);
    setTimeout(entry.run, 0);
  };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Studio actions" description="Search the studio's actions; Enter runs the highlighted one." className="sm:max-w-lg">
      <Command>
        <CommandInput placeholder="Do something: split, mark a range, export…" />
        <CommandList>
          <CommandEmpty>Nothing here does that.</CommandEmpty>
          {groups.map((g) => (
            <CommandGroup key={g.group} heading={GROUP_NAMES[g.group]}>
              {g.entries.map((e) => (
                <CommandItem key={e.id} value={e.id} keywords={[e.label, GROUP_NAMES[e.group]]} onSelect={() => runEntry(e)}>
                  <span className="truncate">{e.label}</span>
                  {e.keys && (
                    <CommandShortcut>
                      <Keys keys={e.keys} />
                    </CommandShortcut>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  );
},
// Shut, it draws nothing again (its entries are new each render of the page, and its dialog is a dozen fibers); it is read as it opens.
(a, b) => !a.open && !b.open && a.onOpenChange === b.onOpenChange);
