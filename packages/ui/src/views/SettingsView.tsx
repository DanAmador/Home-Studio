import type { ReactNode } from "react";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentsView, PostFolderView, ProducerSummary, StorageRow, StorageRowId, Worker } from "@homestudio/contract/api";
import { Button, Row, Rows, Status } from "@/components/parts";
import { FolderPicker } from "@/components/FolderPicker";
import { AgentSignInButton } from "@/components/AgentReason";
import { DestinationRows } from "@/components/Destinations";
import { ModelRows } from "@/components/Models";
import { Slot } from "@/lib/extensions";
import { useWorkers } from "@/hooks/useWorkers";
import { api } from "@/lib/api";
import { isNewer, latestRelease, NOTICE_KEY, RELEASES_PAGE_URL } from "@/lib/version";
import { loadModule } from "@/lib/modules";
import { claudeHref, connectHref, exportsHref, libraryHref, partsHref, runsHref, workflowsHref } from "@/lib/route";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useConfiguration } from "@/lib/configuration";
import { setOwnerTools, useOwnerTools } from "@/lib/owner-tools";
import { destinationsOffered } from "@/lib/deliveries";
import { destinationRows, lookRows, panelRows, producerRows, stepRows, type PlugRow } from "./plugins";
import { useConnections } from "@/components/Destinations";
import { ProducerSettingsItem } from "@/components/ProducerCheck";
import { ConfigurationSectionBody } from "@/components/ConfigurationSection";
import { describeWorker, type WorkerTone } from "@/lib/workers";

const DOT: Record<WorkerTone, string> = {
  ok: "bg-ok",
  run: "bg-primary",
  wait: "bg-primary",
  bad: "bg-destructive",
  off: "bg-muted-foreground/50",
};

/** What a producer's row says of it: its worker's state in a word, or that the engine has no worker for it yet. */
export function producerState(workers: readonly Worker[] | undefined, producer: string): { label: string; tone: WorkerTone } {
  if (!workers) return { label: "Checking", tone: "off" };
  const own = workers.find((w) => w.producer === producer);
  return own ? describeWorker(own) : { label: "No worker", tone: "off" };
}

/** One of Settings' few groups, in the order people need them. */
function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-4 border-t pt-4 first:border-t-0 first:pt-0">
      <h3 id={id} className="type-lead font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Section({ id, title, hint, children }: { id: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div>
        <h4 id={id} className="font-medium">{title}</h4>
        <p className="type-small text-muted-foreground">{hint}</p>
      </div>
      {children}
    </section>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="type-small text-muted-foreground">{children}</p>;
const LINK = "text-primary underline-offset-4 hover:underline";

/** The folder approved videos and their captions are copied into for posting by hand from a phone (posting-queue 816). */
export function PostFolderSection() {
  const client = useQueryClient();
  const postFolder = useQuery({ queryKey: ["post-folder"], queryFn: api.postFolder, staleTime: 30_000 });
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (folder: string | null) => {
    setBusy(true);
    setError(null);
    try {
      client.setQueryData<PostFolderView>(["post-folder"], await api.setPostFolder(folder));
      setPicking(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const current = postFolder.data?.folder ?? null;
  const missing = !!current && postFolder.data?.exists === false;
  return (
    <Section id="settings-post-folder" title="Post folder" hint="Choose a folder once, such as iCloud Drive or Google Drive. Save to folder copies each approved video there with its caption beside it.">
      {postFolder.isError ? (
        <Quiet>The post folder couldn't be read.</Quiet>
      ) : !postFolder.data ? (
        <Quiet>Reading…</Quiet>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="wrap-anywhere min-w-0 flex-1 type-small text-muted-foreground" data-testid="post-folder-path">
              {current ?? "No folder chosen yet."}
            </span>
            <Button disabled={busy} onClick={() => setPicking((v) => !v)}>
              {picking ? "Cancel" : current ? "Change folder" : "Choose folder"}
            </Button>
            {current && (
              <Button look="bare" disabled={busy} onClick={() => void save(null)}>
                Clear
              </Button>
            )}
          </div>
          {missing && (
            <p role="alert" className="type-small text-destructive">
              This folder is no longer on disk. Choose another or bring it back before saving exports.
            </p>
          )}
          {picking && <FolderPicker from={current ?? ""} start="Where do you want your videos?" onChoose={(p) => void save(p)} />}
          {error && <p role="alert" className="type-small text-destructive">{error}</p>}
        </div>
      )}
    </Section>
  );
}

/** One Storage row: what it is, what it takes, and Clear, asked twice so one click never empties anything. */
function StorageLine({ row, simple, onCleared }: { row: StorageRow; simple: boolean; onCleared: (row: StorageRow, freed: number) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const clear = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const { freed } = await api.clearStorage(row.id);
      onCleared(row, freed);
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <Row
      wrap
      testid={`storage-${row.id}`}
      title={row.label}
      sub={
        <>
          <span className="block">{row.about}</span>
          {!simple && <span className="block">{row.where}</span>}
          {refusal && <span role="alert" className="block text-destructive">{refusal}</span>}
        </>
      }
      status={<span className="tc type-small text-muted-foreground" data-testid={`storage-${row.id}-size`}>{formatBytes(row.bytes)}</span>}
      actions={
        asking ? (
          <>
            <Button className="text-destructive" disabled={busy} onClick={() => void clear()}>
              {busy ? "Clearing…" : `Clear ${formatBytes(row.bytes)}`}
            </Button>
            <Button look="bare" disabled={busy} onClick={() => setAsking(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button disabled={row.bytes === 0} onClick={() => setAsking(true)}>
            Clear
          </Button>
        )
      }
    />
  );
}

/**
 * Storage (696): what takes room on the disk, by kind (the trash, caches, snapshots, prep files, models), each with its size and
 * Clear, and what the disk has free. Renders, preps and footage are refused before they start when there isn't room.
 */
export function StorageSection() {
  const { simple } = useOwnerTools();
  const client = useQueryClient();
  const storage = useQuery({ queryKey: ["storage"], queryFn: api.storage, staleTime: 30_000 });
  const [freed, setFreed] = useState<{ id: StorageRowId; label: string; bytes: number } | null>(null);
  const onCleared = (row: StorageRow, bytes: number) => {
    setFreed({ id: row.id, label: row.label, bytes });
    void client.invalidateQueries({ queryKey: ["storage"] });
    if (row.id === "trash") void client.invalidateQueries({ queryKey: ["trash"] });
  };
  const free = storage.data?.free;
  return (
    <Section id="settings-storage" title="Storage" hint={simple ? "What takes room on the disk. An export or import won't start if the disk is full." : "What takes room on the disk. A render, a prep or footage is refused before it starts when the disk hasn't room for it."}>
      {storage.isError ? (
        <Quiet>Storage couldn't be read.</Quiet>
      ) : !storage.data ? (
        <Quiet>Measuring…</Quiet>
      ) : (
        <div className="space-y-1">
          <p className="type-small">
            Free on the disk: <span className="tc font-medium" data-testid="storage-free">{free == null ? "unknown" : formatBytes(free)}</span>
          </p>
          <Rows flush aria-label="Storage">
            {storage.data.rows.map((row) => (
              <StorageLine key={row.id} row={row} simple={simple} onCleared={onCleared} />
            ))}
          </Rows>
          {freed && (
            <p role="status" className="type-small text-muted-foreground">
              {freed.label}: freed {formatBytes(freed.bytes)}.
            </p>
          )}
          {!simple && <p className="wrap-anywhere type-small text-muted-foreground">Caches live in {storage.data.cacheDir}</p>}
        </div>
      )}
    </Section>
  );
}

/** The AI agent that finds clips and makes the changes asked for (777): the ones installed here, and which one HomeStudio uses. */
function AgentSection() {
  const { simple } = useOwnerTools();
  const client = useQueryClient();
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents, staleTime: 30_000, refetchInterval: (q) => (q.state.data?.agents.some((a) => a.signedIn === false) ? 5000 : false) });
  const [refusal, setRefusal] = useState<string | null>(null);
  const choose = async (id: string) => {
    setRefusal(null);
    try {
      client.setQueryData<AgentsView>(["agents"], await api.chooseAgent(id));
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    }
  };
  const list = agents.data?.agents;
  const chosen = list?.find((a) => a.chosen);
  return (
    <div className="space-y-2">
      <Quiet>Finding clips and asking for changes run on an AI agent installed on this computer.</Quiet>
      {agents.isError ? (
        <Quiet>The agents couldn't be read.</Quiet>
      ) : !list ? (
        <Quiet>Looking…</Quiet>
      ) : list.length === 0 ? (
        <Quiet>None found. Install Claude Code or Codex and sign in, then open HomeStudio again. The rest works without one.</Quiet>
      ) : (
        <Rows flush aria-label="AI agents">
          {list.map((a) => (
            <Row
              key={a.id}
              wrap
              testid={`agent-${a.id}`}
              title={a.name}
              sub={
                <>
                  {a.signedIn && <span className="block">Signed in</span>}
                  {a.note && <span className="block">{a.note}</span>}
                  {!simple && <span className="block">{`${a.models.haiku} · ${a.models.sonnet} · ${a.models.opus} · ${a.command}`}</span>}
                </>
              }
              status={a.chosen ? <Status is="ready">{a.running ? "In use" : "Chosen"}</Status> : undefined}
              actions={
                <>
                  {a.signedIn === false && <AgentSignInButton id={a.id} name={a.name} />}
                  {!a.chosen && (
                    <Button aria-label={`Use ${a.name}`} onClick={() => void choose(a.id)}>
                      Use
                    </Button>
                  )}
                </>
              }
            />
          ))}
        </Rows>
      )}
      {chosen && !chosen.running && (
        <p role="status" className="type-small">
          Close HomeStudio and open it again to use {chosen.name}.
        </p>
      )}
      {refusal && <p role="alert" className="type-small text-destructive">{refusal}</p>}
    </div>
  );
}

/** The version this app runs, the store it writes, and, when enabled in Setup or Settings, whether a newer release exists. Nothing is updated from here. */
function VersionSection() {
  const { simple } = useOwnerTools();
  const version = useQuery({ queryKey: ["version"], queryFn: api.version, staleTime: Infinity, retry: false });
  const [noticeOverride, setNoticeOverride] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem(NOTICE_KEY);
      return saved === "on" ? true : saved === "off" ? false : null;
    } catch {
      return null;
    }
  });
  const notice = noticeOverride ?? version.data?.updateNotice ?? false;
  const setNotice = (checked: boolean) => {
    setNoticeOverride(checked);
    try {
      localStorage.setItem(NOTICE_KEY, checked ? "on" : "off");
    } catch {
      /* private mode: the choice lasts this visit */
    }
  };
  const latest = useQuery({ queryKey: ["latest-release"], queryFn: () => latestRelease(), enabled: notice, staleTime: 6 * 3600_000, retry: false });
  const running = version.data?.version;
  return (
    <Section id="settings-version" title="Version" hint={simple ? "What you run. Download the new version when one is out." : "What you run. To update, replace the program folder with a newer one: your projects and settings stay."}>
      <div className="space-y-2 type-small">
        <p>
          HomeStudio <span className="tc font-medium" data-testid="app-version">{running ?? (version.isError ? "unknown" : "…")}</span>
          {version.data && !simple && <span className="text-muted-foreground"> · store version {version.data.storeVersion}</span>}
        </p>
        <label className="flex items-center gap-2 text-muted-foreground">
          <input type="checkbox" checked={notice} onChange={(e) => setNotice(e.target.checked)} />
          Tell me when a newer version exists (asks GitHub's public releases page; sends nothing about you)
        </label>
        {notice && running && latest.data && isNewer(latest.data, running) && (
          <p role="status" className="rounded-md border border-primary/40 bg-primary/10 px-2 py-1">
            Version {latest.data} is out.{" "}
            <a href={RELEASES_PAGE_URL} target="_blank" rel="noreferrer" className={LINK}>Get the release →</a>
            {" · "}
            <a href="/guide/update.html" target="_blank" rel="noreferrer" className={LINK}>How to update →</a>
          </p>
        )}
        <p>
          <a href="/guide/update.html" target="_blank" rel="noreferrer" className={LINK}>Update and changelog →</a>
        </p>
      </div>
    </Section>
  );
}


function PlugList({ id, title, rows, empty }: { id: string; title: string; rows: PlugRow[]; empty: string }) {
  const broken = rows.filter((r) => r.works === false).length;
  const list = (
    <div data-testid={`plugins-${id}`}>
      <Rows flush aria-label={title}>
        {rows.map((r) => (
          <Row
            key={r.id}
            wrap
            testid={`plug-${id}-${r.id}`}
            title={r.name}
            picture={<span className={cn("size-2 shrink-0 rounded-full", r.works === null ? "bg-muted-foreground/40" : r.works ? "bg-ok" : "bg-destructive")} />}
            sub={[r.works === null ? "Checking" : r.works ? "Working" : "Not working", r.why, r.source].filter(Boolean).join(" · ")}
          />
        ))}
      </Rows>
    </div>
  );
  return (
    <div className="space-y-1">
      <p className="font-medium">
        {title} <span className="type-small text-muted-foreground">· {rows.length}{broken > 0 ? `, ${broken} not working` : ""}</span>
      </p>
      {rows.length === 0 ? <Quiet>{empty}</Quiet> : id === "steps" ? <details open={broken > 0}><summary className="cursor-pointer type-small text-muted-foreground">Show the list</summary>{list}</details> : list}
    </div>
  );
}

/**
 * Plug-ins (595): what the running configuration is made of, from the engine's own lists: producers, steps with their source,
 * destinations, panels and looks, each with a working mark and the plain reason. Read-only: nothing is switched or installed here.
 */
export function PlugInsSection({ producers, producer, workers }: { producers: ProducerSummary[]; producer: string | null; workers: readonly Worker[] | undefined }) {
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.workflowNodes, staleTime: 30_000 });
  const modules = useQuery({ queryKey: ["prep-modules"], queryFn: () => api.prepModules(), staleTime: 30_000 });
  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, staleTime: 30_000 });
  const connections = useConnections();
  const configuration = useConfiguration();
  const open = producers.find((p) => p.id === producer);
  const module = useQuery({ queryKey: ["module", open?.id], queryFn: () => loadModule(open!), enabled: !!open, staleTime: Infinity, retry: false });
  return (
    <Section id="settings-plugins" title="Plug-ins" hint="What this configuration is made of and whether each part works. Nothing is switched on or off here.">
      <div className="space-y-3">
        <PlugList id="producers" title="Producers" rows={producerRows(producers, workers)} empty="No producers yet." />
        {nodes.isError ? <Quiet>Steps couldn't be read.</Quiet> : <PlugList id="steps" title="Steps" rows={stepRows(nodes.data?.nodes ?? [], modules.data?.modules)} empty="Reading the steps…" />}
        <PlugList id="destinations" title="Destinations" rows={destinationRows(connections.data, connections.isError, destinationsOffered(configuration.destinations))} empty="" />
        <PlugList id="panels" title="Panels" rows={panelRows(producers, { producer: open?.id, error: module.data?.error ?? null })} empty="No producer brings a panel of its own." />
        <PlugList id="looks" title="Looks" rows={lookRows(brands.data?.brands)} empty="No look saved yet." />
      </div>
    </Section>
  );
}

/** The pages a comedian's top bar leaves out, listed while owner tools are on. */
function OwnerPagesSection() {
  const pages = [
    { label: "Library", href: libraryHref() },
    { label: "Workflows", href: workflowsHref() },
    { label: "Runs", href: runsHref() },
    { label: "Exports", href: exportsHref() },
  ];
  return (
    <Section id="settings-owner-pages" title="Owner pages" hint="The pages behind the studio.">
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {pages.map((p) => (
          <li key={p.label}>
            <a href={p.href} className={LINK}>{p.label}</a>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The looks saved in this studio (brand kits): what a video's titles and end card can wear. */
function LooksSection() {
  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, staleTime: 30_000 });
  return (
    <>
      <Quiet>The colours and lettering a video's titles and end card can wear.</Quiet>
      {brands.isError ? (
        <Quiet>The looks couldn't be read.</Quiet>
      ) : !brands.data ? (
        <Quiet>Reading…</Quiet>
      ) : brands.data.brands.length === 0 ? (
        <Quiet>
          No look saved yet. <a href={claudeHref()} className={LINK}>Ask your assistant to make one →</a>
        </Quiet>
      ) : (
        <Rows flush aria-label="Saved looks">
          {brands.data.brands.map((b) => (
            <Row
              key={b.id}
              wrap
              title={b.name}
              sub={b.tagline}
              href={libraryHref(new URLSearchParams({ pick: `brand:${b.id}` }))}
              picture={<span aria-hidden className="size-6 shrink-0 rounded-sm border" style={{ background: b.colours?.background }} />}
            />
          ))}
        </Rows>
      )}
    </>
  );
}

/**
 * Settings, in the order people need it: the assistant, where videos go, what is downloaded, the looks and help. What is
 * technical (producers, plug-ins, the engine, the owner tools switch) is under Advanced, closed. Opened from the top
 * bar's Settings and from the status dot; nothing here belongs to one composition.
 */
export function SettingsView({ producers, producer, live }: { producers: ProducerSummary[]; producer: string | null; live: boolean }) {
  const workers = useWorkers(false);
  const open = producers.find((p) => p.id === producer);
  const module = useQuery({ queryKey: ["module", open?.id], queryFn: () => loadModule(open!), enabled: !!open, staleTime: Infinity, retry: false });
  const moduleError = module.data?.error ?? null;
  const { offered, on, simple } = useOwnerTools();
  return (
    <div className="space-y-5 type-body">
      <Group id="settings-assistant" title="Assistant">
        <AgentSection />
        <p className="type-small">
          <a href={claudeHref()} className={LINK}>What your assistant can do →</a>
          {!simple && (
            <>
              {" · "}
              <a href={connectHref} className={LINK}>Set up one outside HomeStudio →</a>
            </>
          )}
        </p>
      </Group>

      <Group id="settings-folders" title="Folders">
        <PostFolderSection />
        <Section id="settings-accounts" title="Accounts" hint="Where finished videos can be sent. An account is connected once, for every video.">
          <DestinationRows />
        </Section>
      </Group>

      <Group id="settings-downloads" title="Downloads">
        <Section id="settings-models" title="Models" hint="What hears words, tells speakers apart and finds people. Downloaded once, and shared by every HomeStudio on this computer.">
          <ModelRows />
        </Section>
        <StorageSection />
      </Group>

      <Group id="settings-look" title="Look">
        <LooksSection />
      </Group>

      <Group id="settings-help" title="Help">
        <Quiet>
          <a href="/guide/" target="_blank" rel="noreferrer" className={LINK}>User guide →</a> install, first run, troubleshooting, send a log.
        </Quiet>
        <VersionSection />
      </Group>

      {(!simple || offered) && (
        <details className="border-t pt-4" data-testid="settings-advanced">
          <summary className="cursor-pointer type-lead font-semibold">Advanced</summary>
          <div className="mt-3 space-y-4">
            {offered && (
              <label className="flex items-center gap-2 type-small text-muted-foreground">
                <input type="checkbox" checked={on} onChange={(e) => setOwnerTools(e.target.checked)} />
                Owner tools: show the pages and settings behind the studio
              </label>
            )}
            {offered && on && <OwnerPagesSection />}
            {!simple && (
              <>
                <Section id="settings-producers" title="Producers" hint="What films shots for you, each with the state of its worker.">
                  {producers.length === 0 ? (
                    <Quiet>No producers yet.</Quiet>
                  ) : (
                    <Rows flush aria-label="Producers">
                      {producers.map((p) => {
                        const { label, tone } = producerState(workers.data, p.id);
                        return <ProducerSettingsItem key={p.id} producer={p} isOpen={p.id === producer} statusLabel={label} dotClass={DOT[tone]} />;
                      })}
                    </Rows>
                  )}
                </Section>

                <PlugInsSection producers={producers} producer={producer} workers={workers.data} />

                <Section id="settings-engine" title="Engine" hint="The engine films, prepares and renders; its workers can be paused one by one.">
                  <div className="space-y-2 type-small">
                    <p className="flex items-center gap-2">
                      <span className={cn("size-2 rounded-full", live ? "bg-ok" : "bg-muted-foreground/40")} />
                      {live ? "Live: new shots appear as they land" : "Reconnecting to the engine…"}
                    </p>
                    {moduleError && (
                      <p role="status" className="wrap-anywhere rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-foreground/90">
                        {open?.name ?? "The producer"}'s module didn't load: {moduleError}
                      </p>
                    )}
                    <Slot name="settings.engine" props={{ producers }} />
                  </div>
                </Section>

                <Section id="settings-configuration" title="Configuration" hint="The loaded configuration, what it brings, and switching where allowed.">
                  <ConfigurationSectionBody />
                </Section>

                <p className="type-small">
                  Building a page: <a href={partsHref} className={LINK}>Shared parts →</a>
                </p>
              </>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
