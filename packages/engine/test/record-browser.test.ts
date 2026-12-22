import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckRequest, CheckResponse, DescribeResponse, Producer, RecordOutcome, RecordProgress, RecordRequest, Recorder } from "@homestudio/contract";
import type { RecordRun } from "@homestudio/contract/api";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Recording a web app end to end through the engine (HomeStudio#728). The producer here is a folder
 * of saved films (`films/*.film.json`, as a browser producer reads them, #727) and a scripted
 * recorder that writes one on Done, as the Composer's recorder does for a person. The engine's
 * Record route runs it, and the next describe lists the film as a recipe; a check on it with no
 * parameters is ok (the dry film), and one whose schedule names a verb the provider hasn't is not.
 */

const INJECT_PORT = 80;
const VERBS = ["open-sample", "create-step"];

let folder: string;
let engine: Engine;

/** The film a person's session makes: what `homestudio/record.ts` writes beside the others. */
const filmOf = (about: string, verb = "create-step") => ({ about, start: { place: "composer" }, schedule: [{ t: 0.5, do: verb, who: "Wing" }] });

/** The producer's own side of the folder: recipes are its films, and a check reads a film's verbs against the provider's. */
class FilmFolderProducer extends FakeProducer {
  constructor(private readonly dir: string) {
    super({ active: 0, peak: 0, log: [] }, "composer");
  }

  private async saved(): Promise<Record<string, { about: string; schedule: { do: string }[] }>> {
    const names = (await readdir(this.dir)).filter((n) => n.endsWith(".film.json"));
    return Object.fromEntries(await Promise.all(names.map(async (n) => [n.replace(/\.film\.json$/, ""), JSON.parse(await readFile(path.join(this.dir, n), "utf8"))])));
  }

  override describe = async (): Promise<never> =>
    ({
      contract: 1,
      producer: "composer",
      commit: null,
      recipes: Object.entries(await this.saved()).map(([name, f]) => ({ name, about: f.about, needs: { ui: false, stage: null }, parameters: [] })),
      valueTypes: [],
    }) as never;

  override async check(request: CheckRequest): Promise<CheckResponse> {
    const film = (await this.saved())[request.recipe];
    if (!film) return { ok: false, problems: [{ code: "unknown_recipe", message: `No recipe ${request.recipe}.` }] } as never;
    const bad = film.schedule.filter((a) => !VERBS.includes(a.do));
    return bad.length === 0 ? { ok: true, problems: [] } : ({ ok: false, problems: bad.map((a) => ({ code: "bad_value", message: `The provider has no verb "${a.do}".` })) } as never);
  }

  recorded: RecordRequest[] = [];
  /** The scripted recorder: it plays one clip with a moment, and on Done writes the film its session made. */
  recorder = (): Recorder => ({
    record: async (request: RecordRequest, onProgress?: (p: RecordProgress) => void): Promise<RecordOutcome> => {
      this.recorded.push(request);
      onProgress?.({ type: "recording" });
      onProgress?.({ type: "clip", clip: "clip-1" });
      onProgress?.({ type: "moment", name: "step" });
      onProgress?.({ type: "stopped", clip: "clip-1", title: "Make a step" });
      const verb = request.script === "bad" ? "no-such-verb" : "create-step";
      await writeFile(path.join(this.dir, `${request.name}.film.json`), JSON.stringify(filmOf(request.about ?? "", verb)));
      return { state: "done", performance: `${request.name}.film.json`, recipe: request.name, clips: 1 };
    },
  });
}

let producer: FilmFolderProducer;

beforeEach(async () => {
  const made = await makeProducer();
  folder = await mkdtemp(path.join(tmpdir(), "hs-record-browser-"));
  await mkdir(folder, { recursive: true });
  producer = new FilmFolderProducer(folder);
  const config = resolveConfig({ port: INJECT_PORT, store: await makeStore(), producers: [{ id: "composer", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, {
    HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg",
  });
  engine = await createEngine({ config, adapters: { fake: { create: () => producer as Producer } }, commitOf: async () => null });
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });
const recipes = async () => {
  const res = await call("GET", "/api/recipes?producer=composer");
  if (res.statusCode !== 200) throw new Error(`${res.statusCode} ${res.body}`);
  return (res.json() as DescribeResponse).recipes.map((r) => r.name);
};
const finished = async () => {
  await vi.waitFor(async () => expect(((await call("GET", "/api/producers/composer/record")).json() as RecordRun).state).not.toBe("recording"));
  return (await call("GET", "/api/producers/composer/record")).json() as RecordRun;
};

describe("recording the Composer through the engine", () => {
  it("records a session, lists its film as a recipe, and a dry film of it is ok", async () => {
    expect(await recipes()).toEqual([]);
    const started = await call("POST", "/api/producers/composer/record", { name: "make-a-step", about: "Makes a step.", script: "quick", start: { place: "composer" } });
    expect(started.statusCode).toBe(202);
    const run = await finished();
    expect(run).toMatchObject({ state: "done", moments: ["step"], clips: [{ name: "clip-1", title: "Make a step", recording: false }], outcome: { state: "done", recipe: "make-a-step" } });
    expect(producer.recorded).toEqual([{ name: "make-a-step", about: "Makes a step.", script: "quick", start: { place: "composer" } }]);

    // The next describe is asked again, so the recipe the recording wrote is there.
    expect(await recipes()).toEqual(["make-a-step"]);
    const check = await call("POST", "/api/check", { producer: "composer", recipe: "make-a-step", parameters: {} });
    expect(check.json()).toEqual({ ok: true, problems: [] });
  });

  it("is a tool for an agent too: `record`, then `record_status`, then the same recipe checks ok", async () => {
    const tools = new Map(engine.operations.tools(true).map((t) => [t.name, t]));
    const run = (name: string, args: Record<string, unknown>) => tools.get(name)!.call(args, `localhost:${INJECT_PORT}`);
    expect((await run("record", { id: "composer", name: "by-agent", script: "quick" })).status).toBe(202);
    await vi.waitFor(async () => expect((await run("record_status", { id: "composer" })).body).toMatchObject({ state: "done" }));
    expect(await recipes()).toEqual(["by-agent"]);
  });

  it("says a film that names a verb the provider hasn't is not ok, so a bad recording can't be filmed unseen", async () => {
    await call("POST", "/api/producers/composer/record", { name: "bad-one", script: "bad" });
    await finished();
    const check = (await call("POST", "/api/check", { producer: "composer", recipe: "bad-one", parameters: {} })).json() as CheckResponse;
    expect(check.ok).toBe(false);
    expect(check.problems[0]!.message).toContain("no-such-verb");
  });
});
