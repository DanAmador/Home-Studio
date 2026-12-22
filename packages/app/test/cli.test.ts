import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { exitCodeOf, parseArgs, progressLine, USAGE, UsageError } from "../src/cli";

const folder = "/abs/video/shots/cover";

/** What parseArgs refuses `argv` with: the UsageError's message, its problem then the usage. */
function refusal(argv: string[]): string {
  try {
    parseArgs(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error(`parseArgs took ${JSON.stringify(argv)}.`);
}

describe("parseArgs", () => {
  it.each(["describe", "catalog", "status"] as const)("parses %s with no producer", (op) => {
    expect(parseArgs([op])).toEqual({ op, producer: null });
  });

  it("takes the producer by id", () => {
    expect(parseArgs(["status", "--producer", "arcade"])).toEqual({ op: "status", producer: "arcade" });
  });

  it("parses check with its recipe and parameters", () => {
    expect(parseArgs(["check", "--recipe", "cover", "--params", '{"seconds":2,"weapon":{"item":"Bat"}}'])).toEqual({
      op: "check",
      producer: null,
      recipe: "cover",
      parameters: { seconds: 2, weapon: { item: "Bat" } },
    });
  });

  it("defaults the parameters to an empty object", () => {
    expect(parseArgs(["check", "--recipe", "cover"])).toMatchObject({ parameters: {} });
  });

  it("parses film with its folder", () => {
    expect(parseArgs(["film", "--producer", "arcade", "--recipe", "cover", "--params", '{"seconds":2}', "--folder", folder])).toEqual({
      op: "film",
      producer: "arcade",
      recipe: "cover",
      parameters: { seconds: 2 },
      folder,
    });
  });

  it("accepts --flag=value", () => {
    expect(parseArgs(["film", `--recipe=cover`, `--folder=${folder}`])).toMatchObject({ recipe: "cover", folder });
  });

  it("rejects an unknown op, naming it and the usage", () => {
    expect(() => parseArgs(["record"])).toThrow(/Unknown operation "record"[\s\S]*usage: hs <describe\|catalog\|check\|film\|status>/);
  });

  it("rejects no op", () => {
    expect(refusal([])).toBe(`No operation given.\n${USAGE}`);
  });

  it("shows every op in the usage", () => {
    expect(USAGE).toBe("usage: hs <describe|catalog|check|film|status> [--producer <id>] [--recipe <name>] [--params '<json object>'] [--folder <absolute path>]");
  });

  it("rejects a second op", () => {
    expect(() => parseArgs(["status", "film"])).toThrow(/One operation/);
  });

  it("rejects an unknown flag, naming it", () => {
    const message = refusal(["status", "--port", "1"]);
    expect(message.startsWith("Unknown option '--port'.")).toBe(true);
    expect(message.endsWith(`\n${USAGE}`)).toBe(true);
  });

  it("rejects --recipe given no value, at the end or before another flag", () => {
    const missing = refusal(["check", "--recipe"]);
    expect(missing).toBe(`Option '--recipe <value>' argument missing\n${USAGE}`);
    const ambiguous = refusal(["film", "--recipe", "--folder", folder]);
    expect(ambiguous.startsWith("Option '--recipe' argument is ambiguous.")).toBe(true);
    expect(ambiguous.endsWith(`\n${USAGE}`)).toBe(true);
  });

  it("rejects an empty --recipe as no recipe", () => {
    expect(refusal(["check", "--recipe="])).toBe(`check needs --recipe.\n${USAGE}`);
    expect(refusal(["film", "--recipe", "", "--folder", folder])).toBe(`film needs --recipe.\n${USAGE}`);
  });

  it("rejects invalid JSON parameters", () => {
    expect(() => parseArgs(["check", "--recipe", "cover", "--params", "{seconds:2"])).toThrow(/--params is not valid JSON/);
  });

  it.each(["[1,2]", "null", "3", '"cover"'])("rejects parameters that are not a JSON object: %s", (params) => {
    expect(() => parseArgs(["check", "--recipe", "cover", "--params", params])).toThrow(/--params must be a JSON object/);
  });

  it("rejects check and film without a recipe", () => {
    expect(() => parseArgs(["check"])).toThrow(/check needs --recipe/);
    expect(() => parseArgs(["film", "--folder", folder])).toThrow(/film needs --recipe/);
  });

  it("rejects film without a folder", () => {
    expect(() => parseArgs(["film", "--recipe", "cover"])).toThrow(/film needs --folder/);
  });

  it("rejects film with a relative folder", () => {
    expect(() => parseArgs(["film", "--recipe", "cover", "--folder", "video/shots/cover"])).toThrow(/--folder must be an absolute path/);
  });
});

describe("progressLine", () => {
  it("shows the phase with its frames", () => {
    expect(progressLine({ phase: "filming", frames: { done: 120, total: 300 } })).toBe("filming 120/300 frames");
  });

  it("shows the phase alone until the total is known", () => {
    expect(progressLine({ phase: "staging", frames: null })).toBe("staging");
  });

  it("treats a total of 0 as not known yet", () => {
    expect(progressLine({ phase: "staging", frames: { done: 0, total: 0 } })).toBe("staging");
  });
});

describe("running as hs", () => {
  const engine = fileURLToPath(new URL("..", import.meta.url));
  const cli = path.join(engine, "src", "cli.ts");
  const linked = mkdtemp(path.join(tmpdir(), "homestudio-hs-"));
  afterAll(async () => rm(await linked, { recursive: true, force: true }));

  /** Runs the CLI with no arguments, which is a usage error (exit 2) if it runs at all. */
  const run = (script: string) =>
    promisify(execFile)(process.execPath, ["--import", "tsx", script], { cwd: engine }).then(
      () => ({ code: 0, stderr: "" }),
      (e: { code: number; stderr: string }) => ({ code: e.code, stderr: e.stderr }),
    );

  it("runs from its own path", async () => {
    expect(await run(cli)).toMatchObject({ code: 2, stderr: expect.stringContaining("No operation given.") });
  }, 30_000); // a cold tsx start took past 5 s on the Windows runner (764)

  it("runs from a symlink to it, which Node resolves to the real file before argv[1] says so", async () => {
    const link = path.join(await linked, "hs.ts");
    await symlink(cli, link);
    expect(await run(link)).toMatchObject({ code: 2, stderr: expect.stringContaining("No operation given.") });
  }, 30_000); // a cold tsx start took past 5 s on the Windows runner (764)
});

describe("exitCodeOf", () => {
  it("is 1 for a film that failed or was refused, 0 for one that came out, and 0 for every other answer", () => {
    expect(exitCodeOf("film", { state: "failed", code: "bad_value", problems: [] })).toBe(1);
    expect(exitCodeOf("film", { state: "refused", code: "busy", message: "The Editor is in Play." })).toBe(1);
    expect(exitCodeOf("film", { state: "done", folder })).toBe(0);
    expect(exitCodeOf("film", { state: "verified" })).toBe(0);
    expect(exitCodeOf("check", { ok: false, problems: [] })).toBe(0);
    expect(exitCodeOf("status", { ready: false })).toBe(0);
  });
});
