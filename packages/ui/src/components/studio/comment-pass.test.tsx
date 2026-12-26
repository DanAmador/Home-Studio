// @vitest-environment jsdom
// The Comment pass sheet when the assistant chosen can't do a pass (860): the engine's reason, no start button, Settings one click away.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useCommentPass } from "./comment-pass";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/Header", () => ({ SettingsSheet: () => <p>The settings</p> }));

function Harness() {
  const pass = useCommentPass("demo");
  return (
    <>
      <button onClick={pass.openSheet}>open</button>
      {pass.sheet}
    </>
  );
}

const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const press = (name: string) => act(async () => button(name)!.click());

it("says why in the start button's place, and one click opens Settings", async () => {
  const cannot = "Antigravity can't work through comments.";
  const answers: Record<string, unknown> = { "/api/comment-passes": { passes: [], agent: "Antigravity", cannot }, "/api/threads": { threads: [{ id: "c1" }] }, "/api/producers": [] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(answers[new URL(url, "http://engine").pathname]), { headers: { "content-type": "application/json" } })));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <Harness />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  await press("open");
  await act(() => vi.waitFor(() => expect(document.body.textContent).toContain(cannot)));
  expect(document.body.textContent).toContain("1 open comment needs work");
  expect(button("Work 1 open comment")).toBeUndefined();
  await press("Open Settings");
  expect(document.body.textContent).toContain("The settings");
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
