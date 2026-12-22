import type { ProducerModule } from "@homestudio/contract/module";
import type { ProducerSummary } from "@homestudio/contract/api";
import { registerHints } from "@/components/recipe-editor/hints";

/** Whether a producer's module loaded, and why not when it didn't. A producer without one has nothing to load. */
export interface ModuleLoad {
  error: string | null;
}

/**
 * Loads a producer's module (`CONTEXT.md`, "Producer module") and registers its hints for the recipe
 * editor. Never rejects: a module that won't bundle or load leaves the editor on what the contract
 * declares, and says why. Fetched once and imported from its text, so the engine's own words for a
 * bundle that failed reach the page.
 */
export async function loadModule(producer: ProducerSummary): Promise<ModuleLoad> {
  if (!producer.module) return { error: null };
  try {
    const res = await fetch(producer.module);
    const text = await res.text();
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? message;
      } catch {
        /* not JSON */
      }
      return { error: message };
    }
    const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    try {
      const mod = (await import(/* @vite-ignore */ url)) as ProducerModule;
      if (mod.hints) registerHints(producer.id, mod.hints);
    } finally {
      URL.revokeObjectURL(url);
    }
    return { error: null };
  } catch (error) {
    return { error: `${producer.name}'s module didn't load: ${error instanceof Error ? error.message : String(error)}` };
  }
}
