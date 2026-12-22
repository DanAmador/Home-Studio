import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserProducer } from "../src";

const pages: Record<string, string> = {
  "/app": `<html><body><h1>Dashboard</h1><p>build 4.2.0</p></body></html>`,
  "/login": `<html><body><form><input type="password" name="p"></form></body></html>`,
  "/pw": `<html><body><input name=p type=password></body></html>`,
};
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/") return void res.writeHead(302, { location: "/login" }).end();
    const page = pages[req.url ?? ""];
    if (!page) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end(page);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const producer = (route: string, ready?: { present?: string; version?: string }) => new BrowserProducer("app", path.join(tmpdir(), "nowhere"), { url: base + route, ...(ready ? { ready } : {}) });

describe("a ready check before filming", () => {
  it("refuses a sign-in page, by a redirect or a password field, saying so, before any recording", async () => {
    for (const route of ["/", "/login", "/pw"]) {
      const status = await producer(route).status();
      expect(status, route).toMatchObject({ ready: false, refusal: "not_ready" });
      expect(status.detail, route).toContain("sign-in page");
    }
    expect(await producer("/login").film({ recipe: "x", parameters: {}, folder: path.join(tmpdir(), "never") })).toMatchObject({ state: "refused", code: "not_ready", message: expect.stringContaining("sign-in") });
  });

  it("wants the text and the version it was told, and is ready when they are there", async () => {
    expect((await producer("/app").status()).ready).toBe(true);
    expect((await producer("/app", { present: "Dashboard", version: "4.2.0" }).status()).ready).toBe(true);
    expect((await producer("/app", { present: "Settings" }).status()).detail).toContain('"Settings"');
    expect((await producer("/app", { version: "4.1.0" }).status()).detail).toContain("4.1.0");
  });
});
