import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentsView, AssistantsView, ToolLine, ToolsView } from "@homestudio/contract/api";
import { AgentSignInButton } from "@/components/AgentReason";
import { Button, Field, Notice, Page, Status } from "@/components/parts";
import { api, explain, retryReach } from "@/lib/api";
import { assistantOf, assistantWord, saidOf, useAgents } from "@/lib/assistant";
import { factsOf } from "@/lib/exports";
import { relativeTime } from "@/lib/format";
import { compositionHref, projectsHref } from "@/lib/route";
import { DiagnosticsButton } from "@/views/DiagnosticsButton";
import { JOBS } from "./claude-examples";

/** What each assistant outside is given, for the engine's address (docs read 2026-11-08: Claude Code, Codex and Cursor take the address; Claude Desktop's file takes commands, so mcp-remote carries it). */
const setups = (url: string): { name: string; where: string; text: string }[] => [
  { name: "Claude Code", where: "Paste in Terminal", text: `claude mcp add --transport http homestudio ${url}` },
  { name: "Codex", where: "Paste in Terminal", text: `codex mcp add homestudio --url ${url}` },
  { name: "Cursor", where: "Add to ~/.cursor/mcp.json", text: JSON.stringify({ mcpServers: { homestudio: { url } } }, null, 2) },
  {
    name: "Claude Desktop",
    where: "Add to ~/Library/Application Support/Claude/claude_desktop_config.json",
    text: JSON.stringify({ mcpServers: { homestudio: { command: "npx", args: ["-y", "mcp-remote", url] } } }, null, 2),
  },
];

const GET_CLAUDE = "https://claude.com/claude-code";
/** Left out of "only you" while the engine still lets an assistant answer a run's review through a tool (859 found it): the page promises nothing that isn't so. */
export const NOT_YET_ONLY_YOURS = "Pass a run's review";

/** One part of the page: its heading, one line on it, and what it holds. */
function Part({ title, hint, status, children }: { title: string; hint?: string; status?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-t py-6">
      <div className="mb-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h2 id={id} className="type-lead font-semibold">{title}</h2>
          {status}
        </div>
        {hint && <p className="mt-1 max-w-[70ch] text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [said, setSaid] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid("Copied");
    } catch {
      setSaid("Couldn't copy");
    }
    setTimeout(() => setSaid(null), 1500);
  };
  return (
    <Button look="bare" aria-label={said ? undefined : `Copy: ${label}`} onClick={() => void copy()}>
      {said ?? "Copy"}
    </Button>
  );
}

/** Whether an assistant can work, and the one thing to press next. */
function Connection({ agents, seen, home }: { agents: AgentsView["agents"]; seen: AssistantsView["seen"]; home: { href: string; label: string; say: string } }) {
  const client = useQueryClient();
  const choose = useMutation({
    mutationFn: (id: string) => api.chooseAgent(id),
    onSuccess: (now) => {
      client.setQueryData(["agents"], now);
      void client.invalidateQueries({ queryKey: ["workflow-form"] });
    },
  });
  const own = assistantOf(agents) ?? agents[0];
  if (!own) {
    const outside = seen[0];
    return (
      <Part title="Is it connected?" status={outside ? <Status is="ready">{outside.name} connected</Status> : <Status is="needs-you">No assistant installed</Status>}>
        <Notice
          title={outside ? `${outside.name} can work in HomeStudio from its own window.` : "HomeStudio needs an assistant on this computer. Claude Code is one."}
          action={<Button look="main" asChild><a href={GET_CLAUDE} target="_blank" rel="noreferrer">Get Claude Code</a></Button>}
        >
          {outside ? "To ask inside an edit too, install Claude Code and sign in." : "Install it and sign in. This page notices by itself."}
        </Notice>
      </Part>
    );
  }
  if (!own.running) {
    return (
      <Part title="Is it connected?" status={<Status is="needs-you">Not connected</Status>}>
        <Notice title={`${own.name} is on this computer, and HomeStudio isn't using it yet.`} action={<Button look="main" disabled={choose.isPending} onClick={() => choose.mutate(own.id)}>Use {own.name}</Button>}>
          {choose.isError && <span role="alert" className="text-destructive">{explain(choose.error).detail}</span>}
        </Notice>
      </Part>
    );
  }
  if (own.signedIn === false) {
    return (
      <Part title="Is it connected?" status={<Status is="needs-you">Not signed in</Status>}>
        <Notice title={`${own.name} is here, but it isn't signed in.`} action={<AgentSignInButton id={own.id} name={own.name} main />} />
      </Part>
    );
  }
  return (
    <Part title="Is it connected?" status={<Status is="ready">{own.name} connected</Status>}>
      <Notice title={`${own.name} is ready. ${home.say}`} action={<Button look="main" asChild><a href={home.href}>{home.label}</a></Button>} />
    </Part>
  );
}

/** Three requests for each job, to copy, or to send into the edit the page was opened from. */
function Examples({ who, edit }: { who: string; edit: { name: string; href: string } | null }) {
  const client = useQueryClient();
  const send = useMutation({
    mutationFn: (text: string) => api.tellClaude(edit!.name, { text }),
    onSuccess: (now) => {
      client.setQueryData(["conversation", edit!.name], now);
      window.location.hash = `${edit!.href}?claude=1`;
    },
  });
  return (
    <Part title="What to ask" hint={edit ? "Send one to your edit as it is, or copy it and change the words." : "Copy one, open an edit, press “Claude” at the top and paste it. Your own words work just as well."}>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-x-8 gap-y-6">
        {JOBS.map(({ job, examples }) => (
          <div key={job}>
            <h3 className="mb-1 font-medium">{job}</h3>
            <ul aria-label={job}>
              {examples.map(({ ask }) => (
                <li key={ask} className="border-t py-1.5">
                  <div className="flex items-start gap-1">
                    <p className="min-w-0 flex-1 py-1.5">{ask}</p>
                    <CopyButton text={ask} label={ask} />
                    {edit && (
                      <Button aria-label={`Send to ${who}: ${ask}`} disabled={send.isPending} onClick={() => send.mutate(ask)}>
                        Send
                      </Button>
                    )}
                  </div>
                  {send.isError && send.variables === ask && <p role="alert" className="type-small text-destructive">{explain(send.error).detail}</p>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Part>
  );
}

/** The set-up of an assistant outside HomeStudio, and whether one has asked the engine lately. */
function Outside({ view, open }: { view: AssistantsView; open: boolean }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: "center" });
  }, [open]);
  const latest = view.seen[0];
  return (
    <>
      <p className="mt-2">{latest ? <Status is="ready">{latest.name} connected {relativeTime(latest.at)}</Status> : <Status is="quiet">None has connected yet</Status>}</p>
      <details ref={box} open={open} className="mt-2">
        <summary className="cursor-pointer py-1">Set one up</summary>
        <ul aria-label="Set up an assistant">
          {setups(view.url).map((s) => (
            <li key={s.name} className="border-t py-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <h4 className="font-medium">{s.name}</h4>
                  <p className="type-small wrap-anywhere text-muted-foreground">{s.where}</p>
                </div>
                <CopyButton text={s.text} label={`${s.name} setup`} />
              </div>
              <pre className="type-small mt-1 rounded-md bg-card p-2 whitespace-pre-wrap wrap-anywhere">{s.text}</pre>
            </li>
          ))}
        </ul>
        <p className="border-t py-2 text-muted-foreground">ChatGPT can't connect yet: it needs a public link.</p>
        <DiagnosticsButton />
      </details>
    </>
  );
}

function Ways({ who, outside, setup }: { who: string; outside: AssistantsView | undefined; setup: boolean }) {
  return (
    <Part title="Three ways to work">
      <div className="grid gap-x-8 gap-y-6 md:grid-cols-3">
        <div className="min-w-0">
          <h3 className="font-medium">The panel in the editor</h3>
          <p className="mt-1">Best for changing the edit in front of you.</p>
          <p className="mt-1 text-muted-foreground">Press “Claude” at the top of the edit and write what you want. It knows where you are in the video and what you picked.</p>
        </div>
        <div className="min-w-0">
          <h3 className="font-medium">Comments on the timeline</h3>
          <p className="mt-1">Best for notes while you watch.</p>
          <p className="mt-1 text-muted-foreground">
            Press C where something is wrong and write it down. When you are done, open the comments menu and have all of them worked through at once.
            {who !== "Claude" && " Comments are worked through by Claude Code for now, whichever assistant you chose."}
          </p>
        </div>
        <div className="min-w-0">
          <h3 className="font-medium">Your own assistant, outside</h3>
          <p className="mt-1">Best for work across many edits, or when it is already open.</p>
          <p className="mt-1 text-muted-foreground">Connect Claude Code, Codex, Cursor or Claude Desktop once, then ask it there. It has the same tools.</p>
          {outside && <Outside view={outside} open={setup} />}
        </div>
      </div>
    </Part>
  );
}

function OnlyYou({ who, lines }: { who: string; lines: ToolsView["onlyYou"] }) {
  return (
    <>
      <Part title="How to undo">
        <ul className="grid gap-x-8 gap-y-3 md:grid-cols-3">
          <li>
            <p className="font-medium">One change</p>
            <p className="text-muted-foreground">Undo in the edit takes back {who}'s changes just as it does yours.</p>
          </li>
          <li>
            <p className="font-medium">Everything one message did</p>
            <p className="text-muted-foreground">Press “Undo this turn” under the answer in the panel.</p>
          </li>
          <li>
            <p className="font-medium">Before it starts</p>
            <p className="text-muted-foreground">Turn on “Ask before big changes” in the panel's More menu. You see the plan first and say go.</p>
          </li>
        </ul>
      </Part>
      <Part title="What only you can do" hint={saidOf("Claude can't do these for you.", who)}>
        <ul aria-label="What only you can do" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-x-8 gap-y-3">
          {lines.filter((l) => l.what !== NOT_YET_ONLY_YOURS).map((l) => (
            <li key={l.what}>
              <p>{saidOf(l.what, who)}</p>
              <p className="type-small text-muted-foreground">{saidOf(l.why, who)}</p>
            </li>
          ))}
        </ul>
      </Part>
    </>
  );
}

/** What a tool does to your work, and whether Undo takes it back. A tool that only reads has nothing to take back. */
export function toolNote({ does, undo }: Pick<ToolLine, "does" | "undo">): string {
  if (does === "reads") return "Only looks";
  return `${does === "deletes" ? "Removes" : "Changes"}, ${undo ? "Undo takes it back" : "no Undo"}`;
}

function AllTools({ who, view }: { who: string; view: ToolsView }) {
  const [text, setText] = useState("");
  const want = text.trim().toLowerCase();
  const groups = view.groups
    .map((g) => ({ ...g, tools: view.tools.filter((t) => t.group === g.id && (!want || [t.title, t.name, t.name.replaceAll("_", " "), g.title].some((s) => s.toLowerCase().includes(want)))) }))
    .filter((g) => g.tools.length > 0);
  return (
    <Part title="Every tool" hint={saidOf("You never have to name one. Ask in your own words and Claude picks.", who)}>
      <details>
        <summary className="cursor-pointer py-1">All {view.tools.length} tools</summary>
        <Field label="Search the tools" type="search" placeholder="captions, undo, export" value={text} onChange={(e) => setText(e.target.value)} className="my-3 max-w-sm" />
        {groups.length === 0 ? (
          <Notice title={`No tool matches “${text.trim()}”.`} action={<Button onClick={() => setText("")}>Clear the search</Button>} />
        ) : (
          groups.map((g) => (
            <div key={g.id} className="mt-5">
              <h3 className="mb-1 font-medium">{g.title}</h3>
              <ul aria-label={g.title} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-x-8">
                {g.tools.map((t) => (
                  <li key={t.name} data-tool={t.name} className="border-t py-1.5">
                    <p>{t.title}</p>
                    <p className="type-small text-muted-foreground">{toolNote(t)}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </details>
    </Part>
  );
}

/**
 * `#/:claude`: what an assistant can do here and how to ask it (861). `edit` is the edit the page was opened from
 * (`?edit=<name>`): its examples can be sent there. `setup` (`#/:connect`) opens the set-up of an assistant outside.
 */
export function ClaudeView({ edit: from, setup }: { edit: string | null; setup: boolean }) {
  const agents = useAgents({ watch: true });
  const outside = useQuery({ queryKey: ["assistants"], queryFn: api.assistants, refetchInterval: 3000, retry: retryReach });
  const tools = useQuery({ queryKey: ["tools"], queryFn: api.tools, retry: retryReach, staleTime: Infinity });
  const compositions = useQuery({ queryKey: ["compositions"], queryFn: api.compositions, retry: retryReach, staleTime: 30_000, enabled: from !== null });
  const who = assistantWord(agents.data?.agents);
  const facts = from === null ? undefined : factsOf(compositions.data ?? []).get(from);
  const edit = from !== null && facts ? { name: from, href: compositionHref(from, facts.project) } : null;
  const own = assistantOf(agents.data?.agents ?? []);
  const ready = !!own?.running && own.signedIn !== false;
  return (
    <Page title={`Work with ${who}`}>
      <p className="mb-6 max-w-[70ch] text-muted-foreground">{saidOf("Say what you want in plain words. Claude does it in your edit, and you can take it back.", who)}</p>
      {agents.isError ? (
        <Part title="Is it connected?">
          <Notice error title="HomeStudio couldn't check your assistant." action={<Button look="main" onClick={() => void agents.refetch()}>Try again</Button>}>{explain(agents.error).detail}</Notice>
        </Part>
      ) : !agents.data ? (
        <Part title="Is it connected?"><p role="status" className="min-h-16 text-muted-foreground">Looking for your assistant…</p></Part>
      ) : (
        <Connection agents={agents.data.agents} seen={outside.data?.seen ?? []} home={edit ? { href: `${edit.href}?claude=1`, label: "Back to your edit", say: "Ask in your edit, or send an example from here." } : { href: projectsHref, label: "Open your projects", say: "Open an edit and ask." }} />
      )}
      <Examples who={who} edit={ready ? edit : null} />
      <Ways who={who} outside={outside.data} setup={setup} />
      {tools.data ? (
        <>
          <OnlyYou who={who} lines={tools.data.onlyYou} />
          <AllTools who={who} view={tools.data} />
        </>
      ) : (
        tools.isError && (
          <Part title="Every tool">
            <Notice error title="The list of tools couldn't be read." action={<Button onClick={() => void tools.refetch()}>Try again</Button>}>{explain(tools.error).detail}</Notice>
          </Part>
        )
      )}
    </Page>
  );
}
