import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COMPOSE_TOOLS, composePrompt } from "../src/agent/compose";
import { HYPERFRAMES_CLI, HYPERFRAMES_NPX } from "../src/compositions/check";
import { hyperframesBin } from "../src/hyperframes-cli";
import { hyperframesRenderer } from "../src/renders";

const require = createRequire(import.meta.url);
// By path: the sdk and the studio server do not export their package.json.
const versionOf = (name: string) => (JSON.parse(readFileSync(path.join(__dirname, "../node_modules", name, "package.json"), "utf8")) as { version: string }).version;

describe("the one HyperFrames CLI", () => {
  it("is the version of the installed core, the sdk and the studio's packages", () => {
    expect(HYPERFRAMES_CLI).toBe(`hyperframes@${versionOf("@hyperframes/core")}`);
    expect(versionOf("@hyperframes/sdk")).toBe(versionOf("@hyperframes/core"));
    expect(versionOf("@hyperframes/studio-server")).toBe(versionOf("@hyperframes/core"));
    const dependencies = JSON.parse(readFileSync(path.join(__dirname, "../package.json"), "utf8")).dependencies as Record<string, string>;
    expect(dependencies["@hyperframes/core"]).toBe(versionOf("@hyperframes/core"));
  });

  it("is the installed package, started with the running node: no npx, nothing fetched", () => {
    expect(versionOf("hyperframes")).toBe(versionOf("@hyperframes/core"));
    expect(path.isAbsolute(hyperframesBin())).toBe(true);
    expect(readFileSync(hyperframesBin(), "utf8").length).toBeGreaterThan(0);
  });

  it("is what the renderer records, with no pin of its own", () => {
    expect(hyperframesRenderer().version).toBe(HYPERFRAMES_CLI.replace("hyperframes@", ""));
  });

  it("is what a compose session is allowed to run, and told to run", () => {
    const rules = COMPOSE_TOOLS.allowed.filter((rule) => rule.startsWith("Bash("));
    expect(rules.sort()).toEqual(["add", "catalog", "check", "lint", "snapshot", "timeline"].map((command) => `Bash(${HYPERFRAMES_NPX} ${command}:*)`));
    expect(HYPERFRAMES_NPX).toBe(`${process.execPath} ${hyperframesBin()}`);
    // A rule is a prefix of the command line: every command a prompt tells a session to type must start with one.
    const allowed = rules.map((rule) => rule.slice("Bash(".length, -":*)".length));
    const typed = (text: string) => [...text.matchAll(new RegExp(`\`(${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} [^\`]*)\``, "g"))].map((m) => m[1]!.replace(/ <command>$/, " check"));
    const compose = composePrompt({ composition: "c", brief: "b" } as never);
    const commands = typed(compose).filter((c) => c.includes("hyperframes"));
    expect(commands.length).toBeGreaterThan(0);
    for (const c of commands) expect(allowed.some((prefix) => c.startsWith(prefix)), c).toBe(true);
  });
});
