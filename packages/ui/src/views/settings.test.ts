import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { AgentsView, ProducerSummary, StorageView, Worker } from "@homestudio/contract/api";
import { YOUTUBE_CONNECT_URL } from "@/lib/api";
import { producerState, SettingsView } from "./SettingsView";

const producers = [
  { id: "devlogs", name: "Devlogs", adapter: "custom-robot", adapterLabel: "Custom robot", worker: "browser", shotsDir: "/d/shots", shotsDirExists: true, module: null },
  { id: "game", name: "Game", adapter: "unity", adapterLabel: "Unity", worker: "live Editor", shotsDir: "/g/shots", shotsDirExists: false, module: null },
] as unknown as ProducerSummary[];
const workers = [
  { id: "r", kind: "renderer", producer: null, state: "free", detail: null, hold: null, job: null },
  { id: "g", kind: "producer", producer: "game", state: "unreachable", detail: null, hold: null, job: null },
] as unknown as Worker[];

function render(node: ReturnType<typeof createElement>, seed: (client: QueryClient) => void): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  // The engine's answer the page reads its configuration from (752): Everything unless a case seeds another.
  client.setQueryData(["configuration"], { id: "everything", name: "Everything", look: "everything", projectKinds: [], fixed: true, counts: { steps: 0, workflows: 0, producers: 0, destinations: 1, looks: 0 } });
  seed(client);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, node));
}

const storage: StorageView = {
  free: 42 * 1024 ** 3,
  cacheDir: "/Users/me/Library/Caches/HomeStudio/HomeStudio-1a2b3c4d",
  rows: [
    { id: "trash", label: "Trash", about: "What you deleted.", bytes: 3 * 1024 ** 3, where: "/Users/me/HomeStudio/.trash" },
    { id: "snapshots", label: "Snapshots", about: "Pictures taken of compositions.", bytes: 552 * 1024 ** 2, where: "/Users/me/HomeStudio/compositions" },
    { id: "models", label: "Models", about: "Speech and vision models.", bytes: 0, where: "/c/models" },
  ],
};

const models = { haiku: "small-one", sonnet: "middle-one", opus: "big-one" };
const agents: AgentsView = {
  agents: [
    { id: "claude", kind: "claude", name: "Claude Code", command: "/bin/claude", signedIn: true, models, note: null, chosen: false, running: true },
    { id: "codex", kind: "codex", name: "Codex", command: "/bin/codex", signedIn: true, models, note: null, chosen: true, running: false },
    { id: "agy", kind: "agy", name: "Antigravity", command: "/bin/agy", signedIn: null, models, note: "Antigravity runs without asking permission.", chosen: false, running: false },
  ],
};

describe("Settings", () => {
  const html = render(createElement(SettingsView, { producers, producer: null, live: true }), (c) => {
    c.setQueryData(["connections"], { youtube: { state: "disconnected" } });
    c.setQueryData(["workers"], workers);
    c.setQueryData(["films"], []);
    c.setQueryData(["version"], { version: "0.1.0", storeVersion: 1 });
    c.setQueryData(["storage"], storage);
    c.setQueryData(["nodes"], { nodes: [
      { id: "cut-bits", name: "Mark cuts", prepPart: false },
      { id: "words.parakeet", name: "Words", prepPart: true, runs: { ok: false, why: "no model installed" } },
    ] });
    c.setQueryData(["prep-modules"], { modules: [{ id: "words.parakeet", dir: "/m/words", builtin: true, manifest: null, error: null, runs: null }], capabilities: [] });
    c.setQueryData(["brands"], { brands: [{ id: "show", name: "The Show", colours: {}, fonts: {} }] });
  });

  it("shows the version, the store version and the update note, with no notice asked for by default", () => {
    expect(html).toContain(">Version</h4>");
    expect(html).toMatch(/data-testid="app-version">0\.1\.0</);
    expect(html).toContain("store version 1");
    expect(html).toContain("/guide/update.html");
    expect(html).not.toMatch(/ checked/);
  });

  it("honours updateNotice saved during Setup and links to the release when a newer version is out (770)", () => {
    const out = render(createElement(SettingsView, { producers, producer: null, live: true }), (c) => {
      c.setQueryData(["connections"], { youtube: { state: "disconnected" } });
      c.setQueryData(["workers"], workers);
      c.setQueryData(["version"], { version: "0.1.0", storeVersion: 1, updateNotice: true });
      c.setQueryData(["latest-release"], "0.2.0");
      c.setQueryData(["storage"], storage);
    });
    expect(out).toMatch(/<input type="checkbox" checked=""\/>/);
    expect(out).toContain("Version 0.2.0 is out.");
    expect(out).toContain("https://github.com/DanAmador/Home-Studio/releases/latest");
  });

  it("holds Accounts, Producers and Engine", () => {
    for (const title of ["Accounts", "Models", "Producers", "Engine"]) expect(html).toContain(`>${title}</h4>`);
    expect(html).toContain(">Assistant</h3>");
  });

  it("shows YouTube's Connect on the page itself, nothing to open first", () => {
    expect(html).toContain(`href="${YOUTUBE_CONNECT_URL}"`);
    expect(html).toMatch(/>Connect<\/a>/);
    // A work CRM's row comes with its plug-in, not with the app.
    expect(html).not.toContain("HubSpot");
  });

  it("lists each producer with its state, adapter label and check button, and the engine live", () => {
    expect(html).toContain("Devlogs");
    expect(html).toContain("Custom robot");
    expect(html).toContain("Check this producer");
    expect(html).toContain("Unreachable");
    expect(html).toContain("Live: new shots appear");
    expect(html).toContain('href="#/:connect"');
  });

  it("holds Storage: the disk's free space, each row's size with Clear, an empty row's Clear off, and where the caches live (696)", () => {
    expect(html).toContain(">Storage</h4>");
    expect(html).toMatch(/data-testid="storage-free">42 GB</);
    expect(html).toMatch(/data-testid="storage-trash-size">3\.0 GB</);
    expect(html).toMatch(/data-testid="storage-snapshots-size">552 MB</);
    expect(html).toMatch(/data-testid="storage-models-size">0 B</);
    expect(html.match(/>Clear<\/button>/g)?.length).toBe(3);
    expect(html).toMatch(/data-testid="storage-models"(?:(?!<\/li>).)*<button[^>]*disabled=""[^>]*>Clear<\/button>/);
    expect(html).toContain("Caches live in /Users/me/Library/Caches/HomeStudio/HomeStudio-1a2b3c4d");
  });

  it("lists Plug-ins: producers with the missing folder's reason, YouTube, and the steps with their source", () => {
    expect(html).toContain(">Plug-ins</h4>");
    expect(html).toMatch(/data-testid="plug-producers-game"[^>]*>.*Not working.*Its shots folder isn&#x27;t there: \/g\/shots/);
    expect(html).toMatch(/data-testid="plug-producers-devlogs"[^>]*>.*Working/);
    expect(html).toMatch(/data-testid="plug-destinations-youtube"[^>]*>.*Not connected yet/);
    expect(html).toMatch(/data-testid="plug-steps-cut-bits"[^>]*>.*Built in/);
    expect(html).toMatch(/data-testid="plug-steps-words.parakeet"[^>]*>.*Not working.*no model/);
  });

  it("says a producer with no worker has none", () => {
    expect(producerState(workers, "devlogs").label).toBe("No worker");
    expect(producerState(undefined, "game").label).toBe("Checking");
  });

  it("shows the Configuration section with counts, Reload and Switch, and hides Switch when fixed (646)", () => {
    const seedConf = (fixed: boolean) =>
      render(createElement(SettingsView, { producers, producer: null, live: true }), (c) => {
        c.setQueryData(["connections"], { youtube: { state: "disconnected" } });
        c.setQueryData(["workers"], workers);
        c.setQueryData(["films"], []);
        c.setQueryData(["version"], { version: "0.1.0", storeVersion: 1 });
        c.setQueryData(["storage"], storage);
        c.setQueryData(["configuration"], {
          id: "acme",
          name: "Acme",
          look: "acme",
          projectKinds: ["tutorial"],
          fixed,
          counts: { steps: 36, workflows: 7, producers: 1, destinations: 1, looks: 1 },
          ...(fixed ? {} : { available: [{ id: "acme", name: "Acme" }, { id: "comedian", name: "Comedian" }, { id: "everything", name: "Everything" }] }),
        });
      });

    const openHtml = seedConf(false);
    expect(openHtml).toContain(">Configuration</h4>");
    expect(openHtml).toContain("36 steps · 7 workflows · 1 producers · 1 destinations · 1 looks");
    expect(openHtml).toContain(">Reload</button>");
    expect(openHtml).toContain("Switch:");
    expect(openHtml).toContain("Comedian");
    expect(openHtml).toContain(">Export</button>");
    expect(openHtml).toContain(">Import</button>");

    const fixedHtml = seedConf(true);
    expect(fixedHtml).toContain(">Reload</button>");
    expect(fixedHtml).toContain(">Export</button>");
    expect(fixedHtml).not.toContain(">Import</button>");
    expect(fixedHtml).toContain("fixed");
    expect(fixedHtml).not.toContain("Switch:");
    expect(fixedHtml).not.toContain("Comedian");
  });

  const comedian = (ownerTools: boolean) => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => (ownerTools && key === "homestudio.ownerTools" ? "on" : null), setItem: () => {} });
    const out = render(createElement(SettingsView, { producers, producer: null, live: true }), (c) => {
      c.setQueryData(["configuration"], { id: "comedian", name: "Comedian Studio", ownerTools: false, fixed: true, counts: { steps: 36, workflows: 7, producers: 1, destinations: 2, looks: 1 } });
      c.setQueryData(["connections"], { youtube: { state: "disconnected" } });
      c.setQueryData(["workers"], workers);
      c.setQueryData(["version"], { version: "0.1.0", storeVersion: 1 });
      c.setQueryData(["storage"], storage);
      c.setQueryData(["agents"], agents);
    });
    vi.unstubAllGlobals();
    return out;
  };
  const headings = (out: string, level: "h3" | "h4") => [...out.matchAll(new RegExp(`<${level}[^>]*>([^<]+)</${level}>`, "g"))].map((m) => m[1]);

  it("holds five groups in the order people need them, with the technical things under Advanced, for a comedian, with no ids, paths or developer links, and the owner tools switch off (759)", () => {
    const out = comedian(false);
    expect(headings(out, "h3")).toEqual(["Assistant", "Folders", "Downloads", "Look", "Help"]);
    expect(headings(out, "h4")).toEqual(["Post folder", "Accounts", "Models", "Storage", "Version"]);
    expect(out).toMatch(/<details[^>]*settings-advanced[^>]*><summary[^>]*>Advanced<\/summary>/);
    expect(out).toContain("Owner tools");
    expect(out).not.toMatch(/ checked/);
    expect(out).not.toContain("HomeStudio-1a2b3c4d");
    expect(out).not.toContain("/Users/me/");
    expect(out).not.toContain("store version");
    expect(out).not.toContain("#/:connect");
  });

  it("asks a comedian for no YouTube account or Google key; owner tools bring Connect back (756)", () => {
    const out = comedian(false);
    expect(out).not.toMatch(/YouTube|OAuth|HOMESTUDIO_YOUTUBE|>Connect</);
    expect(out).toContain("TikTok");
    expect(comedian(true)).toMatch(/YouTube.*>Connect</s);
  });

  it("lists the agents installed, the chosen one, the others to use, and that a new choice waits for the next start (777)", () => {
    const out = comedian(false);
    expect(out).toMatch(/data-testid="agent-codex".*?>Chosen</);
    expect(out).toContain('aria-label="Use Claude Code"');
    expect(out).toContain("Antigravity runs without asking permission.");
    expect(out).toContain("Close HomeStudio and open it again to use Codex.");
    expect(out).not.toContain("middle-one");
    expect(comedian(true)).toContain("small-one · middle-one · big-one");
  });

  it("adds the technical sections under Advanced with owner tools on (759)", () => {
    const out = comedian(true);
    expect(headings(out, "h4")).toEqual(["Post folder", "Accounts", "Models", "Storage", "Version", "Owner pages", "Producers", "Plug-ins", "Engine", "Configuration"]);
    expect(out).toContain("HomeStudio-1a2b3c4d");
    expect(out).toContain('href="#/:runs"');
  });
});
