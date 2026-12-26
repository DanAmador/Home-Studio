import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ProducerSummary } from "@homestudio/contract/api";
import { Settings as SettingsIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useWorkers } from "@/hooks/useWorkers";
import { Slot } from "@/lib/extensions";
import { ShortcutsHost } from "@/components/ShortcutsSheet";
import { api, retryReach } from "@/lib/api";
import { assistantWord, saidOf, useAgents } from "@/lib/assistant";
import { useConfiguration } from "@/lib/configuration";
import { useOwnerTools } from "@/lib/owner-tools";
import { activityRows, failedRows, unseenCount, type ActivityRow } from "@/lib/activity";
import { factsOf } from "@/lib/exports";
import { activeJobs } from "@/lib/films";
import { loadModule } from "@/lib/modules";
import { useSetAside } from "@/components/RunsList";
import { activeRuns } from "@/components/workflows/runs";
import { exportsHref, homeHref, navTabs, producerProjectName, projectHref, runsHref, tabOf, useRoute, workflowsHref, type PageDef, type Route } from "@/lib/route";
import { cn } from "@/lib/utils";
import { describeWorker, workersFor } from "@/lib/workers";

/** The Settings page's view, loaded when it first opens. */
const SettingsView = lazy(() => import("@/views/SettingsView").then((m) => ({ default: m.SettingsView })));

/**
 * The Settings page, as a panel over the page it is opened on (SettingsView says what it holds). A link followed inside
 * it closes it.
 */
export function SettingsSheet({ open, onOpenChange, producers, producer }: { open: boolean; onOpenChange: (open: boolean) => void; producers: ProducerSummary[]; producer: string | null }) {
  const live = useContext(LiveContext);
  const { simple } = useOwnerTools();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-xl"
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest('a[href^="#"]')) onOpenChange(false);
        }}
      >
        <SheetHeader className="border-b">
          <SheetTitle>Settings</SheetTitle>
          <SheetDescription>{simple ? "Accounts, AI agent, models, storage and version." : "Accounts, producers and the engine."}</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          {open && (
            <Suspense fallback={<p className="text-xs text-muted-foreground">Opening…</p>}>
              <SettingsView producers={producers} producer={producer} live={live} />
            </Suspense>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Whether the engine's event stream is connected: App listens once and shares it, so a page with a bar of its own (the studio's) doesn't open a second stream. */
export const LiveContext = createContext(false);

/** The three lights a status dot shows: all well, something busy, something down. */
type Light = "ok" | "waiting" | "busy" | "down";

const LIGHT: Record<Light, string> = {
  ok: "bg-ok",
  waiting: "bg-amber-400",
  busy: "bg-amber-400",
  down: "bg-destructive",
};

const SEEN_KEY = "homestudio.failuresSeenAt";

/** When the owner last opened the dot's menu (an ISO time), or null: failures before it are not marked again. */
function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

/** What is running or waits on the owner across all projects: runs, renders (each opening its project) kept current by events and a slow fallback poll, then what failed in the last day. */
function useActivity(): ActivityRow[] {
  const runs = useQuery({ queryKey: ["workflow-runs", {}], queryFn: () => api.workflowRuns(), refetchInterval: 30_000, retry: retryReach });
  const exports = useQuery({ queryKey: ["exports", "activity"], queryFn: () => api.exports({ limit: "30" }), refetchInterval: 30_000, retry: retryReach });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach, staleTime: 30_000 });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach });
  const aside = useSetAside();
  const facts = factsOf(compositions.data ?? []);
  const projectOf = (c: string) => facts.get(c)?.project ?? null;
  const nameOf = (w: string) => workflows.data?.find((x) => x.id === w)?.name ?? w;
  return [...activityRows(activeRuns(runs.data ?? [], aside.ids), exports.data?.exports ?? [], projectOf, nameOf), ...failedRows(runs.data ?? [], exports.data?.exports ?? [], projectOf, nameOf, Date.now())];
}

/** What the status dot says: the engine reachable, its workers free, the producer's module loaded. `producer` is the open one (null on the producers home). */
function useStatus(producers: ProducerSummary[], producer: string | null, activity: ActivityRow[]): { light: Light; label: string; moduleError: string | null } {
  const live = useContext(LiveContext);
  const open = producers.find((p) => p.id === producer);
  const workers = useWorkers();
  // Kept current by the engine's job events (recordJob), read again on a reconnect: never stale in between.
  const films = useQuery({ queryKey: ["films"], queryFn: api.films, retry: retryReach, staleTime: Infinity });
  const module = useQuery({ queryKey: ["module", open?.id], queryFn: () => loadModule(open!), enabled: !!open, staleTime: Infinity, retry: false });
  const down: string[] = [];
  const busy: string[] = [];
  const away: string[] = [];
  if (!live) down.push("the engine is offline");
  if (workers.isError) down.push("the engine isn't answering");
  if (module.data?.error) down.push("the producer's module didn't load");
  for (const w of workersFor(workers.data ?? [], producer)) {
    const { label, tone } = describeWorker(w);
    const name = w.producer ?? "renderer";
    // A producer that's off and not the one open is only away: it says so, but nothing open is down.
    if (w.state === "unreachable" && w.producer && w.producer !== producer) away.push(w.producer);
    else if (tone === "bad" || w.state === "unreachable") down.push(`${name} ${label.toLowerCase()}`);
    else if (tone === "run" || tone === "wait") busy.push(`${name} ${label.toLowerCase()}`);
  }
  const queued = activeJobs((films.data ?? []).filter((j) => producer === null || j.producer === producer)).length;
  if (queued > 0) busy.push(`${queued} film${queued === 1 ? "" : "s"} running or queued`);
  const moduleError = module.data?.error ?? null;
  const off = away.length ? ` (${away.join(", ")} offline)` : "";
  if (down.length > 0) return { light: "down", label: `Something is down: ${down.join(", ")}${off}`, moduleError };
  const waiting = activity.filter((a) => a.waiting).length;
  if (waiting > 0) return { light: "waiting", label: `${waiting} run${waiting === 1 ? "" : "s"} waiting on you${off}`, moduleError };
  if (busy.length > 0) return { light: "busy", label: `Busy: ${busy.join(", ")}${off}`, moduleError };
  return { light: "ok", label: `All well: engine live, workers free${off}`, moduleError };
}

/** Subscribes `onClose` to `hashchange` on `target` and returns the unsubscribe function. */
export function closeOnHashChange(target: Pick<EventTarget, "addEventListener" | "removeEventListener">, onClose: () => void): () => void {
  target.addEventListener("hashchange", onClose);
  return () => target.removeEventListener("hashchange", onClose);
}

/** Cross-project footer links inside the Activity menu, closing the menu on navigation. */
export function ActivityLinks({ exports = true, onNavigate }: { exports?: boolean; onNavigate?: () => void }) {
  return (
    <div className="flex gap-4 px-2 py-1.5 text-xs">
      <a href={runsHref()} onClick={onNavigate} className="tc text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground">
        All runs →
      </a>
      <a href={exportsHref()} onClick={onNavigate} className="tc text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground">
        All exports →
      </a>
      {exports && (
        <a href={workflowsHref()} onClick={onNavigate} className="tc text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground">
          Workflows →
        </a>
      )}
    </div>
  );
}

/**
 * The header's and the studio bar's status dot (green when all is well, amber when something is busy or waiting,
 * red when something is down): opens what it means, the running activity and a link to Settings. For a comedian the
 * links to the runs, exports and workflows pages are left out.
 */
export function StatusMenu({ producers, producer, exports = true, quiet = false }: { producers: ProducerSummary[]; producer: string | null; /** Nothing shows while all is well: only what is being made, waits for you or went wrong (the editor's bar). */ quiet?: boolean; /** The header has its own Exports link; the studio's bar has only this. */ exports?: boolean }) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeen);
  const activity = useActivity();
  const [settings, setSettings] = useState(false);
  const { simple } = useOwnerTools();
  const failures = unseenCount(activity, seen);
  // Opening the menu clears the mark: what failed before now is not marked again.
  const markSeen = () => {
    if (failures === 0) return;
    const now = new Date().toISOString();
    try {
      localStorage.setItem(SEEN_KEY, now);
    } catch {
      /* the mark comes back on a reload, which is harmless */
    }
    setSeen(now);
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) markSeen();
  };
  const close = () => setOpen(false);
  useEffect(() => closeOnHashChange(window, close), []);
  const { light, label } = useStatus(producers, producer, activity);
  if (quiet && light === "ok" && failures === 0 && !open && !settings) return null;
  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={failures > 0 ? `${label}; ${failures} failed` : label} title={failures > 0 ? `${label}; ${failures} failed` : label} className="grid size-7 shrink-0 place-items-center rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
            <span className={cn("relative size-2.5 rounded-full", LIGHT[light], light === "busy" && "animate-pulse")}>
              {failures > 0 && <span aria-hidden data-testid="failed-mark" className="absolute -right-1 -top-1 size-1.5 rounded-full bg-destructive ring-2 ring-background" />}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-[360px]"
          onClickCapture={(e) => {
            if ((e.target as HTMLElement | null)?.closest?.('a[href^="#"]')) close();
          }}
        >
          <p className="tc px-2 py-1.5 text-[12px] text-muted-foreground">{label}</p>
          <DropdownMenuSeparator />
          {activity.length === 0 && <p className="tc px-2 py-1.5 text-xs text-muted-foreground">Nothing running, nothing failed</p>}
          {activity.map((a) => (
            <DropdownMenuItem key={a.key} asChild className="tc text-xs">
              <a href={a.href} onClick={close} className="flex items-center gap-2">
                <span className={cn("size-1.5 shrink-0 rounded-full", a.failed ? "bg-destructive" : a.waiting ? "bg-amber-400" : "bg-ok")} />
                <span className="shrink-0 font-medium">{a.project}</span>
                <span className={cn("shrink-0", a.failed ? "text-destructive" : a.waiting ? "text-foreground" : "text-muted-foreground")}>{a.state}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{a.name}</span>
              </a>
            </DropdownMenuItem>
          ))}
          {!simple && <ActivityLinks exports={exports} onNavigate={close} />}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              close();
              setSettings(true);
            }}
            className="tc text-xs"
          >
            <SettingsIcon aria-hidden className="size-3.5" />
            {simple ? "Settings" : "Settings: accounts, producers, engine"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SettingsSheet open={settings} onOpenChange={setSettings} producers={producers} producer={producer} />
    </>
  );
}

/** The brand as a small link home. */
export function Brand({ className }: { className?: string }) {
  const configuration = useConfiguration();
  return (
    <a href={homeHref} className={cn("group text-xl outline-none", className)} title={`${configuration.name}: Projects`}>
      <span className="font-display leading-none tracking-tight text-foreground transition-colors group-hover:text-primary group-focus-visible:text-primary">{configuration.name}</span>
    </a>
  );
}

/** The tabs a comedian's top bar keeps. */
const SIMPLE_TABS = ["projects", "claude"];

/** The tabs of the top bar, from the page list: the one the route's page belongs to is lit. */
export function Tabs({ route, pages, simple = false, who = "Claude", children }: { route: Route; pages?: readonly PageDef[]; /** Only Projects and Work with Claude. */ simple?: boolean; /** What the assistant is called (`assistantWord`). */ who?: string; children?: ReactNode }) {
  const here = tabOf(route, pages);
  const nav = useRef<HTMLElement>(null);
  // On a phone the tabs scroll sideways: the lit one is brought into view, and again once the font is in, which widens them.
  useEffect(() => {
    const show = () => {
      const lit = nav.current?.querySelector<HTMLElement>("[aria-current=page]");
      if (nav.current && lit) nav.current.scrollLeft = lit.offsetLeft + lit.offsetWidth - nav.current.offsetLeft - nav.current.clientWidth;
    };
    show();
    void document.fonts?.ready.then(show);
  }, [here, who, simple]);
  return (
    <nav ref={nav} aria-label="Pages" className="order-last flex w-full min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] sm:order-none sm:w-auto">
      {navTabs(pages).filter(({ tab }) => !simple || SIMPLE_TABS.includes(tab)).map(({ tab, label, href }) => (
        <a key={tab} href={href} aria-current={tab === here ? "page" : undefined} className={cn("tc shrink-0 rounded-md px-2 py-1 text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring", tab === here ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>
          {tab === "claude" ? saidOf(label, who) : label}
        </a>
      ))}
      {children}
    </nav>
  );
}

/** The open producer's logo (falling back to its name when absent or broken), linking to its unified project page. */
export function ProducerBadge({ producer, project }: { producer: ProducerSummary; project: string }) {
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  const logo = producer.theme?.logo;
  return (
    <a href={projectHref(project)} className="flex min-w-0 items-center border-l pl-4 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" title={producer.name}>
      {logo && brokenLogo !== logo ? (
        <img src={logo} alt={producer.name} onError={() => setBrokenLogo(logo)} className="h-6 w-auto max-w-32" />
      ) : (
        <span className="truncate">{producer.name}</span>
      )}
    </a>
  );
}

/**
 * The bar over every page but the studio: the brand home, then Projects, Library, Workflows, Exports and Work with Claude, the open producer (its logo, or its name) leading to its project,
 * Settings, and the status dot. For a comedian (owner tools off) it is the brand, Projects, Work with Claude, Settings and the dot. The dot holds the running activity and a link to Settings, as the studio's bar's does; a halt shows
 * under the bar until it's cleared.
 */
export function Header({ producers, producer, children }: { producers: ProducerSummary[]; producer: string | null; /** What stands right under the menu and stays with it: the connection-lost bar. */ children?: ReactNode }) {
  const open = producers.find((p) => p.id === producer);
  const { simple } = useOwnerTools();
  const route = useRoute();
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, retry: retryReach, enabled: !!open, staleTime: 30_000 });
  const who = assistantWord(useAgents().data?.agents);
  const [settings, setSettings] = useState(false);
  const settingsButton = (
    <button type="button" onClick={() => setSettings(true)} title={simple ? "Settings: accounts, storage, version" : "Settings: accounts, producers, engine"} className="tc flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <SettingsIcon aria-hidden className="size-3.5" />
      Settings
    </button>
  );
  return (
    <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex min-h-14 max-w-[1680px] flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 sm:h-14 sm:flex-nowrap sm:gap-4 sm:px-5 sm:py-0">
        <Brand className="text-[26px]" />
        {open && !simple && <ProducerBadge producer={open} project={producerProjectName(open, projects.data?.projects)} />}
        <Tabs route={route} simple={simple} who={who}>{simple && settingsButton}</Tabs>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {!simple && settingsButton}
          <StatusMenu producers={producers} producer={producer} exports={false} />
        </div>
        <SettingsSheet open={settings} onOpenChange={setSettings} producers={producers} producer={producer} />
      </div>
      {children}
      <Slot name="header.below" props={{ producers, producer }} />
      <ShortcutsHost />
    </header>
  );
}
