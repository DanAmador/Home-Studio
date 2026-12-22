import { writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CompositionHistory, CompositionLines, RenderRecord, WorkflowRun } from "@homestudio/contract/api";
import type { AgentSessions, AgentTurn } from "../src/agent/session";
import { resolveConfig } from "../src/config";
import type { Renderer } from "../src/renders";
import { createEngine, type Engine } from "../src/server";
import { BUILTIN_WORKFLOWS } from "../src/workflows/builtins";
import type { Ask, CallTool, Ref, RunContext } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { run as translate, TRANSLATE_ANSWER, TRANSLATE_PROMPT } from "../src/workflows/nodes/translate";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * The Translate node (speaks-languages 385, ADR 0008): its run alone on a composition the tools here keep and a stub Claude, then the
 * Translate and export built-in on a real engine over a throwaway store, its Claude a stub and its renderer a fake: the run fills
 * Spanish, each line it wrote is in its output and in the composition's history as the run's, and once Review is approved the render
 * leaves one export per language. The real CLI is never called.
 */

type Kept = { src: string; id: string; label: string; text: Record<string, string> };
/** A composition's languages and lines as `add_language`, `lines` and `set_line` keep them, and each call made. */
function composition(languages: string[], lines: Kept[]) {
  const calls: [string, Record<string, unknown>][] = [];
  const call: CallTool = async (tool, args) => {
    calls.push([tool, args]);
    if (tool === "add_language") return void languages.push(String(args.language));
    if (tool === "lines") return { languages: [...languages], lines: lines.map((l) => ({ ...l, element: null, kind: "caption", text: { ...l.text }, missing: languages.slice(1).filter((x) => !l.text[x]) })), missing: {} } satisfies CompositionLines;
    if (tool === "set_line") return void (lines.find((l) => l.src === args.src && l.id === args.id)!.text[String(args.language)] = String(args.text));
    throw new Error(`No tool "${tool}".`);
  };
  return { call, calls, tools: () => calls.map(([t]) => t), lines };
}
const FILM = (): Kept[] => [
  { src: "compositions/alpha.html", id: "hf-1", label: "Caption", text: { en: "Open Section View in Acme" } },
  { src: "compositions/end.html", id: "hf-2", label: "Sub", text: { en: "Eight planes\nper step" } },
  { src: "compositions/end.html", id: "#end-call", label: "Call", text: { en: "Try it", es: "Pruébalo" } },
];
/** A stub Claude answering `answer`, and the prompts it was asked. */
function claude(answer: unknown) {
  const asked: { prompt: string; schema: object }[] = [];
  const ask: Ask = async (prompt, schema) => {
    asked.push({ prompt, schema });
    return typeof answer === "string" ? { ok: false, error: answer } : { ok: true, output: answer };
  };
  return { ask, asked };
}
const film: Ref = { kind: "composition", id: "film" };
const ctx = (call: CallTool, ask: Ask | null): RunContext => ({ call, ask, file: async () => "" });

describe("the translate node's run", () => {
  it("adds the language, asks Claude once for the lines empty in it, writes each, and lists each line it wrote", async () => {
    const c = composition(["en"], FILM());
    c.lines[2]!.text = { en: "Try it" };
    const stub = claude({ lines: [{ line: 1, text: "Abre Section View en Acme" }, { line: 2, text: "Ocho <b>planos</b><br>por paso" }, { line: 3, text: "Pruébalo" }] });
    const out = await translate({ composition: film }, { language: "ES", prompt: TRANSLATE_PROMPT }, ctx(c.call, stub.ask));
    expect(c.tools()).toEqual(["lines", "add_language", "lines", "set_line", "set_line", "set_line"]);
    expect(c.calls[1]![1]).toEqual({ name: "film", language: "es" });
    expect(stub.asked).toHaveLength(1);
    expect(stub.asked[0]!.schema).toBe(TRANSLATE_ANSWER);
    const prompt = stub.asked[0]!.prompt;
    expect(prompt).toContain("from en into es");
    expect(prompt).toContain("Acme or Section View");
    expect(prompt).toContain('1. (Caption) "Open Section View in Acme"\n2. (Sub) "Eight planes\\nper step"\n3. (Call) "Try it"');
    expect(prompt).not.toMatch(/\{(from|language|lines)\}/);
    // Markup in the answer is dropped (a line in another language is words), its line break kept.
    expect(c.lines.map((l) => l.text.es)).toEqual(["Abre Section View en Acme", "Ocho planos\npor paso", "Pruébalo"]);
    expect(out.composition).toEqual({
      ...film,
      data: {
        language: "es",
        written: [
          { src: "compositions/alpha.html", id: "hf-1", label: "Caption", from: "Open Section View in Acme", text: "Abre Section View en Acme" },
          { src: "compositions/end.html", id: "hf-2", label: "Sub", from: "Eight planes\nper step", text: "Ocho planos\npor paso" },
          { src: "compositions/end.html", id: "#end-call", label: "Call", from: "Try it", text: "Pruébalo" },
        ],
      },
    });
  });

  it("leaves a line already written in the language as it is, and asks nothing once none is empty", async () => {
    const c = composition(["en", "es"], FILM());
    const stub = claude({ lines: [{ line: 1, text: "Abre Section View en Acme" }, { line: 2, text: "Ocho planos" }] });
    await translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, stub.ask));
    expect(stub.asked[0]!.prompt).not.toContain("Try it");
    expect(c.lines[2]!.text.es).toBe("Pruébalo");
    expect(c.tools()).toEqual(["lines", "set_line", "set_line"]);
    const again = await translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, stub.ask));
    expect(stub.asked).toHaveLength(1);
    expect((again.composition as Ref).data).toEqual({ language: "es", written: [] });
  });

  it("with an empty prompt only adds the language; with a prompt and no agent says so; into its own language does nothing", async () => {
    const c = composition(["en"], FILM());
    const stub = claude({ lines: [] });
    expect(((await translate({ composition: film }, { language: "es", prompt: "" }, ctx(c.call, stub.ask))).composition as Ref).data).toEqual({ language: "es", written: [] });
    expect(c.tools()).toEqual(["lines", "add_language", "lines"]);
    expect(stub.asked).toHaveLength(0);
    await expect(translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, null))).rejects.toThrow("no agent is configured");
    const own = composition(["en"], FILM());
    expect(((await translate({ composition: film }, { language: "en", prompt: TRANSLATE_PROMPT }, ctx(own.call, stub.ask))).composition as Ref).data).toEqual({ language: "en", written: [] });
    expect(own.tools()).toEqual(["lines"]);
    await expect(translate({ composition: film }, { prompt: TRANSLATE_PROMPT }, ctx(own.call, stub.ask))).rejects.toThrow("Say the language");
  });

  it("lists a line Claude left out, which stays empty; fails with Claude's words when it wrote none, or when the turn failed", async () => {
    const c = composition(["en", "es"], FILM());
    const some = await translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, claude({ lines: [{ line: 2, text: "Ocho planos" }, { line: 9, text: "nada" }] }).ask));
    expect((some.composition as Ref).data).toMatchObject({ written: [{ id: "hf-2", text: "Ocho planos" }], left: ["compositions/alpha.html#hf-1"] });
    expect(c.lines[0]!.text.es).toBeUndefined();
    await expect(translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, claude({ lines: [{ line: 1, text: " <i></i> " }] }).ask))).rejects.toThrow("Claude wrote none of the 1 lines in es");
    await expect(translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, claude({ picks: [] }).ask))).rejects.toThrow("isn't a list of lines");
    await expect(translate({ composition: film }, { language: "es", prompt: TRANSLATE_PROMPT }, ctx(c.call, claude("timed out").ask))).rejects.toThrow("Claude's translation into es failed: timed out");
  });

  it("is an agent step that takes and makes a composition, its language required and its prompt the default", () => {
    const node = BUILTINS.find((n) => n.id === "translate")!;
    expect(node).toMatchObject({ lane: "agent", tool: null, cache: false });
    expect([node.takes.map((p) => p.kind), node.makes.map((p) => p.kind)]).toEqual([["composition"], ["composition"]]);
    expect(node.params).toMatchObject({ required: ["language"], properties: { prompt: { default: TRANSLATE_PROMPT } } });
  });
});

describe("the Translate and export built-in, on an engine", () => {
  let engine: Engine;
  const rendered: string[] = [];
  const renderer: Renderer = {
    version: "0.8.82",
    render: async (_folder, entry, output) => {
      rendered.push(entry);
      await writeFile(output, "mp4");
    },
  };
  const turns: AgentTurn[] = [];
  // Claude, stubbed: each line listed comes back "es: <its words>".
  const sessions: AgentSessions = {
    model: "stub",
    resumeCommand: () => "",
    run: async (turn) => {
      turns.push(turn);
      const lines = [...turn.prompt.matchAll(/^(\d+)\. \([^)]*\) (".*")$/gm)].map((m) => ({ line: Number(m[1]), text: `es: ${JSON.parse(m[2]!) as string}` }));
      return { ok: true, output: { lines } };
    },
  };
  const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
  const runOf = async (id: string) => (await call("GET", `/api/workflow-runs/${id}`)).json() as WorkflowRun;

  beforeAll(async () => {
    const made = await makeProducer();
    const store = await makeStore();
    const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, renderer, agent: sessions });
    expect((await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
    const cue = { id: "alpha-caption", kind: "caption", start: 0, duration: 0.1, text: "Open Section View", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom" };
    expect((await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue })).statusCode).toBe(200);
  });
  afterAll(() => engine.close());

  it("ships as translate, review, then render, its language asked at Run, and checks clean", async () => {
    const w = BUILTIN_WORKFLOWS.find((x) => x.id === "translate-and-export")!;
    expect(w).toMatchObject({ name: "Translate and export", builtin: true, inputs: { composition: "composition", language: "text" } });
    expect(w.nodes.map((n) => [n.id, n.node])).toEqual([["translate", "translate"], ["review", "review"], ["render", "render"]]);
    expect(w.nodes[0]).toEqual({ id: "translate", node: "translate", from: { composition: "composition", language: "language" } });
    expect((await call("POST", "/api/workflows/check", w)).json()).toMatchObject({ ok: true, problems: [] });
    const plan = (await call("POST", "/api/workflows/translate-and-export/plan", { input: { composition: { kind: "composition", id: "first" }, language: { kind: "text", id: "es" } } })).json() as { items: { node: string }[]; claude: { calls: number } };
    expect(plan.items.map((i) => i.node)).toEqual(["translate", "review", "render"]);
    expect(plan.claude.calls).toBe(1);
  });

  it("fills Spanish as the run's changes, shows each line it wrote, and once approved leaves an export in each language", async () => {
    const input = { composition: { kind: "composition", id: "first" } };
    expect((await call("POST", "/api/workflows/translate-and-export/run", { input })).json()).toMatchObject({ problems: ["input.language: the run needs a text."] });
    const started = await call("POST", "/api/workflows/translate-and-export/run", { input: { ...input, language: { kind: "text", id: "es" } } });
    expect(started.statusCode, started.body).toBe(202);
    const id = (started.json() as WorkflowRun).id;
    await vi.waitFor(async () => expect((await runOf(id)).items.find((i) => i.node === "review")?.state).toBe("parked"), { timeout: 10_000 });
    const run = await runOf(id);
    const item = run.items.find((i) => i.node === "translate")!;
    expect(item.state, item.error).toBe("done");
    expect(turns).toHaveLength(1);
    expect((item.outputs!.composition as Ref).data).toEqual({ language: "es", written: [{ src: "compositions/alpha.html", id: expect.stringMatching(/^hf-/), label: "Caption", from: "Open Section View", text: "es: Open Section View" }] });
    const lines = (await call("GET", "/api/compositions/first/lines")).json() as CompositionLines;
    expect(lines).toMatchObject({ languages: ["en", "es"], missing: { es: 0 } });
    expect(lines.lines[0]!.text).toEqual({ en: "Open Section View", es: "es: Open Section View" });
    // The language and the line are each one change, made by the run's translate item.
    const history = (await call("GET", "/api/compositions/first/history")).json() as CompositionHistory;
    const made = history.entries.slice(-2).map((e) => e.madeBy);
    expect(made).toEqual([
      expect.objectContaining({ by: "run", tool: "add_language", run: id, item: item.id, node: "translate@1.0.1" }),
      expect.objectContaining({ by: "run", tool: "set_line", run: id, item: item.id, node: "translate@1.0.1" }),
    ]);

    const review = run.items.find((i) => i.node === "review")!;
    expect((await call("POST", `/api/workflow-runs/${id}/continue`, { item: review.id })).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await runOf(id)).state).toBe("done"), { timeout: 10_000 });
    const renders = (await runOf(id)).items.find((i) => i.node === "render")!.outputs!.render as Ref[];
    expect(renders.map((r) => r.data!.format)).toEqual(["16x9.en", "16x9.es"]);
    await vi.waitFor(async () => expect(((await call("GET", "/api/renders?composition=first")).json() as RenderRecord[]).map((r) => r.format).sort()).toEqual(["16x9.en", "16x9.es"]), { timeout: 10_000 });
    expect(rendered.sort()).toEqual(["index.16x9.en.html", "index.16x9.es.html"]);
  }, 30_000);
});
