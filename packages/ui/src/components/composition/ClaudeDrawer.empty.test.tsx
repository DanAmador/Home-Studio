// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Conversation, ConversationEntry, InstalledAgent, Mention } from "@homestudio/contract/api";
import answers from "@/lib/fixtures/show-studio-api.json";
import { PANEL } from "@/views/claude-examples";
import tools from "@/views/fixtures/engine-tools.json";
import { ClaudeDrawer } from "./ClaudeDrawer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const empty = answers["/api/compositions/e2e-cut/conversation"] as Conversation;
const claude = { id: "claude", kind: "claude", name: "Claude Code", command: "claude", signedIn: true, models: { haiku: "haiku", sonnet: "sonnet", opus: "opus" }, note: null, chosen: true, running: true } as InstalledAgent;
const CLIP: Mention = { kind: "scene", slot: "clip", label: "@clip" };
const WORDS: Mention = { kind: "words", words: ["clip-2:w0", "clip-2:w1"], label: '@words "Hello everyone"' };
const RANGE: Mention = { kind: "range", start: 1, end: 3, label: "@1–3 s" };

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

type Post = { path: string; body: Record<string, unknown> };
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

async function panel({ picked = [], entries = [], sessionId = null, agents = [claude], refuse, pushed, running = false }: { picked?: Mention[]; entries?: ConversationEntry[]; sessionId?: string | null; agents?: InstalledAgent[]; refuse?: { error: string; message: string }; /** What the engine pushes while its answer to a message is still on the way. */ pushed?: Conversation; running?: boolean } = {}) {
  const posts: Post[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://engine");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (init?.method === "POST") posts.push({ path: pathname, body: JSON.parse(String(init.body)) });
    if (pathname === "/api/agents/signin") return json({ message: "Opened Claude Code sign-in." });
    if (pathname === "/api/agents") return json({ agents: init?.method === "POST" ? agents.map((a) => ({ ...a, chosen: true, running: true })) : agents });
    if (pushed && init?.method === "POST") {
      client.setQueryData(["conversation", "e2e-cut"], pushed);
      return json({ ...pushed, running: true, updatedAt: at, entries: [ask] });
    }
    if (pathname.endsWith("/conversation")) return init?.method === "POST" && refuse ? json(refuse, 503) : json({ ...empty, entries, sessionId, running });
    return json([]);
  }));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const chips: Mention[] = [];
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <ClaudeDrawer name="e2e-cut" view={{ get: () => ({ time: 0, picked: null }), subscribe: () => () => {} }} onClose={() => {}} mention={{ chips, setChips: () => {}, picked, candidates: [], drawing: false, setDrawing: () => {} }} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return { host, posts };
}
const examples = (host: ParentNode) => [...host.querySelectorAll<HTMLElement>('ul[aria-label="Examples"] button')];
const press = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};

it("offers four other requests for a picked clip, picked words, a marked range and nothing", async () => {
  const seen: string[][] = [];
  for (const picked of [[CLIP], [WORDS, CLIP], [RANGE, CLIP], []]) {
    const { host } = await panel({ picked });
    const asks = examples(host).map((b) => b.textContent!);
    expect(asks).toHaveLength(4);
    seen.push(asks);
    expect(host.textContent).toContain("One Undo under the answer takes back everything Claude did.");
    expect([...host.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["More in Work with Claude", "#/:claude?edit=e2e-cut"]]);
    await act(async () => root!.unmount());
  }
  expect(seen).toEqual([PANEL.clip, PANEL.words, PANEL.range, PANEL.nothing].map((list) => list.map((e) => e.ask)));
  expect(new Set(seen.flat()).size).toBe(16);
});

it("names only tools the engine has", () => {
  const names = tools.tools.map((t) => t.name);
  for (const e of Object.values(PANEL).flat()) for (const t of e.tools) expect(names, `${e.ask} needs ${t}`).toContain(t);
});

it("sends an example with what it is about", async () => {
  const { host, posts } = await panel({ picked: [WORDS, CLIP] });
  await press(examples(host)[0]!);
  expect(posts).toEqual([{ path: "/api/compositions/e2e-cut/conversation", body: expect.objectContaining({ text: PANEL.words[0]!.ask, mentions: [WORDS] }) }]);
});

const at = "2026-12-26T10:00:00.000Z";
const ask: ConversationEntry = { kind: "user", at, text: "Zoom in", view: null, mentions: [CLIP] };
const failed = (error: string, ...did: ConversationEntry[]): ConversationEntry[] => [ask, ...did, { kind: "end", at, ok: false, seconds: null, costUsd: null, error }];
const turn = (host: ParentNode) => host.querySelector<HTMLElement>("[data-turn]")!;
const buttons = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>("button, a")];

// The words are the engine's (session.ts, claude-cli.ts, conversations.ts); the e2e claude-panel reads them from a running one.
it.each([
  ["not installed", "Couldn't start /opt/claude: spawn /opt/claude ENOENT", "HomeStudio found no assistant it can start.", "Set one up"],
  ["not signed in", "The session failed: Not logged in · Please run /login", "Claude isn't signed in.", "Sign in to Claude Code"],
  ["limit reached", "The session failed: You've hit your session limit · resets 3pm (Europe/Berlin)", "Claude has reached its usage limit, which resets at 3pm (Europe/Berlin).", "Try again"],
  ["stopped", "Stopped.", "You stopped Claude.", "Try again"],
  ["no answer", "The session ended without an answer (exit code 1).", "Claude didn't finish its answer.", "Try again"],
])("%s: one plain line and one button", async (_what, error, line, button) => {
  const { host } = await panel({ entries: failed(error) });
  const notice = [...turn(host).querySelectorAll("p")].filter((p) => p.textContent === line);
  expect(notice).toHaveLength(1);
  expect(buttons(turn(host)).map((b) => b.textContent)).toEqual([button]);
  // The machine's own words are there for who needs them, folded.
  for (const el of turn(host).querySelectorAll("details")) expect(el.open).toBe(false);
  if (error !== "Stopped.") expect(turn(host).querySelector("details")!.textContent).toContain(error);
});

it("Try again sends the same message; Continue goes on with what was begun", async () => {
  const first = await panel({ entries: failed("Stopped.") });
  await press(buttons(turn(first.host))[0]!);
  expect(first.posts[0]!.body).toMatchObject({ text: "Zoom in", mentions: [CLIP] });
  await act(async () => root!.unmount());
  const begun = await panel({ sessionId: "s1", entries: failed("Stopped.", { kind: "text", at, text: "Zooming in." }) });
  expect(buttons(turn(begun.host)).map((b) => b.textContent)).toEqual(["Continue"]);
  await press(buttons(turn(begun.host))[0]!);
  expect(begun.posts[0]!.body.text).toContain("Carry on");
});

it("once the sign-in is open, the one button asks again", async () => {
  const { host, posts } = await panel({ entries: failed("The session failed: Not logged in · Please run /login") });
  await press(buttons(turn(host))[0]!);
  expect(posts.at(-1)!.path).toBe("/api/agents/signin");
  expect(buttons(turn(host)).map((b) => b.textContent)).toEqual(["Try again"]);
});

it("with no assistant in use, the refused request is kept and one press uses the one found here", async () => {
  const none = { error: "no_agent", message: "No AI agent is set up. Install Claude Code, Codex or Antigravity and sign in to it, then pick it in Settings." };
  const { host, posts } = await panel({ refuse: none, agents: [{ ...claude, chosen: false, running: false }] });
  await press(examples(host)[0]!);
  const footer = host.querySelector("footer")!;
  expect(footer.querySelector("textarea")!.value).toBe(PANEL.nothing[0]!.ask);
  expect(footer.textContent).toContain("HomeStudio found no assistant it can start.");
  const use = buttons(footer).find((b) => b.textContent === "Use Claude Code")!;
  await press(use);
  expect(posts.at(-1)).toEqual({ path: "/api/agents", body: { id: "claude" } });
  expect(buttons(footer).filter((b) => b.textContent === "Try again")).toHaveLength(1);
});

it("keeps the end it was pushed when an older answer gets here after it", async () => {
  const { host } = await panel({ pushed: { ...empty, running: false, updatedAt: "2026-12-26T10:00:01.000Z", entries: failed("Stopped.") } });
  await press(examples(host)[0]!);
  expect(host.textContent).not.toContain("is working");
  expect(buttons(turn(host)).map((b) => b.textContent)).toEqual(["Try again"]);
});


it("names the chosen assistant when a Codex turn is running", async () => {
  const { host } = await panel({ agents: [{ ...claude, id: "codex", kind: "codex", name: "Codex" }], running: true });
  expect(host.querySelector('[aria-label="Stop your assistant"]')).toBeTruthy();
  expect(host.textContent).toContain("Your assistant is working…");
});
