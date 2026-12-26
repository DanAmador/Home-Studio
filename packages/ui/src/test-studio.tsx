// The whole app opened on a composition, for tests: a comedian's show with one video, one cut, captions and one voice clip.
// The answers in lib/fixtures/show-studio-api.json are a real engine's, recorded from the end-to-end suite's store.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { App } from "@/App";
// The app loads the studio lazily: loading it with the test keeps that time out of the test's own wait.
import "@/components/studio/composition-studio";
import answers from "@/lib/fixtures/show-studio-api.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A busy machine draws the whole app slowly: `until` gives up first and says what never showed.
vi.setConfig({ testTimeout: 60_000 });

/** jsdom has no EventSource: one that never opens stands in for the engine's event stream. */
class SilentEventSource extends EventTarget {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}
class StillObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

export type Answers = Record<string, unknown>;

export interface OpenStudio {
  host: HTMLElement;
  client: QueryClient;
  /** Lets React and the stubbed engine run until `test` gives something. */
  until: <T>(test: () => T | null | undefined | false, what: string) => Promise<T>;
  close: () => Promise<void>;
}

/** Opens the recorded show, on its composition or on the page `hash` names; `change` replaces some of the engine's answers, by address (a promise is an answer held back). */
export async function openStudio(change: Answers = {}, hash = "#/:compositions/e2e-cut"): Promise<OpenStudio> {
  const all: Answers = { ...answers, ...change };
  vi.stubGlobal("EventSource", SilentEventSource);
  vi.stubGlobal("ResizeObserver", StillObserver);
  vi.stubGlobal("IntersectionObserver", StillObserver);
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname, search } = new URL(String(input instanceof Request ? input.url : input), "http://engine");
      const found = pathname + search in all;
      return new Response(JSON.stringify(found ? await all[pathname + search] : { error: "not_found", message: `Nothing recorded for ${pathname}` }), { status: found ? 200 : 404, headers: { "content-type": "application/json" } });
    }),
  );
  for (const name of ["scrollIntoView", "scrollTo", "setPointerCapture", "releasePointerCapture"] as const) Element.prototype[name] ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  // The clips' player fills its frame's sandbox list, which jsdom has not: without one it throws whenever it gets drawn before the test ends.
  if (!("sandbox" in HTMLIFrameElement.prototype)) Object.defineProperty(HTMLIFrameElement.prototype, "sandbox", { configurable: true, get: () => document.createElement("i").classList });
  window.location.hash = hash;
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  return {
    host,
    client,
    until: async (test, what) => {
      const end = Date.now() + 15_000;
      for (;;) {
        const got = test();
        if (got) return got;
        if (Date.now() > end) throw new Error(`Never showed ${what}; the page says: ${(document.body.textContent ?? "").slice(0, 400)}`);
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }
    },
    close: async () => {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      window.location.hash = "";
      localStorage.clear();
      vi.unstubAllGlobals();
    },
  };
}

/** What a person can press, drag or type in, folded-away parts left out. */
export const controlsIn = (root: ParentNode): Element[] =>
  [...root.querySelectorAll("button,a[href],input,select,textarea,[role=button],[role=tab],[role=switch],[role=radio],[role=combobox],[role=slider],[role=separator][tabindex]")].filter((el) => !el.closest("[hidden],[aria-hidden=true],[inert]"));

export const nameOf = (el: Element): string => el.getAttribute("aria-label") || (el.textContent ?? "").trim() || el.getAttribute("title") || "";

/** The show's own words, lines, captions, cuts and clips: there are as many as the show has, so they are no part of the studio's own count. */
export const isContent = (el: Element): boolean => el.matches("[data-word],[data-caption-group],[data-range],[aria-roledescription=draggable]") || (!!el.closest("section[aria-label^='Scene ']") && el.hasAttribute("aria-pressed"));

/** The answers as another configuration gives them: the owner's studio on the same show. */
export const ownerAnswers: Answers = { "/api/configuration": { ...answers["/api/configuration"], id: "everything", name: "Everything", projectKinds: ["show", "trailer", "blank", "tutorial"], ownerTools: true } };

/** The recorded show, its project of another kind. */
export const inProjectOf = (kind: string, kindGuessed: boolean): Answers => {
  const { projects } = answers["/api/projects-list"];
  return { "/api/projects-list": { projects: projects.map((p) => (p.name === "e2e-show" ? { ...p, kind, kindGuessed } : p)) } };
};
