// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Conversation, InstalledAgent, ToolsView } from "@homestudio/contract/api";
import { openStudio, type Answers, type OpenStudio } from "@/test-studio";
import recorded from "@/lib/fixtures/show-studio-api.json";
import { JOBS } from "./claude-examples";
import { toolNote } from "./ClaudeView";
// What GET /api/tools really answers: the engine's tools-route.test.ts keeps it fresh.
import real from "./fixtures/engine-tools.json";

const tools = real as ToolsView;
const agent = (more: Partial<InstalledAgent> = {}): InstalledAgent => ({ id: "claude", kind: "claude", name: "Claude Code", command: "claude", signedIn: true, models: [], note: null, chosen: true, running: true, ...more }) as InstalledAgent;
const codex = agent({ id: "codex", kind: "codex", name: "Codex", command: "codex" });

let open: OpenStudio | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function page({ agents = [agent()], seen = [], hash = "#/:claude", ...more }: { agents?: InstalledAgent[]; seen?: { name: string; at: string }[]; hash?: string } & Answers = {}) {
  open = await openStudio({ "/api/tools": tools, "/api/agents": { agents }, "/api/assistants": { url: "http://127.0.0.1:4400/mcp", seen }, ...more }, hash);
  const { host, until } = open;
  await until(() => part("What only you can do"), "the page with its tools");
  return { host, until };
}
const part = (title: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>("main section, section")].find((s) => s.querySelector("h2")?.textContent === title);
const buttons = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLElement>("button, a")].filter((b) => b.textContent === name);
const connection = () => part("Is it connected?")!;
/** What the connection part offers to press: always one thing. */
const nextStep = () => [...connection().querySelectorAll<HTMLElement>("button, a")].map((b) => b.textContent);
const press = (el: HTMLElement) => act(async () => el.click());

it("lists every group and every tool the engine gives, shut at first, and searches them", async () => {
  const { until } = await page();
  const all = part("Every tool")!;
  const box = all.querySelector("details")!;
  expect(box.open).toBe(false);
  expect(box.querySelector("summary")!.textContent).toBe(`All ${tools.tools.length} tools`);
  const groups = () => [...all.querySelectorAll("h3")].map((h) => h.textContent);
  const shown = () => [...all.querySelectorAll<HTMLElement>("[data-tool]")].map((t) => t.dataset.tool!);
  expect(groups()).toEqual(tools.groups.map((g) => g.title));
  expect(shown().sort()).toEqual(tools.tools.map((t) => t.name).sort());

  const search = all.querySelector<HTMLInputElement>("input[type=search]")!;
  expect(search.labels![0]!.textContent).toBe("Search the tools");
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("CLEAN sound");
  expect(shown()).toEqual(["clean_sound"]);
  await type("Your recordings");
  expect(groups()).toEqual(["Your recordings"]);
  expect(shown()).toHaveLength(tools.tools.filter((t) => t.group === "library").length);
  await type("zzz");
  expect(shown()).toEqual([]);
  await press(buttons(all, "Clear the search")[0]!);
  await until(() => shown().length === tools.tools.length, "every tool again");
});

it("never warns that a tool which only reads has no Undo", () => {
  for (const t of tools.tools) expect(toolNote(t).includes("no Undo")).toBe(t.does !== "reads" && !t.undo);
});

it("connected: says so, and the next step is the work", async () => {
  await page();
  expect(connection().textContent).toContain("Claude Code connected");
  expect(nextStep()).toEqual(["Open your projects"]);
});

it("not connected: one button starts using the assistant found here", async () => {
  const { until } = await page({ agents: [agent({ running: false, chosen: false })] });
  expect(connection().textContent).toContain("Not connected");
  expect(nextStep()).toEqual(["Use Claude Code"]);
  const invalidated = vi.spyOn(open!.client, "invalidateQueries");
  const recorded = vi.mocked(fetch).getMockImplementation()!;
  const asked: unknown[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (init?.method !== "POST" || !String(url).endsWith("/api/agents")) return recorded(url, init);
    asked.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ agents: [agent()] }), { headers: { "content-type": "application/json" } });
  });
  await press(buttons(connection(), "Use Claude Code")[0]!);
  await until(() => connection().textContent!.includes("Claude Code connected"), "the assistant connected");
  expect(asked).toEqual([{ id: "claude" }]);
  expect(invalidated).toHaveBeenCalledWith({ queryKey: ["workflow-form"] });
  invalidated.mockRestore();
});

it("not signed in: the one next step is its sign-in", async () => {
  await page({ agents: [agent({ signedIn: false })] });
  expect(connection().textContent).toContain("Not signed in");
  expect(nextStep()).toEqual(["Sign in to Claude Code"]);
});

it("no assistant installed: the one next step is getting one", async () => {
  await page({ agents: [] });
  expect(connection().textContent).toContain("No assistant installed");
  expect(nextStep()).toEqual(["Get Claude Code"]);
});

it("gives three examples a job, each done by tools the engine has, with Copy and no Send outside an edit", async () => {
  await page();
  const ask = part("What to ask")!;
  expect([...ask.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Find moments", "Cut", "Captions", "Look", "Sound", "Languages", "Export"]);
  const names = new Set(tools.tools.map((t) => t.name));
  for (const { examples } of JOBS) {
    expect(examples).toHaveLength(3);
    for (const e of examples) for (const t of e.tools) expect(names, `${e.ask} needs ${t}`).toContain(t);
  }
  expect(buttons(ask, "Copy")).toHaveLength(21);
  expect(buttons(ask, "Send")).toHaveLength(0);
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await press(buttons(ask, "Copy")[0]!);
  expect(writeText).toHaveBeenCalledWith(JOBS[0]!.examples[0]!.ask);
  expect(buttons(ask, "Copied")).toHaveLength(1);
});

it("opened from an edit, Send gives the request to its assistant and opens the edit on the panel", async () => {
  const { until, host } = await page({ hash: "#/:claude?edit=e2e-cut" });
  await until(() => buttons(part("What to ask")!, "Send").length === 21, "Send on every example");
  expect(nextStep()).toEqual(["Back to your edit"]);
  await press(buttons(part("What to ask")!, "Send")[0]!);
  await until(() => host.querySelector("aside[aria-label=Claude]"), "the edit with its panel open");
  const sent = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST" && String(init.body).includes(JOBS[0]!.examples[0]!.ask))!;
  expect(String(sent[0])).toContain("compositions/e2e-cut/conversation");
  expect(window.location.hash).toMatch(/\/e2e-cut(\?|$)/);
  expect(window.location.hash).not.toContain("claude=");
});

it("Send keeps a newer conversation pushed while its response is pending", async () => {
  const { until } = await page({ hash: "#/:claude?edit=e2e-cut" });
  await until(() => buttons(part("What to ask")!, "Send").length === 21, "Send on every example");
  const base = recorded["/api/compositions/e2e-cut/conversation"] as Conversation;
  const newer = { ...base, updatedAt: "2099-01-02T00:00:00Z", running: false };
  const old = { ...base, updatedAt: "2099-01-01T00:00:00Z", running: true };
  const fetchBefore = vi.mocked(fetch).getMockImplementation()!;
  const key = ["conversation", "e2e-cut"];
  let finish!: () => void;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (init?.method !== "POST" || !String(url).endsWith("/conversation")) return fetchBefore(url, init);
    open!.client.setQueryData(key, newer);
    await new Promise<void>((resolve) => { finish = resolve; });
    return new Response(JSON.stringify(old), { headers: { "content-type": "application/json" } });
  });
  const seen: Conversation[] = [];
  const unsubscribe = open!.client.getQueryCache().subscribe((event) => {
    if (event.query.queryKey.join("/") === key.join("/") && event.query.state.data) seen.push(event.query.state.data as Conversation);
  });
  try {
    await press(buttons(part("What to ask")!, "Send")[0]!);
    await until(() => finish, "pending response");
    await act(async () => finish());
    await until(() => window.location.hash.includes("e2e-cut") && !window.location.hash.includes(":claude"), "edit opened");
    expect(seen).toContainEqual(newer);
    expect(seen).not.toContainEqual(old);
  } finally {
    unsubscribe();
  }
});

it("an edit's empty panel leads to the page", async () => {
  open = await openStudio({}, "#/:compositions/e2e-cut?claude=1");
  const link = await open.until(() => buttons(open!.host, "More in Work with Claude")[0], "the way to the examples");
  expect(link.getAttribute("href")).toBe("#/:claude?edit=e2e-cut");
});

it("says your assistant where Codex is chosen, in the page and the top bar", async () => {
  const { host } = await page({ agents: [agent({ running: false, chosen: false }), codex] });
  expect(host.querySelector("h1")!.textContent).toBe("Work with your assistant");
  expect(host.querySelector("nav[aria-label=Pages]")!.textContent).toContain("Work with your assistant");
  expect(part("Three ways to work")!.textContent).toContain("Your chosen assistant works through the comments. Antigravity cannot work through comments.");
  const own = part("What only you can do")!.textContent!;
  expect(own).not.toContain("Claude");
  expect(own).toContain("Your assistant never empties the trash");
});

it("the comments badge names the chosen assistant when an answer needs attention", async () => {
  const comment = {
    id: "c1", start: 0, end: 1, words: "Trim here", who: "owner", state: "open",
    at: "2026-12-25T10:00:00Z", answeredBy: [],
    thread: [{ who: "claude", at: "2026-12-25T10:01:00Z", words: "Done" }],
  };
  open = await openStudio({
    "/api/agents": { agents: [codex] },
    "/api/compositions/e2e-cut/comments": { ...recorded["/api/compositions/e2e-cut/comments"], comments: [comment] },
  });
  const badge = await open.until(() => open!.host.querySelector('[title="1 answered by your assistant: needs your attention"]'), "the answered comment badge");
  expect(badge.textContent).toBe("1");
});

it("lists what only you can do as the engine says it, including review", async () => {
  await page();
  expect(tools.onlyYou.map((l) => l.what)).toContain("Pass a run's review");
  const own = [...part("What only you can do")!.querySelectorAll("li")].map((l) => l.firstElementChild!.textContent);
  expect(own).toEqual(tools.onlyYou.map((l) => l.what));
});

it("sets up an assistant outside: shut at first, open from the old address, with the engine's own address", async () => {
  await page({ seen: [{ name: "Cursor", at: new Date().toISOString() }] });
  const ways = () => part("Three ways to work")!;
  expect(ways().textContent).toContain("Cursor connected");
  expect(ways().querySelector("details")!.open).toBe(false);
  await open!.close();
  await page({ hash: "#/:connect" });
  expect(ways().querySelector("details")!.open).toBe(true);
  expect(ways().textContent).toContain("claude mcp add --transport http homestudio http://127.0.0.1:4400/mcp");
  expect(ways().textContent).toContain("None has connected yet");
});
