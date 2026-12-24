import { Component, createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { failedActions, plainly, type FailedAction } from "@/lib/api";
import { Notice } from "@/components/Notice";
import { Button } from "@/components/parts";
import { homeHref } from "@/lib/route";

const Inside = createContext(false);

/** The default notice for any failed action: what happened in words, the raw detail behind a Details fold. Mounted once, by the outermost boundary. */
function FailedActionNotices() {
  const [list, setList] = useState<FailedAction[]>([]);
  useEffect(() => failedActions.subscribe((f) => setList((l) => [...l.filter((x) => x.title !== f.title || x.detail !== f.detail).slice(-2), f])), []);
  if (!list.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2">
      {list.map((f) => (
        <div key={f.id} role="alert" className="rounded-xl border border-destructive/40 bg-card p-3 text-sm shadow-lg">
          <div className="flex items-start justify-between gap-2">
            <p className="font-medium">{f.title}</p>
            <Button look="bare" aria-label="Dismiss" className="-my-1.5 px-2" onClick={() => setList((l) => l.filter((x) => x.id !== f.id))}>
              ×
            </Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{f.detail}</p>
          {f.raw && (
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">Details</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words">{f.raw}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}

const CHUNK_LOAD = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading(?: CSS)? chunk [\w-]+ failed/i;

function isChunkLoadError(error: Error): boolean {
  return error.name === "ChunkLoadError" || CHUNK_LOAD.test(error.message);
}

/**
 * Keeps a page that can't be shown from taking the app with it. A lazy page can fail because a tab
 * left open across a rebuild asks for a hashed chunk the new build no longer has, or a page can throw
 * on its own; only the first blames an update.
 */
export class PageBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return <Boundary>{this.props.children}</Boundary>;
    const { detail, raw } = plainly(error.message, "");
    const staleChunk = isChunkLoadError(error);
    return (
      <Notice
        title="This page didn't load"
        action={
          <div className="flex items-center justify-center gap-4">
            {/* A chunk that failed stays failed in this tab, so only a reload asks for it again. */}
            <Button look="main" onClick={() => (staleChunk ? location.reload() : this.setState({ error: null }))}>
              Try again
            </Button>
            <Button look="bare" asChild>
              <a href={homeHref}>Projects</a>
            </Button>
          </div>
        }
      >
        <p>{staleChunk ? "HomeStudio may have been updated since this tab was opened." : "Something went wrong on this page."}</p>
        <details className="text-xs">
          <summary className="cursor-pointer">Details</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words">{raw ?? detail}</pre>
        </details>
      </Notice>
    );
  }
}

/** Only the outermost boundary shows the failed-action notices; the page boundaries inside it don't repeat them. */
function Boundary({ children }: { children: ReactNode }) {
  const inside = useContext(Inside);
  if (inside) return <>{children}</>;
  return (
    <Inside.Provider value={true}>
      {children}
      <FailedActionNotices />
    </Inside.Provider>
  );
}
