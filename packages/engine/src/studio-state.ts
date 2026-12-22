import type { FastifyInstance } from "fastify";
import type { StudioPublish, StudioState } from "@homestudio/contract/api";

/** The playhead's frame: compositions run at 30 a second, as anchors count them. */
const FPS = 30;

/**
 * What the studio page shows now (HomeStudio#107): the composition it has open, its playhead and what's
 * picked, published by the page as it changes (a small PUT, debounced) and kept in memory only, so an
 * agent can act on "this clip" or "here". The last page to publish wins; a restart forgets it.
 */
export function registerStudioState(app: FastifyInstance): () => StudioState {
  let state: StudioState = { open: false };

  const ids = { type: "array", maxItems: 500, items: { type: "string", maxLength: 200 } } as const;
  const body = {
    type: "object",
    required: ["composition", "time", "selection"],
    additionalProperties: false,
    properties: {
      composition: { type: "string", minLength: 1, maxLength: 200 },
      target: { type: "string", minLength: 1, maxLength: 200 },
      path: { type: "array", maxItems: 40, items: { type: "string", maxLength: 200 } },
      time: { type: "number", minimum: 0 },
      format: { type: "string", pattern: "^\\d+x\\d+$" },
      selection: {
        type: "object",
        additionalProperties: false,
        properties: {
          scenes: ids,
          cues: { type: "array", maxItems: 500, items: { type: "object", required: ["slot", "id"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" } } } },
          camera: { type: "array", maxItems: 500, items: { type: "object", required: ["slot", "id"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" } } } },
          audioClips: ids,
          tracks: { type: "array", maxItems: 99, items: { type: "integer", minimum: 1, maximum: 99 } },
          words: ids,
          comments: ids,
          range: { type: "object", required: ["start", "end"], additionalProperties: false, properties: { start: { type: "number", minimum: 0 }, end: { type: "number", minimum: 0 } } },
          elements: {
            type: "array",
            maxItems: 50,
            items: {
              type: "object",
              required: ["slot", "time"],
              additionalProperties: false,
              properties: { slot: { type: "string", maxLength: 200 }, id: { type: "string", maxLength: 200 }, path: { type: "string", maxLength: 400 }, time: { type: "number", minimum: 0 } },
            },
          },
        },
      },
    },
  } as const;

  app.put<{ Body: StudioPublish }>("/api/studio", { schema: { body } }, async (req, reply) => {
    const { composition, target, path, time, format, selection } = req.body;
    state = {
      open: true,
      composition,
      ...(target && target !== composition ? { target, path: path ?? [composition] } : {}),
      time,
      frame: Math.round(time * FPS),
      ...(format ? { format } : {}),
      selection: { scenes: [], cues: [], camera: [], audioClips: [], tracks: [], words: [], comments: [], ...selection },
      at: new Date().toISOString(),
    };
    return reply.code(204).send();
  });

  app.get(
    "/api/studio",
    {
      config: {
        tool: {
          name: "studio_state", set: "studio",
          title: "What the studio shows",
          description:
            "What the owner has open in the studio now: the composition, the playhead (`time` in seconds of the composition, `frame` at 30 a second), the format shown, " +
            "and what's picked: scene slots, cues and camera keyframes (`slot`, `id`), audio clip ids, track numbers, words (`<clip>:w<n>`, as `narration_brief` names them), comments (their ids, from `comments`), the `range` marked on the timeline (`start`, `end`, seconds of the composition: the owner's I to O, what \"this bit\" or \"cut this\" means; `mention` resolves it and `cut_range` takes it out), and `elements`, the element of a scene picked on the picture (a double-click in the player): its scene `slot`, its `id`, else its `path` from the scene's root (`div[1]/div[3]`, each step its tag and place among its parent's children of that tag), and the `time` it was picked at, which `mention` resolves to its scene, times and source. " +
            "Read it when the owner says \"this clip\", \"here\" or \"these words\". `at` says when the page last published it; `open` is false when no studio page has. " +
            "When the owner has gone inside a composition that the open one holds, `target` is the composition being edited (edit it, not `composition`: what's picked is its) and `path` the way down to it " +
            "(`[\"devlog\", \"segment\"]`: the scene `segment` of devlog), and `time` is in the target's own seconds.",
          effect: "read",
        },
      },
    },
    async () => state,
  );
  return () => state;
}
