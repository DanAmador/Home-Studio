import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyPluginAsync } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Producer } from "@homestudio/contract";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { makeProducer, makeStore, UNITY } from "./fixtures";

const PORT = 4710;
const UI_PORT = 4711;

const ping: FastifyPluginAsync = async (app) => {
  app.get("/api/shell/ping", async () => ({ pong: true }));
  app.post("/api/shell/pong", async () => ({ pong: true }));
};

const unused = () => Promise.reject(new Error("not used"));
const producer: Producer = {
  describe: unused,
  catalog: unused,
  check: async () => ({ ok: true, problems: [] }),
  film: unused,
  status: async () => ({ ready: true, refusal: null, detail: null }),
};

let engine: Engine;

beforeAll(async () => {
  const { project } = await makeProducer();
  const config = resolveConfig({ port: PORT, store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: project }] }, project);
  engine = await createEngine({ config, routes: [ping], adapters: { unity: { create: () => producer } } });
});

afterAll(() => engine.close());

const get = (url: string, headers: Record<string, string>) => engine.app.inject({ method: "GET", url, headers });
const post = (url: string, headers: Record<string, string>) =>
  engine.app.inject({ method: "POST", url, headers, payload: { producer: "t", recipe: "cover", parameters: {} } });
const putReview = (headers: Record<string, string>) =>
  engine.app.inject({ method: "PUT", url: "/api/review", headers, payload: { producer: "t", shot: "exp/b", flag: "kept" } });

describe("the Host and Origin guard", () => {
  it("answers a request for the engine's own hosts, and for the UI dev server's that proxies to it", async () => {
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`, `LocalHost:${PORT}`, `localhost:${UI_PORT}`, `127.0.0.1:${UI_PORT}`]) {
      expect((await get("/api/health", { host })).statusCode, host).toBe(200);
      expect((await post("/api/check", { host })).statusCode, host).toBe(200);
    }
  });

  it("refuses any other Host, on a read and on a write, with 403 forbidden", async () => {
    // A DNS-rebinding page reaches this engine under its own name.
    for (const host of ["evil.example", `evil.example:${PORT}`, `127.0.0.1.evil.example:${PORT}`, `127.0.0.1:9999`, "localhost", "localhost:80", `[::2]:${PORT}`, `0.0.0.0:${PORT}`]) {
      const read = await get("/api/health", { host });
      expect(read.statusCode, host).toBe(403);
      expect(read.json(), host).toEqual({ error: "forbidden", message: expect.stringContaining(host) });
      expect((await post("/api/check", { host })).statusCode, host).toBe(403);
    }
  });

  it("refuses a write whose Origin isn't one of those hosts, and answers one with none or an own Origin", async () => {
    const host = `127.0.0.1:${PORT}`;
    for (const origin of ["http://evil.example", `http://evil.example:${PORT}`, "http://localhost:9999", `https://localhost:${PORT}`, "null", "nonsense", ""]) {
      const res = await post("/api/check", { host, origin });
      expect(res.statusCode, origin).toBe(403);
      expect(res.json(), origin).toEqual({ error: "forbidden", message: expect.stringContaining("Origin") });
    }
    for (const origin of [`http://localhost:${UI_PORT}`, `http://127.0.0.1:${PORT}`, `http://[::1]:${PORT}`]) {
      expect((await post("/api/check", { host, origin })).statusCode, origin).toBe(200);
    }
    expect((await post("/api/check", { host })).statusCode).toBe(200);
  });

  it("guards a PUT as it does a POST: a review flag isn't set from a page of another origin or host", async () => {
    const host = `127.0.0.1:${PORT}`;
    for (const origin of ["http://evil.example", `http://evil.example:${PORT}`, "null", ""]) {
      const res = await putReview({ host, origin });
      expect(res.statusCode, origin).toBe(403);
      expect(res.json(), origin).toEqual({ error: "forbidden", message: expect.stringContaining("Origin") });
    }
    expect((await putReview({ host: "evil.example" })).statusCode).toBe(403);
    expect((await get("/api/shots?producer=t", { host })).json().shots.find((s: { id: string }) => s.id === "exp/b").review).toBe("new");
    expect((await putReview({ host, origin: `http://localhost:${UI_PORT}` })).statusCode).toBe(200);
    expect((await get("/api/shots?producer=t", { host })).json().shots.find((s: { id: string }) => s.id === "exp/b").review).toBe("kept");
  });

  it("refuses a write that came from a composition's own page, and still serves that page's reads (#688)", async () => {
    const host = `127.0.0.1:${PORT}`;
    const origin = `http://${host}`;
    for (const referer of [`${origin}/api/compositions/gig/files/index.html`, `${origin}/api/compositions/gig/files/scenes/a.html?format=1080x1920`]) {
      const res = await post("/api/check", { host, origin, referer });
      expect(res.statusCode, referer).toBe(403);
      expect(res.json(), referer).toEqual({ error: "forbidden", message: expect.stringContaining("composition") });
      expect((await putReview({ host, origin, referer })).statusCode, referer).toBe(403);
      expect((await get("/api/health", { host, referer })).statusCode, referer).toBe(200);
    }
    // The studio's own pages, and a composition's studio page, write as before.
    for (const referer of [`${origin}/`, `${origin}/compositions/gig`, `${origin}/api/compositions/gig`, "not a url"]) {
      expect((await post("/api/check", { host, origin, referer })).statusCode, referer).toBe(200);
    }
  });

  it("covers a shell's routes and the paths no route answers", async () => {
    const host = "evil.example";
    expect((await get("/api/shell/ping", { host })).statusCode).toBe(403);
    expect((await post("/api/shell/pong", { host })).statusCode).toBe(403);
    expect((await get("/api/nope", { host })).statusCode).toBe(403);
    expect((await get("/api/shell/ping", { host: `localhost:${PORT}` })).statusCode).toBe(200);
    expect((await post("/api/shell/pong", { host: `localhost:${PORT}`, origin: "http://evil.example" })).statusCode).toBe(403);
    expect((await get("/api/nope", { host: `localhost:${PORT}` })).statusCode).toBe(404);
  });

  it("holds over a real connection, answering the port the engine listens on", async () => {
    const { project } = await makeProducer();
    const listening = await createEngine({ adapters: UNITY, config: resolveConfig({ port: PORT, store: await makeStore(), producers: [{ id: "t", adapter: "unity", path: project }] }, project), routes: [ping] });
    try {
      await listening.app.listen({ host: "127.0.0.1", port: 0 });
      const port = (listening.app.server.address() as AddressInfo).port;
      const status = (headers: Record<string, string>) =>
        new Promise<number>((resolve, reject) => {
          const req = httpRequest({ host: "127.0.0.1", port, path: "/api/health", headers }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on("error", reject).end();
        });
      expect(await status({})).toBe(200);
      expect(await status({ host: `localhost:${port}` })).toBe(200);
      expect(await status({ host: "evil.example" })).toBe(403);
      expect(await status({ host: `evil.example:${port}` })).toBe(403);
    } finally {
      await listening.close();
    }
  });
});
