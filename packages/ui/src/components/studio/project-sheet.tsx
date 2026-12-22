import { type FC, Fragment, type ReactNode, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { CompositionDetail, CompositionFormat, FilmJob, Refilm } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api } from "@/lib/api";
import { DeliveryForm } from "../composition/delivery";
import { AboutPanel } from "./about-panel";
import { titleOf } from "./composition-helpers";
import { FormulasPanel } from "./formulas-panel";
import { FootagePanel, SameTwicePanel, SHAPES, shapeLabel, SourceNote } from "./project-panels";
import { useStudio } from "./studio-context";
import { cn } from "@/lib/utils";
import { Registry } from "./inspectors";
import type { Run } from "./composition-helpers";

/** What a group of the project sheet reads: the composition open and the sheet's own props. */
export interface ProjectSheetContext {
  name: string;
  detail: CompositionDetail;
  run: Run;
  own: CompositionFormat;
  other: CompositionFormat | null;
  setFormatId: (id: string) => void;
  safe: boolean;
  onSafe: () => void;
  jobOf: (shot: string) => FilmJob | undefined;
  refilm: (shots?: string[], overwrite?: boolean, format?: string, outdated?: boolean) => Promise<Refilm>;
  /** A comedian's show: no films, formulas or same-twice check. */
  simpleShow?: boolean;
}

/**
 * One group of the project sheet, in a list as the inspector's kinds and the timeline's lanes are: a
 * plug-in adds its own with `registerProjectGroup`. `title` is its heading (none: drawn bare, as a panel
 * with its own fold); `shows` whether it's there at all for this composition; `id` what the sheet's `at`
 * opens it at (`anchor: false` for one that isn't opened at by name).
 */
export interface ProjectGroupDef {
  id: string;
  title?: string;
  anchor?: boolean;
  shows?: (ctx: ProjectSheetContext) => boolean;
  Body: FC<{ ctx: ProjectSheetContext }>;
}

/** The sheet's groups, in the order they're drawn. */
const projectGroups = new Registry<ProjectGroupDef>((g) => g.id);

/** Adds a group to the project sheet, after the ones there (one of the same id is replaced where it stood). */
export const registerProjectGroup = (def: ProjectGroupDef) => projectGroups.register(def);
/** Takes a group out of the project sheet. */
export const unregisterProjectGroup = (id: string) => projectGroups.unregister(id);
/** The sheet's groups, in the order they're drawn. */
export const registeredProjectGroups = () => projectGroups.all();

/**
 * Everything about the composition as a whole, out of the inspector's way: what it's for, its
 * footage, its formats, and the same-twice check.
 * A sheet from the right, opened by the title menu's Settings and the palette's Open the project. Export is its own dialog.
 */
export function ProjectSheet({
  open,
  onOpenChange,
  own,
  other,
  setFormatId,
  safe,
  onSafe,
  jobOf,
  refilm,
  at,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  own: CompositionFormat;
  /** The format shown, when it isn't the composition's own. */
  other: CompositionFormat | null;
  setFormatId: (id: string) => void;
  /** The safe-zone boxes over the picture, and the toggle for them. */
  safe: boolean;
  onSafe: () => void;
  jobOf: (shot: string) => FilmJob | undefined;
  refilm: (shots?: string[], overwrite?: boolean, format?: string, outdated?: boolean) => Promise<Refilm>;
  /** A section to open at, brought into view once the sheet has slid in; none opens at the top. */
  at?: string | null;
}) {
  const { name, detail, run, simpleShow } = useStudio();
  const ctx: ProjectSheetContext = { name, detail, run, own, other, setFormatId, safe, onSafe, jobOf, refilm, simpleShow };
  // Opened at a section: it is brought into view once the sheet has slid in.
  useEffect(() => {
    if (!open || !at) return;
    const settle = setTimeout(() => document.getElementById(`project-${at}`)?.scrollIntoView({ block: "start" }), 200);
    return () => clearTimeout(settle);
  }, [open, at]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-[480px] max-w-full gap-0 sm:max-w-[480px]"
      >
        <SheetHeader className="border-b pr-12">
          <SheetTitle>{titleOf(detail, name)}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6 [scrollbar-width:thin]">
          {projectGroups.all().filter((g) => !g.shows || g.shows(ctx)).map((g) => {
            const body = <g.Body ctx={ctx} />;
            return g.title ? (
              <Group key={g.id} title={g.title} id={g.anchor === false ? undefined : g.id}>
                {body}
              </Group>
            ) : (
              <Fragment key={g.id}>{body}</Fragment>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ---- the sheet's own groups, in the order they're drawn

registerProjectGroup({
  id: "about",
  title: "About",
  Body: ({ ctx: { detail, run } }) => (
    <>
      <AboutPanel detail={detail} run={run} />
      {detail.source && <SourceNote detail={detail} />}
    </>
  ),
});

/** Beside what the video is for, because it is the same object: what it goes out as (HomeStudio#118). */
registerProjectGroup({
  id: "delivery",
  title: "Delivery",
  Body: ({ ctx: { detail, name } }) => <DeliveryForm composition={detail.name} fallbackTitle={titleOf(detail, name)} fallbackAbout={detail.about} formats={detail.formats.map((f) => f.id)} />,
});

registerProjectGroup({
  id: "footage",
  title: "Footage",
  shows: ({ detail, simpleShow }) => !simpleShow && (detail.footage.length > 0 || placedLeaves(detail.shotsInOrder).some((s) => s.footage?.length)),
  Body: ({ ctx: { detail, refilm, jobOf } }) => <FootagePanel detail={detail} onRefilm={refilm} jobOf={jobOf} />,
});

/** What the composition is made of, kept under a name, and a saved one applied to it (HomeStudio#128). */
registerProjectGroup({
  id: "formulas",
  title: "Formulas",
  shows: ({ simpleShow }) => !simpleShow,
  Body: ({ ctx: { detail, run } }) => <FormulasPanel detail={detail} run={run} />,
});

registerProjectGroup({
  id: "formats",
  title: "Formats",
  anchor: false,
  Body: ({ ctx: { detail, name, run, own, other, setFormatId, safe, onSafe, simpleShow } }) => (
    <div className="space-y-2 border-b px-3.5 py-3 text-xs">
      <p className="text-muted-foreground">{detail.formats.map((f) => shapeLabel(f.id)).join(", ")}</p>
      <AddFormat formats={detail.formats} onAdded={setFormatId} />
      {/* With two or more formats the toggle sits by the top bar's Format switch. */}
      {detail.formats.length < 2 && (
        <button type="button" aria-pressed={safe} onClick={onSafe} className={cn("tc rounded-md border px-2 py-1 text-[12px]", safe ? "border-amber-300/70 text-amber-200" : "text-muted-foreground hover:text-foreground")}>
          {simpleShow ? "Edge guides" : "Safe zones"}
        </button>
      )}
      {other && <RemoveFormat key={other.id} composition={detail.name} label={shapeLabel(other.id)} onRemove={() => void run(() => api.removeFormat(name, other.id)).then(() => setFormatId(own.id))} />}
    </div>
  ),
});

/** Folded under its own "Advanced" (SameTwicePanel): no heading of its own over it. */
registerProjectGroup({
  id: "same-twice",
  shows: ({ detail, simpleShow }) => !simpleShow && detail.footage.some((f) => f.case && f.media === "clip"),
  Body: ({ ctx: { detail } }) => <SameTwicePanel detail={detail} />,
});

/** One heading of the sheet over the panels it groups. `legend` false hides the panel's own heading when it only repeats this one. */
function Group({ title, legend = true, id, children }: { title: string; legend?: boolean; /** What `at` opens the sheet at. */ id?: string; children: ReactNode }) {
  return (
    <section aria-label={title} id={id ? `project-${id}` : undefined}>
      <h3 className="border-b bg-muted/40 px-3.5 py-1.5 text-[12px] font-medium text-foreground">{title}</h3>
      <div className={legend ? undefined : "[&_h2]:sr-only"}>{children}</div>
    </section>
  );
}

/** The shapes still to add: one pick adds the format and shows it. */
function AddFormat({ formats, onAdded }: { formats: CompositionFormat[]; onAdded: (id: string) => void }) {
  const { name, run } = useStudio();
  const addable = SHAPES.filter((s) => !formats.some((f) => f.id === s.id));
  if (addable.length === 0) return null;
  return (
    <Select
      value=""
      onValueChange={(id) => {
        const shape = SHAPES.find((s) => s.id === id);
        if (shape) void run(() => api.addFormat(name, shape.width, shape.height)).then((d) => d && onAdded(shape.id));
      }}
    >
      <SelectTrigger size="sm" className="h-7 w-auto gap-1 px-2 text-[12px]" aria-label="Add a format">
        <span className="flex items-center gap-1">
          <Plus className="size-3" /> Format
        </span>
      </SelectTrigger>
      <SelectContent position="popper">
        {addable.map((s) => (
          <SelectItem key={s.id} value={s.id} className="text-xs">
            {s.label} · {s.width}×{s.height}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Takes a format out of the composition, after saying what that does. */
function RemoveFormat({ composition, label, onRemove }: { composition: string; label: string; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-destructive" onClick={() => setAsking(true)}>
        <Trash2 className="size-3" /> Remove the {label} format…
      </Button>
    );
  return (
    <div role="alertdialog" aria-label={`Remove the ${label} format`} className="space-y-2 rounded-md border border-destructive/50 bg-destructive/[0.06] p-2.5">
      <p>
        {composition} stops exporting in {label}, and {label} leaves the Format switch and the Export group. Exports already made in {label} stay.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" variant="destructive" onClick={onRemove}>
          Remove {label}
        </Button>
        <Button size="xs" variant="ghost" autoFocus onClick={() => setAsking(false)}>
          Keep it
        </Button>
      </div>
    </div>
  );
}
