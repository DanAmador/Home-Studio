import type { SentToYouTube } from "@homestudio/contract/api";
import type { ActContext, Connector, ConnectorStatus } from "../src/workflows/connectors/types";
import type { PublishArgs } from "../src/workflows/connectors/youtube";
import { watchUrl } from "../src/connections/youtube-upload";

/**
 * A YouTube that is not one (gig-stress-test 354): it records every check and act, answers a fake video id, and can refuse its
 * check or hold its act on demand. Nothing here leaves the machine.
 */
export class FakeConnector implements Connector<PublishArgs, SentToYouTube> {
  readonly id = "youtube" as const;
  readonly label = "YouTube";
  readonly version = "0.0.0-fake";
  readonly auth = "oauth" as const;
  readonly checks: PublishArgs[] = [];
  readonly acts: { args: PublishArgs; ctx: ActContext }[] = [];
  state: ConnectorStatus["state"] = "connected";
  /** What the next check throws, once. */
  refuse: Error | null = null;
  private held: Promise<void> | null = null;

  async status(): Promise<ConnectorStatus> {
    return this.state === "connected" ? { state: "connected", account: "test-channel@example.com" } : { state: this.state };
  }

  async check(args: PublishArgs): Promise<void> {
    this.checks.push(args);
    const refusal = this.refuse;
    this.refuse = null;
    if (refusal) throw refusal;
  }

  async act(args: PublishArgs, ctx: ActContext): Promise<SentToYouTube> {
    this.acts.push({ args, ctx });
    if (this.held) await this.held;
    const n = this.acts.length;
    const sent = (args.renders ?? []).map((r) => {
      const videoId = `fakevideo${String(n).padStart(2, "0")}`;
      return { destination: "youtube" as const, format: r.format, render: r.render, videoId, url: watchUrl(videoId), at: new Date().toISOString(), privacy: args.privacy, run: ctx.at?.run ?? null, item: ctx.at?.item ?? null, node: ctx.at?.node, connector: `${this.id}@${this.version}` };
    });
    return { sent, privacy: Object.fromEntries(sent.map((v) => [v.format, args.privacy ?? null])) };
  }

  /** Every act waits until the returned function is called: an upload under way when the engine stops. */
  hold(): () => void {
    let release!: () => void;
    this.held = new Promise<void>((resolve) => (release = resolve));
    return release;
  }
}
