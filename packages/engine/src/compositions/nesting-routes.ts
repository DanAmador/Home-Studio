import type { FastifyInstance } from "fastify";
import { CompositionError, type Compositions } from "./compositions";
import type { ToolDeclaration } from "../operations";

/** A composition put inside another (HomeStudio#115): the route, and the tool it is for Claude. */

const TOOL: ToolDeclaration = {
  name: "add_composition_scene", set: "scenes",
  title: "Put a composition inside this one",
  description:
    "Puts another composition into this one as a scene at its end (or, with `in`, at the end of a holding scene), by reference: the scene plays that composition's own scenes and sound where they are kept, lasts as long as it does (its end trims with `set_scene_length`) " +
    "and follows every change made to it. Edit what plays inside by editing that composition itself. Refused when it would hold itself anywhere down, and when its scenes are named like scenes this one plays already. " +
    "One change Undo takes back. Answers the composition.",
  args: { composition: "The composition to put inside, from `composition` without a name.", in: "The holding scene to put it last inside (a scene made of scenes); the top level when left out." },
};

export function registerNesting(app: FastifyInstance, compositions: Compositions): void {
  app.post<{ Params: { name: string }; Body: { composition: string; in?: string } }>(
    "/api/compositions/:name/compositions",
    { schema: { body: { type: "object", required: ["composition"], additionalProperties: false, properties: { composition: { type: "string", minLength: 1 }, in: { type: "string", minLength: 1 } } } }, config: { tool: TOOL } },
    async (req, reply) => {
      try {
        return await compositions.addComposition(req.params.name, req.body.composition, req.body.in);
      } catch (error) {
        if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
        throw error;
      }
    },
  );
}
