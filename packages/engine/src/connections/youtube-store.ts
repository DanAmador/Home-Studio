import type { DestinationConnection } from "@homestudio/contract/api";
import { StoreError, type Store } from "../store";
import { accountFile, writeAccount } from "./files";

/** Where the connected account is kept: a store file of its own, beside nothing the owner would check in or share. */
const FILE = accountFile("youtube");

/**
 * What the file holds: the account as the studio shows it, and the refresh token that lets the engine act as it
 * later. The token is the one secret that outlives a session, so it never leaves this module's callers: every
 * answer the studio gets is a `DestinationConnection`, which has no room for it.
 */
export interface Stored extends DestinationConnection {
  refreshToken: string;
}

/** The OAuth client the engine signs in with, from the environment (`.env.example` says where it comes from). */
export function credentials(env: NodeJS.ProcessEnv): { clientId: string; clientSecret: string } | null {
  const clientId = env.HOMESTUDIO_YOUTUBE_CLIENT_ID;
  const clientSecret = env.HOMESTUDIO_YOUTUBE_CLIENT_SECRET;
  // An empty line in .env is how the example ships, and half a client can't sign anyone in, so both or none.
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/**
 * The connected account, or null when there is none. A file that isn't a connection (hand-edited, cut short)
 * also reads as none: the owner's way out of it is to connect again, which a thrown error would not offer.
 */
export async function readConnection(store: Store): Promise<Stored | null> {
  // Only a file that isn't JSON reads as none. One the engine cannot read (permissions, a folder in its place) is a
  // different thing from no token, and says so: reading it as "disconnected" would invite a reconnect that overwrites it.
  const found = await store.readJson<unknown>(FILE).catch((error: unknown) => {
    if (error instanceof StoreError) return null;
    throw error;
  });
  if (typeof found !== "object" || found === null) return null;
  const { account, connectedAt, audited, refreshToken } = found as Partial<Stored>;
  if (typeof account !== "string" || typeof connectedAt !== "string" || typeof audited !== "boolean" || typeof refreshToken !== "string" || refreshToken === "") return null;
  return { account, connectedAt, audited, refreshToken };
}

/**
 * Remembers the account, through `writeAccount` rather than `store.writeJson`, which makes files anyone on the machine
 * can read: this one holds a token that can act on the owner's channel, so it is created readable by the owner alone
 * and put in place in a way that holds on Windows too.
 */
export async function writeConnection(store: Store, stored: Stored): Promise<void> {
  await writeAccount(store, "youtube", stored);
}

/** Forgets the account. Nothing to forget is not an error: disconnecting twice leaves the same store as once. */
export async function clearConnection(store: Store): Promise<void> {
  await store.remove(FILE);
}
