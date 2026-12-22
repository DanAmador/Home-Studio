/**
 * A connector (gig-stress-test 354, after 353's research of semantic-graph's): an outside service a workflow node acts on.
 * The node is the workflow's handle on it (`NodeEntry.connector`), the connector the code that reaches the service. Everything
 * but `act` stays on this machine, so a check can say what is wrong before anything leaves it, and a test hands in a fake.
 * What it holds to sign in (the OAuth client in env, the account's token in `<store>/connections/<id>.json`, 0600) stays its own:
 * nothing here answers a secret.
 */

/** The connectors a node may name: a closed list, so a node can't name one the engine hasn't. */
export const CONNECTOR_IDS = ["youtube"] as const;
export type ConnectorId = (typeof CONNECTOR_IDS)[number];

/** Whether it can act: `no-credentials` the engine has no client for it, `disconnected` no account signed in. */
export type ConnectorState = "no-credentials" | "disconnected" | "connected";
export interface ConnectorStatus {
  state: ConnectorState;
  /** The account signed in, as the owner knows it (an email). */
  account?: string;
}

/** Who acts: a workflow run's item, or a person or Claude calling the tool (`at` null). */
export interface ActContext {
  /** The run, its item and the node at its version (`publish-youtube@1.0.0`) when a workflow acts; null when the owner or Claude called the tool. */
  at: { run: string; item: string; node?: string } | null;
  /** Where to say what an answer could lose (a video up whose record could not be written). */
  log?(line: string): void;
}

/** An outside service a node acts on. Everything but `act` stays on this machine. */
export interface Connector<Args, Made> {
  /** `youtube`. */
  id: ConnectorId;
  /** `YouTube`: what the node's badge says it reaches. */
  label: string;
  /** Recorded with every act, as `<id>@<version>`. */
  version: string;
  /** Signed in with OAuth in the owner's browser, a key in env, or nothing. */
  auth: "oauth" | "key" | "none";
  /** Whether it is set up and signed in; never answers the secret. */
  status(): Promise<ConnectorStatus>;
  /** Everything checkable without acting; throws the owner's next step. Nothing leaves the machine. */
  check(args: Args): Promise<void>;
  /** The one call that reaches the service. It cannot be taken back from here, so a caller never repeats one it lost the answer to. */
  act(args: Args, ctx: ActContext): Promise<Made>;
}
