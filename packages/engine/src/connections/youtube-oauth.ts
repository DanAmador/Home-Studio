import { randomUUID } from "node:crypto";
import type { Stored } from "./youtube-store";

/**
 * The sign-in with Google, over the engine's own redirect: the owner's browser goes to Google and comes back
 * with a code, and only the engine trades that code for tokens. The engine sees an authorisation code and
 * tokens, never a password, and the browser never calls Google's token endpoint, so the client secret stays
 * here. Every call that reaches Google takes `fetch` last so a test hands it a fake and never contacts Google.
 */

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";

/**
 * Upload is the narrowest scope that uploads, and `openid email` is what puts the account's address in the
 * `id_token`, which the studio shows as who is connected. No read scope is asked for, so the audit covers less.
 */
const SCOPES = "https://www.googleapis.com/auth/youtube.upload openid email";

/** How long a sign-in may take between pressing Connect and Google's redirect coming back. */
const STATE_MS = 10 * 60 * 1000;

export interface Credentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Why the connection can't do what was asked, in words for the owner. The status says how the route answers:
 * 4xx is something to do on the owner's side (connect again, set the client), 502 is Google's.
 */
export class ConnectionError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /**
     * Set only by a send that knows its failure left nothing on the owner's channel that the message does not name.
     * It is a claim about a channel that cannot be undone, so it is never the default and never guessed: an error
     * that does not say it is taken to leave open that something went up.
     */
    readonly leftNothingUp = false,
  ) {
    super(message);
    this.name = "ConnectionError";
  }
}

/** The address that sends the owner to Google's consent page. */
export function authUrl(clientId: string, redirectUri: string, state: string): string {
  const url = new URL(AUTH);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES,
    // Offline is what makes Google issue a refresh token at all, and consent makes it issue one again when the owner
    // connects a second time: without it Google answers a repeat sign-in with only an access token.
    access_type: "offline",
    prompt: "consent",
    state,
  }).toString();
  return url.toString();
}

/**
 * The `state` values the engine has sent people to Google with and not yet had back. The callback is a plain GET
 * that any page the owner visits could aim at this engine, so only a redirect that carries a value issued here, once
 * and recently, is taken for the owner's own sign-in. They are held in memory: an engine restart ends a sign-in, and
 * the owner presses Connect again.
 */
export class SignIns {
  private readonly pending = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(): string {
    this.forgetExpired();
    const state = randomUUID();
    this.pending.set(state, this.now() + STATE_MS);
    return state;
  }

  /** True once for a value this engine issued and that hasn't run out; a value used or unknown is refused. */
  redeem(state: string): boolean {
    this.forgetExpired();
    return this.pending.delete(state);
  }

  private forgetExpired(): void {
    const now = this.now();
    for (const [state, expires] of this.pending) if (expires <= now) this.pending.delete(state);
  }
}

/** The form a token request is posted as. */
const form = (fields: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

/** Posts to Google; a Google that can't be reached is the owner's network or Google's, and says so. */
async function post(url: string, fields: Record<string, string>, fetch_: typeof fetch): Promise<Response> {
  try {
    // A Google that never answers must not hold the caller (a send holds its lock while it waits for a token).
    return await fetch_(url, { ...form(fields), signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new ConnectionError(502, `Google could not be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
}

interface GoogleError {
  error?: string;
  error_description?: string;
}

/** What Google says is wrong, from a refused response whose body may not be JSON at all. */
async function refusal(res: Response): Promise<GoogleError> {
  const body: unknown = await res.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as GoogleError) : {};
}

/** The owner-facing sentence for a refused call; Google's own description when it gave one, since it names the cause. */
function refused(res: Response, said: GoogleError, what: string): ConnectionError {
  const why = said.error_description ?? said.error ?? `status ${res.status}`;
  // Google answering 5xx is Google's trouble; anything else is a request it understood and turned down.
  return new ConnectionError(res.status >= 500 ? 502 : 400, `Google refused ${what}: ${why}`);
}

/** The `email` claim of an `id_token`. It isn't verified: it came from Google's token endpoint over TLS on this very connection. */
function emailOf(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" && claims.email !== "" ? claims.email : null;
  } catch {
    return null;
  }
}

/** Trades the code Google redirected back with for the tokens, and names the account they belong to. */
export async function exchange(
  code: string,
  creds: Credentials,
  redirectUri: string,
  fetch_: typeof fetch,
): Promise<{ refreshToken: string; accessToken: string; account: string }> {
  const res = await post(TOKEN, { code, client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }, fetch_);
  if (!res.ok) throw refused(res, await refusal(res), "the sign-in");
  const body = (await res.json().catch(() => ({}))) as { refresh_token?: unknown; access_token?: unknown; id_token?: unknown };
  const account = emailOf(body.id_token);
  if (typeof body.refresh_token !== "string" || typeof body.access_token !== "string" || account === null) {
    // Without a refresh token the engine could upload once and never again; storing half a connection would only hide that.
    throw new ConnectionError(502, "Google's answer to the sign-in had no refresh token or no account address, so nothing was connected. Try Connect again.");
  }
  return { refreshToken: body.refresh_token, accessToken: body.access_token, account };
}

/** An access token for the connected account, from its refresh token. */
export async function accessToken(stored: Stored, creds: Credentials, fetch_: typeof fetch): Promise<string> {
  const res = await post(TOKEN, { refresh_token: stored.refreshToken, client_id: creds.clientId, client_secret: creds.clientSecret, grant_type: "refresh_token" }, fetch_);
  if (!res.ok) {
    const said = await refusal(res);
    // A client still in Google's Testing state has refresh tokens that die after seven days, and a revoked grant dies at once: both read invalid_grant.
    if (said.error === "invalid_grant") throw new ConnectionError(401, "The grant ran out: Google no longer honours this connection. Connect YouTube again.");
    throw refused(res, said, "a new access token");
  }
  const body = (await res.json().catch(() => ({}))) as { access_token?: unknown };
  if (typeof body.access_token !== "string") throw new ConnectionError(502, "Google's answer had no access token. Try again.");
  return body.access_token;
}

/** Withdraws the grant at Google, so a copy of the token that outlived Disconnect can do nothing. */
export async function revoke(refreshToken: string, fetch_: typeof fetch): Promise<void> {
  const res = await post(REVOKE, { token: refreshToken }, fetch_);
  if (res.ok) return;
  const said = await refusal(res);
  // A token Google doesn't know is already as good as revoked: the owner may have removed the app from their account.
  if (said.error === "invalid_token") return;
  throw refused(res, said, "to revoke the connection");
}
