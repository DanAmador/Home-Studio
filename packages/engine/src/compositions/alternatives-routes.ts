import type { FastifyInstance, FastifyReply } from "fastify";
import type { AddAlternative, ChooseAlternative, LinkedChoice, SwapFootage } from "@homestudio/contract/api";
import type { ToolDeclaration } from "../operations";
import { CompositionError, type Compositions } from "./compositions";

/** A scene's choices of footage (scenes made of scenes): the routes, and the tools they are for Claude. */

const TOOLS = {
  read: {
    name: "scene_alternatives", set: "scenes",
    title: "A scene's choices of footage",
    description:
      "What a scene of producer footage can play: the films it holds (`alternatives`, the one it was made with first), which of them plays (`playing`, an index), and `offered`, films it doesn't hold yet: " +
      "the other films of the playing case and the newest film of each other case of the same experiment. Refused for a scene that holds scenes (ask one of its scenes) and for one that plays no producer footage.",
    effect: "read",
  },
  add: {
    name: "add_scene_alternative", set: "scenes",
    title: "Add a film to a scene's choices",
    description:
      "Adds a film beside the ones a scene holds, by reference (nothing is copied, overwritten or deleted): a film of the playing case or of another case of the same experiment, from `scene_alternatives`' `offered`. " +
      "With `play` it plays it too: the scene's footage and data become that film's, its length, head, speed and cues as they were. One change Undo takes back. Answers the composition.",
    args: { shot: "The producer's shot that is the film, `<experiment>/<folder>`.", producer: "The scene's own producer when left out.", play: "Play it as well." },
  },
  choose: {
    name: "choose_scene_alternative", set: "scenes",
    title: "Choose which film a scene plays",
    description:
      "Plays one of the films a scene holds (`scene_alternatives`, by its index): its footage and data become that film's and its case is the one a refilm films and marks follow; its length, head, speed and cues stay as they were. " +
      "Choosing the first again puts the scene's file back exactly as it was made. One change Undo takes back. Answers the composition.",
    idempotent: true,
    args: { playing: "The index into the scene's `alternatives`." },
  },
  candidates: {
    name: "footage_candidates", set: "film",
    title: "Shots a clip can swap to",
    description: "The shots one footage element of a scene can swap to, ranked: other films of its case, other cases of its experiment, then shots of other experiments of the same recipe; kept ones first, then newest; dropped ones last in their group. Each says its review flag, whether it's outdated, whether it has the element's sync moment (`sync`, the moment it's cut on) and whether it plays now.",
    effect: "read",
    args: { element: "The element's id." },
  },
  // 352: the scene inspector's linked-footage picker.
  chooseLinked: {
    name: "choose_linked_footage", set: "film",
    title: "Choose a linked footage's film",
    description: "Makes one element of an authored scene that names its case (`data-case`, its linked footage `ref` from `scene_footage`) play another film of that case (`shot`), or its own again when `shot` is left out. One change Undo takes back.",
    args: { element: "The element's id.", ref: "The linked footage's ref, from `scene_footage`.", shot: "A film of its case, `<experiment>/<folder>`; left out, the film it names." },
  },
  swap: {
    name: "swap_footage", set: "film",
    title: "Swap a clip for another shot",
    description: "Makes one footage element play another shot of its recipe (from `footage_candidates`), keeping its sync moment on the same second of the composition by moving its in-point (`data-media-start`); its start, length and speed stay. When the new shot hasn't the moment, the in-point stays and `note` says so. What it played stays among its alternatives. One change Undo takes back.",
    args: { element: "The element's id.", shot: "The producer's shot, `<experiment>/<folder>`.", sync: "The moment to keep, a Script moment id without its scene (`event:hit:brute#1`); the element's own when left out." },
  },
} satisfies Record<string, ToolDeclaration>;

const fail = (reply: FastifyReply, error: unknown) => {
  if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
  throw error;
};

type Slotted = { Params: { name: string; slot: string } };
const path = "/api/compositions/:name/scenes/:slot/alternatives";

export function registerAlternatives(app: FastifyInstance, compositions: Compositions): void {
  app.get<Slotted>(path, { config: { tool: TOOLS.read } }, async (req, reply) => {
    try {
      return await compositions.sceneChoices(req.params.name, req.params.slot);
    } catch (error) {
      return fail(reply, error);
    }
  });

  const addBody = { type: "object", required: ["shot"], additionalProperties: false, properties: { shot: { type: "string", minLength: 1, maxLength: 200 }, producer: { type: "string", minLength: 1 }, play: { type: "boolean" } } } as const;
  app.post<Slotted & { Body: AddAlternative }>(path, { schema: { body: addBody }, config: { tool: TOOLS.add } }, async (req, reply) => {
    try {
      return await compositions.addAlternative(req.params.name, req.params.slot, req.body);
    } catch (error) {
      return fail(reply, error);
    }
  });

  const chooseBody = { type: "object", required: ["playing"], additionalProperties: false, properties: { playing: { type: "integer" } } } as const;
  app.put<Slotted & { Body: ChooseAlternative }>(`${path}/playing`, { schema: { body: chooseBody }, config: { tool: TOOLS.choose } }, async (req, reply) => {
    try {
      return await compositions.chooseAlternative(req.params.name, req.params.slot, req.body);
    } catch (error) {
      return fail(reply, error);
    }
  });

  const linkedBody = {
    type: "object",
    required: ["element", "ref"],
    additionalProperties: false,
    properties: { element: { type: "string", minLength: 1 }, ref: { type: "string", minLength: 1 }, shot: { type: "string", minLength: 1, maxLength: 200 } },
  } as const;
  app.put<Slotted & { Body: LinkedChoice }>("/api/compositions/:name/scenes/:slot/footage/choice", { schema: { body: linkedBody }, config: { tool: TOOLS.chooseLinked } }, async (req, reply) => {
    try {
      return await compositions.chooseLinked(req.params.name, req.params.slot, req.body);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.get<Slotted & { Querystring: { element: string } }>("/api/compositions/:name/scenes/:slot/footage/candidates", { schema: { querystring: { type: "object", required: ["element"], properties: { element: { type: "string", minLength: 1 } } } }, config: { tool: TOOLS.candidates } }, async (req, reply) => {
    try {
      return await compositions.footageCandidates(req.params.name, req.params.slot, req.query.element);
    } catch (error) {
      return fail(reply, error);
    }
  });

  const swapBody = { type: "object", required: ["element", "shot"], additionalProperties: false, properties: { element: { type: "string", minLength: 1 }, shot: { type: "string", minLength: 3, maxLength: 200 }, producer: { type: "string", minLength: 1 }, sync: { type: "string", minLength: 1, maxLength: 200 } } } as const;
  app.put<Slotted & { Body: SwapFootage }>("/api/compositions/:name/scenes/:slot/footage/swap", { schema: { body: swapBody }, config: { tool: TOOLS.swap } }, async (req, reply) => {
    try {
      return await compositions.swapFootage(req.params.name, req.params.slot, req.body);
    } catch (error) {
      return fail(reply, error);
    }
  });
}
