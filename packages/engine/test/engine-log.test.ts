import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";
import { createEngine, diagnosticsText, EngineLog, GENERAL_ERROR, redact, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer } from "./fixtures";

let engine: Engine | null = null;
afterEach(async () => {
  await engine?.close();
  engine = null;
  delete process.env.HOMESTUDIO_TEST_API_KEY;
});

describe("the engine never fails in silence (697)", () => {
  it("a forced error leaves a log line and answers one plain sentence", async () => {
    process.env.HOMESTUDIO_TEST_API_KEY = "sk-live-0123456789abcdef"; // gitleaks:allow (a made-up key)
    const { project } = await makeProducer();
    const store = await mkdtemp(path.join(tmpdir(), "hs-log-"));
    const fake = new FakeProducer({ active: 0, peak: 0, log: [] }, "t");
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: project }] }, project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({
      config,
      adapters: { fake: { create: () => fake } },
      commitOf: async () => "c0ffee",
      routes: [async (app) => void app.get("/api/boom", async () => { throw new Error("ENOENT /Users/x/secret/path key=sk-live-0123456789abcdef"); })], // gitleaks:allow (a made-up key)
    });
    const res = await engine.app.inject({ method: "GET", url: "/api/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal", message: GENERAL_ERROR });
    expect(res.body).not.toMatch(/ENOENT|secret/);
    const log = readFileSync(path.join(store, "logs", "engine.log"), "utf8");
    expect(log).toMatch(/error GET \/api\/boom answered 500/);
    expect(log).toContain("ENOENT");
    expect(log).not.toContain("sk-live-0123456789abcdef");

    const text = (await engine.app.inject({ method: "GET", url: "/api/diagnostics" })).json().text as string;
    expect(text).toMatch(/HomeStudio \S+ \(store version \d+\)/);
    expect(text).toMatch(/GET \/api\/boom/);
    expect(text).not.toContain("sk-live-0123456789abcdef");
  });

  it("rotates at a megabyte and keeps three older files", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-rot-"));
    const log = new EngineLog(dir);
    const big = "x".repeat(100_000);
    for (let i = 0; i < 45; i++) log.write("info", big);
    const names = readdirSync(dir).sort();
    expect(names).toEqual(["engine.log", "engine.log.1", "engine.log.2", "engine.log.3"]);
    expect(log.tail(1)).toHaveLength(1);
  });

  it("takes secrets out of what it writes", () => {
    expect(redact("ANTHROPIC_API_KEY=abc123456789 and Authorization: Bearer abcdefghijkl and /cb?code=4%2F0AX&state=z")).not.toMatch(/abc123456789|abcdefghijkl|4%2F0AX/); // gitleaks:allow (a made-up key)
    expect(diagnosticsText(null)).toMatch(/no log yet/);
  });
});
