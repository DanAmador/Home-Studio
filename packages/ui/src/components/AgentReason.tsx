import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";

/** Opens an installed agent's own sign-in, as Setup does (769), and says what to do next. */
export function AgentSignInButton({ id, name }: { id: string; name: string }) {
  const signIn = useMutation({ mutationFn: () => api.signInAgent(id) });
  return (
    <>
      <Button size="xs" variant="outline" aria-label={`Sign in to ${name}`} disabled={signIn.isPending} onClick={() => signIn.mutate()}>
        Sign in
      </Button>
      {signIn.data && <span role="status" className="text-xs text-muted-foreground">{signIn.data.message}</span>}
      {signIn.isError && <span role="alert" className="text-xs text-destructive">{explain(signIn.error).detail}</span>}
    </>
  );
}

/** Beside a Run no AI agent can answer (755): the engine's own reason (`WorkflowForm.agent`), and Sign in when that is all it waits on. */
export function AgentReason({ reason }: { reason: string }) {
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents, retry: retryReach, staleTime: 5_000 });
  const signedOut = agents.data?.agents.find((a) => a.running && a.signedIn === false);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p role="status" className="text-xs text-muted-foreground">{reason}</p>
      {signedOut && <AgentSignInButton id={signedOut.id} name={signedOut.name} />}
    </div>
  );
}
