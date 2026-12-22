import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FilmProgress } from "@homestudio/contract";
import { commandAdapter, CommandProducer } from "../src";

/** A producer's command, as a Node script that answers by its last argument. */
function fakeCommand(body: string): string[] {
  const folder = mkdtempSync(path.join(tmpdir(), "hs-command-"));
  const file = path.join(folder, "producer.mjs");
  writeFileSync(
    file,
    `import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const op = process.argv.at(-1);
const input = readFileSync(0, "utf8");
const request = input ? JSON.parse(input) : null;
const say = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
${body}
`,
  );
  return [process.execPath, file];
}

const DESCRIBE = { contract: 1, producer: "fake", commit: null, recipes: [], valueTypes: [] };

describe("CommandProducer", () => {
  it("answers describe and status from the command's last JSON line, its log ignored", async () => {
    const command = fakeCommand(`
console.log("warming up");
if (op === "describe") say(${JSON.stringify(DESCRIBE)});
if (op === "status") say({ ready: true, refusal: null, detail: null });
`);
    const producer = new CommandProducer("fake", tmpdir(), command);
    expect(await producer.describe()).toEqual(DESCRIBE);
    expect(await producer.status()).toEqual({ ready: true, refusal: null, detail: null });
  });

  it("hands check its request on stdin", async () => {
    const command = fakeCommand(`say({ ok: request.recipe === "lab", problems: [] });`);
    const producer = new CommandProducer("fake", tmpdir(), command);
    expect(await producer.check({ recipe: "lab", parameters: {} })).toEqual({ ok: true, problems: [] });
    expect(await producer.check({ recipe: "other", parameters: {} })).toEqual({ ok: false, problems: [] });
  });

  it("calls a command that won't answer not ready, saying what it wrote", async () => {
    const command = fakeCommand(`console.error("no GPU here"); process.exit(3);`);
    const status = await new CommandProducer("fake", tmpdir(), command).status();
    expect(status.ready).toBe(false);
    expect(status.refusal).toBe("not_ready");
    expect(status.detail).toContain("no GPU here");
  });

  it("refuses an answer the contract rejects", async () => {
    const command = fakeCommand(`say({ contract: 1 });`);
    await expect(new CommandProducer("fake", tmpdir(), command).describe()).rejects.toThrow(/contract rejects/);
  });

  it("films: progress lines as it goes, then its outcome", async () => {
    const command = fakeCommand(`
if (op === "status") { say({ ready: true, refusal: null, detail: null }); process.exit(0); }
say({ progress: { phase: "filming", frames: { done: 1, total: 2 } } });
mkdirSync(request.folder, { recursive: true });
const manifest = { recipe: request.recipe, parameters: request.parameters, commit: "abc", fps: 30, width: 4, height: 4, frames: 2, filmedAt: new Date().toISOString() };
writeFileSync(request.folder + "/manifest.json", JSON.stringify(manifest));
say({ outcome: { state: "done", folder: request.folder, manifest } });
`);
    const folder = path.join(mkdtempSync(path.join(tmpdir(), "hs-shot-")), "shot");
    const progress: FilmProgress[] = [];
    let handle = "";
    const outcome = await new CommandProducer("fake", tmpdir(), command).film({ recipe: "lab", parameters: { a: 1 }, folder }, (p) => progress.push(p), {
      onStarted: (h) => (handle = h),
    });
    expect(outcome.state).toBe("done");
    expect(progress).toEqual([{ phase: "filming", frames: { done: 1, total: 2 } }]);
    expect(Number(handle)).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")).recipe).toBe("lab");
  });

  it("takes a shot that landed before its command died without an outcome", async () => {
    const command = fakeCommand(`
if (op === "status") { say({ ready: true, refusal: null, detail: null }); process.exit(0); }
mkdirSync(request.folder, { recursive: true });
writeFileSync(request.folder + "/clip.mp4", "");
writeFileSync(request.folder + "/manifest.json", JSON.stringify({ recipe: "lab", parameters: {}, commit: "abc", fps: 30, width: 4, height: 4, frames: 2, filmedAt: new Date().toISOString() }));
process.exit(1);
`);
    const folder = path.join(mkdtempSync(path.join(tmpdir(), "hs-shot-")), "shot");
    expect((await new CommandProducer("fake", tmpdir(), command).film({ recipe: "lab", parameters: {}, folder })).state).toBe("done");
  });

  it("fails a film that ends without an outcome or a shot, with its log", async () => {
    const command = fakeCommand(`
if (op === "status") { say({ ready: true, refusal: null, detail: null }); process.exit(0); }
console.error("the planner panicked");
process.exit(2);
`);
    const outcome = await new CommandProducer("fake", tmpdir(), command).film({ recipe: "lab", parameters: {}, folder: path.join(tmpdir(), "nowhere-shot") });
    expect(outcome).toMatchObject({ state: "failed", code: "stage_failed" });
    expect(outcome.state === "failed" && outcome.message).toContain("the planner panicked");
  });

  it("cancels a running film by stopping its process", async () => {
    const command = fakeCommand(`
if (op === "status") { say({ ready: true, refusal: null, detail: null }); process.exit(0); }
say({ progress: { phase: "planning", frames: null } });
setInterval(() => {}, 1000);
`);
    const producer = new CommandProducer("fake", tmpdir(), command);
    let handle = "";
    const film = producer.film({ recipe: "lab", parameters: {}, folder: path.join(tmpdir(), "cancelled-shot") }, undefined, { onStarted: (h) => (handle = h) });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await producer.status()).refusal).toBe("filming");
    expect(await producer.cancel(handle)).toBe("Stopped the film.");
    expect(await film).toMatchObject({ state: "failed", code: "stage_failed" });
  });
});

describe("commandAdapter", () => {
  it("needs a command", async () => {
    const base = { id: "x", name: "x", path: tmpdir(), adapter: "command", shotsDir: tmpdir(), module: null };
    expect(() => commandAdapter().create({ ...base, settings: {} })).toThrow(/needs a "command"/);
    const folder = mkdtempSync(path.join(tmpdir(), "hs-cmd-"));
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "p.mjs"), `process.stdout.write(JSON.stringify({ ready: true, refusal: null, detail: null }) + "\\n");`);
    const producer = commandAdapter().create({ ...base, path: folder, settings: { command: [process.execPath, "p.mjs"] } });
    expect(await producer.status()).toEqual({ ready: true, refusal: null, detail: null });
  });
});

describe("a film left by an engine that restarted", () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const slow = () => fakeCommand(`if (op === "status") say({ ready: true, refusal: null, detail: null });
if (op === "film") { say({ progress: { phase: "x" } }); setInterval(() => {}, 1000); }`);
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 50));
  };

  it("is stopped by its handle from a new producer, and by close from the one that started it", async () => {
    const command = slow();
    const first = new CommandProducer("fake", tmpdir(), command);
    let handle = "";
    const film = first.film({ recipe: "r", parameters: {}, folder: tmpdir() }, undefined, { onStarted: (h) => (handle = h) });
    await until(() => handle !== "");
    const pid = Number(handle);
    expect(alive(pid)).toBe(true);
    // The engine restarted: a producer that never started it is asked to stop it.
    const second = new CommandProducer("fake", tmpdir(), command);
    expect(await second.cancel(handle)).toMatch(/Stopped/);
    await film;
    await until(() => !alive(pid));
    expect(alive(pid)).toBe(false);

    let again = "";
    const next = first.film({ recipe: "r", parameters: {}, folder: tmpdir() }, undefined, { onStarted: (h) => (again = h) });
    await until(() => again !== "");
    first.close();
    await next;
    await until(() => !alive(Number(again)));
    expect(alive(Number(again))).toBe(false);
  }, 30_000);

  it("leaves a process that is not its program alone", async () => {
    const producer = new CommandProducer("fake", tmpdir(), ["definitely-not-node-xyz"]);
    expect(await producer.cancel(String(process.pid))).toBe("That film isn't running.");
    expect(alive(process.pid)).toBe(true);
  });

  it("runs the check of a producer whose command is a launcher on the PATH, a .cmd on Windows (640)", async () => {
    // What `pnpm`, `npx` and a package's own command are on Windows: a .cmd that hands its arguments to node. Node can't
    // start one without a shell, so a Mac-written `["pnpm", "tsx", "producer.ts"]` failed its check there. A folder with
    // a space and an argument with cmd's own characters prove the quoting too.
    const [node, script] = fakeCommand(`say({ ok: process.argv.at(-2) === "a & b (c)", problems: [] });`);
    const bin = mkdtempSync(path.join(tmpdir(), "hs launcher "));
    if (process.platform === "win32") writeFileSync(path.join(bin, "hs-fake-producer.cmd"), `@"${node}" "${script}" %*\r\n`);
    else {
      writeFileSync(path.join(bin, "hs-fake-producer"), `#!/bin/sh\nexec "${node}" "${script}" "$@"\n`);
      chmodSync(path.join(bin, "hs-fake-producer"), 0o755);
    }
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    const before = process.env[key];
    process.env[key] = `${bin}${path.delimiter}${before ?? ""}`;
    try {
      const producer = new CommandProducer("fake", tmpdir(), ["hs-fake-producer", "a & b (c)"]);
      expect(await producer.check({ recipe: "lab", parameters: {} })).toEqual({ ok: true, problems: [] });
    } finally {
      process.env[key] = before;
    }
  });
});
