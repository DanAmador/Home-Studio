import { afterEach, describe, expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020.js";
import type { CompositionDelivery, CompositionDetail, Script, ScriptMoment } from "@homestudio/contract/api";
import { META_SCHEMA, MetaError, fitTags, metaPrompt, metaSchema, scriptForMeta, tagsLength, writeMeta } from "../src/agent/delivery-meta";
import type { AgentSessions, AgentTurn, TurnAnswer } from "../src/agent/session";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * "Write it for me": one Claude turn writes a composition's title, description and tags, once for the video and
 * once for each format that ships. It writes nothing itself; the route puts the answer in the delivery, and a turn
 * that goes wrong must leave the delivery as the owner had it. No test runs a real agent: the sessions are faked.
 */

const set = (over: Record<string, unknown> = {}) => ({ title: "How the Autosequencer cuts a video", description: "A video about cutting.", tags: ["video editing", "autosequencer"], ...over });
const fits = (formats: string[] = ["16x9", "9x16"]) => ({ ...set(), formats: Object.fromEntries(formats.map((f) => [f, set({ title: `Cut it in ${f}` })])) });

/** Sessions that answer each turn with the next of `answers`, and keep the turns they were asked. */
function fakeSessions(...answers: TurnAnswer[]): AgentSessions & { seen: AgentTurn[]; answers: TurnAnswer[] } {
  const seen: AgentTurn[] = [];
  return {
    model: "sonnet",
    seen,
    answers,
    resumeCommand: () => "",
    run: async (turn) => {
      seen.push(turn);
      return answers.shift() ?? { ok: false, error: "no more turns" };
    },
  };
}
const answered = (output: unknown): TurnAnswer => ({ ok: true, output });

const TURN = { cwd: "/store", mcpUrl: "http://127.0.0.1:4710/mcp", timeoutMs: 60_000 };

/** A composition as the prompt reads it, vertical and short unless said. */
const detailOf = (over: Partial<CompositionDetail> = {}): CompositionDetail =>
  ({
    name: "teaser",
    title: "Autosequencer teaser",
    about: "Shows how a script becomes a cut.",
    language: "en",
    meta: { channel: "acme" },
    width: 1920,
    height: 1080,
    seconds: 45,
    formats: [
      { id: "16x9", width: 1920, height: 1080 },
      { id: "9x16", width: 1080, height: 1920 },
    ],
    ...over,
  }) as CompositionDetail;

describe("the schema a turn answers to", () => {
  const ajv = new Ajv2020();

  it("requires a shared title, description and tags and a formats object", () => {
    expect(META_SCHEMA.required).toEqual(["title", "description", "tags", "formats"]);
    expect(META_SCHEMA.additionalProperties).toBe(false);
  });

  it("caps every title at YouTube's 100 characters, the shared one and each format's", () => {
    const valid = ajv.compile(metaSchema(["9x16"]));
    const title = (n: number) => "t".repeat(n);
    expect(valid({ ...set({ title: title(100) }), formats: { "9x16": set({ title: title(100) }) } })).toBe(true);
    expect(valid({ ...set({ title: title(101) }), formats: { "9x16": set() } })).toBe(false);
    expect(valid({ ...set(), formats: { "9x16": set({ title: title(101) }) } })).toBe(false);
    expect(META_SCHEMA.properties.title.maxLength).toBe(100);
  });

  it("asks for exactly the formats passed", () => {
    const valid = ajv.compile(metaSchema(["16x9", "9x16"]));
    expect(valid(fits())).toBe(true);
    expect(valid(fits(["16x9"]))).toBe(false);
    expect(valid(fits(["16x9", "9x16", "1x1"]))).toBe(false);
  });
});

describe("the prompt", () => {
  const prompt = metaPrompt(detailOf(), "Its moments, in seconds: a sentence of the narration.", ["16x9", "9x16"]);

  it("gives the composition's facts and its script", () => {
    expect(prompt).toContain("Autosequencer teaser");
    expect(prompt).toContain("Shows how a script becomes a cut.");
    expect(prompt).toContain("45 seconds long, 1920×1080 (horizontal)");
    expect(prompt).toContain("channel: acme");
    expect(prompt).toContain("Its moments, in seconds: a sentence of the narration.");
    expect(prompt).toContain("`en`");
  });

  it("names each format with its shape, and calls a vertical one under three minutes a Short", () => {
    expect(prompt).toMatch(/`9x16` \(1080×1920, vertical\): a Short\./);
    expect(prompt).toMatch(/`16x9` \(1920×1080, horizontal\): a video\./);
    const long = metaPrompt(detailOf({ seconds: 200 }), "x", ["9x16"]);
    expect(long).toMatch(/`9x16` \(1080×1920, vertical\): a video\./);
  });

  it("says the tags together come to under 500 characters, how YouTube counts them, and a title to 100", () => {
    expect(prompt).toContain("all the tags together under 500 characters");
    expect(prompt).toContain("quotes it puts around a tag of several words");
    expect(prompt).toContain("at most 100 characters");
  });
});

const moment = (kind: ScriptMoment["kind"], at: number, text: string): ScriptMoment => ({ id: `${kind}:${at}`, at, kind, slot: "hook", path: ["hook"], source: { kind: "footage" }, text, ref: {} });

describe("what the prompt is told of the Script", () => {
  const script: Script = {
    composition: "cut",
    seconds: 10,
    moments: [
      moment("sentence", 0, "Cutting a video starts with a script."),
      moment("action", 2, "Click the Details button"),
      moment("beat", 3, "kick"),
      moment("mark", 4, "owner's pin: redo this"),
      moment("comment", 5, "fix this transition, the cut is wrong"),
    ],
  };

  it("carries the narration and the actions, and no review note, mark, beat, id or tool", () => {
    const text = scriptForMeta(script);
    expect(text).toContain('- says: "Cutting a video starts with a script."');
    expect(text).toContain("- shows: Click the Details button");
    for (const left of ["fix this transition", "redo this", "kick", "sentence:0", "`script`"]) expect(text).not.toContain(left);
    expect(metaPrompt(detailOf(), text, ["16x9"])).not.toContain("`script`");
  });

  it("says so when nothing is narrated or done yet", () => {
    expect(scriptForMeta({ ...script, moments: [moment("comment", 1, "private")] })).toMatch(/Nothing is narrated/);
  });
});

describe("writing it", () => {
  it("makes an edit of the shared set and each format's, from one turn that no tool and no composition folder can touch", async () => {
    const sessions = fakeSessions(answered(fits()));
    const edit = await writeMeta(sessions, detailOf(), "script", ["16x9", "9x16"], TURN);
    expect(edit).toEqual({ ...set(), formats: { "16x9": set({ title: "Cut it in 16x9" }), "9x16": set({ title: "Cut it in 9x16" }) } });
    expect(sessions.seen).toHaveLength(1);
    const turn = sessions.seen[0]!;
    expect(turn).toMatchObject({ first: true, cwd: "/store", mcpUrl: TURN.mcpUrl });
    expect(turn.schema).toEqual(metaSchema(["16x9", "9x16"]));
    expect(turn.plugins).toBeUndefined();
    expect(turn.tools?.allowed).toEqual(["StructuredOutput"]);
    expect(turn.tools?.denied).toEqual(expect.arrayContaining(["Bash", "Edit", "Write", "mcp__homestudio__*"]));
  });

  it("is refused, in words that say what to install, where there is no agent", async () => {
    const error = await writeMeta(null, detailOf(), "script", ["16x9"], TURN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MetaError);
    expect((error as MetaError).status).toBe(503);
    expect((error as MetaError).message).toMatch(/Install Claude Code, Codex or Antigravity/);
    expect((error as MetaError).message).toMatch(/pick it in Settings/);
  });

  it("rejects an answer that does not fit the schema", async () => {
    for (const [answer, why] of [
      [{ ...fits(), title: "t".repeat(101) }, /title/],
      [fits(["16x9"]), /9x16/],
      [{ ...fits(), formats: { ...fits().formats, "1x1": set() } }, /1x1|additional/i],
      [{ ...fits(), tags: "launch" }, /tags/],
      [undefined, /structured output/],
    ] as const) {
      await expect(writeMeta(fakeSessions(answered(answer)), detailOf(), "script", ["16x9", "9x16"], TURN)).rejects.toThrow(why);
    }
  });

  it("cuts the last tags of a list that counts past YouTube's 500, as YouTube counts, rather than hand Send a refusal", async () => {
    // Thirty two-word tags of 15 characters: 30 × (15 + 2 quotes) + 29 commas = 539, which fits the schema and not YouTube.
    const tags = Array.from({ length: 30 }, (_, i) => `word ${String(i).padStart(2, "0")} abcdefg`);
    expect(tags.every((t) => t.length === 15 && /\s/.test(t))).toBe(true);
    expect(tagsLength(tags)).toBe(539);
    const edit = await writeMeta(fakeSessions(answered({ ...fits(), tags, formats: { "16x9": set({ tags }), "9x16": set() } })), detailOf(), "script", ["16x9", "9x16"], TURN);
    for (const kept of [edit.tags!, edit.formats!["16x9"]!.tags!]) {
      expect(tagsLength(kept)).toBeLessThan(500);
      expect(kept).toEqual(tags.slice(0, kept.length));
      expect(kept.length).toBeGreaterThan(25);
    }
    // A list that fits is left as it was.
    expect(edit.formats!["9x16"]!.tags).toEqual(set().tags);
    expect(fitTags(["a", "b"])).toEqual(["a", "b"]);
  });

  it("says why a turn failed, as it was told", async () => {
    await expect(writeMeta(fakeSessions({ ok: false, error: "The session failed: login expired" }), detailOf(), "s", ["16x9"], TURN)).rejects.toThrow("login expired");
  });
});

describe("the route", () => {
  let engine: Engine | null = null;
  afterEach(async () => {
    await engine?.close();
    engine = null;
  });

  async function boot(agent?: AgentSessions) {
    const made = await makeProducer();
    const root = await makeStore();
    const config = resolveConfig({ port: 80, store: root, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
    engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, agent });
    const made2 = await engine.app.inject({ method: "POST", url: "/api/compositions", payload: { name: "cut", shots: [{ producer: "t", shot: "alpha" }] } });
    expect(made2.statusCode, made2.body).toBe(201);
    return root;
  }
  const delivery = async (): Promise<CompositionDelivery> => (await engine!.app.inject({ method: "GET", url: "/api/compositions/cut/delivery" })).json();
  const write = () => engine!.app.inject({ method: "POST", url: "/api/compositions/cut/delivery/write" });
  const put = (payload: unknown) => engine!.app.inject({ method: "PUT", url: "/api/compositions/cut/delivery", payload: payload as never });

  it("writes the shared set and one per format the composition renders in, and answers with the delivery", async () => {
    const sessions = fakeSessions();
    const root = await boot(sessions);
    const detail = (await engine!.app.inject({ method: "GET", url: "/api/compositions/cut" })).json() as CompositionDetail;
    const ids = detail.formats.map((f) => f.id);
    sessions.answers.push(answered(fits(ids)));
    const res = await write();
    expect(res.statusCode, res.body).toBe(200);
    const written = res.json() as CompositionDelivery;
    expect(written.title).toBe(set().title);
    expect(Object.keys(written.formats)).toEqual(ids);
    expect(written.formats[ids[0]!]!.title).toBe(`Cut it in ${ids[0]}`);
    expect(await delivery()).toEqual(written);
    // The turn runs in the store's root, not the composition's folder, and its prompt carries the composition.
    expect(sessions.seen[0]!.cwd).toBe(root);
    expect(sessions.seen[0]!.prompt).toContain(detail.title);
  });

  it("keeps the owner's open review notes out of what Claude reads", async () => {
    const sessions = fakeSessions();
    await boot(sessions);
    const note = await engine!.app.inject({ method: "POST", url: "/api/compositions/cut/comments", payload: { start: 0.5, end: 1.5, words: "this transition is ugly, redo it" } });
    expect(note.statusCode, note.body).toBe(201);
    const script = (await engine!.app.inject({ method: "GET", url: "/api/compositions/cut/script" })).json() as Script;
    expect(script.moments.some((m) => m.kind === "comment")).toBe(true);
    sessions.answers.push(answered(fits(["16x9"])));
    await write();
    expect(sessions.seen).toHaveLength(1);
    expect(sessions.seen[0]!.prompt).not.toContain("transition is ugly");
  });

  it("writes for the formats that ship once a take is picked, and for those alone", async () => {
    const sessions = fakeSessions(answered(fits(["9x16"])));
    await boot(sessions);
    await put({ ships: { "9x16": "20261018-210000-v6" } });
    const res = await write();
    expect(res.statusCode, res.body).toBe(200);
    expect(Object.keys((res.json() as CompositionDelivery).formats)).toEqual(["9x16"]);
    expect(sessions.seen[0]!.prompt).toContain("`9x16`");
    expect(sessions.seen[0]!.prompt).not.toContain("`16x9`");
  });

  it("leaves the delivery as the owner had it when the answer does not fit", async () => {
    await boot(fakeSessions(answered({ ...fits(["9x16"]), title: "t".repeat(101) })));
    await put({ ships: { "9x16": "20261018-210000-v6" }, title: "Mine", tags: ["mine"] });
    const before = await delivery();
    const res = await write();
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "agent_failed" });
    expect(await delivery()).toEqual(before);
  });

  it("answers 503 where the config names no agent, and a missing composition 404", async () => {
    await boot();
    const none = await write();
    expect(none.statusCode).toBe(503);
    expect(none.json()).toMatchObject({ error: "no_agent" });
    expect(none.json<{ message: string }>().message).toMatch(/Install Claude Code, Codex or Antigravity/);
    const missing = await engine!.app.inject({ method: "POST", url: "/api/compositions/nothing/delivery/write" });
    expect(missing.statusCode).toBe(404);
  });
});
