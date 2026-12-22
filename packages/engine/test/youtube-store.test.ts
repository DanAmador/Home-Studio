import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clearConnection, credentials, readConnection, writeConnection } from "../src/connections/youtube-store";
import { Store } from "../src/store";
import { makeStore } from "./fixtures";

/**
 * The file that remembers a connected Google account (`connections/youtube.json`). It holds the one secret
 * that outlives a session, the refresh token, so these tests care as much about where it is kept and who can
 * read it as about reading it back.
 */

const connection = { account: "studio@example.com", connectedAt: "2026-10-21T09:00:00.000Z", audited: false, refreshToken: "1//refresh" };

const FILE = "connections/youtube.json";

describe("the YouTube credentials", () => {
  it("are the client id and secret when the environment names both", () => {
    expect(credentials({ HOMESTUDIO_YOUTUBE_CLIENT_ID: "id", HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "secret" })).toEqual({ clientId: "id", clientSecret: "secret" });
  });

  it("are none while either is missing or empty, since half a client signs nobody in", () => {
    expect(credentials({})).toBeNull();
    expect(credentials({ HOMESTUDIO_YOUTUBE_CLIENT_ID: "id" })).toBeNull();
    expect(credentials({ HOMESTUDIO_YOUTUBE_CLIENT_ID: "", HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "secret" })).toBeNull();
    expect(credentials({ HOMESTUDIO_YOUTUBE_CLIENT_ID: "id", HOMESTUDIO_YOUTUBE_CLIENT_SECRET: "" })).toBeNull();
  });
});

describe("the YouTube connection", () => {
  it("is none for a store that has never connected", async () => {
    expect(await readConnection(new Store(await makeStore()))).toBeNull();
  });

  it("reads back what was written, refresh token included", async () => {
    const store = new Store(await makeStore());
    await writeConnection(store, connection);
    expect(await readConnection(store)).toEqual(connection);
  });

  it("is none again once cleared, and clearing a store that never connected is fine", async () => {
    const store = new Store(await makeStore());
    await clearConnection(store);
    await writeConnection(store, connection);
    await clearConnection(store);
    expect(await readConnection(store)).toBeNull();
  });

  it("reads as none from a file that isn't a connection, rather than throwing", async () => {
    const store = new Store(await makeStore());
    await mkdir(path.dirname(store.path(FILE)), { recursive: true });
    for (const text of ["[]", "null", "42", '"token"', "{}", '{"account":"a"}']) {
      await writeFile(store.path(FILE), text);
      expect(await readConnection(store), text).toBeNull();
    }
  });

  it("reads as none from a file that isn't JSON, but not from one it cannot read", async () => {
    const store = new Store(await makeStore());
    await mkdir(store.path(FILE), { recursive: true });
    // A folder where the file should be is an I/O error, not an absent token: it must surface.
    await expect(readConnection(store)).rejects.toThrow();
    await rm(store.path(FILE), { recursive: true });
    await writeFile(store.path(FILE), "{not json");
    expect(await readConnection(store)).toBeNull();
  });

  it("is kept readable by the owner alone, and out of the store's git", async () => {
    const store = new Store(await makeStore());
    await writeConnection(store, connection);
    // Windows has no such modes (a file reads 0o666 there); its store under the owner's profile is theirs alone already.
    if (process.platform !== "win32") expect((await stat(store.path(FILE))).mode & 0o777).toBe(0o600);
    expect((await readFile(store.path(".gitignore"), "utf8")).split("\n")).toContain("connections/");
  });

  it("is ignored by a store made before connections existed", async () => {
    const store = new Store(await makeStore());
    await store.ensure();
    await writeFile(store.path(".gitignore"), "*.mp4\n");
    await writeConnection(store, connection);
    expect((await readFile(store.path(".gitignore"), "utf8")).split("\n")).toContain("connections/");
  });
});
