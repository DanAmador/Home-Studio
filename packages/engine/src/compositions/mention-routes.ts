import type { FastifyInstance } from "fastify";
import type { Mention, MentionsAnswer, StudioState } from "@homestudio/contract/api";
import { CompositionError, type Compositions } from "./compositions";
import { openComposition } from "@hyperframes/sdk";
import { elementsNamed, everyScene, mentionsOfSelection, resolveMentions, type MentionTimeline } from "./mentions";
import { elementAtPath, sceneSourceOf, type SceneSource } from "./scene-elements";
import { timelineOf } from "./timeline";
import type { ToolDeclaration } from "../operations";

/**
 * Mentions (HomeStudio#114): `mention` resolves what the owner pointed at (the mentions a drawer message
 * carried, or what is picked in the studio now) to what each names, so Claude Code is given what the
 * studio's conversation is.
 */

/** A mention as a request carries it: flat, the fields its kind names. */
export const mentionItem = {
  type: "object",
  required: ["kind"],
  properties: {
    kind: { enum: ["scene", "cue", "camera", "words", "audioClip", "track", "comment", "box", "range", "moment", "element"] },
    slot: { type: "string" },
    id: { type: "string" },
    path: { type: "string", maxLength: 400 },
    n: { type: "integer", minimum: 1, maximum: 99 },
    words: { type: "array", maxItems: 500, items: { type: "string" } },
    x: { type: "number" },
    y: { type: "number" },
    w: { type: "number" },
    h: { type: "number" },
    time: { type: "number", minimum: 0 },
    start: { type: "number", minimum: 0 },
    end: { type: "number", minimum: 0 },
    label: { type: "string", maxLength: 200 },
  },
} as const;

const TOOL: ToolDeclaration = {
  name: "mention", set: "studio",
  title: "Resolve mentions",
  description:
    "Resolves mentions to what they name in the composition, as a conversation message's mentions are put into Claude's turn: a `scene` (its slot, times, shot, speed, cues), a `cue` or `camera` key (its scene `slot` and `id`), " +
    "`words` (a run of the voice's `<clip>:w<n>` ids: their text and times), an `audioClip` (`id`), a `track` (`n`), a `comment` (`id`) a `box` on the picture (`x`, `y`, `w`, `h` as shares of it, at `time`) a `range` of the timeline (`start`, `end`, seconds of the composition: each scene it covers, the part of it in scene and footage seconds, and the cues, camera keys, words and audio clips inside, what `cut_range` would take out), a `moment` of the Script (`id`, as `script` lists it: when it is, its scene and words), or an `element` of a scene's own file by its id (`id` without the `#`, as a comment's `#round1-t7` writes it; `slot` when more than one scene has it), or one without an id by its `path` from scene `slot`'s root (`div[1]/div[3]`: each step its tag and place among its parent's children of that tag, from 1, as `studio_state`'s `selection.elements` names a pick on the picture), with the `time` it was picked at: its scene, its times in the composition and the scene, its words, and `source`, the function of the project's own generator that writes that scene (`score/build.py`'s `round1`) when one does. `timeline` lists each brought-in, authored or scene recipe's scene's `elements`. " +
    "Pass `picked: true` instead to resolve everything the owner has picked in the studio now (what `studio_state` selects), one mention for each pick. Each answer carries its `label` and `found`; one that names nothing now says why.",
  effect: "read",
  idempotent: true,
  args: { mentions: "The mentions to resolve, each `{ kind, … }` as above.", picked: "Resolve what is picked in the studio now, which must be open on this composition." },
};

export function registerMentions(app: FastifyInstance, compositions: Compositions, studio: () => StudioState): void {
  app.post<{ Params: { name: string }; Body: { mentions?: Mention[]; picked?: boolean } }>(
    "/api/compositions/:name/mentions",
    { schema: { body: { type: "object", additionalProperties: false, properties: { mentions: { type: "array", maxItems: 100, items: mentionItem }, picked: { type: "boolean" } } } }, config: { tool: TOOL } },
    async (req, reply) => {
      try {
        const { name } = req.params;
        let mentions = req.body?.mentions ?? [];
        if (req.body?.picked) {
          const state = studio();
          // Inside a composition the open one holds, what's picked is the edited one's (HomeStudio#115).
          const editing = state.open ? (state.target ?? state.composition) : null;
          if (!state.open || editing !== name) return reply.code(409).send({ error: "conflict", message: state.open ? `The studio is editing "${editing}", not "${name}": nothing of "${name}" is picked.` : "No studio page is open: nothing is picked." });
          mentions = [...mentionsOfSelection(state.selection), ...mentions];
        }
        if (mentions.length === 0) return reply.code(400).send({ error: "bad_request", message: "Give `mentions` to resolve, or `picked: true` for what is picked in the studio." });
        const answer: MentionsAnswer = { composition: name, mentions: await resolve(compositions, name, mentions) };
        return answer;
      } catch (error) {
        if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : "bad_request", message: error.message });
        throw error;
      }
    },
  );
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The mentions resolved against a composition as it is now: its timeline and its comments, and for an element the generator function that writes its scene. */
export async function resolve(compositions: Compositions, name: string, mentions: Mention[]) {
  const detail = await compositions.read(name);
  const timeline: MentionTimeline = timelineOf(detail, await compositions.narration(name));
  // An element without an id, named by its path in its scene's file (a pick on the picture), is read from that file.
  for (const m of mentions) {
    if (m.kind !== "element" || m.id || !m.path || !m.slot) continue;
    const scene = everyScene(timeline.scenes).find((s) => s.slot === m.slot);
    if (!scene || scene.elements?.some((e) => e.path === m.path)) continue;
    const html = await compositions.sceneHtml(name, m.slot).then((r) => r.html, () => null);
    const at = html === null ? null : elementAtPath((await openComposition(html)).getRootElements(), html, scene.seconds, m.slot, m.path);
    if (at) scene.elements = [...(scene.elements ?? []), { ...(at.id ? { id: at.id } : {}), path: at.path, tag: at.tag, start: r3(scene.start + at.start), end: r3(scene.start + at.start + at.duration), text: at.text }];
  }
  const comments = mentions.some((m) => m.kind === "comment") ? (await compositions.comments.list(name)).comments : [];
  const moments = mentions.some((m) => m.kind === "moment") ? (await compositions.script(name)).moments : [];
  const slots = new Set(mentions.flatMap((m) => (m.kind === "element" ? elementsNamed(timeline, m, m.slot).slice(0, 1).map((g) => g.scene.slot) : [])));
  const sources = new Map<string, SceneSource>();
  for (const slot of slots) {
    const source = await sceneSourceOf(detail.folder, slot);
    if (source) sources.set(slot, source);
  }
  return resolveMentions(timeline, comments, mentions, moments, sources);
}
