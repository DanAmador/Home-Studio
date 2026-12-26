import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Button as PartButton, Notice } from "@/components/parts";
import { Button } from "@/components/ui/button";
import { api, explain, retryReach } from "@/lib/api";
import { assistantOf, useAgents } from "@/lib/assistant";
import { claudeHref } from "@/lib/route";

/** Opens an installed agent's own sign-in, as Setup does (769), and says what to do next. */
export function AgentSignInButton({ id, name, main, then }: { id: string; name: string; /** The page's main button, where signing in is the one thing to do. */ main?: boolean; /** What stands in the button's place once the sign-in is open: a plain button in the panel, whose screen has its main one. */ then?: ReactNode }) {
  const signIn = useMutation({ mutationFn: () => api.signInAgent(id) });
  return (
    <>
      {signIn.data && then ? (
        then
      ) : main || then ? (
        <PartButton look={main ? "main" : "plain"} disabled={signIn.isPending} onClick={() => signIn.mutate()}>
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

/** Takes up an assistant found on this computer, at once. */
export function useChooseAgent() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.chooseAgent(id),
    onSuccess: (now) => {
      client.setQueryData(["agents"], now);
      void client.invalidateQueries({ queryKey: ["workflow-form"] });
    },
  });
}

/**
 * Beside a Run no AI agent can answer (755): the engine's own reason (`WorkflowForm.agent`), then the way out right there: the agents
 * found on this machine while none is in use (788), or Sign in when that is all it waits on.
 */
export function AgentReason({ reason }: { reason: string }) {
  const agents = useQuery({ queryKey: ["agents"], queryFn: api.agents, retry: retryReach, staleTime: 5_000, refetchInterval: (q) => (q.state.data?.agents.some((a) => a.running) ? false : 5000) });
  const choose = useChooseAgent();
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

/** Why an assistant gave no answer (862): it isn't there, isn't signed in, has used up its plan, was stopped, or said nothing. */
export type Failure = "missing" | "signed-out" | "limit" | "stopped" | "silent";

/** Which of the five the engine's text for a failed turn is; `silent` is all it can't tell. */
export function failureOf(error: string): Failure {
  if (/^Stopped\b/.test(error)) return "stopped";
  // Before signed-out: the engine's words for no agent say to sign in too.
  if (/^No AI agent is set up|^Couldn't start /.test(error)) return "missing";
  if (/authenticat|\/login|\b401\b|not (?:logged|signed) in|token has expired|invalid api key/i.test(error)) return "signed-out";
  if (/hit your [\w -]*limit|usage limit|limit reached|rate.?limit|\b429\b|quota|resource_exhausted|credit balance/i.test(error)) return "limit";
  return "silent";
}

/** What happened, in one sentence. `who` is Claude or the assistant in use. */
function failureLine(failure: Failure, error: string, who: string): string {
  const Who = who.charAt(0).toUpperCase() + who.slice(1);
  if (failure === "missing") return "HomeStudio found no assistant it can start.";
  if (failure === "signed-out") return `${Who} isn't signed in.`;
  if (failure === "limit") {
    const resets = /\bresets\s+([^\n.|]{1,60})/i.exec(error)?.[1]?.trim();
    const at = resets && /^\d/.test(resets) ? `at ${resets}` : resets;
    return `${Who} has reached its usage limit${at ? `, which resets ${at}` : ""}.`;
  }
  if (failure === "silent") return `${Who} didn't finish its answer.`;
  const minutes = /^Stopped after (\d+) minutes/.exec(error)?.[1];
  if (minutes) return `${Who} was stopped after ${minutes} minutes without finishing.`;
  return /engine restarted/.test(error) ? `HomeStudio restarted while ${who} was working.` : `You stopped ${who}.`;
}

/**
 * An answer that never came, in one plain line with one button that gets on with it. What the assistant itself said is folded below.
 * `next` is the button that asks again; without it (an older turn) only the line shows.
 */
export function AgentFailure({ error, who, edit, next }: { error: string; who: string; edit: string; next?: ReactNode }) {
  const failure = failureOf(error);
  const line = failureLine(failure, error, who);
  if (!next) return <p className="type-body text-muted-foreground">{line}</p>;
  return (
    <Notice title={line} action={failure === "missing" ? <StartAnother error={error} edit={edit} next={next} /> : failure === "signed-out" ? <SignIn edit={edit} next={next} /> : next}>
      {failure !== "stopped" && (
        <details className="type-small">
          <summary className="cursor-pointer">What it said</summary>
          <p className="whitespace-pre-wrap wrap-anywhere">{error}</p>
        </details>
      )}
    </Notice>
  );
}

const SetUp = ({ edit }: { edit: string }) => (
  <PartButton asChild>
    <a href={claudeHref(edit)}>Set one up</a>
  </PartButton>
);

/** Another assistant found here, taken up with one press; with none, the page that says how to get one. */
function StartAnother({ error, edit, next }: { error: string; edit: string; next: ReactNode }) {
  const agents = useAgents({ watch: true });
  const choose = useChooseAgent();
  // None was set up then, and one is now: set up on the page since.
  const since = /^No AI agent/.test(error) && agents.data?.agents.some((a) => a.running);
  if (choose.isSuccess || since) return next;
  // Never Antigravity: it works without asking, so a person picks it after reading that, on the set-up page.
  const others = (agents.data?.agents ?? []).filter((a) => !a.running && a.kind !== "agy");
  const other = others.find((a) => a.chosen) ?? others.find((a) => a.signedIn) ?? others[0];
  if (!other) return <SetUp edit={edit} />;
  return (
    <>
      <PartButton disabled={choose.isPending} onClick={() => choose.mutate(other.id)}>
        Use {other.name}
      </PartButton>
      {choose.isError && <p role="alert" className="type-small text-destructive">{explain(choose.error).detail}</p>}
    </>
  );
}

/** The assistant's own sign-in, then the button that asks again. Antigravity's can't be opened from here. */
function SignIn({ edit, next }: { edit: string; next: ReactNode }) {
  const own = assistantOf(useAgents().data?.agents ?? []);
  return own && own.kind !== "agy" ? <AgentSignInButton id={own.id} name={own.name} then={next} /> : <SetUp edit={edit} />;
}
