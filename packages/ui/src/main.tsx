// First: the plug-ins built in register their pages and places before anything reads them.
import "@/lib/plugin-loader";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PageBoundary } from "@/components/PageBoundary";
import { App } from "@/App";
import "@/index.css";

// Everything the UI shows is read from the engine, which derives it from folders; a few seconds of caching is plenty.
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: true } } });

// A tab left open across a rebuild asks for chunks the new build no longer has, and a reload fetches the current ones.
// Once in ten seconds, so a chunk that is really gone can't loop; the page's own Reload button covers the rest.
window.addEventListener("vite:preloadError", () => {
  try {
    if (Date.now() - Number(sessionStorage.getItem("preload-reload") ?? 0) < 10_000) return;
    sessionStorage.setItem("preload-reload", String(Date.now()));
    location.reload();
  } catch {
    /* storage is blocked; the Reload button is enough */
  }
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PageBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={200}>
          <App />
        </TooltipProvider>
      </QueryClientProvider>
    </PageBoundary>
  </StrictMode>,
);
