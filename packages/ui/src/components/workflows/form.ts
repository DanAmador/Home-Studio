import { useQuery } from "@tanstack/react-query";
import type { Workflow } from "@homestudio/contract/api";
import { api, retryReach } from "@/lib/api";

/**
 * A workflow's run form for a preset (579), or for `otherwise` when that one is gone. While its `agent` says no AI agent can answer the run (755)
 * it is asked again every few seconds, so a sign-in finished in another window shows by itself.
 */
export function useWorkflowForm(workflow: Workflow | undefined, preset: string | undefined, { otherwise, enabled = true }: { otherwise?: string; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["workflow-form", workflow?.id, preset, workflow],
    queryFn: () => api.workflowForm(workflow!.id, preset).catch(() => api.workflowForm(workflow!.id, otherwise)),
    retry: retryReach,
    enabled: !!workflow && enabled,
    refetchInterval: (q) => (q.state.data?.agent ? 5000 : false),
  });
}
