import { execFile } from "node:child_process";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveConfig } from "../../engine/src/config";
import { createEngine, type Engine } from "../../engine/src/server";
import { FakeProducer } from "../../engine/test/fake-producer";
import { makeProducer, makeStore } from "../../engine/test/fixtures";
import { baseUrl, headline, main, parseArgs, UsageError, watchRun, type Io } from "../src/cli/runs";

const brief = (over: Record<string, unknown>) => ({ id: "r1", workflow: "w", state: "running", counts: { running: 1 }, claude: { cap: 10, used: 1 }, at: "2026-11-18T00:00:00.000Z", failed: [], running: [], parked: [], ...over });

/** An Io whose engine answers the briefs in turn; what it was asked and what it printed are kept. */
function scripted(answers: unknown[]) {
  const asked: string[] = [];
  const out: string[] = [];
  const io: Io = {
    base: "http://x",
    out: (l) => out.push(l),
    sleep: async () => undefined,
    fetch: (async (url: string) => {
      asked.push(String(url));
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return new Response(JSON.stringify(a), { status: 200 });
    }) as typeof fetch,
  };
  return { io, asked, out };
}

describe("parseArgs", () => {
  it("parses the commands", () => {
    expect(parseArgs(["runs", "watch", "r1"])).toEqual({ cmd: "watch", run: "r1" });
    expect(parseArgs(["run", "start", "carousel", "--input", '{"a":1}', "--from", "x", "--project", "p"])).toEqual({ cmd: "start", workflow: "carousel", options: { input: { a: 1 }, startFrom: "x", project: "p" } });
    expect(parseArgs(["run", "again", "r1", "--item", "i"])).toEqual({ cmd: "again", run: "r1", item: "i" });
    expect(parseArgs(["step", "show", "r1", "i", "--full"])).toEqual({ cmd: "step", run: "r1", item: "i", full: true });
  });
  it("refuses wrong arguments with the usage", () => {
    for (const argv of [[], ["runs", "watch"], ["run", "again", "r1"], ["run", "again", "r1", "--item", "a", "--step", "b"], ["run", "start", "w", "--input", "{"], ["nope"]]) expect(() => parseArgs(argv)).toThrow(UsageError);
  });
  it("finds the engine", () => {
    expect(baseUrl({})).toBe("http://127.0.0.1:4710");
    expect(baseUrl({ HOMESTUDIO_PORT: "9" })).toBe("http://127.0.0.1:9");
    expect(baseUrl({ HOMESTUDIO_URL: "http://h:1/" })).toBe("http://h:1");
  });
});

describe("watchRun", () => {
  it("prints a line per change, each once, and exits 0 when the run is done", async () => {
    const { io, asked, out } = scripted([
      brief({ running: [{ id: "a", progress: { percent: 12, phase: "cut" } }] }),
      brief({ at: "t2", running: [{ id: "a", progress: { percent: 15, phase: "cut" } }], changed: [{ id: "a", state: "running" }] }),
      brief({ at: "t3", state: "done", counts: { done: 2 }, changed: [{ id: "a", state: "done" }, { id: "b", state: "done" }] }),
    ]);
    expect(await watchRun(io, "r1")).toBe(0);
    expect(out).toEqual(["run r1 w: running (1 running; claude 1/10)", "a running 10% cut", "a done", "b done", "ended done: run r1 w: done (2 done; claude 1/10)"]);
    expect(asked[1]).toContain("wait_seconds=30");
    expect(asked[1]).toContain("since=2026-11-18T00%3A00%3A00.000Z");
  });

  it("leaves with 1 on a failed run, saying the error, and with 3 on a parked one", async () => {
    const failed = scripted([brief({ state: "failed", counts: { failed: 1 }, failed: [{ id: "cut", error: "no such clip" }] })]);
    expect(await watchRun(failed.io, "r1")).toBe(1);
    expect(failed.out[1]).toBe("cut failed: no such clip");
    const parked = scripted([brief({ state: "parked", parked: [{ id: "review", why: "review" }] })]);
    expect(await watchRun(parked.io, "r1")).toBe(3);
    expect(parked.out.at(-1)).toMatch(/^parked, waiting on the owner/);
  });

  it("waits through an engine that stops answering for a moment", async () => {
    const { io, out } = scripted([brief({}), new Error("down"), brief({ at: "t", state: "done", counts: { done: 1 } })]);
    expect(await watchRun(io, "r1")).toBe(0);
    expect(out).toContain("(engine not answering; trying again)");
  });

  it("says a missing run is missing, with 1", async () => {
    const io: Io = { base: "http://x", out: () => undefined, sleep: async () => undefined, fetch: (async () => new Response(JSON.stringify({ error: "not_found", message: 'No workflow run "zz".' }), { status: 404 })) as typeof fetch };
    expect(await main(["runs", "watch", "zz"], io)).toBe(1);
  });
});

describe("against the engine's own answers", () => {
  let engine: Engine;
  let base: string;
  beforeAll(async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-runs-cli-")));
    const made = await makeProducer();
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, dir, { HOMESTUDIO_FFMPEG: "ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
    base = await engine.app.listen({ host: "127.0.0.1", port: 0 });
    const post = (url: string, payload: unknown) => engine.app.inject({ method: "POST", url, payload: payload as never });
    expect((await post("/api/compositions", { name: "short", shots: [], width: 1080, height: 1920 })).statusCode).toBeLessThan(300);
    const saved = await engine.app.inject({ method: "PUT", url: "/api/workflows/gate", payload: { name: "Gate", inputs: { composition: "composition" }, nodes: [{ id: "review", node: "review", from: { composition: "composition" } }] } });
    expect(saved.statusCode, saved.body).toBeLessThan(300);
  });
  afterAll(async () => engine?.close());

  const live = (out: string[]): Io => ({ base, out: (l) => out.push(l), sleep: async () => undefined, fetch });

  it("starts a run, watches it park on its Review, and shows the item, each answer short", async () => {
    const out: string[] = [];
    expect(await main(["run", "start", "gate", "--input", '{"composition":{"kind":"composition","id":"short"}}'], live(out))).toBe(0);
    const id = /started run (\S+)/.exec(out[0]!)![1]!;
    out.length = 0;
    expect(await main(["runs", "watch", id], live(out))).toBe(3);
    expect(out.join("\n")).toMatch(/review@run parked/);
    expect(out.join("\n").length).toBeLessThan(2048);
    out.length = 0;
    expect(await main(["step", "show", id, "review@run"], live(out))).toBe(0);
    expect(out.join("\n").length).toBeLessThan(2048);
    expect(out.join("\n")).toContain('"state": "parked"');
    out.length = 0;
    expect(await main(["runs", "list", "--state", "parked"], live(out))).toBe(0);
    expect(out[0]).toContain(id);
  });

  it("is refused as the engine refuses: an unknown workflow, with 1", async () => {
    const out: string[] = [];
    expect(await main(["run", "start", "nope"], live(out))).toBe(1);
  });

  // The wrapper is a bash script for agents on a Mac or Linux; Windows has no program that starts it (764).
  it.skipIf(process.platform === "win32")("runs as a program: the skill's wrapper, from another folder", async () => {
    const wrapper = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../skills/homestudio-runs/scripts/homestudio");
    const { stdout } = await promisify(execFile)(wrapper, ["runs", "list"], { cwd: tmpdir(), env: { ...process.env, HOMESTUDIO_URL: base } });
    expect(stdout).toMatch(/gate/);
  });
});

describe("headline", () => {
  it("says the run in a line", () => expect(headline(brief({}) as never)).toBe("run r1 w: running (1 running; claude 1/10)"));
});
