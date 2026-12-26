import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, explain, failedActions, plainly, retryReach, unreachable } from "./api";

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it("posts a check as JSON", async () => {
    const fetch = vi.fn().mockResolvedValue(answer(200, { ok: true, problems: [] }));
    vi.stubGlobal("fetch", fetch);
    await expect(api.check("arcade", "cover", { fatDrop: 12 })).resolves.toEqual({ ok: true, problems: [] });
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/check");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ producer: "arcade", recipe: "cover", parameters: { fatDrop: 12 } });
  });

  it("posts a film request as JSON", async () => {
    const fetch = vi.fn().mockResolvedValue(answer(202, { id: "j1" }));
    vi.stubGlobal("fetch", fetch);
    await api.film({ producer: "arcade", recipe: "cover", parameters: {} });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/films");
    expect(JSON.parse((fetch.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({ producer: "arcade", recipe: "cover", parameters: {}, requestedBy: "ui" });
  });

  it("asks for recipes and the catalog by producer", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(answer(200, {})));
    vi.stubGlobal("fetch", fetch);
    await api.recipes("arcade");
    await api.catalog("my project");
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["/api/recipes?producer=arcade", "/api/catalog?producer=my+project"]);
  });

  it("keeps the engine's error code and message on a failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(503, { error: "filming", message: "The Editor is filming." })));
    const error = await api.recipes("arcade").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, code: "filming", message: "The Editor is filming." });
  });

  it("keeps the engine's word that a failed send left nothing up, and reads its absence as not said", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(409, { error: "conflict", message: "No.", leftNothingUp: true })));
    await expect(api.sendToYouTube("cut", {})).rejects.toMatchObject({ leftNothingUp: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(502, { error: "bad_gateway", message: "Cut off." })));
    await expect(api.sendToYouTube("cut", {})).rejects.toMatchObject({ leftNothingUp: false });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(502, { error: "bad_gateway", message: "Cut off.", leftNothingUp: "yes" })));
    await expect(api.sendToYouTube("cut", {})).rejects.toMatchObject({ leftNothingUp: false });
  });

  it("falls back to the status line when the body isn't JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 500, statusText: "Server Error" })));
    await expect(api.films()).rejects.toMatchObject({ status: 500, code: null, message: "500 Server Error" });
  });
});

describe("explain", () => {
  it("reads a refusal while filming as a wait", () => {
    expect(explain(new ApiError(503, "busy", "filming"))).toEqual({ title: "The Editor is filming", detail: "It can't answer until the film ends. Try again then." });
  });

  it("says nothing happened when the Editor refuses for another reason", () => {
    const { title, detail } = explain(new ApiError(503, "The Editor is in Play mode.", "busy"));
    expect(title).toBe("The Editor can't take this right now");
    expect(detail).toContain("The Editor is in Play mode.");
    expect(detail).toContain("Nothing happened");
  });

  it("names a producer's answer that broke the contract", () => {
    expect(explain(new ApiError(502, "homestudio_describe answered nonsense", "contract_violation")).title).toMatch(/contract/);
  });

  it("passes the engine's own words for a refused request", () => {
    expect(explain(new ApiError(409, 'The shot "a" already exists in arcade.', "conflict")).detail).toBe('The shot "a" already exists in arcade.');
  });

  it("says the engine isn't answering when the request never got there, naming where it listens", () => {
    const { title, detail } = explain(new TypeError("Failed to fetch"));
    expect(title).toBe("The engine isn't answering");
    expect(detail).toContain(import.meta.env.HOMESTUDIO_ENGINE);
  });

  it("reads the dev proxy's bare 500 as the engine restarting, not as its answer", () => {
    const { title, detail } = explain(new ApiError(500, "500 Internal Server Error"));
    expect(title).toBe("The engine isn't answering");
    expect(detail).toMatch(/restarting/);
  });
});

describe("unreachable", () => {
  it("is a request that never got there", () => {
    expect(unreachable(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("is a 5xx with no engine body: the dev proxy answering for an engine that's down", () => {
    for (const status of [500, 502, 503, 504]) expect(unreachable(new ApiError(status, `${status} Bad`))).toBe(true);
  });

  it("isn't an answer from the engine, which always says its error code", () => {
    expect(unreachable(new ApiError(500, "boom", "Internal Server Error"))).toBe(false);
    expect(unreachable(new ApiError(503, "busy", "filming"))).toBe(false);
    expect(unreachable(new ApiError(404, "404 Not Found"))).toBe(false);
    expect(unreachable(new Error("odd"))).toBe(false);
  });
});

describe("retryReach", () => {
  it("retries a failure to reach the engine a few times, long enough for a restart, and never an answer", () => {
    expect(retryReach(0, new TypeError("Failed to fetch"))).toBe(true);
    expect(retryReach(3, new TypeError("Failed to fetch"))).toBe(true);
    expect(retryReach(4, new TypeError("Failed to fetch"))).toBe(false);
    expect(retryReach(0, new ApiError(503, "busy", "filming"))).toBe(false);
    expect(retryReach(0, new ApiError(500, "boom", "Internal Server Error"))).toBe(false);
  });

  it("retries the dev proxy's 500 while the engine restarts", () => {
    expect(retryReach(0, new ApiError(500, "500 Internal Server Error"))).toBe(true);
    expect(retryReach(4, new ApiError(500, "500 Internal Server Error"))).toBe(false);
  });
});

describe("a recording's tracks (prep-recipes#160, #161)", () => {
  it("are read by folder and file, each its own part of the path", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(answer(200, {})));
    vi.stubGlobal("fetch", fetch);
    await api.recordingTracks("sets/club night.mp4");
    await api.recordingTrack("sets/club night.mp4", "bits");
    await api.trackCurveBins("sets/club night.mp4", "sounds", "laughter", 120, 0, 60);
    await api.trackBrief("sets/club night.mp4");
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "/api/library/recordings/sets/club%20night.mp4/tracks",
      "/api/library/recordings/sets/club%20night.mp4/tracks/bits",
      "/api/library/recordings/sets/club%20night.mp4/tracks/sounds/curve/laughter?bins=120&from=0&to=60",
      "/api/library/recordings/sets/club%20night.mp4/track-brief",
    ]);
  });

  it("read a curve channel as its bytes, where they sit in time from the headers", async () => {
    const body = Uint8Array.from([0, 128, 255]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200, headers: { "x-curve-hop": "0.04", "x-curve-start": "0.5", "x-curve-frames": "3" } })));
    const got = await api.trackCurve("sets/club.mp4", "sounds", "laughter");
    expect(got.hop).toBe(0.04);
    expect(got.start).toBe(0.5);
    expect(got.frames).toBe(3);
    expect(Array.from(got.bytes)).toEqual([0, 128, 255]);
  });

  it("say why a channel couldn't be read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(404, { error: "not_found", message: 'Track "sounds" has no channel "x".' })));
    await expect(api.trackCurve("sets/club.mp4", "sounds", "x")).rejects.toMatchObject({ status: 404, code: "not_found", message: 'Track "sounds" has no channel "x".' });
  });

  it("send the owner's edits as a PATCH, a query as a POST, and let lost edits go with a DELETE", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(answer(200, {})));
    vi.stubGlobal("fetch", fetch);
    await api.editTracks("sets/club.mp4", { segments: { bits: { "bits-3": { end: 21 } } } });
    await api.queryTracks("sets/club.mp4", { handle: "laughs", params: { bar: 0.4 } });
    await api.forgetLostTrackEdits("sets/club.mp4");
    const [[u1, i1], [u2, i2], [u3, i3]] = fetch.mock.calls as [[string, RequestInit], [string, RequestInit], [string, RequestInit]];
    expect([u1, i1.method, JSON.parse(i1.body as string)]).toEqual(["/api/library/recordings/sets/club.mp4/tracks/edits", "PATCH", { segments: { bits: { "bits-3": { end: 21 } } } }]);
    expect([u2, i2.method, JSON.parse(i2.body as string)]).toEqual(["/api/library/recordings/sets/club.mp4/tracks/query", "POST", { handle: "laughs", params: { bar: 0.4 } }]);
    expect([u3, i3.method]).toEqual(["/api/library/recordings/sets/club.mp4/tracks/edits/lost", "DELETE"]);
  });

  it("take a track edit back and bring it again with a POST", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(answer(200, { edits: {}, undid: "the bar" })));
    vi.stubGlobal("fetch", fetch);
    await api.undoTrackEdit("sets/club.mp4");
    await api.redoTrackEdit("sets/club.mp4");
    const calls = fetch.mock.calls as [string, RequestInit][];
    expect(calls.map(([u, i]) => [u, i.method])).toEqual([
      ["/api/library/recordings/sets/club.mp4/tracks/edits/undo", "POST"],
      ["/api/library/recordings/sets/club.mp4/tracks/edits/redo", "POST"],
    ]);
  });
});

describe("composition placed lines (574)", () => {
  it("asks for placed composition script lines with optional kind filters", async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(answer(200, { lines: [{ id: "st0", kind: "step", text: "1. Prep", from: 0, to: 1, at: 0, until: 1, slot: "hook", path: [] }] })));
    vi.stubGlobal("fetch", fetch);
    const all = await api.compositionLines("my show");
    const filtered = await api.compositionLines("my show", ["step", "action", "sound"]);
    expect(all).toHaveLength(1);
    expect(filtered).toHaveLength(1);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["/api/compositions/my%20show/script/lines", "/api/compositions/my%20show/script/lines?kinds=step%2Caction%2Csound"]);
  });
});

describe("request time limit", () => {
  it("gives up on a silent engine with the unreachable error, and clears when it answers", async () => {
    const { vi } = await import("vitest");
    const { engineSilence, READ_LIMIT_MS } = await import("./api");
    vi.useFakeTimers();
    const real = globalThis.fetch;
    globalThis.fetch = ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "TimeoutError"))))) as typeof fetch;
    const pending = api.producers().catch((e) => e);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS + 10);
    const err = await pending;
    expect(unreachable(err)).toBe(true);
    expect(err.message).toBe("Engine is not answering");
    expect(engineSilence.get()).toBe(true);
    globalThis.fetch = (async () => new Response("[]", { status: 200 })) as typeof fetch;
    await api.producers();
    expect(engineSilence.get()).toBe(false);
    globalThis.fetch = real;
    vi.useRealTimers();
  });
});

describe("failed actions", () => {
  it("any failed write reaches the default notice; a read does not", async () => {
    const seen: string[] = [];
    const off = failedActions.subscribe((f) => seen.push(f.title));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(409, { error: "conflict", message: "Already there." })));
    await expect(api.cancelWorkflowRun("r1")).rejects.toBeInstanceOf(ApiError);
    await expect(api.producers()).rejects.toBeInstanceOf(ApiError);
    await new Promise((r) => setTimeout(r));
    off();
    expect(seen).toEqual(["The engine refused it"]);
  });

  it("a failure said in its own place isn't said again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "conflict", message: "no" }), { status: 409 })));
    const seen: string[] = [];
    const off = failedActions.subscribe((f) => seen.push(f.title));
    await api.undo("edit").catch(failedActions.saidHere);
    await new Promise((r) => setTimeout(r));
    off();
    expect(seen).toEqual([]);
  });

  it("never names a developer command, and keeps a stack trace in raw", () => {
    expect(JSON.stringify(explain(new TypeError("Failed to fetch")))).not.toMatch(/pnpm/);
    expect(JSON.stringify(explain(new ApiError(502, "x", null)))).not.toMatch(/pnpm/);
    const trace = "step failed\n    at run (/app/x.js:1:2)\nexit code 1";
    expect(plainly(trace, "It stopped.")).toEqual({ detail: "It stopped.", raw: trace });
    expect(plainly("The file is missing")).toEqual({ detail: "The file is missing" });
  });
});
