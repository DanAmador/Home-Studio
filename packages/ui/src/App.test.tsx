// @vitest-environment jsdom
// The app drawn into a real DOM, as main.tsx draws it: the shell, the top bar and a page, or the notice in their place.
// The engine's answers are stubbed here; the end-to-end suite (e2e/) asks a real engine on a throwaway store.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PageBoundary } from "@/components/PageBoundary";
import { App } from "@/App";
import { homeHref } from "@/lib/route";

// React's act() only waits for what it is told is a test.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** jsdom has no EventSource: one that never opens stands in for the engine's event stream. */
class SilentEventSource extends EventTarget {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    super();
  }
  close() {}
}

let host: HTMLDivElement;
let root: Root;

/** Draws `ui` the way main.tsx does: a boundary over the query client and the tooltips. */
async function draw(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <PageBoundary>
        <QueryClientProvider client={client}>
          <TooltipProvider>{ui}</TooltipProvider>
        </QueryClientProvider>
      </PageBoundary>,
    );
  });
}

/** Waits until `test` holds of the page's text, letting React and the stubbed engine run between looks. */
async function until(test: (text: string) => boolean, ms = 3_000): Promise<string> {
  const end = Date.now() + ms;
  for (;;) {
    const text = host.textContent ?? "";
    if (test(text)) return text;
    if (Date.now() > end) throw new Error(`The page never showed what was waited for; it shows: ${text.slice(0, 400)}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
}

/** An engine that answers `/api/producers` with `producers` and every other GET with an empty list. */
function engine(producers: unknown) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = url.includes("/api/producers") ? producers : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
}

beforeEach(() => {
  vi.stubGlobal("EventSource", SilentEventSource);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.location.hash = "";
  vi.unstubAllGlobals();
});

describe("PageBoundary", () => {
  it("draws a page that works", async () => {
    const Fine = () => <h1>All here</h1>;
    await draw(<Fine />);
    expect(host.querySelector("h1")?.textContent).toBe("All here");
  });

  it("puts a notice where a page that throws would be, with what it threw behind Details, without blaming an update", async () => {
    const Broken = (): ReactNode => {
      throw new Error("thrown on purpose");
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await draw(<Broken />);
    quiet.mockRestore();
    expect(host.textContent).toContain("This page didn't load");
    expect(host.textContent).not.toContain("may have been updated");
    expect(host.querySelector("details pre")?.textContent).toContain("thrown on purpose");
    expect(host.querySelector("a[href]")?.getAttribute("href")).toBe(homeHref);
  });

  it("mentions a possible update only when a lazy chunk fails to load", async () => {
    const Stale = (): ReactNode => {
      throw new TypeError("Failed to fetch dynamically imported module: https://127.0.0.1/assets/Page-old.js");
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await draw(<Stale />);
    quiet.mockRestore();
    expect(host.textContent).toContain("may have been updated");
  });
});

describe("App", () => {
  it("draws the top bar with its tabs and a notice for a producer the engine doesn't have", async () => {
    vi.stubGlobal("fetch", engine([]));
    window.location.hash = "#/no-such-producer";
    await draw(<App />);
    // The notice waits for the producers, the last tabs for the configuration: two answers, in either order.
    const text = await until((t) => t.includes("No producer called") && [...host.querySelectorAll("header nav a")].some((a) => a.textContent === "Exports"));
    expect(text).toContain("No producer called “no-such-producer”");
    const tabs = [...host.querySelectorAll("header nav a")].map((a) => a.textContent);
    expect(tabs).toEqual(expect.arrayContaining(["Projects", "Library", "Workflows", "Exports"]));
    expect(host.querySelector("header button[title^='Settings']")).not.toBeNull();
  });

  it("says plainly when the engine answers with an error, and offers to try again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "boom", message: "The store is not readable." }), { status: 500, headers: { "content-type": "application/json" } })));
    window.location.hash = "#/:projects";
    await draw(<App />);
    const text = await until((t) => /try again/i.test(t));
    expect(text).not.toContain("No producer called");
    expect(host.querySelector("button")?.textContent).toMatch(/try again/i);
  });
});
