import { useQuery } from "@tanstack/react-query";
import type { Conversation, InstalledAgent } from "@homestudio/contract/api";
import { api, retryReach } from "@/lib/api";

/** The assistant HomeStudio works with: the one in use, else the one chosen in Settings. */
export const assistantOf = (agents: readonly InstalledAgent[]): InstalledAgent | undefined => agents.find((a) => a.running) ?? agents.find((a) => a.chosen);

/** What the pages call it: Claude, or "your assistant" where Codex or another is chosen. */
export function assistantWord(agents: readonly InstalledAgent[] | undefined): "Claude" | "your assistant" {
  const own = assistantOf(agents ?? []);
  return !own || own.kind === "claude" ? "Claude" : "your assistant";
}

/** A text written about Claude, said of `who`: "Claude never…" is "Your assistant never…". */
export function saidOf(text: string, who: string): string {
  const first = who.charAt(0).toUpperCase() + who.slice(1);
  return text.replace(/(^|[.!?:]\s+)Claude\b/g, `$1${first}`).replace(/\bClaude\b/g, who);
}

/** The assistants installed on this computer. `watch` asks again every few seconds until one is in use and signed in. */
export function useAgents({ watch = false } = {}) {
  return useQuery({
    queryKey: ["agents"],
    queryFn: api.agents,
    retry: retryReach,
    staleTime: watch ? 5_000 : 60_000,
    refetchInterval: (q) => (watch && !q.state.data?.agents.some((a) => a.running && a.signedIn !== false) ? 5000 : false),
  });
}

/** A streamed conversation may arrive before the response to the request that started it. */
export function newerConversation(current: Conversation | undefined, answer: Conversation): Conversation {
  return current?.updatedAt && answer.updatedAt && current.updatedAt > answer.updatedAt ? current : answer;
}
