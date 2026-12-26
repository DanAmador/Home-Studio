import { memo, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Bot, Clapperboard, Copy, Film, FlaskConical, FolderInput, History, Palette, Pencil, Play, Redo2, Settings, SlidersHorizontal, Spline, Undo2, Video } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { CompositionDetail, CompositionFormat, ProducerSummary } from "@homestudio/contract/api";
import { placedLeaves } from "@homestudio/contract/scenes";
import { Brand, SettingsSheet, StatusMenu } from "@/components/Header";
import { Button, Switch } from "@/components/parts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { RunOnComposition } from "@/components/workflows/RunOnComposition";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, retryReach } from "@/lib/api";
import { compositionHref, compositionsHref, exportsHref, projectHref, projectsHref, showCutHref } from "@/lib/route";
import { projectNames } from "@/lib/projects";
import { CopyDialog, MoveDialog, RenameDialog } from "@/components/composition/composition-dialogs";
import { cutChip, r3, titleOf } from "./composition-helpers";
import type { Level } from "./inside";
import { changeWords } from "./kinds";
import { InsideCrumbs } from "./inside-rows";
import { LookPicker, lookOrigin } from "./look-picker";
import { shapeLabel } from "./project-panels";
import { languageName } from "./languages-panel";
import { Crumb, CrumbSep } from "./shell";
import { Tip } from "./tip";
import { useStudio } from "./studio-context";
import { useStable } from "./tracks";
import { keysOf } from "./keys";

/**
 * The studio's top bar, one row: the brand, the way back to the projects, through the compositions and
 * scenes gone into, what's being edited, what the page is saying in the middle, and on the right the composition's
 * actions (Undo, Redo, a brand's look, Claude, Export, and the Formats switch once there are two). Export is the only
 * yellow one. The status dot shows only while something is being made, waits or went wrong.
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
  said,
  undoNext,
  undo,
  redoNext,
  redo,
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
  said: string | null;
  /** What Undo would take back, if anything. */
  undoNext: string | null | undefined;
  undo: () => void;
  /** What Redo would bring back, if anything. */
  redoNext: string | null | undefined;
  redo: () => void;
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
        onSettings={settingsStable}
        producerId={known ? producer.id : null}
      />
      <span aria-live="polite" className="min-w-0 max-w-80 shrink truncate type-small text-muted-foreground" title={said ?? undefined}>
        {busy ? "Saving…" : said}
      </span>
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
        undo={undoStable}
        redo={redoStable}
        claude={claude}
        claudeWorking={claudeWorking}
        onClaude={claudeStable}
        onExport={exportStable}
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
  onSettings: (at?: string) => void;
  /** Null when the composition is opened under no producer. */
  producerId: string | null;
}) {
  return (
    <div className="flex min-w-64 flex-1 items-center gap-x-2 overflow-hidden max-sm:basis-full">
      <Brand className="shrink-0 border-r pr-3" />
      <Crumb href={projectHref} className="flex shrink-0 items-center gap-1">
        <ArrowLeft className="size-3.5" /> <span className="max-w-40 truncate">{projectName}</span>
      </Crumb>
      <CrumbSep />
      {crumbs.map((label, i) => (
        <span key={i} className="flex min-w-0 items-center gap-x-3">
          <Button look="bare" onClick={() => onCrumb(i)} className="min-w-0 shrink px-1.5" title="Back out (Esc)">
            <span className="truncate">{label}</span>
          </Button>
          <CrumbSep />
        </span>
      ))}
      {heldCut ? (
        <>
          <a href={heldCut.back} className="min-w-0 truncate text-xs text-muted-foreground transition-colors hover:text-foreground" title="Back to the show, with this clip picked">
            {title}
          </a>
          <CrumbSep />
          <span className="min-w-0 truncate text-xs font-medium" title={heldCut.name}>
            {heldCut.name}
          </span>
        </>
      ) : inside ? (
        <Button look="bare" onClick={() => goOut(0)} className="min-w-0 shrink px-1.5" title="Back out (Esc)">
          <span className="truncate">{title}</span>
        </Button>
      ) : (
        <TitleMenu title={title} about={about} producerId={producerId} onSettings={onSettings} />
      )}
      <InsideCrumbs levels={levels} onGo={goOut} />
      {chip && (
        <a href={chip.href} className="tc max-w-48 shrink-0 truncate rounded-md border px-1.5 py-0.5 type-small text-muted-foreground hover:text-foreground" title="Every clip of this show">
          {chip.label}
        </a>
      )}
      {source && (
        <span className="tc shrink-0 rounded-md border px-1.5 py-0.5 type-small text-muted-foreground" title={`${source.path}${source.commit ? ` @ ${source.commit.slice(0, 9)}` : ""}`}>
          brought in from {source.producer}
        </span>
      )}
    </div>
  );
});

/** The studio's title as the composition's File menu: rename, settings, copy, move, run, formulas, exports, history. Nothing here is on another page's menu only. A comedian's show has Rename, Make a copy, Move to project and History. */
function TitleMenu({ title, about, producerId, onSettings }: { title: string; about: string; producerId: string | null; onSettings: (at?: string) => void }) {
  const [asking, setAsking] = useState<"rename" | "copy" | "move" | "run" | null>(null);
  const { detail, name, run, simpleShow } = useStudio();
  const locked = !!detail.source;
  const missing = detail.footage.filter((f) => !f.present).length;
  // The accounts, the producers and the engine: here, as the status dot that opens them on other pages only shows while something is up.
  const [settings, setSettings] = useState(false);
  const producers = useQuery({ queryKey: ["producers"], queryFn: api.producers, retry: retryReach });
  // The projects to pick from, read once Move is asked.
  const all = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach, enabled: asking === "move" });
  const close = () => setAsking(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button look="bare" aria-label={`${title}, menu`} title={about} className="min-w-16 shrink px-1.5 type-lead font-semibold text-foreground">
            <span className="truncate">{title}</span>
          </Button>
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
                  {missing > 0 && <span className="ml-auto text-muted-foreground">{missing} missing</span>}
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
                <Spline /> Glide zooms and camera across clips
              </DropdownMenuItem>
              <DropdownMenuItem disabled={locked} onSelect={() => void run(() => api.followSpeakers(name))}>
                <Video /> Camera follows who talks
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem onSelect={() => setSettings(true)}>
            <SlidersHorizontal /> HomeStudio's settings…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {settings && <SettingsSheet open onOpenChange={setSettings} producers={producers.data ?? NO_PRODUCERS} producer={producerId} />}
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
  undo,
  redo,
  claude,
  claudeWorking,
  onClaude,
  onExport,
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
  undo: () => void;
  redo: () => void;
  claude: boolean;
  claudeWorking: boolean;
  onClaude: () => void;
  onExport: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 sm:flex-1 sm:shrink sm:basis-auto max-sm:w-full">
      <UndoRedo undoNext={undoNext} redoNext={redoNext} undo={undo} redo={redo} />
      <Formats formats={formats} formatId={formatId} ownId={ownId} setFormatId={setFormatId} />
      <Languages languages={languages} language={language} setLanguage={setLanguage} />
      <LookButton />
      <ClaudeButton claude={claude} working={claudeWorking} onClaude={onClaude} />
      <ExportButton onExport={onExport} />
      <StatusMenu quiet producers={producers ?? NO_PRODUCERS} producer={producerId} />
    </div>
  );
});

const UndoRedo = memo(function UndoRedo({ undoNext, redoNext, undo, redo }: { undoNext: string | null | undefined; redoNext: string | null | undefined; undo: () => void; redo: () => void }) {
  return (
    <div className="flex">
      <Tip label={undoNext ? `Undo ${changeWords(undoNext)}` : "Nothing to undo"} keys={keysOf("undo")}>
        <span>
          <Button look="bare" className="w-8 px-0" disabled={!undoNext} onClick={undo} aria-label="Undo">
            <Undo2 />
          </Button>
        </span>
      </Tip>
      <Tip label={redoNext ? `Redo ${changeWords(redoNext)}` : "Nothing to redo"} keys={keysOf("redo")}>
        <span>
          <Button look="bare" className="w-8 px-0" disabled={!redoNext} onClick={redo} aria-label="Redo">
            <Redo2 />
          </Button>
        </span>
      </Tip>
    </div>
  );
});

/** The composition's formats to pick from, once there are two. */
const Formats = memo(function Formats({ formats, formatId, ownId, setFormatId }: { formats: CompositionFormat[]; formatId: string; ownId: string; setFormatId: (id: string) => void }) {
  if (formats.length < 2) return null;
  return <Switch aria-label="Format" value={formatId} onChange={setFormatId} items={formats.map((f) => ({ id: f.id, label: shapeLabel(f.id), title: `${f.width}×${f.height}${f.id === ownId ? ", its own shape" : ""} (F)` }))} />;
});

/** The language the picture plays, once the composition has two: its tags, the first its own. */
const Languages = memo(function Languages({ languages, language, setLanguage }: { languages: string; language: string; setLanguage: (tag: string) => void }) {
  const tags = languages ? languages.split(" ") : [];
  if (tags.length < 2) return null;
  return <Switch aria-label="Language" value={language} onChange={setLanguage} items={tags.map((t) => ({ id: t, label: t.toUpperCase(), title: languageName(t) }))} />;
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
          <Button disabled aria-label="Look">
            <Palette /> <span className="hidden lg:inline">Look</span>
          </Button>
        </span>
      </Tip>
    );
  const label = origin.fromProducer ? `Look (from ${origin.fromProducer})` : "Look";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label={label}>
        <PopoverTrigger asChild>
          <Button aria-label="Look">
            <Palette /> <span className="hidden lg:inline">Look</span>
            {origin.fromProducer && <span className="hidden xl:inline type-small font-normal text-muted-foreground">from {origin.fromProducer}</span>}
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
      <Button aria-pressed={claude} className="aria-pressed:bg-accent aria-pressed:text-accent-foreground" onClick={onClaude} aria-label="Talk to Claude">
        <Bot /> Claude
        {working && <span className="size-1.5 animate-pulse motion-reduce:animate-none rounded-full bg-current" role="img" aria-label="working" />}
      </Button>
    </Tip>
  );
});

const ExportButton = memo(function ExportButton({ onExport }: { onExport: () => void }) {
  return (
    <Tip label="Export">
      <Button look="main" onClick={onExport} aria-label="Export">
        <Clapperboard /> Export
      </Button>
    </Tip>
  );
});

/** Re-exported from composition-helpers so lightweight callers and tests don't pull the whole top bar. */
export { cutChip } from "./composition-helpers";

const NO_PRODUCERS: ProducerSummary[] = [];
