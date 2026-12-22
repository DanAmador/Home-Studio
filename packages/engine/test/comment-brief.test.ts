import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Comment, CommentBrief, CommentThread } from "@homestudio/contract/api";
import { fixOf, linesIn, threadsOf } from "../src/compositions/comment-brief";
import { resolveConfig } from "../src/config";
import { createEngine, type Engine } from "../src/server";
import { FakeProducer } from "./fake-producer";
import { makeProducer, makeStore } from "./fixtures";

/**
 * Comments as a queue worked in one pass: `threads` lists what's open across the compositions, and
 * `comment_brief` hands one over short, only the timeline lines in its span, keyed so a pass skips one unchanged.
 */

const comment = (id: string, extra: Partial<Comment> = {}): Comment => ({ id, start: 1, end: 2, words: id, who: "owner", state: "open", at: "2026-10-13T10:00:00Z", thread: [], answeredBy: [], ...extra });

describe("threads", () => {
  it("are the open comments the owner spoke last on, the ones waiting on the owner only when asked", () => {
    const comments = [
      comment("c1"),
      comment("c2", { thread: [{ who: "claude", words: "done", at: "x" }] }),
      comment("c3", { thread: [{ who: "claude", words: "done", at: "x" }, { who: "owner", words: "not yet: the title never lands", at: "y" }] }),
      comment("c4", { state: "resolved" }),
    ];
    expect(threadsOf("trailer", comments).map((t) => [t.id, t.words])).toEqual([
      ["c1", "c1"],
      ["c3", "not yet: the title never lands"],
    ]);
    expect(threadsOf("trailer", comments, true).map((t) => [t.id, t.waiting])).toEqual([
      ["c1", false],
      ["c2", true],
      ["c3", false],
    ]);
  });

  it("take back one Claude answered once the owner changes it after, with its words as they are now", () => {
    const answeredAt = "2026-10-13T11:00:00Z";
    const thread = [{ who: "owner" as const, words: "smaller", at: "2026-10-13T10:30:00Z" }, { who: "claude" as const, words: "done", at: answeredAt }];
    expect(threadsOf("trailer", [comment("c1", { thread, editedAt: "2026-10-13T10:45:00Z" })])).toEqual([]);
    expect(threadsOf("trailer", [comment("c1", { thread, words: "smaller, and lower", editedAt: "2026-10-13T12:00:00Z" })]).map((t) => [t.id, t.words, t.waiting])).toEqual([["c1", "smaller, and lower", false]]);
  });
});

describe("a brief's timeline lines", () => {
  const html = [
    '<div id="s-title" class="head">Hi</div>',
    '<div id="s-card" class="card"></div>',
    "<script>",
    'tl.fromTo("#s-title", { opacity: 0 }, { opacity: 1, duration: 0.3 }, 0.2);',
    'tl.to("#s-card", { x: 10, duration: 0.2 }, 1.5);',
    'tl.set({}, {}, 3.84);',
    "</script>",
  ].join("\n");
  it("are the ones placed in the part of the scene, with the markup of what they move", () => {
    const got = linesIn(html, 1.2, 2);
    expect(got.lines).toEqual(['L5: tl.to("#s-card", { x: 10, duration: 0.2 }, 1.5);']);
    expect(got.elements).toEqual(['L2: <div id="s-card" class="card"></div>']);
  });
});

describe("where a change lives", () => {
  it("is the producer when it asks for footage or something in the game, else the composition", () => {
    expect(fixOf("You need to edit the recipe in the unity project to include this").likely).toBe("producer");
    expect(fixOf("put the title as a TMPro asset falling in").likely).toBe("producer");
    expect(fixOf("the logo lands a beat late").likely).toBe("composition");
  });
});

const card = (slot: string) => `<template id="${slot}">
  <!-- ${slot}: a card that fades its heading in, then moves its box. -->
  <style>#${slot}-root { position: absolute; inset: 0; background: #101418; }</style>
  <div id="${slot}-root" data-composition-id="${slot}" data-width="1920" data-height="1080">
    <h2 id="${slot}-heading">Chapter</h2>
    <div id="${slot}-box"></div>
  </div>
  <script>
    (function () {
      var tl = gsap.timeline({ paused: true });
      tl.fromTo("#${slot}-heading", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0.1);
      tl.to("#${slot}-box", { x: 40, duration: 0.3 }, 1.6);
      window.__timelines["${slot}"] = tl;
    })();
  </script>
</template>
`;

let engine: Engine;

beforeEach(async () => {
  const made = await makeProducer();
  const store = await makeStore();
  const config = resolveConfig({ port: 80, store, producers: [{ id: "t", adapter: "fake", path: made.project, shotsDir: made.shots }] }, made.project, { HOMESTUDIO_FFMPEG: "ffmpeg" });
  engine = await createEngine({ config, adapters: { fake: { create: () => new FakeProducer({ active: 0, peak: 0, log: [] }, "t") } }, commitOf: async () => null });
  expect((await call("POST", "/api/compositions", { name: "devlog", shots: [{ producer: "t", shot: "alpha" }] })).statusCode).toBe(201);
  expect((await call("POST", "/api/compositions/devlog/authored", { slot: "chapter", html: card("chapter"), seconds: 3, at: 0 })).statusCode).toBe(201);
});

afterEach(async () => {
  await engine.close();
});

const call = (method: "GET" | "POST", url: string, payload?: unknown) => engine.app.inject({ method, url, payload: payload as never });

describe("the comment routes for a pass", () => {
  it("list the open threads, and brief one: its scene, the lines in its span, a key that skips it unchanged", async () => {
    expect((await call("POST", "/api/compositions/devlog/comments", { start: 1.4, end: 2, words: "the box should slide in from the left" })).statusCode).toBe(201);
    const threads = (await call("GET", "/api/threads")).json() as { threads: CommentThread[] };
    expect(threads.threads).toMatchObject([{ composition: "devlog", id: "c1", start: 1.4, end: 2, waiting: false }]);

    const res = await call("GET", "/api/compositions/devlog/comments/c1/brief");
    expect(res.statusCode, res.body).toBe(200);
    const brief = res.json() as CommentBrief;
    expect(brief.scenes.map((s) => [s.slot, s.kind, s.file])).toEqual([["chapter", "authored", "compositions/chapter.html"]]);
    expect(brief.scenes[0]!.about).toContain("a card that fades its heading in");
    expect(brief.scenes[0]!.lines).toHaveLength(1);
    expect(brief.scenes[0]!.lines[0]).toContain('"#chapter-box"');
    expect(brief.scenes[0]!.elements[0]).toContain('id="chapter-box"');
    expect(brief.fix.likely).toBe("composition");

    expect((await call("GET", `/api/compositions/devlog/comments/c1/brief?since=${brief.key}`)).json()).toEqual({ key: brief.key, unchanged: true });
    // Answered by Claude, it waits on the owner: out of the threads, and its brief has a new key.
    await call("POST", "/api/compositions/devlog/comments/c1/answers", { words: "Slides in now.", who: "claude" });
    expect(((await call("GET", "/api/threads")).json() as { threads: CommentThread[] }).threads).toEqual([]);
    expect(((await call("GET", `/api/compositions/devlog/comments/c1/brief?since=${brief.key}`)).json() as CommentBrief).waiting).toBe(true);
  }, 60_000);

  it("are offered as MCP tools that read, on both endpoints", () => {
    expect(engine.operations.tools(false).map((t) => t.name)).toEqual(expect.arrayContaining(["threads", "comment_brief"]));
  });
});
