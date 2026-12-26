import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ConnectionStatus, Connections, Disconnected, SentToYouTube } from "@homestudio/contract/api";
import { activeConfiguration, offersDestination } from "../configuration";
import { CompositionError, type Compositions } from "../compositions/compositions";
import { TOOL_HEADER } from "../operations";
import type { Store } from "../store";
import { clientOf, connectionOf, youtubeConnector, type Connector, type PublishArgs } from "../workflows";
import { ConnectionError, SignIns, authUrl, exchange, revoke, type Credentials } from "./youtube-oauth";
import { clearConnection, credentials, writeConnection, type Stored } from "./youtube-store";
import { PRIVACIES, realYouTubeApi, type YouTubeApi } from "./youtube-upload";

export interface ConnectionRouteOptions {
  store: Store;
  /** The engine's port: Google redirects back to it, so the redirect URI is built from it and not written down. */
  port: number;
  /** Where the OAuth client is read from, each time it is asked for, so a test can set it without touching the process. */
  env?: NodeJS.ProcessEnv;
  /** What reaches Google. Tests pass a fake. */
  fetch_?: typeof fetch;
  signIns?: SignIns;
  /** The compositions whose renders are sent: an upload is recorded through the same queue the owner's edits of the delivery are made in. */
  compositions: Compositions;
  /** What reaches YouTube. Tests pass a fake; nothing but a real send uses the real one. */
  api?: YouTubeApi;
  /** The connector a send acts through (gig-stress-test 354); YouTube's own over `api` unless a test hands in a fake. */
  youtube?: Connector<PublishArgs, SentToYouTube>;
}

const ERRORS: Record<number, string> = { 400: "bad_request", 401: "unauthorized", 404: "not_found", 409: "conflict", 429: "rate_limited", 500: "internal", 502: "bad_gateway" };

const CALLBACK = "/api/connections/youtube/callback";

/**
 * Whether Fastify may leave a request out of its log. The sign-in callback's address carries Google's authorisation
 * code, which is as good as the grant until it is spent, so it is never written down, whatever level the log is at.
 */
export const keepOutOfLog = (req: Pick<FastifyRequest, "url">): boolean => req.url.split("?")[0] === CALLBACK;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The page the owner's browser lands on when Google redirects back. They are looking at a tab, not at the studio,
 * so this says what happened in a sentence and that the tab can be closed. It is a whole document of its own:
 * nothing in it is fetched, and nothing the request carried is put in it unescaped.
 */
function page(reply: FastifyReply, status: number, heading: string, text: string) {
  return reply
    .code(status)
    .type("text/html; charset=utf-8")
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(heading)}</title>` +
        `<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem}h1{font-size:1.25rem}</style></head>` +
        `<body><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(text)}</p></body></html>`,
    );
}

/** The connection routes: the YouTube sign-in, what it holds, and the one thing about it the owner tells the engine. */
export function registerConnections(app: FastifyInstance, options: ConnectionRouteOptions): void {
  const { store, port, env = process.env, fetch_ = fetch, signIns = new SignIns(), compositions, api = realYouTubeApi } = options;
  const youtube = options.youtube ?? youtubeConnector({ store, compositions, env, fetch_, api });
  const redirectUri = `http://localhost:${port}/api/connections/youtube/callback`;

  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof ConnectionError || error instanceof CompositionError) {
      // Sent only where true: its absence says the engine does not know, which the studio must not read as "something went up".
      const leftNothingUp = error instanceof ConnectionError && error.leftNothingUp ? { leftNothingUp: true } : {};
      return reply.code(error.status).send({ error: ERRORS[error.status] ?? "error", message: error.message, ...leftNothingUp });
    }
    throw error;
  };
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      return fail(reply, error);
    }
  };

  /** The stored connection; one the engine cannot read is an error, never "disconnected" (`connectionOf`). */
  const stored = (): Promise<Stored | null> => connectionOf(store);
  /** The client, or the owner's next step when the engine has none. */
  const client = (): Credentials => clientOf(env);

  /** Never the refresh token: the answer is what the studio may show. */
  const statusOf = async (): Promise<ConnectionStatus> => {
    if (!credentials(env)) return { state: "no-credentials" };
    const found = await stored();
    return found ? { state: "connected", account: found.account, connectedAt: found.connectedAt, audited: found.audited } : { state: "disconnected" };
  };

  const hasYouTube = () => offersDestination(activeConfiguration(), "youtube");
  const noYouTube = (reply: FastifyReply) => reply.code(404).send({ error: "not_found", message: 'No destination "youtube" in this configuration.' });

  app.get(
    "/api/connections",
    { config: { tool: { name: "connections", set: "render", title: "Connections", description: "The outside services HomeStudio can publish to, each one's state: `no-credentials` (the engine has no OAuth client for it), `disconnected` (no account signed in: the owner presses Connect in the studio's Destinations, Claude can't sign in), or `connected` with the account. Never a token.", effect: "read" } } },
    async (_req, reply) => run(reply, async (): Promise<Connections> => (hasYouTube() ? { youtube: await statusOf() } : {})),
  );

  /** Sends the owner to Google. A link in the studio opens it in a new tab, so this answers a redirect and not data. */
  app.get("/api/connections/youtube/connect", async (_req, reply) => {
    if (!hasYouTube()) return noYouTube(reply);
    return run(reply, async () => {
      const creds = client();
      // Before Google, not after: finding the file unreadable once the owner has signed in would waste their time.
      await stored();
      return reply.redirect(authUrl(creds.clientId, redirectUri, signIns.issue()), 302);
    });
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(CALLBACK, async (req, reply) => {
    const { code, state, error } = req.query;
    // Cancel is the owner's own answer on Google's page. It writes nothing, so it needs no state to be believed.
    if (error !== undefined) {
      if (typeof state === "string") signIns.redeem(state);
      return error === "access_denied"
        ? page(reply, 200, "Sign-in cancelled", "YouTube was not connected. Close this tab; press Connect in HomeStudio to try again.")
        : page(reply, 200, "Sign-in not completed", `Google ended the sign-in (${error}). Close this tab; press Connect in HomeStudio to try again.`);
    }
    if (typeof state !== "string" || !signIns.redeem(state)) {
      return page(reply, 403, "Sign-in refused", "This sign-in was not started by HomeStudio here, or it took too long. Close this tab; press Connect in HomeStudio to start again.");
    }
    if (typeof code !== "string" || code === "") return page(reply, 400, "Sign-in not completed", "Google sent no code. Close this tab; press Connect in HomeStudio to try again.");
    try {
      const creds = client();
      const was = await stored();
      const tokens = await exchange(code, creds, redirectUri, fetch_);
      // The audit is the API project's, not the account's, so signing in again keeps what the owner said about it.
      try {
        await writeConnection(store, { account: tokens.account, connectedAt: new Date().toISOString(), audited: was?.audited ?? false, refreshToken: tokens.refreshToken });
      } catch (writing) {
        // Google has issued the grant and the engine can't keep it. Left alone it would be a live grant nobody holds and
        // the studio would still say disconnected, so it is withdrawn now; if even that fails, Google's account permissions list it.
        const withdrawn = await revoke(tokens.refreshToken, fetch_).then(() => true, () => false);
        return page(
          reply,
          500,
          "YouTube was not connected",
          `Google signed you in, but the engine could not keep the connection (${writing instanceof Error ? writing.message : String(writing)}). ` +
            (withdrawn
              ? "The sign-in was withdrawn at Google, so you can fix that and press Connect in HomeStudio again cleanly."
              : "It could not be withdrawn at Google either: remove HomeStudio from your Google account's third-party access, then press Connect again."),
        );
      }
      return page(reply, 200, "YouTube connected", `Connected as ${tokens.account}. You can close this tab.`);
    } catch (failure) {
      if (failure instanceof ConnectionError) return page(reply, failure.status, "YouTube was not connected", failure.message);
      throw failure;
    }
  });

  /**
   * Forgets the account here, and withdraws the grant at Google when it can. The engine forgets either way: a
   * Disconnect that failed for want of a network would leave the owner unable to leave. `revoked` says which it was.
   */
  app.delete("/api/connections/youtube", async (_req, reply) => {
    if (!hasYouTube()) return noYouTube(reply);
    return run(reply, async (): Promise<Disconnected> => {
      const found = await stored();
      let revoked = false;
      if (found) revoked = await revoke(found.refreshToken, fetch_).then(() => true, () => false);
      await clearConnection(store);
      return { youtube: await statusOf(), revoked };
    });
  });

  /**
   * The owner's word that the API project passed Google's audit. Nothing the API offers says whether it did, and until
   * it has, uploads go up private whatever they ask for. Only the flag changes: the token is written back as it was.
   */
  app.patch<{ Body: { audited: boolean } }>(
    "/api/connections/youtube",
    { schema: { body: { type: "object", required: ["audited"], additionalProperties: false, properties: { audited: { type: "boolean" } } } } },
    async (req, reply) => {
      if (!hasYouTube()) return noYouTube(reply);
      return run(reply, async () => {
        const found = await stored();
        if (!found) throw new ConnectionError(404, "YouTube isn't connected, so there is no audit to record. Connect it first.");
        await writeConnection(store, { ...found, audited: req.body.audited });
        return { youtube: await statusOf() };
      });
    },
  );

  /**
   * Sends the renders that ship to the owner's channel, one video per format, and answers what went up and what YouTube made of its privacy. It asks for
   * the connection before anything else: an upload that cannot start should say why at once. A connection file the
   * engine cannot read is an error and not "not connected", for the reason `stored` gives. A tool call (Claude's, or a
   * workflow's Publish to YouTube) always goes up private, whatever it asks for: only the owner's own Send in the studio may choose who sees it, and it opens on private.
   */
  app.post<{ Params: { name: string }; Body: { formats?: string[]; replace?: boolean; confirm?: boolean; renders?: { format: string; render: string }[]; privacy?: PublishArgs["privacy"]; publishAt?: string; title?: string; description?: string; run?: string; item?: string; node?: string } }>(
    "/api/compositions/:name/send/youtube",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            formats: { type: "array", maxItems: 16, items: { type: "string", maxLength: 32 }, description: "The formats to send (9x16); every one whose render is picked to ship when left out." },
            replace: { type: "boolean", description: "Send a take that is already up again: a second video, the first stays." },
            confirm: { type: "boolean", description: "Post even a draft or a part of the cut." },
            renders: { type: "array", maxItems: 16, items: { type: "object", required: ["format", "render"], additionalProperties: false, properties: { format: { type: "string", maxLength: 32 }, render: { type: "string", maxLength: 64 } } }, description: "The renders to send by format, in place of the ones the delivery ships." },
            privacy: { enum: [...PRIVACIES], description: "Who may see it: private (the default for a tool call), unlisted or public. A project Google hasn't audited has every upload private whatever is asked." },
            publishAt: { type: "string", maxLength: 40, description: "When YouTube makes it public (ISO, to come); it goes up private until then." },
            title: { type: "string", maxLength: 100, description: "A range's own title, in place of the composition's." },
            description: { type: "string", maxLength: 5000, description: "A range's own description." },
            run: { type: "string", maxLength: 200 },
            item: { type: "string", maxLength: 400 },
            node: { type: "string", maxLength: 100 },
          },
        },
      },
      config: {
        tool: {
          name: "send_to_youtube", set: "render", undo: false,
          title: "Send to YouTube",
          description:
            "Puts a composition's renders on the owner's YouTube channel, one video per format, with the title, description and tags of its delivery (its own title and about where the delivery says none). It cannot be taken back here, and a take already sent is refused unless `replace`. Always private when you send it: a `privacy` of public or unlisted is ignored, the owner changes it on YouTube. `publishAt` schedules it. Ask the owner before sending: `connections` says whether YouTube is connected.",
          openWorld: true,
          answers: false,
          // A workflow's item says what sent it; nobody else does.
          omit: ["run", "item", "node"],
        },
      },
    },
    async (req, reply) => {
      if (!hasYouTube()) return noYouTube(reply);
      return run(reply, async () => {
        const { run: runId, item, node, privacy, ...rest } = req.body;
        const args: PublishArgs = { name: req.params.name, ...rest, privacy: req.headers[TOOL_HEADER] ? "private" : (privacy ?? "private") };
        // Nothing is uploaded until the check has passed, so its refusals leave the channel as it was.
        await youtube.check(args);
        const { sent, privacy: made } = await youtube.act(args, { at: runId && item ? { run: runId, item, ...(node ? { node } : {}) } : null, log: (line) => req.log.error(line) });
        // `privacy` is what YouTube made each video, by format: the one claim of "public" that has to come from YouTube and not from the request or the audit flag.
        return { sent, privacy: made };
      });
    },
  );
}
