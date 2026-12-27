import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compositionPolicy } from "../src/compositions/routes";
import { FILMS_WAIT } from "../src/compositions/runtime";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** A composition's page may reach its own files and the runtime, never the engine's other routes (#688). */

let engine: Engine;
let store: string;

beforeEach(async () => {
  const made = await makeProducer();
  store = await makeStore();
  const config = resolveConfig({ port: 4710, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project);
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(() => engine.close());

const host = "127.0.0.1:4710";

describe("a composition's page", () => {
  it("is served with a policy that lets it fetch its own files and the runtime, and posts nowhere", async () => {
    const made = await engine.app.inject({ method: "POST", url: "/api/compositions", headers: { host }, payload: { name: "gig", shots: [], width: 1920, height: 1080 } });
    expect(made.statusCode, made.body).toBe(201);
    const page = await engine.app.inject({ method: "GET", url: "/api/compositions/gig/files/index.html", headers: { host } });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.headers["content-security-policy"]).toBe("connect-src http://127.0.0.1:4710/api/compositions/gig/files/ http://127.0.0.1:4710/api/runtime/ https: data: blob:; form-action 'none'");
    // Its other files carry it too: a second page in the folder is no way around it.
    const missing = await engine.app.inject({ method: "GET", url: "/api/compositions/gig/files/other.html", headers: { host } });
    expect(missing.headers["content-security-policy"]).toContain("form-action 'none'");
  });

  it("tells its clips' films to wait before the runtime comes, and only in the page the player gets", async () => {
    await engine.app.inject({ method: "POST", url: "/api/compositions", headers: { host }, payload: { name: "gig", shots: [], width: 1920, height: 1080 } });
    const page = (await engine.app.inject({ method: "GET", url: "/api/compositions/gig/files/index.html", headers: { host } })).body;
    expect(page).toContain(FILMS_WAIT);
    expect(page.indexOf(FILMS_WAIT)).toBeLessThan(page.indexOf("/api/runtime/"));
    const onDisk = await readFile(join(store, "compositions", "gig", "index.html"), "utf8");
    expect(onDisk).not.toContain("MutationObserver");
  });

  it("names the host the page was opened on, and falls back to the engine as a whole for IPv6, which a policy can't name", () => {
    expect(compositionPolicy("LocalHost:4711", "a b")).toBe("connect-src http://localhost:4711/api/compositions/a%20b/files/ http://localhost:4711/api/runtime/ https: data: blob:; form-action 'none'");
    expect(compositionPolicy("[::1]:4710", "gig")).toBe("connect-src 'self' https: data: blob:; form-action 'none'");
  });
});
