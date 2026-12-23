// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EngineEvent } from "@homestudio/contract/api";
import { useEngineEvents } from "./useEngineEvents";

/** What the engine says while the page is open asks for the projects again (one-look-fast 781). */

const listeners = new Map<string, (e: MessageEvent<string>) => void>();
class FakeSource {
  readyState = 1;
  onopen = null;
  onerror = null;
  addEventListener(type: string, handle: (e: MessageEvent<string>) => void) {
    listeners.set(type, handle);
  }
  close() {}
}

function Page() {
  useEngineEvents();
  return null;
}

let client: QueryClient;
let unmount: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", FakeSource);
  client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<QueryClientProvider client={client}><Page /></QueryClientProvider>));
  unmount = () => act(() => root.unmount());
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const say = (event: EngineEvent) => listeners.get(event.type)!(new MessageEvent(event.type, { data: JSON.stringify(event) }));
const stale = () => client.getQueryState(["projects"])?.isInvalidated;

it.each([
  { type: "composition-files", name: "a" },
  { type: "library" },
  { type: "shots-changed", producer: "t" },
  { type: "job", job: { id: "1", kind: "render", state: "done", composition: "a" } },
] as EngineEvent[])("reads the projects again on $type", (event) => {
  client.setQueryData(["projects"], { projects: [] });
  expect(stale()).toBe(false);
  say(event);
  expect(stale()).toBe(true);
});

it("reads them once per wait however many files a session writes", () => {
  const asked = vi.spyOn(client, "invalidateQueries");
  for (let i = 0; i < 50; i++) say({ type: "composition-files", name: "a" });
  const times = () => asked.mock.calls.filter(([q]) => q?.queryKey?.[0] === "projects").length;
  expect(times()).toBe(1);
  vi.advanceTimersByTime(2000);
  expect(times()).toBe(2);
});
