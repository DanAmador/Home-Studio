import type { SentToYouTube } from "@homestudio/contract/api";
import type { Compositions } from "../../compositions/compositions";
import { ConnectionError, accessToken, type Credentials } from "../../connections/youtube-oauth";
import { credentials, readConnection, type Stored } from "../../connections/youtube-store";
import { beforeUpload, plan, realYouTubeApi, send, type Privacy, type YouTubeApi } from "../../connections/youtube-upload";
import type { Store } from "../../store";
import type { Connector } from "./types";

/**
 * YouTube as a connector (gig-stress-test 354): the studio's Send, the `send_to_youtube` tool and the Publish to YouTube node
 * all reach the owner's channel through this one `act`. ponytail: an adapter over `connections/youtube-*`, which stay where
 * they are until the files they would move are free (a `git mv` into `workflows/connectors/youtube/` is a later step).
 */

export const YOUTUBE_VERSION = "1.0.0";

/** What a publish asks: the composition, the renders by format (else what its delivery ships), who may see it, and when. */
export interface PublishArgs {
  name: string;
  renders?: { format: string; render: string }[];
  formats?: string[];
  replace?: boolean;
  privacy?: Privacy;
  publishAt?: string;
  /** A range's own title and description, which a range has instead of a delivery. */
  title?: string;
  description?: string;
  /** Post a draft-quality or part-length export anyway (712). */
  confirm?: boolean;
}

export interface YouTubeConnectorOptions {
  store: Store;
  compositions: Pick<Compositions, "read" | "delivery" | "appendSent">;
  /** Where the OAuth client is read from, each time it is asked for. */
  env?: NodeJS.ProcessEnv;
  /** What reaches Google for an access token. Tests pass a fake. */
  fetch_?: typeof fetch;
  /** What reaches YouTube. Tests pass a fake; nothing but a real send uses the real one. */
  api?: YouTubeApi;
}

/**
 * The stored connection. A file the engine cannot read is an error that says so and leaves the file alone: it must never
 * read as "disconnected", which invites the owner to connect again and write over a token that is only unreadable for now.
 */
export async function connectionOf(store: Store): Promise<Stored | null> {
  try {
    return await readConnection(store);
  } catch (error) {
    throw new ConnectionError(500, `The YouTube connection file can't be read (${error instanceof Error ? error.message : String(error)}). It was left as it is: fix its permissions, or delete it to connect again.`);
  }
}

/** The OAuth client, or the owner's next step when the engine has none. */
export function clientOf(env: NodeJS.ProcessEnv): Credentials {
  const creds = credentials(env);
  if (!creds) throw new ConnectionError(409, "YouTube has no OAuth client yet: set HOMESTUDIO_YOUTUBE_CLIENT_ID and HOMESTUDIO_YOUTUBE_CLIENT_SECRET in .env, then restart the engine.");
  return creds;
}

export function youtubeConnector(options: YouTubeConnectorOptions): Connector<PublishArgs, SentToYouTube> {
  const { store, compositions, env = process.env, fetch_ = fetch, api = realYouTubeApi } = options;
  /** The account and client a send needs; each refusal is one that left nothing on the channel. */
  const signedIn = async (): Promise<{ found: Stored; creds: Credentials }> => {
    const found = await connectionOf(store).catch(beforeUpload);
    if (!found) return beforeUpload(new ConnectionError(409, "YouTube isn't connected, so nothing can be sent. Connect it first."));
    try {
      return { found, creds: clientOf(env) };
    } catch (error) {
      return beforeUpload(error);
    }
  };
  return {
    id: "youtube",
    label: "YouTube",
    version: YOUTUBE_VERSION,
    auth: "oauth",
    async status() {
      if (!credentials(env)) return { state: "no-credentials" };
      const found = await connectionOf(store);
      return found ? { state: "connected", account: found.account } : { state: "disconnected" };
    },
    async check(args) {
      await signedIn();
      // No token is asked for: the plan reads the delivery and the render files only.
      await plan({ store, compositions, api, ...args, token: () => Promise.reject(new Error("a check sends nothing")) }).catch(beforeUpload);
    },
    async act(args, ctx) {
      const { found, creds } = await signedIn();
      return send({ store, compositions, api, ...args, madeBy: ctx.at, connector: `youtube@${YOUTUBE_VERSION}`, token: () => accessToken(found, creds, fetch_), ...(ctx.log ? { log: ctx.log } : {}) });
    },
  };
}
