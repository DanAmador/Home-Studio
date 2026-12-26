import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrandKit, NodesAnswer, ProducerSummary, ProjectsAnswer, Workflow, WorkflowNode } from "@homestudio/contract/api";
import { loadConfiguration, useConfiguration } from "../src/configuration";
import { resolveConfig } from "../src/config";
import { createEngine } from "../src/server";
import { FakeProducer } from "./fake-producer";

/**
 * Cross-configuration isolation sweep (638): every offered surface of Acme and Comedian is inspected
 * against its `forbiddenWords` list so no stray word from another configuration leaks onto any screen.
 */
const cleanup: string[] = [];
afterEach(async () => {
  useConfiguration(null);
  for (const d of cleanup.splice(0)) await rm(d, { recursive: true, force: true });
});

async function collectHits(configuration: string, more: string[] = []) {
  const store = await mkdtemp(path.join(tmpdir(), "hs-sweep-"));
  const unity = await mkdtemp(path.join(tmpdir(), "hs-unity-"));
  const web = await mkdtemp(path.join(tmpdir(), "hs-web-"));
  cleanup.push(store, unity, web);
  const config = resolveConfig(
    {
      port: 80,
      store,
      configuration,
      producers: [
        { id: "game-pc", adapter: "unity", path: unity, shotsDir: unity },
        { id: "app-browser", adapter: "browser", url: "http://127.0.0.1:9999", shotsDir: web },
      ],
    },
    store,
    { HOMESTUDIO_FFMPEG: "ffmpeg", HOMESTUDIO_CONFIGURATION_FIXED: "1", HOMESTUDIO_PLUGINS: process.env.HOMESTUDIO_PLUGINS },
  );
  const words = [...(config.configuration?.forbiddenWords ?? []), ...more];
  const fake = (p: { id: string }) => new FakeProducer({ active: 0, peak: 0, log: [] }, p.id);
  const engine = await createEngine({ config, adapters: { browser: { create: fake }, unity: { create: fake } }, commitOf: async () => null });
  try {
    const get = async <T>(url: string) => (await engine.app.inject({ method: "GET", url })).json() as T;
    const [conf, projects, workflows, nodesAns, producers, brands, connections, preps] = await Promise.all([
      get<Record<string, unknown>>("/api/configuration"),
      get<ProjectsAnswer>("/api/projects-list"),
      get<Workflow[]>("/api/workflows"),
      get<NodesAnswer>("/api/nodes"),
      get<ProducerSummary[]>("/api/producers"),
      get<{ brands: BrandKit[] }>("/api/brands"),
      get<{ youtube?: { state: string } }>("/api/connections"),
      get<{ preps: { id: string; name: string; about?: string }[] }>("/api/preps"),
    ]);

    const visibleWorkflows = workflows.filter((w) => !w.hidden);
    const visibleNodes: WorkflowNode[] = nodesAns.nodes.filter((n) => !n.hidden);

    const surfaces: [string, unknown][] = [
      ["configuration", conf],
      ["projects", projects.projects],
      ["workflows", visibleWorkflows.map((w) => ({ id: w.id, name: w.name, summary: w.summary, presets: w.presets?.map((p) => ({ id: p.id, name: p.name, summary: p.summary })) }))],
      ["nodes", visibleNodes.map((n) => ({ id: n.id, name: n.name, summary: n.summary, about: n.about, takes: n.takes, makes: n.makes }))],
      ["producers", producers],
      ["brands", brands.brands],
      ["connections", connections],
      ["preps", preps.preps],
    ];

    const hits: { surface: string; word: string; excerpt: string }[] = [];
    for (const [surface, data] of surfaces) {
      const text = JSON.stringify(data);
      for (const word of words) {
        const re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
        const m = re.exec(text);
        if (m) {
          const i = Math.max(0, m.index - 25);
          hits.push({ surface, word, excerpt: text.slice(i, i + 70) });
        }
      }
    }
    return { hits, wordsCount: words.length };
  } finally {
    await engine.close();
  }
}

describe("cross-configuration isolation sweep (638)", () => {
  it("Acme, Comedian, the editor and Game show zero words from the other configurations", async () => {
    for (const id of ["acme", "comedian", "editor", "game"]) {
      // Comedian and the editor ship, so their own lists can't name a company a plug-in brings; the test's made-up one stands in for it.
      const { hits, wordsCount } = await collectHits(id, id === "comedian" || id === "editor" ? ["acme"] : []);
      expect(wordsCount).toBeGreaterThan(0);
      expect(hits, `Unexpected words in ${id}: ${JSON.stringify(hits, null, 2)}`).toEqual([]);
    }
  });

  it("fails on purpose when a comedy step is injected into Acme", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-sweep-tainted-"));
    cleanup.push(dir);
    const raw = JSON.parse(await readFile(path.join(loadConfiguration("acme").folder, "configuration.json"), "utf8")) as {
      parts: { steps: string[] };
      [k: string]: unknown;
    };
    await mkdir(path.join(dir, "brand-kits"));
    await writeFile(path.join(dir, "brand-kits", "acme.json"), await readFile(path.join(loadConfiguration("acme").folder, "brand-kits", "acme.json"), "utf8"));
    await writeFile(
      path.join(dir, "configuration.json"),
      JSON.stringify({ ...raw, id: "acme-tainted", parts: { ...raw.parts, steps: [...raw.parts.steps, "check-joke"] } }),
    );
    const { hits } = await collectHits(dir);
    expect(hits.some((h) => h.surface === "nodes" && /joke|laugh/i.test(h.word))).toBe(true);
  });
});
