import { memo, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Bot, Clapperboard, Copy, Film, FlaskConical, FolderInput, Frame, History, Palette, Pencil, Play, Redo2, Settings, Spline, Undo2, Video } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { CompositionDetail, CompositionFormat, ProducerSummary } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { Brand, StatusMenu } from "@/components/Header";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RunOnComposition } from "@/components/workflows/RunOnComposition";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, retryReach } from "@/lib/api";
import { compositionHref, compositionsHref, exportsHref, projectHref, projectsHref, showCutHref } from "@/lib/route";
import { projectNames } from "@/lib/projects";
import { CopyDialog, MoveDialog, RenameDialog } from "@/components/composition/composition-dialogs";
import { cn } from "@/lib/utils";
import { cutChip, r3, titleOf } from "./composition-helpers";
import type { Level } from "./inside";
import { InsideCrumbs } from "./inside-rows";
import { LookPicker, lookOrigin } from "./look-picker";
import { shapeLabel } from "./project-panels";
import { languageName } from "./languages-panel";
import { Crumb, CrumbSep, Segmented } from "./shell";
import { Tip } from "./tip";
import { useStudio } from "./studio-context";
import { useStable } from "./tracks";

/**
 * The studio's top bar, one row: the brand, the way back to the projects, through the compositions and
 * scenes gone into, what's being edited, what the page is saying, and on the right the composition's actions
 * (Undo, Redo, a brand's look, Claude, Export, and the Formats switch once there are two) and the status dot, which holds the producer picker and the
 * workers the global header shows on other pages.
 *
 * The bar itself is the one component a pick draws again (the page hands it new closures each render); what
 * it shows is in memoized parts whose props are words and functions that stay the same (`useStable`), so a
 * pick or a playback tick draws none of their tooltips and menus.
 */
export function StudioTopBar({
  producer,
  crumbs,
  heldCut,
  path,
  levels,
  goOut,
  format,
  own,
  setFormatId,
  languages,
  language,
  setLanguage,
  error,
  said,
  undoNext,
  undo,
  redoNext,
  redo,
  safe,
  onSafe,
  claude,
  claudeWorking,
  onClaude,
  onExport,
  onSettings,
}: {
  producer: ProducerSummary;
  /** The compositions before the edited one, the open one first, each going back out to it. */
  crumbs: { label: string; go: () => void }[];
  /** The cut the studio is held to (`?cut=&only=1`): the bar reads Projects / project / show / cut, the show's name going back to the show with the cut picked. */
  heldCut: { id: string; name: string } | null;
  /** The scenes gone into, inside the composition edited. */
  path: string[];
  levels: Level[];
  goOut: (depth: number) => void;
  format: CompositionFormat;
  own: CompositionFormat;
  setFormatId: (id: string) => void;
  languages: string[];
  language: string;
  setLanguage: (tag: string) => void;
  error: string | null;
  said: string | null;
  /** What Undo would take back, if anything. */
  undoNext: string | null | undefined;
  undo: () => void;
  /** What Redo would bring back, if anything. */
  redoNext: string | null | undefined;
  redo: () => void;
  safe: boolean;
  onSafe: () => void;
  claude: boolean;
  claudeWorking: boolean;
  onClaude: () => void;
  onExport: () => void;
  /** Opens the project sheet: About, Delivery, Formulas and Formats. */
  onSettings: (at?: string) => void;
}) {
  const { detail, busy } = useStudio();
  // The same read App makes, so the bar needs nothing passed in. A composition that names no producer is opened under none of them: no worker of its own.
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach });
  const known = !!producers.data?.some((p) => p.id === producer.id);
  // Closures the page makes anew each render, one function each for good: they read the page's latest.
  const goCrumb = useStable((i: number) => crumbs[i]?.go());
  const goOutStable = useStable((depth: number) => goOut(depth));
  const setFormat = useStable((id: string) => setFormatId(id));
  const setLanguageStable = useStable((tag: string) => setLanguage(tag));
  const languageKey = languages.join(" ");
  const undoStable = useStable(() => undo());
  const redoStable = useStable(() => redo());
  const safeStable = useStable(() => onSafe());
  const claudeStable = useStable(() => onClaude());
  const exportStable = useStable(() => onExport());
  const settingsStable = useStable((at?: string) => onSettings(at));
  // The levels as the crumbs show them: their ids and names.
  const levelKey = levels.map((l) => `${l.id}\0${l.label}`).join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shownLevels = useMemo(() => levels, [levelKey]);
  const crumbLabels = useMemo(() => crumbs.map((c) => c.label), [crumbs.map((c) => c.label).join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = titleOf(detail, detail.name);
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach, enabled: !!detail.cut || (!!producers.data && !known) });
  // The project it is in: its own, else the one its footage's folder puts it in (the list says which; the detail only its own).
  const project = detail.project ?? compositions.data?.find((c) => c.name === detail.name)?.project ?? null;
  // Opened under no producer, its address is its project and its name, whatever link brought it here; the query rides along.
  const listed = !!compositions.data || compositions.isError;
  useEffect(() => {
    if (!producers.data || known || !listed) return;
    const [, query] = window.location.hash.split("?");
    const own = compositionHref(detail.name, project) + (query ? `?${query}` : "");
    if (window.location.hash !== own) window.history.replaceState(window.history.state, "", own);
  }, [producers.data, known, listed, detail.name, project]);
  const chip = cutChip(detail.cut, compositions.data);
  const heldId = heldCut?.id;
  const heldName = heldCut?.name;
  const held = useMemo(() => (heldId && heldName ? { name: heldName, back: showCutHref(detail.name, heldId, { project, producer: known ? producer.id : null }) } : null), [heldId, heldName, detail.name, project, known, producer.id]);
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5">
      <TopLeft
        projectHref={project ? projectHref(project) : projectsHref}
        projectName={project ?? "Projects"}
        chip={chip}
        crumbs={crumbLabels}
        onCrumb={goCrumb}
        inside={path.length > 0}
        title={title}
        name={detail.name}
        cut={detail.cut}
        heldCut={held}
        about={`${title} · ${detail.shots} scenes · ${r3(detail.seconds)}s · ${format.width}×${format.height}`}
        goOut={goOutStable}
        levels={shownLevels}
        source={detail.source}
        error={error}
        busy={busy}
        said={said}
        onSettings={settingsStable}
        producerId={known ? producer.id : null}
      />
      <TopRight
        producerId={known ? producer.id : null}
        producers={producers.data}
        formats={detail.formats}
        formatId={format.id}
        ownId={own.id}
        setFormatId={setFormat}
        languages={languageKey}
        language={language}
        setLanguage={setLanguageStable}
        undoNext={undoNext}
        redoNext={redoNext}
        busy={busy}
        undo={undoStable}
        redo={redoStable}
        safe={safe}
        onSafe={safeStable}
        claude={claude}
        claudeWorking={claudeWorking}
        onClaude={claudeStable}
        onExport={exportStable}
        onSettings={settingsStable}
      />
    </div>
  );
}

const TopLeft = memo(function TopLeft({
  projectHref,
  projectName,
  chip,
  crumbs,
  onCrumb,
  inside,
  title,
  name,
  cut,
  heldCut,
  about,
  goOut,
  levels,
  source,
  error,
  busy,
  said,
  onSettings,
  producerId,
}: {
  projectHref: string;
  /** The project the composition is in, as its link reads; "Projects" when it is in none. */
  projectName: string;
  /** On a cut: "Cut of <show title>" and the show's cuts it opens. */
  chip: { label: string; href: string } | null;
  crumbs: string[];
  onCrumb: (i: number) => void;
  inside: boolean;
  title: string;
  name: string;
  cut: CompositionDetail["cut"];
  /** A cut opened on its own: its name, and the show's address with it picked. */
  heldCut: { name: string; back: string } | null;
  about: string;
  goOut: (depth: number) => void;
  levels: Level[];
  source: CompositionDetail["source"];
  error: string | null;
  busy: boolean;
  said: string | null;
  onSettings: (at?: string) => void;
  /** Null when the composition is opened under no producer. */
  producerId: string | null;
}) {
  return (
    <div className="flex min-w-64 flex-1 items-center gap-x-3 overflow-hidden max-sm:basis-full">
      <Brand className="shrink-0 border-r pr-3" />
      <Crumb href={projectHref} className="flex shrink-0 items-center gap-1">
        <ArrowLeft className="size-3.5" /> <span className="max-w-40 truncate">{projectName}</span>
      </Crumb>
      <CrumbSep />
      {crumbs.map((label, i) => (
        <span key={i} className="flex min-w-0 items-center gap-x-3">
          <button type="button" onClick={() => onCrumb(i)} className="min-w-0 truncate text-xs text-muted-foreground transition-colors hover:text-foreground" title="Back out (Esc)">
            {label}
          </button>
          <CrumbSep />
        </span>
      ))}
      {heldCut ? (
        <>
          <a href={heldCut.back} className="min-w-0 truncate text-xs text-muted-foreground transition-colors hover:text-foreground" title="Back to the show, with this cut picked">
            {title}
          </a>
          <CrumbSep />
          <span className="min-w-0 truncate text-xs font-medium" title={heldCut.name}>
            {heldCut.name}
          </span>
        </>
      ) : inside ? (
        <button type="button" onClick={() => goOut(0)} className="min-w-0 truncate text-xs text-muted-foreground transition-colors hover:text-foreground" title="Back out (Esc)">
          {title}
        </button>
      ) : (
        <TitleMenu title={title} about={about} producerId={producerId} onSettings={onSettings} />
      )}
      <InsideCrumbs levels={levels} onGo={goOut} />
      {chip && (
        <a href={chip.href} className="tc max-w-48 shrink-0 truncate rounded-md border px-1.5 py-0.5 text-[12px] text-muted-foreground hover:text-foreground" title="Every cut of this show">
          {chip.label}
        </a>
      )}
      {source && (
        <span className="tc shrink-0 rounded-md border px-1.5 py-0.5 text-[12px] text-muted-foreground" title={`${source.path}${source.commit ? ` @ ${source.commit.slice(0, 9)}` : ""}`}>
          brought in from {source.producer}
        </span>
      )}
      {error && <span className="min-w-0 max-w-md truncate text-xs text-destructive" title={error}>{error}</span>}
      {busy && <span className="legend shrink-0 animate-pulse motion-reduce:animate-none">saving</span>}
      {said && !busy && <span className="min-w-0 max-w-xs truncate text-xs text-muted-foreground" title={said}>{said}</span>}
    </div>
  );
});

/** The studio's title as the composition's File menu: rename, settings, copy, move, run, formulas, exports, history. Nothing here is on another page's menu only. A comedian's show has Rename, Make a copy, Move to project and History. */
function TitleMenu({ title, about, producerId, onSettings }: { title: string; about: string; producerId: string | null; onSettings: (at?: string) => void }) {
  const [asking, setAsking] = useState<"rename" | "copy" | "move" | "run" | null>(null);
  const { detail, name, run, simpleShow } = useStudio();
  const locked = !!detail.source;
  // The projects to pick from, read once Move is asked.
  const all = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach, enabled: asking === "move" });
  const close = () => setAsking(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`${title}, menu`} title={about} className="min-w-24 truncate text-left text-xl font-medium">
            {title}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
          <DropdownMenuItem disabled={locked} onSelect={() => setAsking("rename")}>
            <Pencil /> Rename
          </DropdownMenuItem>
          {!simpleShow && (
            <>
              <DropdownMenuItem onSelect={() => onSettings()}>
                <Settings /> Settings
              </DropdownMenuItem>
              {(detail.footage.length > 0 || placedLeaves(detail.shotsInOrder).some((s) => s.footage?.length)) && (
                <DropdownMenuItem onSelect={() => onSettings("footage")}>
                  <Film /> Footage & recipes…
                </DropdownMenuItem>
              )}
            </>
          )}
          <DropdownMenuItem onSelect={() => setAsking("copy")}>
            <Copy /> Make a copy…
          </DropdownMenuItem>
          <DropdownMenuItem disabled={locked} onSelect={() => setAsking("move")}>
            <FolderInput /> Move to project…
          </DropdownMenuItem>
          {!simpleShow && (
            <>
              <DropdownMenuItem onSelect={() => setAsking("run")}>
                <Play /> Run a workflow on it…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onSettings("formulas")}>
                <FlaskConical /> Save as formula…
              </DropdownMenuItem>
              <DropdownMenuItem disabled={locked} onSelect={() => onSettings("formulas")}>
                <FlaskConical /> Apply a formula…
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={exportsHref(null, { composition: name })}>
                  <Clapperboard /> Open in Exports
                </a>
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem onSelect={() => onSettings("about")}>
            <History /> History
          </DropdownMenuItem>
          {!simpleShow && (
            <>
              <DropdownMenuItem onSelect={() => void run(() => api.makeContinuous(name))}>
                <Spline /> Make tracks continuous (zooms and camera glide across cuts)
              </DropdownMenuItem>
              <DropdownMenuItem disabled={locked} onSelect={() => void run(() => api.followSpeakers(name))}>
                <Video /> Camera follows who talks
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {asking === "run" && <RunOnComposition name={name} title={title} cut={detail.cut} open onOpenChange={(o) => !o && close()} />}
      {asking === "rename" && <RenameDialog c={detail} onClose={close} />}
      {asking === "move" && <MoveDialog c={detail} projects={projectNames(all.data ?? [])} onClose={close} />}
      {asking === "copy" && <CopyDialog c={detail} onClose={close} onCopied={(to) => (window.location.hash = producerId ? compositionsHref(producerId, to) : compositionHref(to))} />}
    </>
  );
}

const TopRight = memo(function TopRight({
  producerId,
  producers,
  formats,
  formatId,
  ownId,
  setFormatId,
  languages,
  language,
  setLanguage,
  undoNext,
  redoNext,
  busy,
  undo,
  redo,
  safe,
  onSafe,
  claude,
  claudeWorking,
  onClaude,
  onExport,
  onSettings,
}: {
  /** Null when the composition is opened under no producer. */
  producerId: string | null;
  producers: ProducerSummary[] | undefined;
  formats: CompositionFormat[];
  formatId: string;
  ownId: string;
  setFormatId: (id: string) => void;
  /** The composition's languages, own first, joined by spaces. */
  languages: string;
  language: string;
  setLanguage: (tag: string) => void;
  undoNext: string | null | undefined;
  redoNext: string | null | undefined;
  busy: boolean;
  undo: () => void;
  redo: () => void;
  safe: boolean;
  onSafe: () => void;
  claude: boolean;
  claudeWorking: boolean;
  onClaude: () => void;
  onExport: () => void;
  onSettings: (at?: string) => void;
}) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end">
      <UndoRedo undoNext={undoNext} redoNext={redoNext} busy={busy} undo={undo} redo={redo} />
      <Formats formats={formats} formatId={formatId} ownId={ownId} setFormatId={setFormatId} safe={safe} onSafe={onSafe} />
      <Languages languages={languages} language={language} setLanguage={setLanguage} />
      <FootageButton onSettings={onSettings} />
      <LookButton />
      <ClaudeButton claude={claude} working={claudeWorking} onClaude={onClaude} />
      <ExportButton onExport={onExport} />
      <StatusMenu producers={producers ?? NO_PRODUCERS} producer={producerId} />
    </div>
  );
});

const UndoRedo = memo(function UndoRedo({ undoNext, redoNext, busy, undo, redo }: { undoNext: string | null | undefined; redoNext: string | null | undefined; busy: boolean; undo: () => void; redo: () => void }) {
  return (
    <>
      <Tip label={undoNext ? `Undo ${undoNext}` : "Nothing to undo"} keys="⌘Z">
        <span>
          <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" disabled={!undoNext || busy} onClick={undo} aria-label="Undo">
            <Undo2 className="size-3.5" /> <span className="hidden lg:inline">Undo</span>
          </Button>
        </span>
      </Tip>
      <Tip label={redoNext ? `Redo ${redoNext}` : "Nothing to redo"} keys="⇧⌘Z">
        <span>
          <Button size="icon-sm" variant="ghost" className="-ml-1.5 size-7" disabled={!redoNext || busy} onClick={redo} aria-label="Redo">
            <Redo2 className="size-3.5" />
          </Button>
        </span>
      </Tip>
    </>
  );
});

/** The composition's formats to pick from, once there are two, with the safe zones beside them (with one, the sheet's Formats group holds the toggle). */
const Formats = memo(function Formats({ formats, formatId, ownId, setFormatId, safe, onSafe }: { formats: CompositionFormat[]; formatId: string; ownId: string; setFormatId: (id: string) => void; safe: boolean; onSafe: () => void }) {
  const { simpleShow } = useStudio();
  if (formats.length < 2) return null;
  return (
    <>
      <Segmented label="Format" value={formatId} onChange={(id) => setFormatId(id)} options={formats.map((f) => ({ value: f.id, label: shapeLabel(f.id), title: `${f.width}×${f.height}${f.id === ownId ? ", its own shape" : ""} (F)` }))} />
      <button
        type="button"
        aria-pressed={safe}
        onClick={onSafe}
        aria-label={simpleShow ? "Edge guides" : "Safe zones"}
        className={cn("tc grid size-7 place-items-center rounded-md border", safe ? "border-amber-300/70 text-amber-200" : "text-muted-foreground hover:text-foreground")}
        title={simpleShow ? "Edge guides" : "Safe zones"}
      >
        <Frame className="size-3.5" />
      </button>
    </>
  );
});

/** The language the picture plays, once the composition has two: its tags, the first its own. */
const Languages = memo(function Languages({ languages, language, setLanguage }: { languages: string; language: string; setLanguage: (tag: string) => void }) {
  const tags = languages ? languages.split(" ") : [];
  if (tags.length < 2) return null;
  return <Segmented label="Language" value={language} onChange={setLanguage} options={tags.map((t) => ({ value: t, label: t.toUpperCase(), title: languageName(t) }))} />;
});

/** Footage: opens the composition's Footage section (Film everything fresh, Refilm outdated, Film missing, and per-shot Refilm). */
const FootageButton = memo(function FootageButton({ onSettings }: { onSettings: (at?: string) => void }) {
  const { detail, simpleShow } = useStudio();
  const hasRecipes = detail.footage.some((f) => f.case) || placedLeaves(detail.shotsInOrder).some((s) => s.footage?.some((f) => f.case));
  if (simpleShow || (!hasRecipes && detail.footage.length === 0)) return null;
  const missing = detail.footage.filter((f) => !f.present).length;
  return (
    <Tip label={hasRecipes ? "Footage and recipes: film everything fresh, refilm outdated takes, or refilm a scene" : "Footage in this composition"}>
      <Button size="sm" variant="outline" className="h-7" onClick={() => onSettings("footage")} aria-label="Footage">
        <Film className="size-3.5" /> Footage
        {missing > 0 && <span className="tc rounded bg-amber-500/20 px-1 text-[12px] text-amber-300">{missing}</span>}
      </Button>
    </Tip>
  );
});

/** Look: dress the composition in a brand kit's look (its cards, captions and tag), one change Undo takes back. A brought-in composition can't be. */
const LookButton = memo(function LookButton() {
  const { detail } = useStudio();
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach, staleTime: 60_000 });
  const origin = lookOrigin(detail.meta, producers.data ?? NO_PRODUCERS);
  const [open, setOpen] = useState(false);
  if (detail.source)
    return (
      <Tip label={`Look (read-only: it's ${detail.source.producer}'s)`}>
        <span>
          <Button size="sm" variant="outline" className="h-7" disabled aria-label="Look">
            <Palette className="size-3.5" /> <span className="hidden lg:inline">Look</span>
          </Button>
        </span>
      </Tip>
    );
  const label = origin.fromProducer ? `Look (from ${origin.fromProducer})` : "Look";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label={label}>
        <PopoverTrigger asChild>
          <Button size="sm" variant={open ? "default" : "outline"} className="h-7" aria-label="Look">
            <Palette className="size-3.5" /> <span className="hidden lg:inline">Look</span>
            {origin.fromProducer && <span className="hidden xl:inline text-[12px] font-normal text-muted-foreground">from {origin.fromProducer}</span>}
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="w-80">
        <LookPicker onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
});

const ClaudeButton = memo(function ClaudeButton({ claude, working, onClaude }: { claude: boolean; working: boolean; onClaude: () => void }) {
  return (
    <Tip label="Claude">
      <Button size="sm" variant={claude ? "default" : "outline"} className="h-7" onClick={onClaude} aria-label="Talk to Claude">
        <Bot className="size-3.5" /> Claude
        {working && <span className="size-1.5 animate-pulse motion-reduce:animate-none rounded-full bg-current" role="img" aria-label="working" />}
      </Button>
    </Tip>
  );
});

const ExportButton = memo(function ExportButton({ onExport }: { onExport: () => void }) {
  return (
    <Tip label="Export">
      <Button size="sm" className="h-7" onClick={onExport} aria-label="Export">
        <Clapperboard className="size-3.5" /> Export
      </Button>
    </Tip>
  );
});

/** Re-exported from composition-helpers so lightweight callers and tests don't pull the whole top bar. */
export { cutChip } from "./composition-helpers";

const NO_PRODUCERS: ProducerSummary[] = [];
