import { chmod, mkdir, rm } from "node:fs/promises";
import { Writable } from "node:stream";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { Compositions } from "../src/compositions/compositions";
import { keepOutOfLog, registerConnections } from "../src/connections/routes";
import { ConnectionError, SignIns, accessToken, authUrl, exchange, revoke } from "../src/connections/youtube-oauth";
import { readConnection, writeConnection } from "../src/connections/youtube-store";
import { ProducerFiles } from "../src/producer-files";
import { Store } from "../src/store";
import { makeStore } from "./fixtures";

/**
 * The sign-in with Google. Nothing here reaches Google: every call that would takes a `fetch`, and these tests
 * hand it one that answers what Google answers and remembers what it was asked. What matters most is what the
 * sign-in must not do: connect on a redirect the engine didn't start, keep half a connection when the owner
 * cancels, or tell the studio a token file it cannot read is simply not there.
 */

const creds = { clientId: "client-id", clientSecret: "client-secret" };
const env = { HOMESTUDIO_YOUTUBE_CLIENT_ID: creds.clientId, HOMESTUDIO_YOUTUBE_CLIENT_SECRET: creds.clientSecret };
const redirect = "http://localhost:4710/api/connections/youtube/callback";
const connection = { account: "studio@example.com", connectedAt: "2026-10-21T09:00:00.000Z", audited: false, refreshToken: "1//refresh" };

/** An `id_token` as Google makes one: three parts, the middle one the claims. Its signature is not read. */
const idToken = (claims: object) => `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Asked {
  url: string;
  form: Record<string, string>;
}

/** A Google that answers each call with the next response, keeping what it was asked. */
function google(...answers: Array<Response | Error>) {
  const asked: Asked[] = [];
  const fetch_ = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))) });
    const answer = answers.shift() ?? reply(500, { error: "nothing_left" });
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  return { fetch_, asked };
}

const signedIn = (account = "studio@example.com") => reply(200, { access_token: "ya29.access", refresh_token: "1//refresh-new", id_token: idToken({ email: account }) });

describe("the address that sends the owner to Google", () => {
  it("asks for upload and the account's address, offline, with consent every time, and carries the redirect and the state", () => {
    const url = new URL(authUrl("client-id", redirect, "state-1"));
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(redirect);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/youtube.upload openid email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("state-1");
  });
});

describe("the sign-ins in flight", () => {
  it("honours a state once, and only the ones it issued", () => {
    const signIns = new SignIns();
    const state = signIns.issue();
    expect(signIns.redeem("someone-elses")).toBe(false);
    expect(signIns.redeem(state)).toBe(true);
    expect(signIns.redeem(state)).toBe(false);
  });

  it("lets one run out after ten minutes", () => {
    let now = 1_000;
    const signIns = new SignIns(() => now);
    const state = signIns.issue();
    now += 10 * 60 * 1000 - 1;
    const late = signIns.issue();
    now += 1;
    expect(signIns.redeem(state)).toBe(false);
    expect(signIns.redeem(late)).toBe(true);
  });
});

describe("trading the code for tokens", () => {
  it("returns the refresh token, and the account's address from the id_token", async () => {
    const { fetch_, asked } = google(signedIn());
    const got = await exchange("the-code", creds, redirect, fetch_);
    expect(got).toEqual({ refreshToken: "1//refresh-new", accessToken: "ya29.access", account: "studio@example.com" });
    expect(asked).toEqual([
      { url: "https://oauth2.googleapis.com/token", form: { code: "the-code", client_id: "client-id", client_secret: "client-secret", redirect_uri: redirect, grant_type: "authorization_code" } },
    ]);
  });

  it("says what Google said when it refuses the code", async () => {
    const { fetch_ } = google(reply(400, { error: "invalid_grant", error_description: "Bad Request" }));
    const refused = await exchange("stale", creds, redirect, fetch_).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect((refused as ConnectionError).status).toBe(400);
    expect((refused as ConnectionError).message).toContain("Bad Request");
  });

  it("connects nothing from an answer with no refresh token, since the engine could upload once and never again", async () => {
    const { fetch_ } = google(reply(200, { access_token: "ya29.access", id_token: idToken({ email: "studio@example.com" }) }));
    await expect(exchange("the-code", creds, redirect, fetch_)).rejects.toMatchObject({ status: 502, message: expect.stringContaining("refresh token") });
  });

  it("connects nothing from an answer that doesn't name the account", async () => {
    const { fetch_ } = google(reply(200, { access_token: "ya29.access", refresh_token: "1//r", id_token: idToken({}) }));
    await expect(exchange("the-code", creds, redirect, fetch_)).rejects.toBeInstanceOf(ConnectionError);
  });

  it("says Google couldn't be reached, as a 502", async () => {
    const { fetch_ } = google(new TypeError("fetch failed"));
    await expect(exchange("the-code", creds, redirect, fetch_)).rejects.toMatchObject({ status: 502, message: expect.stringContaining("fetch failed") });
  });
});

describe("an access token from the refresh token", () => {
  it("posts the refresh token and the client, and returns the access token", async () => {
    const { fetch_, asked } = google(reply(200, { access_token: "ya29.fresh", expires_in: 3599 }));
    expect(await accessToken(connection, creds, fetch_)).toBe("ya29.fresh");
    expect(asked).toEqual([{ url: "https://oauth2.googleapis.com/token", form: { refresh_token: "1//refresh", client_id: "client-id", client_secret: "client-secret", grant_type: "refresh_token" } }]);
  });

  it("tells the owner the grant ran out and to connect again, as a 401, when Google says invalid_grant", async () => {
    const { fetch_ } = google(reply(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }));
    const ran = await accessToken(connection, creds, fetch_).catch((e: unknown) => e);
    expect(ran).toBeInstanceOf(ConnectionError);
    expect((ran as ConnectionError).status).toBe(401);
    expect((ran as ConnectionError).message).toMatch(/grant ran out/);
    expect((ran as ConnectionError).message).toMatch(/Connect YouTube again/);
  });

  it("does not take any other refusal for an expired grant", async () => {
    const { fetch_ } = google(reply(400, { error: "invalid_client", error_description: "The OAuth client was not found." }));
    await expect(accessToken(connection, creds, fetch_)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("OAuth client was not found") });
  });
});

describe("revoking the grant", () => {
  it("posts the token to Google's revoke address", async () => {
    const { fetch_, asked } = google(reply(200, {}));
    await revoke("1//refresh", fetch_);
    expect(asked).toEqual([{ url: "https://oauth2.googleapis.com/revoke", form: { token: "1//refresh" } }]);
  });

  it("takes a token Google no longer knows as revoked", async () => {
    await expect(revoke("1//old", google(reply(400, { error: "invalid_token" })).fetch_)).resolves.toBeUndefined();
  });

  it("fails when Google can't be asked", async () => {
    await expect(revoke("1//refresh", google(new TypeError("offline")).fetch_)).rejects.toBeInstanceOf(ConnectionError);
  });
});

describe("the connection routes", () => {
  let app: FastifyInstance;
  let store: Store;
  let signIns: SignIns;

  /** An engine of just these routes over a fresh store, with the environment and Google it is given. */
  async function start(answers: Array<Response | Error> = [], environment: NodeJS.ProcessEnv = env) {
    store = new Store(await makeStore());
    signIns = new SignIns();
    const g = google(...answers);
    app = Fastify();
    registerConnections(app, { store, port: 4710, env: environment, fetch_: g.fetch_, signIns, compositions: new Compositions(store, () => null, new ProducerFiles(store)) });
    await app.ready();
    return g;
  }

  afterEach(async () => {
    await app.close();
  });

  const get = (url: string) => app.inject({ method: "GET", url });
  const status = async () => (JSON.parse((await get("/api/connections")).body) as { youtube: Record<string, unknown> }).youtube;
  /** Presses Connect and returns the state the engine sent Google away with. */
  const connect = async () => new URL((await get("/api/connections/youtube/connect")).headers.location as string).searchParams.get("state") as string;

  describe("what is connected", () => {
    it("says there are no credentials until the environment names the client", async () => {
      await start([], {});
      expect(await status()).toEqual({ state: "no-credentials" });
    });

    it("says disconnected for a store that never connected", async () => {
      await start();
      expect(await status()).toEqual({ state: "disconnected" });
    });

    it("names the account, when it connected and whether it is audited, and never the refresh token", async () => {
      await start();
      await writeConnection(store, connection);
      const res = await get("/api/connections");
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ youtube: { state: "connected", account: "studio@example.com", connectedAt: "2026-10-21T09:00:00.000Z", audited: false } });
      expect(res.body).not.toContain("1//refresh");
    });

    it("answers an error, and not 'disconnected', for a token file it cannot read", async () => {
      await start();
      // A folder where the file belongs: the same unreadable file as a permissions failure, without needing to give up the owner's access.
      await mkdir(store.path("connections/youtube.json"), { recursive: true });
      const res = await get("/api/connections");
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain("disconnected");
      expect(JSON.parse(res.body).message).toMatch(/can't be read/);
    });
  });

  describe("pressing Connect", () => {
    it("sends the owner to Google with a state this engine will honour and the redirect built from its port", async () => {
      await start();
      const res = await get("/api/connections/youtube/connect");
      expect(res.statusCode).toBe(302);
      const url = new URL(res.headers.location as string);
      expect(url.origin).toBe("https://accounts.google.com");
      expect(url.searchParams.get("client_id")).toBe("client-id");
      expect(url.searchParams.get("redirect_uri")).toBe(redirect);
      expect(signIns.redeem(url.searchParams.get("state") as string)).toBe(true);
    });

    it("says what to set when there is no client, and sends nobody anywhere", async () => {
      await start([], {});
      const res = await get("/api/connections/youtube/connect");
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).message).toContain("HOMESTUDIO_YOUTUBE_CLIENT_ID");
    });

    it("does not send the owner to sign in when the token file can't be read, since the callback would refuse to write over it", async () => {
      await start();
      await mkdir(store.path("connections/youtube.json"), { recursive: true });
      expect((await get("/api/connections/youtube/connect")).statusCode).toBe(500);
    });
  });

  describe("Google's redirect back", () => {
    it("connects the account, shows a page saying so, and asks Google once", async () => {
      const g = await start([signedIn()]);
      const state = await connect();
      const res = await get(`/api/connections/youtube/callback?code=the-code&state=${state}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.body).toContain("Connected as studio@example.com");
      expect(res.body).toContain("close this tab");
      const kept = await readConnection(store);
      expect(kept).toMatchObject({ account: "studio@example.com", audited: false, refreshToken: "1//refresh-new" });
      expect(g.asked).toHaveLength(1);
      expect(g.asked[0]?.form.redirect_uri).toBe(redirect);
      expect(await status()).toMatchObject({ state: "connected", account: "studio@example.com" });
    });

    it("keeps what the owner said about the audit when they connect again", async () => {
      await start([signedIn()]);
      await writeConnection(store, { ...connection, audited: true });
      const state = await connect();
      await get(`/api/connections/youtube/callback?code=the-code&state=${state}`);
      expect(await readConnection(store)).toMatchObject({ audited: true, refreshToken: "1//refresh-new" });
    });

    it("says the sign-in was cancelled, and leaves nothing connected", async () => {
      const g = await start();
      const state = await connect();
      const res = await get(`/api/connections/youtube/callback?error=access_denied&state=${state}`);
      expect(res.statusCode).toBe(200);
      expect(res.body).toMatch(/cancelled/);
      expect(await readConnection(store)).toBeNull();
      expect(g.asked).toEqual([]);
      expect(await status()).toEqual({ state: "disconnected" });
    });

    it("shows another error from Google without letting it into the page as markup", async () => {
      await start();
      const res = await get("/api/connections/youtube/callback?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E");
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.body).toContain("&#60;script&#62;alert(1)&#60;/script&#62;");
      expect(res.body).not.toContain("<script>");
      expect(await readConnection(store)).toBeNull();
    });

    // It takes a permission away with chmod, which Windows ignores (764): the Mac and Linux jobs prove it.
    it.skipIf(process.platform === "win32")("answers a page, and withdraws the grant, when Google signed the owner in but the engine can't keep the connection", async () => {
      const g = await start([signedIn(), reply(200, {})]);
      const state = await connect();
      // A connections folder the engine can read but not write into: the token file is then absent, not unreadable, so the callback gets as far as writing.
      await mkdir(store.path("connections"), { recursive: true });
      await chmod(store.path("connections"), 0o500);
      try {
        const res = await get(`/api/connections/youtube/callback?code=the-code&state=${state}`);
        expect(res.statusCode).toBe(500);
        expect(res.headers["content-type"]).toContain("text/html");
        expect(res.body).toMatch(/could not keep the connection \(.*EACCES/);
        expect(res.body).toContain("press Connect in HomeStudio again cleanly");
        expect(g.asked.map((a) => a.url)).toEqual(["https://oauth2.googleapis.com/token", "https://oauth2.googleapis.com/revoke"]);
        expect(g.asked[1]?.form).toEqual({ token: "1//refresh-new" });
      } finally {
        await chmod(store.path("connections"), 0o700);
      }
      expect(await readConnection(store)).toBeNull();
    });

    // It takes a permission away with chmod, which Windows ignores (764): the Mac and Linux jobs prove it.
    it.skipIf(process.platform === "win32")("says so when the grant can't be withdrawn either", async () => {
      await start([signedIn(), new TypeError("offline")]);
      const state = await connect();
      await mkdir(store.path("connections"), { recursive: true });
      await chmod(store.path("connections"), 0o500);
      try {
        const res = await get(`/api/connections/youtube/callback?code=the-code&state=${state}`);
        expect(res.statusCode).toBe(500);
        expect(res.body).toContain("could not be withdrawn at Google either");
      } finally {
        await chmod(store.path("connections"), 0o700);
      }
    });

    it("refuses a state that wasn't issued, without asking Google or writing anything", async () => {
      const g = await start([signedIn()]);
      const res = await get("/api/connections/youtube/callback?code=the-code&state=forged");
      expect(res.statusCode).toBe(403);
      expect(g.asked).toEqual([]);
      expect(await readConnection(store)).toBeNull();
    });

    it("refuses a redirect with no state at all", async () => {
      await start([signedIn()]);
      expect((await get("/api/connections/youtube/callback?code=the-code")).statusCode).toBe(403);
    });

    it("honours a state once: the same redirect replayed is refused", async () => {
      await start([signedIn()]);
      const state = await connect();
      const url = `/api/connections/youtube/callback?code=the-code&state=${state}`;
      expect((await get(url)).statusCode).toBe(200);
      expect((await get(url)).statusCode).toBe(403);
    });

    it("says why when Google refuses the code, and keeps no connection", async () => {
      await start([reply(400, { error: "invalid_grant", error_description: "Malformed auth code." })]);
      const state = await connect();
      const res = await get(`/api/connections/youtube/callback?code=bad&state=${state}`);
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain("Malformed auth code.");
      expect(await readConnection(store)).toBeNull();
    });

    it("does not write over a token file it cannot read", async () => {
      const g = await start([signedIn()]);
      const state = await connect();
      await mkdir(store.path("connections/youtube.json"), { recursive: true });
      const res = await get(`/api/connections/youtube/callback?code=the-code&state=${state}`);
      expect(res.statusCode).toBe(500);
      expect(g.asked).toEqual([]);
      await rm(store.path("connections/youtube.json"), { recursive: true });
    });
  });

  describe("the audit", () => {
    it("is set by the owner's word alone, leaving the refresh token as it was", async () => {
      await start();
      await writeConnection(store, connection);
      const res = await app.inject({ method: "PATCH", url: "/api/connections/youtube", payload: { audited: true } });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).youtube.audited).toBe(true);
      expect(res.body).not.toContain("1//refresh");
      expect(await readConnection(store)).toEqual({ ...connection, audited: true });
      expect((await status()).audited).toBe(true);
    });

    it("can be taken back", async () => {
      await start();
      await writeConnection(store, { ...connection, audited: true });
      await app.inject({ method: "PATCH", url: "/api/connections/youtube", payload: { audited: false } });
      expect((await status()).audited).toBe(false);
    });

    it("is a 404 with nothing connected, and writes no file", async () => {
      await start();
      const res = await app.inject({ method: "PATCH", url: "/api/connections/youtube", payload: { audited: true } });
      expect(res.statusCode).toBe(404);
      expect(await readConnection(store)).toBeNull();
    });

    it("is refused for anything but a yes or a no", async () => {
      await start();
      await writeConnection(store, connection);
      const res = await app.inject({ method: "PATCH", url: "/api/connections/youtube", payload: { audited: "yes" } });
      expect(res.statusCode).toBe(400);
      expect((await readConnection(store))?.audited).toBe(false);
    });
  });

  describe("disconnecting", () => {
    it("revokes the grant at Google and forgets the account", async () => {
      const g = await start([reply(200, {})]);
      await writeConnection(store, connection);
      const res = await app.inject({ method: "DELETE", url: "/api/connections/youtube" });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ youtube: { state: "disconnected" }, revoked: true });
      expect(g.asked).toEqual([{ url: "https://oauth2.googleapis.com/revoke", form: { token: "1//refresh" } }]);
      expect(await readConnection(store)).toBeNull();
    });

    it("forgets the account even when Google can't be reached, and says the grant was not revoked", async () => {
      await start([new TypeError("offline")]);
      await writeConnection(store, connection);
      const res = await app.inject({ method: "DELETE", url: "/api/connections/youtube" });
      expect(JSON.parse(res.body)).toEqual({ youtube: { state: "disconnected" }, revoked: false });
      expect(await readConnection(store)).toBeNull();
    });

    it("leaves a token file it cannot read alone, rather than forgetting what it could not look at", async () => {
      const g = await start();
      await mkdir(store.path("connections/youtube.json"), { recursive: true });
      expect((await app.inject({ method: "DELETE", url: "/api/connections/youtube" })).statusCode).toBe(500);
      expect(g.asked).toEqual([]);
    });

    it("has nothing to ask Google when nothing was connected", async () => {
      const g = await start();
      const res = await app.inject({ method: "DELETE", url: "/api/connections/youtube" });
      expect(res.statusCode).toBe(200);
      expect(g.asked).toEqual([]);
    });
  });
});

describe("the request log", () => {
  it("never writes the sign-in callback's address, which carries Google's authorisation code, even at info", async () => {
    const lines: string[] = [];
    const stream = new Writable({ write: (chunk, _encoding, done) => (lines.push(String(chunk)), done()) });
    const app = Fastify({ logger: { level: "info", stream }, disableRequestLogging: keepOutOfLog });
    const store = new Store(await makeStore());
    registerConnections(app, { store, port: 4710, env, fetch_: google().fetch_, compositions: new Compositions(store, () => null, new ProducerFiles(store)) });
    await app.ready();
    try {
      await app.inject({ method: "GET", url: "/api/connections/youtube/callback?code=4/SECRET-CODE&state=forged" });
      await app.inject({ method: "GET", url: "/api/connections/youtube" });
      const logged = lines.join("");
      // The log is on at all (another request is in it), and the callback's is not.
      expect(logged).toContain("/api/connections/youtube");
      expect(logged).not.toContain("SECRET-CODE");
      expect(logged).not.toContain("/callback");
    } finally {
      await app.close();
    }
  });

  it("leaves out only that route", () => {
    expect(keepOutOfLog({ url: "/api/connections/youtube/callback?code=x" })).toBe(true);
    expect(keepOutOfLog({ url: "/api/connections/youtube/callback" })).toBe(true);
    expect(keepOutOfLog({ url: "/api/connections/youtube" })).toBe(false);
    expect(keepOutOfLog({ url: "/api/connections/youtube/connect" })).toBe(false);
  });
});
