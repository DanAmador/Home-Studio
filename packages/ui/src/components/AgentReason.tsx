import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button as PartButton } from "@/components/parts";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";

/** Opens an installed agent's own sign-in, as Setup does (769), and says what to do next. */
export function AgentSignInButton({ id, name, main }: { id: string; name: string; /** The page's main button, where signing in is the one thing to do. */ main?: boolean }) {
  const signIn = useMutation({ mutationFn: () => api.signInAgent(id) });
  return (
    <>
      {main ? (
        <PartButton look="main" disabled={signIn.isPending} onClick={() => signIn.mutate()}>
          Sign in to {name}
        </PartButton>
      ) : (
        <Button size="xs" variant="outline" aria-label={`Sign in to ${name}`} disabled={signIn.isPending} onClick={() => signIn.mutate()}>
          Sign in
        </Button>
      )}
      {signIn.data && <span role="status" className="text-xs text-muted-foreground">{signIn.data.message}</span>}
      {signIn.isError && <span role="alert" className="text-xs text-destructive">{explain(signIn.error).detail}</span>}
    </>
  );
}

/**
 * Beside a Run no AI agent can answer (755): the engine's own reason (`WorkflowForm.agent`), then the way out right there: the agents
 * found on this machine while none is in use (788), or Sign in when that is all it waits on.
 */
export function AgentReason({ reason }: { reason: string }) {
  const client = useQueryClient();
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents, retry: retryReach, staleTime: 5_000, refetchInterval: (q) => (q.state.data?.agents.some((a) => a.running) ? false : 5000) });
  const choose = useMutation({
    mutationFn: (id: string) => api.chooseAgent(id),
    onSuccess: (now) => {
      client.setQueryData(["agents"], now);
      void client.invalidateQueries({ queryKey: ["workflow-form"] });
    },
  });
  const list = agents.data?.agents ?? [];
  const running = list.find((a) => a.running);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p role="status" className="type-body text-muted-foreground">{reason}</p>
      {running?.signedIn === false && <AgentSignInButton id={running.id} name={running.name} />}
      {!running && list.map((a) => (
        <PartButton key={a.id} disabled={choose.isPending} onClick={() => choose.mutate(a.id)}>
          Use {a.name}
        </PartButton>
      ))}
      {choose.isError && <p role="alert" className="type-small text-destructive">{explain(choose.error).detail}</p>}
    </div>
  );
}
