import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Keys } from "./studio/command-palette";
import { KEYS, keysOf } from "./studio/keys";
import { GROUP_NAMES, GROUPS } from "./studio/palette-entries";
import { useOwnerTools } from "@/lib/owner-tools";

/** A key of the highlights of a recipe's scene, which only the owner's tools show. */
const ownerKey = (id: string) => id.startsWith("moments-");

/** What a button's tooltip used to spell out: a button keeps a few words, the how-to lives here, opened with ?. */
export const TIPS: { area: string; owner?: true; tips: { name: string; text: string; owner?: true }[] }[] = [
  {
    area: "Clips of a recording",
    tips: [
      { name: "Undo", text: "Z takes your last decision back: the clip waits for your review again." },
      { name: "Export from the source", text: "Exports from the source, in the source's shape (9:16 when it has it), named after it. Exports shows it going." },
      { name: "Remove the clip", text: "Its exports stay in Exports; Undo brings it back." },
      { name: "Keep it as a clip", text: "Makes a new clip you can review and keep." },
      { name: "Keep all", text: "A run's clip goes on with its run; a restored one exports at 9:16." },
      { name: "Keep / Reject", text: "A keeps the clip you watch, R rejects it, and the next one comes up; ↑ ↓ play the one before or after, Space plays or stops. In a run, a rejected clip is dropped by the run; otherwise it stays under Rejected." },
      { name: "Add marked range", text: "Mark a range with I and O, or ⇧ drag on the ruler, then add it as a clip." },
      { name: "Run Recording → cuts", owner: true, text: "Marks the recording's best parts as clips (Comedian set for a stand-up set) and opens the Clips tab." },
    ],
  },
  {
    area: "Timeline and the studio",
    tips: [
      { name: "Highlights", owner: true, text: "Click to go to one, ⇧ click to pick more, drag to move, ⌥ drag to copy." },
      { name: "Scene clips", text: "Drag to move a scene among the others (the picked ones with it), ⇧ click to pick more, drag its left edge to trim its head and its right edge its end. ⌥ drag moves where it starts: the scene before it ends there." },
      { name: "Audio clips", text: "Drag to move (onto another row too); drag the edges to trim, the top corners' dots to fade, the line to set its gain." },
      { name: "Text and effects", text: "⇧ click to pick more; drag to move (the picked ones with it), ⌥ drag to copy; drag an end to change its length." },
      { name: "Comments on the lane", text: "Drag to move a comment; drag its edges to trim it." },
      { name: "Scene elements", owner: true, text: "Drag to move one and its edges to say when it starts and how long it plays; double-click to open." },
      { name: "Motion keys", owner: true, text: "Drag to retime; double-click or ⌥-click removes; when picked, , and . move it and Delete removes it." },
      { name: "Marked range", text: "Mark it with a ⇧ drag on the ruler, or at the playhead. In and Out move by a frame with ← →, ten with ⇧." },
      { name: "Highlight chips", owner: true, text: "Drag onto the Highlights row, or click for the playhead." },
      { name: "Add a key", owner: true, text: "Adds a key where the playhead is." },
      { name: "Anchors", text: "Hold a text or effect to a word and it moves when the word does; hold it to a line of the Script and it follows that line when its scene is trimmed or retimed." },
    ],
  },
  {
    area: "Footage and cases",
    owner: true,
    tips: [
      { name: "Write settings and record again", text: "Writes the settings into the case and records it again; the new film goes in when it lands, and the one it plays now stays a choice." },
      { name: "Its schedule from the scene's timeline", text: "Each GSAP label named do:who (jump:swole, jump:all#2, jump:tall/0.8) is an action at that second, made by hand or in a loop. Then Record again." },
      { name: "Try its recipe, keep nothing", text: "Shows whether each action of its schedule is reached, and the page where it stops if it fails. Nothing is saved and the footage stays as it is." },
      { name: "Film it as a recipe", text: "Writes it as a recipe of the store's scenes producer, films it (this takes a while) and plays that here by reference." },
      { name: "Play / Add a film", text: "Play keeps the scene's length, head, speed, text and effects; Add keeps the film beside the others, and the one playing now stays a choice." },
      { name: "Newest film, swap", text: "Plays the newest film of the case, keeping what plays now as a choice; swap changes to another shot of its recipe, kept in sync on its highlight." },
    ],
  },
  {
    area: "Recordings",
    owner: true,
    tips: [
      { name: "Stop getting ready", text: "What finished is kept; the step it was in is lost." },
      { name: "Run this step again", text: "The steps after it run only if what it makes changes." },
      { name: "The engine's own setup", text: "It can't be changed: change a copy and bind folders to it." },
      { name: "Let go of edits that were lost", text: "Edits that getting ready again couldn't find; click to let them go." },
      { name: "Get ready, What HomeStudio found", text: "Get ready shows each step, the module that runs it and how far it is; What HomeStudio found shows what came of it, over the recording's whole length." },
      { name: "Needs a refresh", text: "Steps read or were asked something that changed since they ran; Get ready shows each step." },
      { name: "Make a composition of this bit", text: "Makes a composition of the bit with the recording's voice under it, and the studio opens it." },
    ],
  },
  {
    area: "Words and captions",
    tips: [
      { name: "Correct what was heard", text: "Its times and what holds to it stay." },
      { name: "Hide from captions", text: "Hidden from the captions, still heard." },
      { name: "Show other text", text: "Shows other text in the captions for these words (“15%” for “fifteen percent”)." },
      { name: "Cut these words", text: "It cuts at the quiets either side and what follows moves up; with the picture, the scene splits there." },
    ],
  },
  {
    area: "Elsewhere",
    tips: [
      { name: "Export again", text: "Exports the same composition, format and part again, as a new export." },
      { name: "Export next", text: "Exports this one as soon as the running one ends." },
      { name: "Get ready and folders (Library)", owner: true, text: "What the library learns of each recording that comes in, and which folder runs which." },
      { name: "Play a performance", owner: true, text: "Plays in a window of its own; Done keeps it and writes a recipe from it." },
      { name: "Framing", owner: true, text: "The whole film cropped to a format's shape, or a pass filmed for it from the same case; Start from the whole film moves and zooms it by hand." },
      { name: "Film shown", owner: true, text: "Showing a film puts its values on the page in place of your edits since." },
    ],
  },
];

/** Whether a keystroke is ? typed outside a field, with nothing else held. */
export function isHelpKey(e: KeyboardEvent): boolean {
  if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey) return false;
  const t = e.target instanceof Element ? e.target : null;
  return !t?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");
}

/** Every key of the editor by the job it does, as keys.ts has it; `simple` leaves out the owner's tools' keys. */
export function ShortcutsList({ simple = false }: { simple?: boolean }) {
  const groups = GROUPS.map((group) => ({ group, keys: KEYS.filter((k) => k.group === group && !(simple && ownerKey(k.id))) })).filter((g) => g.keys.length > 0);
  return groups.map((g) => (
    <section key={g.group} aria-label={`${GROUP_NAMES[g.group]} keys`}>
      <h3 className="type-small mb-1.5 font-medium text-muted-foreground">{GROUP_NAMES[g.group]}</h3>
      <dl className="space-y-1.5">
        {g.keys.map((k) => (
          <div key={k.id} data-key={k.id} className="type-body flex items-baseline justify-between gap-4">
            <dt>{k.words}</dt>
            <dd className="shrink-0">
              <Keys keys={k.keys} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  ));
}

export function ShortcutsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { simple } = useOwnerTools();
  const tips = TIPS.filter((g) => !(simple && g.owner)).map((g) => ({ ...g, tips: g.tips.filter((t) => !(simple && t.owner)) }));
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Shortcuts and tips</SheetTitle>
          <SheetDescription>
            Press <Keys keys={keysOf("shortcuts")} /> anywhere to open this. In the editor, <Keys keys={keysOf("palette")} /> finds and runs any action.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-5 px-4 pb-6">
          <ShortcutsList simple={simple} />
          {tips.map((g) => (
            <section key={g.area} aria-label={g.area}>
              <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.area}</h3>
              <dl className="space-y-2">
                {g.tips.map((t) => (
                  <div key={t.name}>
                    <dt className="text-sm font-medium">{t.name}</dt>
                    <dd className="text-sm text-muted-foreground">{t.text}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The sheet and the ? that opens it, for a page to mount once. */
export function ShortcutsHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!isHelpKey(e)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  return <ShortcutsSheet open={open} onOpenChange={setOpen} />;
}
