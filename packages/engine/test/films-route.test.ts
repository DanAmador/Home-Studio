import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../src/config";
import { FilmQueue, FilmRequestError } from "../src/films";
import { QueueFiles } from "../src/queue-files";
import { createEngine, GENERAL_ERROR, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/** POST /api/films past its refusals: what it answers when asking for a film fails some other way. */

let engine: Engine;

beforeEach(async () => {
  const made = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project);
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await engine.close();
});

const film = { producer: "t", recipe: "cover", parameters: { seconds: 2 }, shot: "by-route" };
const post = (payload: unknown) => engine.app.inject({ method: "POST", url: "/api/films", payload: payload as never });

describe("POST /api/films", () => {
  it("answers a FilmRequestError with its own status", async () => {
    vi.spyOn(FilmQueue.prototype, "enqueue").mockImplementation(() => {
      throw new FilmRequestError(409, "Taken.");
    });
    const res = await post(film);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "conflict", message: "Taken." });
  });

  it("answers 500 when asking for the film throws anything else, and queues nothing", async () => {
    vi.spyOn(FilmQueue.prototype, "enqueue").mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'shotsDir')");
    });
    const res = await post(film);
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal", message: GENERAL_ERROR }); // the general answer: no internals
    expect((await engine.app.inject({ url: "/api/films" })).json()).toEqual([]);
  });

  it("answers 500, not 202, when the job can't be written down", async () => {
    vi.spyOn(QueueFiles.prototype, "flush").mockRejectedValue(new Error("ENOSPC: no space left on device"));
    const res = await post(film);
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal", message: GENERAL_ERROR });
  });
});
