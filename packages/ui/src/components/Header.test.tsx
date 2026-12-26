import { createElement, lazy, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { Export, ProducerSummary, WorkflowRunListing } from "@homestudio/contract/api";
import { PAGES, parseHash, type PageDef } from "@/lib/route";

vi.mock("@/components/RunsList", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/RunsList")>();
  return { ...actual, useSetAside: () => ({ ids: new Set<string>(), toggle: () => {} }) };
});

import { ActivityLinks, closeOnHashChange, Header, LiveContext, ProducerBadge, StatusMenu, Tabs } from "./Header";

function litTab(hash: string): string | null {
  const html = renderToStaticMarkup(<Tabs route={parseHash(hash)} />);
  const m = html.match(/aria-current="page"[^>]*>([^<]+)</);
  return m?.[1] ?? null;
}

describe("Tabs", () => {
  const testPage: PageDef = {
    page: "plugin",
    plugin: "test",
    match: (producer, _rest, params) => (producer === ":testpage" ? { producer: null, params, page: "plugin", plugin: "test", path: [] } : null),
    view: lazy(async () => ({ default: () => null })),
    tab: "test",
    nav: { label: "Test", href: "#/:testpage" },
  };

  it("lights the tab of the page open", () => {
    const html = renderToStaticMarkup(<Tabs route={parseHash("#/:exports")} />);
    expect(html).toMatch(/aria-current="page"[^>]*>Exports</);
    expect(html).not.toContain("Test");
  });

  it("lights Exports, Workflows, Library, and Projects cleanly across Activity and project routes", () => {
    expect(litTab("#/:exports")).toBe("Exports");
    expect(litTab("#/:exports/playtest/9x16/20261113-000000")).toBe("Exports");
    expect(litTab("#/:runs")).toBe("Workflows");
    expect(litTab("#/:runs/run-1")).toBe("Workflows");
    expect(litTab("#/:workflows")).toBe("Workflows");
    expect(litTab("#/:library")).toBe("Library");
    for (const h of ["#/", "#/:projects", "#/:compositions", "#/acme", "#/arcade", "#/:compositions/a/cuts", "#/:compositions/cuts?run=r"]) {
      expect(litTab(h)).toBe("Projects");
    }
    for (const h of ["#/:claude", "#/:claude?edit=a", "#/:connect"]) expect(litTab(h)).toBe("Work with Claude");
  });

  it("shows only Projects and Work with Claude when simple", () => {
    const html = renderToStaticMarkup(<Tabs route={parseHash("#/")} pages={[testPage, ...PAGES]} simple />);
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toContain(">Projects</a>");
    expect(html).toContain(">Work with Claude</a>");
  });

  it("says your assistant where another than Claude is chosen", () => {
    expect(renderToStaticMarkup(<Tabs route={parseHash("#/")} who="your assistant" />)).toContain(">Work with your assistant</a>");
  });

  it("shows a page added with one entry as a tab, lit on its page", () => {
    const html = renderToStaticMarkup(<Tabs route={parseHash("#/:testpage", [testPage, ...PAGES])} pages={[testPage, ...PAGES]} />);
    expect(html).toMatch(/href="#\/:testpage" aria-current="page"[^>]*>Test</);
    expect(html.match(/aria-current/g)).toHaveLength(1);
  });
});

describe("Header in the comedian configuration (759)", () => {
  const producer = { id: "game", name: "Game", theme: null } as unknown as ProducerSummary;
  const renderHeader = (id: string) => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    client.setQueryData(["configuration"], { id, ownerTools: id === "everything" });
    client.setQueryData(["projects"], { projects: [] });
    return renderToStaticMarkup(
      createElement(QueryClientProvider, { client }, createElement(LiveContext.Provider, { value: true }, createElement(Header, { producers: [producer], producer: "game" }))),
    );
  };
  const navItems = (html: string) => [...html.match(/<nav[^>]*>(.*?)<\/nav>/)![1]!.matchAll(/<(a|button)\b[^>]*>(.*?)<\/\1>/g)].map((m) => m[2]!.replace(/<svg.*<\/svg>/, ""));

  it("has the brand, exactly Projects, Work with Claude and Settings in the nav, and the status dot", () => {
    vi.stubGlobal("window", { location: { hash: "#/" }, addEventListener: () => {}, removeEventListener: () => {} });
    const html = renderHeader("comedian");
    expect(html).toContain("Comedian Studio");
    expect(navItems(html)).toEqual(["Projects", "Work with Claude", "Settings"]);
    expect(html).toContain("All well");
    expect(html).not.toContain('title="Game"');
    vi.unstubAllGlobals();
  });

  it("brings the tabs and the producer back with owner tools on", () => {
    vi.stubGlobal("window", { location: { hash: "#/" }, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "homestudio.ownerTools" ? "on" : null), setItem: () => {} });
    const html = renderHeader("comedian");
    expect(navItems(html)).toEqual(["Projects", "Library", "Workflows", "Exports", "Work with Claude"]);
    expect(html).toContain('title="Game"');
    vi.unstubAllGlobals();
  });
});

describe("StatusMenu navigation closing and Activity links (#597)", () => {
  it("closes on hashchange events and unsubscribes on cleanup", () => {
    const target = new EventTarget();
    const onClose = vi.fn();
    const stop = closeOnHashChange(target, onClose);
    target.dispatchEvent(new Event("hashchange"));
    expect(onClose).toHaveBeenCalledTimes(1);
    stop();
    target.dispatchEvent(new Event("hashchange"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("wires onNavigate to All runs, All exports, and Workflows links", () => {
    const onNavigate = vi.fn();
    const withWorkflows = ActivityLinks({ exports: true, onNavigate }) as ReactElement<{ children: ReactElement<{ href: string; onClick?: () => void }>[] }>;
    const links = withWorkflows.props.children.filter(Boolean);
    expect(links.map((l) => l.props.href)).toEqual(["#/:runs", "#/:exports", "#/:workflows"]);
    for (const link of links) link.props.onClick?.();
    expect(onNavigate).toHaveBeenCalledTimes(3);

    const headerHtml = renderToStaticMarkup(<ActivityLinks exports={false} onNavigate={onNavigate} />);
    expect(headerHtml).toContain('href="#/:runs"');
    expect(headerHtml).toContain('href="#/:exports"');
    expect(headerHtml).not.toContain('href="#/:workflows"');
  });

  it("renders status summary and unseen failure mark from Activity state", () => {
    const renderDot = (runs: WorkflowRunListing[], exports: Export[] = []) => {
      const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
      client.setQueryData(["workflow-runs", {}], runs);
      client.setQueryData(["exports", "activity"], { exports });
      client.setQueryData(["compositions"], []);
      client.setQueryData(["workflows"], []);
      client.setQueryData(["workers"], []);
      client.setQueryData(["films"], []);
      return renderToStaticMarkup(
        createElement(QueryClientProvider, { client }, createElement(LiveContext.Provider, { value: true }, createElement(StatusMenu, { producers: [], producer: null, exports: false }))),
      );
    };

    const idle = renderDot([]);
    expect(idle).toContain("All well: engine live, workers free");
    expect(idle).not.toContain("failed-mark");

    const waitingRun = {
      id: "r1",
      workflow: "find-moments",
      state: "parked",
      counts: { parked: 3 },
      claude: { cap: 1, used: 0 },
      startedAt: new Date().toISOString(),
      project: "panel",
      inputLabel: "set.mp4", ranOn: "show",
      parked: 3,
      waiting: [],
    } satisfies WorkflowRunListing;
    expect(renderDot([waitingRun])).toContain("1 run waiting on you");

    const failedRun = { ...waitingRun, id: "r2", state: "failed", parked: 0, endedAt: new Date().toISOString() } satisfies WorkflowRunListing;
    const failed = renderDot([failedRun]);
    expect(failed).toContain("1 failed");
    expect(failed).toContain('data-testid="failed-mark"');
  });
});

describe("ProducerBadge", () => {
  const base = {
    id: "acme",
    name: "Acme",
    path: "/tmp/acme",
    adapter: "web",
    worker: "browser",
    shotsDir: "/tmp/acme/shots",
    shotsDirExists: true,
    module: null,
    theme: null,
    record: true,
  } satisfies ProducerSummary;

  it("links to the unified project page and renders the logo when present", () => {
    const withLogo: ProducerSummary = { ...base, theme: { css: "/api/producers/acme/theme/style.css", logo: "/api/producers/acme/theme/logo.svg", scheme: "dark" } };
    const html = renderToStaticMarkup(<ProducerBadge producer={withLogo} project="Acme" />);
    expect(html).toContain('href="#/:compositions?project=Acme"');
    expect(html).toContain('<img src="/api/producers/acme/theme/logo.svg" alt="Acme"');
  });

  it("renders the producer name cleanly when no logo is configured", () => {
    const html = renderToStaticMarkup(<ProducerBadge producer={base} project="acme" />);
    expect(html).toContain('href="#/:compositions?project=acme"');
    expect(html).toContain("<span class=\"truncate\">Acme</span>");
    expect(html).not.toContain("<img");
  });
});
