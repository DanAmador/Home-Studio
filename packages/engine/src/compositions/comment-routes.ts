import type { FastifyInstance, FastifyReply } from "fastify";
import type { CommentEdit, CommentWho, NewComment } from "@homestudio/contract/api";
import { CompositionError, type Compositions } from "./compositions";
import { answering } from "./record";
import { ANSWERS_HEADER, type ToolDeclaration } from "../operations";

/**
 * Comments (HomeStudio#113): the routes the studio pins, answers, resolves and changes them with, and the
 * ones Claude's tools are: list, add, answer and resolve. Taking one away and changing its span
 * or words stay the owner's. Every answer is `{ comment, comments }`: the comment acted on and all of them.
 *
 * An edit made for a comment says so with `answers` (the header `x-answers`; the tools take it as an
 * argument): the comment must be there, and each change made in the request says so in the edit log (`answers`).
 */

const box = { type: "object", required: ["x", "y", "w", "h"], additionalProperties: false, properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } } } as const;
const element = { type: "object", required: ["slot", "id"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" } } } as const;
const words = { type: "string", maxLength: 4000 } as const;
const who = { enum: ["owner", "claude"] } as const;

const UNDO = "One change Undo takes back.";

const TOOLS = {
  list: {
    name: "comments", set: "comments",
    title: "Comments",
    description:
      "The comments pinned to a composition: what the owner (or you) said needs changing, each a span of the cut in seconds (`start`, `end`), maybe a `box` on the picture (shares of it) or an `element` (a scene `slot` and the `id` of a cue or of an element of the scene's file, which the words write `#id`: `mention` it as `{ kind: 'element', slot, id }` for its times, words and the generator function that writes it), " +
      "its `words`, who wrote it, whether it's `open` or `resolved`, its `thread` of answers and the edits that answered it (`answeredBy`). Pass `state: open` for what is left to do. " +
      "Work through them: edit for one with `answers: <its id>` on the edit tool, `answer_comment` to say what you did or ask, then `resolve_comment`.",
    effect: "read",
    args: { state: "`open` for what is left to do, `resolved`, or `all` (the default)." },
    answers: false,
  },
  add: {
    name: "add_comment", set: "comments",
    title: "Pin a comment",
    description: `Pins a comment of your own to a span of the composition (seconds of it; \`end\` unsaid, just the moment), optionally to a \`box\` on the picture (x, y, w, h as shares of it) or an \`element\` (a cue, or an element of a scene's file by id): something you noticed needs changing and won't change now. ${UNDO}`,
    fixed: { who: "claude" },
    args: { start: "Where it starts, seconds of the composition.", end: "Where it ends, seconds of the composition.", words: "What needs changing there.", box: "x, y, w, h as shares of the picture.", element: "Its scene `slot` and the `id` of a cue or of an element of the scene's file (`timeline` lists a scene's `elements`)." },
    answers: false,
  },
  answer: {
    name: "answer_comment", set: "comments",
    title: "Answer a comment",
    description: `Adds to a comment's thread as Claude: what you did for it, or a question for the owner. It stays open. ${UNDO}`,
    fixed: { who: "claude" },
    args: { id: "The comment's id, from `comments`.", words: "What you say." },
    answers: false,
  },
  resolve: {
    name: "resolve_comment", set: "comments",
    title: "Resolve a comment",
    description: `Resolves a comment once it's dealt with, keeping the edits made for it (\`answers\`) as what answered it; \`words\` adds a last answer to its thread. The owner can reopen it. ${UNDO}`,
    fixed: { who: "claude" },
    args: { id: "The comment's id, from `comments`.", words: "A last answer saying what was done." },
    answers: false,
  },
  // 352: the thread's Reopen.
  reopen: { name: "reopen_comment", set: "comments", title: "Reopen a comment", description: `Opens a resolved comment again (its id, from \`comments\` with \`state: "resolved"\`): it is waiting to be dealt with once more. ${UNDO}`, args: { id: "The comment's id." }, answers: false },
} satisfies Record<string, ToolDeclaration>;

export function registerComments(app: FastifyInstance, compositions: Compositions): void {
  type Named = { Params: { name: string } };
  type Commented = { Params: { name: string; id: string } };
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
      throw error;
    }
  };

  // An edit made for a comment (`answers`): checked before it is made, and noted on each change it makes.
  const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
  app.addHook("onRequest", (req, _reply, done) => {
    const id = req.headers[ANSWERS_HEADER];
    if (typeof id === "string" && id && WRITES.has(req.method) && req.url.startsWith("/api/compositions/")) answering.run(id, done);
    else done();
  });
  app.addHook("preHandler", async (req, reply) => {
    const id = answering.getStore();
    const name = (req.params as { name?: string } | undefined)?.name;
    if (!id || !name) return;
    await run(reply, () => compositions.comments.one(name, id));
  });

  app.get<Named & { Querystring: { state?: "open" | "resolved" | "all" } }>(
    "/api/compositions/:name/comments",
    { schema: { querystring: { type: "object", properties: { state: { enum: ["open", "resolved", "all"] } } } }, config: { tool: TOOLS.list } },
    async (req, reply) => run(reply, () => compositions.comments.list(req.params.name, req.query.state)),
  );
  const newBody = {
    type: "object",
    required: ["start", "words"],
    additionalProperties: false,
    properties: { start: { type: "number", minimum: 0 }, end: { type: "number", minimum: 0 }, box, element, words, who },
  } as const;
  app.post<Named & { Body: NewComment }>("/api/compositions/:name/comments", { schema: { body: newBody }, config: { tool: TOOLS.add } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.comments.add(req.params.name, req.body))),
  );
  const editBody = {
    type: "object",
    additionalProperties: false,
    properties: { start: { type: "number", minimum: 0 }, end: { type: "number", minimum: 0 }, words, box: { anyOf: [box, { type: "null" }] }, element: { anyOf: [element, { type: "null" }] } },
  } as const;
  app.patch<Commented & { Body: CommentEdit }>("/api/compositions/:name/comments/:id", { schema: { body: editBody } }, async (req, reply) => run(reply, () => compositions.comments.edit(req.params.name, req.params.id, req.body)));
  app.delete<Commented>("/api/compositions/:name/comments/:id", async (req, reply) => run(reply, () => compositions.comments.remove(req.params.name, req.params.id)));
  // Every open comment Claude answered last and the owner hasn't since (the red ones), as one change: the query says which, so a bare DELETE takes nothing away.
  app.delete<Named & { Querystring: { waiting: "owner" } }>(
    "/api/compositions/:name/comments",
    { schema: { querystring: { type: "object", required: ["waiting"], properties: { waiting: { enum: ["owner"] } } } } },
    async (req, reply) => run(reply, () => compositions.comments.removeWaiting(req.params.name)),
  );
  const answerBody = { type: "object", required: ["words"], additionalProperties: false, properties: { words, who } } as const;
  app.post<Commented & { Body: { words: string; who?: CommentWho } }>("/api/compositions/:name/comments/:id/answers", { schema: { body: answerBody }, config: { tool: TOOLS.answer } }, async (req, reply) =>
    run(reply, () => compositions.comments.answer(req.params.name, req.params.id, req.body.words, req.body.who)),
  );
  const resolveBody = { type: "object", additionalProperties: false, properties: { words, who } } as const;
  app.post<Commented & { Body?: { words?: string; who?: CommentWho } }>("/api/compositions/:name/comments/:id/resolve", { schema: { body: resolveBody }, config: { tool: TOOLS.resolve } }, async (req, reply) =>
    run(reply, () => compositions.comments.resolve(req.params.name, req.params.id, req.body?.words, req.body?.who)),
  );
  app.post<Commented>("/api/compositions/:name/comments/:id/reopen", { config: { tool: TOOLS.reopen } }, async (req, reply) => run(reply, () => compositions.comments.reopen(req.params.name, req.params.id)));
}
