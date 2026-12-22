import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { FolderPicker } from "./FolderPicker";

describe("FolderPicker", () => {
  it("shows a Windows path example when the engine runs on Windows", () => {
    const client = new QueryClient();
    client.setQueryData(["browse", ""], { path: "", parent: null, entries: [], videos: [], platform: "win32" });
    const html = renderToStaticMarkup(<QueryClientProvider client={client}><FolderPicker from="" onChoose={() => {}} /></QueryClientProvider>);
    expect(html).toContain("C:\\Users\\you\\Videos");
  });
});
