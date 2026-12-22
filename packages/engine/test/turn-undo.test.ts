import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompositionDetail, Conversation, ConversationEntry, Cue } from "@homestudio/contract/api";
import { whereOf } from "../src/agent/conversations";
import type { AgentSessions, AgentTurn, TurnAnswer } from "../src/agent/session";
import type { EditEntry } from "../src/compositions/edits";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Claude's turns made visible and undoable (T4.2, T4.3): each change a tool makes while a turn runs is a
 * change entry in the edit's words, with where it is on the timeline, and a line of the composition's edit
 * log with the tool and the turn; the turn's end carries the composition's last edit before and after it;
 * "Undo this turn" puts it back in one change Redo brings back, and is refused once something else was
 * edited after it.
 */

const until = (check: () => void | Promise<void>) => vi.waitFor(check, { interval: 10, timeout: 30_000 });
const cue = (id: string, start: number): Cue => ({ id, kind: "caption", start, duration: 1, text: "Here", target: null, crop: { x: 0, y: 0, w: 1, h: 1 }, pad: 0, textAt: "bottom", mark: null });

let engine: Engine | undefined;
afterEach(async () => engine?.close());

/** An engine whose agent's turns run `work` (the tools it calls) and answer ok. */
async function start(work: Array<(engine: Engine) => Promise<void>>) {
  const made = await makeProducer();
  const config = resolveConfig({ port: 80, store: await makeStore(), producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "homestudio-no-such-ffmpeg" });
  const seen: AgentTurn[] = [];
  const sessions: AgentSessions = {
    model: "sonnet",
    plugins: [],
    resumeCommand: () => "claude --resume",
    run: async (turn): Promise<TurnAnswer> => {
      seen.push(turn);
      await work.shift()?.(engine!);
      return { ok: true, output: undefined };
    },
  };
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null, agent: sessions });
  const call = (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => engine!.app.inject({ method, url, payload: payload as never });
  const res = await call("POST", "/api/compositions", { name: "first", shots: [{ producer: "t", shot: "alpha" }] });
  expect(res.statusCode, res.body).toBe(201);
  const tool = (name: string, args: Record<string, unknown>) => engine!.operations.tools(true).find((t) => t.name === name)!.call(args, "localhost:80");
  const conversation = async () => (await call("GET", "/api/compositions/first/conversation")).json() as Conversation;
  const ask = async (text: string, planFirst?: boolean) => {
    const sent = await call("POST", "/api/compositions/first/conversation", { text, ...(planFirst ? { planFirst } : {}) });
    expect(sent.statusCode, sent.body).toBe(202);
    await until(async () => expect((await conversation()).running).toBe(false));
    return conversation();
  };
  const cues = async () => ((await call("GET", "/api/compositions/first")).json() as CompositionDetail).shotsInOrder.flatMap((s) => s.cues.map((c) => c.id));
  /** The composition's edit log, oldest first. */
  const log = async () => {
    const folder = ((await call("GET", "/api/compositions/first")).json() as CompositionDetail).folder;
    return (await readFile(path.join(folder, "edits.jsonl"), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as EditEntry);
  };
  return { call, tool, ask, conversation, cues, seen, log };
}

const two = async (e: Engine) => {
  const tools = e.operations.tools(true);
  const set = tools.find((t) => t.name === "set_cue")!;
  expect((await set.call({ name: "first", slot: "alpha", cue: cue("alpha-c1", 0.5) }, "localhost:80")).status).toBe(200);
  expect((await set.call({ name: "first", slot: "alpha", cue: cue("alpha-c2", 1.5) }, "localhost:80")).status).toBe(200);
};

describe("a turn's changes", () => {
  it("are entries in the edit's words, with the scene, the cue and the time, logged with the tool and the turn; the end carries the edits before and after", async () => {
    const { ask, log } = await start([two]);
    const c = await ask("Add two captions");
    const kinds = c.entries.map((e) => e.kind);
    expect(kinds).toEqual(["user", "change", "change", "end"]);
    const changes = c.entries.filter((e): e is Extract<ConversationEntry, { kind: "change" }> => e.kind === "change");
    // Seconds of the composition, held inside the scene (alpha is a short shot).
    expect(changes[0]).toMatchObject({ tool: "set_cue", slot: "alpha", cue: "alpha-c1", time: expect.any(Number) });
    expect(changes[1]).toMatchObject({ tool: "set_cue", slot: "alpha", cue: "alpha-c2", time: expect.any(Number) });
    expect(changes[0]!.subject).not.toMatch(/^Composition:/);
    const end = c.entries.at(-1) as Extract<ConversationEntry, { kind: "end" }>;
    expect(end.before).toMatch(/^e-/);
    expect(end.after).toMatch(/^e-/);
    expect(end.after).not.toBe(end.before);
    // The log: the composition's making, then the turn's two edits, Claude's, with the tool and the turn's number.
    const entries = await log();
    expect(entries.map((e) => e.id)).toEqual([end.before, expect.any(String), end.after]);
    expect(entries.slice(1)).toEqual([
      expect.objectContaining({ kind: "edit", label: "cue alpha-c1", by: "claude", tool: "set_cue", turn: 1 }),
      expect.objectContaining({ kind: "edit", label: "cue alpha-c2", by: "claude", tool: "set_cue", turn: 1 }),
    ]);
  });

  it("are none for a turn that changed nothing, and its end's before and after are the same", async () => {
    const { ask, call } = await start([async () => undefined]);
    const c = await ask("What's in it?");
    expect(c.entries.map((e) => e.kind)).toEqual(["user", "end"]);
    const end = c.entries.at(-1) as Extract<ConversationEntry, { kind: "end" }>;
    expect(end.before).toBe(end.after);
    expect((await call("POST", "/api/compositions/first/conversation/turns/1/undo")).statusCode).toBe(409);
  });
});

describe("Undo this turn", () => {
  it("takes a turn with two edits back in one step, and Redo brings it back", async () => {
    const { ask, call, cues, log } = await start([two]);
    await ask("Add two captions");
    expect(await cues()).toEqual(["alpha-c1", "alpha-c2"]);
    const undone = await call("POST", "/api/compositions/first/conversation/turns/1/undo");
    expect(undone.statusCode, undone.body).toBe(200);
    expect(await cues()).toEqual([]);
    expect((undone.json() as Conversation).entries.at(-1)).toMatchObject({ kind: "end", undone: true });
    // One change, in the log as an undo of the turn: Redo names it, and brings the turn back whole.
    expect((await log()).at(-1)).toMatchObject({ kind: "undo", label: "Claude's turn 1 (Add two captions)", files: ["compositions/alpha.html"], of: expect.stringMatching(/^e-/) });
    const next = (await call("GET", "/api/compositions/first/redo")).json() as { next: string };
    expect(next.next).toBe("Claude's turn 1 (Add two captions)");
    expect((await call("POST", "/api/compositions/first/redo")).statusCode).toBe(200);
    expect(await cues()).toEqual(["alpha-c1", "alpha-c2"]);
    // Undone once already: not twice.
    expect((await call("POST", "/api/compositions/first/conversation/turns/1/undo")).statusCode).toBe(409);
  });

  it("is refused after a later edit of the owner's, and for a turn there isn't", async () => {
    const { ask, call, cues } = await start([two]);
    await ask("Add two captions");
    expect((await call("PUT", "/api/compositions/first/cues", { slot: "alpha", cue: cue("alpha-mine", 2) })).statusCode).toBe(200);
    const refused = await call("POST", "/api/compositions/first/conversation/turns/1/undo");
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/changed after that turn/);
    expect(await cues()).toEqual(["alpha-c1", "alpha-c2", "alpha-mine"]);
    expect((await call("POST", "/api/compositions/first/conversation/turns/2/undo")).statusCode).toBe(404);
  });
});

describe("an authored scene in a turn", () => {
  const card = `<template id="chapter">
  <style>#chapter-root { position: absolute; inset: 0; background: #101418; color: #fff; }</style>
  <div id="chapter-root" data-composition-id="chapter" data-width="1920" data-height="1080"><h2 id="chapter-words">Range test</h2></div>
  <script>window.__timelines["chapter"] = gsap.timeline({ paused: true });</script>
</template>`;
  const authored = async (e: Engine) => {
    const tools = e.operations.tools(true);
    expect((await tools.find((t) => t.name === "add_authored_scene")!.call({ name: "first", slot: "chapter", html: card, seconds: 2 }, "localhost:80")).status).toBe(201);
    expect((await tools.find((t) => t.name === "edit_scene_html")!.call({ name: "first", slot: "chapter", edits: [{ find: "#101418", replace: "#5a0b1e" }] }, "localhost:80")).status).toBe(200);
  };

  it("is a change entry for its adding and for its edit, on its scene, and Undo this turn takes both back", async () => {
    const { ask, call } = await start([authored]);
    const c = await ask("Add a chapter card, then make it red");
    const changes = c.entries.filter((e): e is Extract<ConversationEntry, { kind: "change" }> => e.kind === "change");
    expect(changes.map((e) => [e.tool, e.slot])).toEqual([
      ["add_authored_scene", "chapter"],
      ["edit_scene_html", "chapter"],
    ]);
    expect(changes.map((e) => e.subject)).toEqual(["authored scene chapter", "chapter's HTML edited"]);
    const slots = async () => ((await call("GET", "/api/compositions/first")).json() as CompositionDetail).shotsInOrder.map((s) => s.slot);
    expect(await slots()).toEqual(["alpha", "chapter"]);
    expect((await call("POST", "/api/compositions/first/conversation/turns/1/undo")).statusCode).toBe(200);
    expect(await slots()).toEqual(["alpha"]);
  }, 60_000);
});

describe("plan first", () => {
  it("tells the turn to plan an edit of more than one scene first, only when asked, and keeps that on the message", async () => {
    const { ask, seen } = await start([async () => undefined, async () => undefined]);
    const c = await ask("Reorder the scenes", true);
    expect(seen[0]!.prompt).toContain("## Plan first");
    expect(seen[0]!.prompt).toContain('wait for the owner to say "go"');
    expect(c.entries[0]).toMatchObject({ kind: "user", planFirst: true });
    await ask("go");
    expect(seen[1]!.prompt).not.toContain("## Plan first");
  });
});

describe("where a change is", () => {
  const detail = { shotsInOrder: [{ slot: "a", start: 0, seconds: 4, elements: [] }, { slot: "b", start: 4, seconds: 3, elements: [{ id: "b-zoom", start: 1 }] }] } as unknown as CompositionDetail;
  it("puts a scene's times on the composition, finds a cue's scene, and takes a composition's times as they are", () => {
    expect(whereOf("split_scene", { slot: "b", at: 2 }, detail)).toEqual({ slot: "b", time: 6 });
    expect(whereOf("edit_cue_element", { id: "b-zoom", start: 1.5 }, detail)).toEqual({ slot: "b", cue: "b-zoom", time: 5 });
    expect(whereOf("cut_range", { start: 1, end: 2 }, detail)).toEqual({ time: 1 });
    expect(whereOf("set_camera", { slot: "b", actions: [{ t: 9 }] }, detail)).toEqual({ slot: "b", time: 7 });
    expect(whereOf("remove_shot", { slot: "gone" }, detail)).toEqual({ slot: "gone" });
    expect(whereOf("edit_audio_clip", { id: "clip-1" }, detail)).toEqual({});
  });
});
