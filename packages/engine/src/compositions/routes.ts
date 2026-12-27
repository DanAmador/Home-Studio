import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import * as z from "zod/v4";
import { ROWS } from "@homestudio/contract/scenes";
import type { LiftClips, LowerClips, MoveAbove, PasteItems, RemoveItems, AudioClipEdit, AudioTrackEdit, CaptionEdit, CutRecut, ClipCopyEdit, SetAnchor, WordCut, WordEdit, ElementTimes, GroupScenes, NewAudioClip, SceneOrder, Within, RangeCut, SceneSplit, SoundSplit, CompositionAboutEdit, CompositionDeliveryEdit, CompositionHistory, LineEdit, CueElementCopy, CueElementEdit, FramingEdit, ImportComposition, NewComposition, SceneVariables, SetCamera, SetCue, SetRow, SetSceneJoint } from "@homestudio/contract/api";
import { MetaError, scriptForMeta, writeMeta, type MetaTurn } from "../agent/delivery-meta";
import type { AgentSessions } from "../agent/session";
import { sendFile } from "../files";
import { MarksError } from "../marks";
import { StoreError } from "../store";
import { FILMS_WAIT, hasRuntime, runtimeSource, runtimeUrl } from "./runtime";
import { AUDIO_TYPES } from "./audio";
import { CompositionError, type Compositions } from "./compositions";
import { registerComments } from "./comment-routes";
import { registerCommentBriefs } from "./comment-brief";
import { timelineOf } from "./timeline";
import type { ToolDeclaration } from "../operations";
import { madeByOfEdit } from "../made-by";

/** The most actions a scene's camera track takes in one `set_camera`: a key every 2 s over three hours. */
export const CAMERA_ACTIONS = 5400;

const MEDIA: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ...AUDIO_TYPES,
};

/** What "Write it for me" needs beyond the compositions: the agent that writes (none, where the config names none) and where its turn runs. */
export interface DeliveryWriting extends MetaTurn {
  sessions: AgentSessions | null;
}

/** The composition routes (issue #30). Every edit answers with the composition as it is now. `removed` hears a composition deleted: its run's Review is dropped (330 R4). */
export function registerCompositions(app: FastifyInstance, compositions: Compositions, writing?: DeliveryWriting, removed?: (name: string) => Promise<void>): void {
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof MetaError) return reply.code(error.status).send({ error: error.status === 503 ? "no_agent" : "agent_failed", message: error.message });
    if (error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
    if (error instanceof StoreError || error instanceof MarksError) return reply.code(409).send({ error: "conflict", message: error.message });
    throw error;
  };
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      return fail(reply, error);
    }
  };
  registerComments(app, compositions);
  registerCommentBriefs(app, compositions);
  type Named = { Params: { name: string } };
  type Slotted = { Params: { name: string; slot: string } };

  app.get("/api/compositions", async () => compositions.list());
  app.get<Named>("/api/compositions/:name", async (req, reply) => run(reply, () => compositions.read(req.params.name)));
  app.get<Named>("/api/compositions/:name/narration", { config: { tool: TOOLS.narration } }, async (req, reply) => run(reply, () => compositions.narration(req.params.name)));
  /** The whole timeline as the studio draws it, for an agent about to edit (HomeStudio#107). */
  app.get<Named>(
    "/api/compositions/:name/timeline",
    {
      config: {
        tool: {
          name: "timeline", set: "studio",
          title: "Timeline",
          description:
            "The whole timeline as the owner sees it in the studio, in seconds of the composition (30 frames a second): each scene's start and end, its `head` " +
            "(footage second `head + t × rate` plays at scene second t), its speed (`rate`), the seconds it `hold`s its last frame, its `anchor`; its cues (start, end, kind, words, target, " +
            "`trimmedOut`, anchors) and camera keyframes; the audio tracks (gain, `muted`, `solo`, `voice`, `duck`) with their clips (start, end, `mediaStart`, gain `volume`, `fadeIn`, `fadeOut`, `ducked`); " +
            "each voice's words (`<clip>:w<n>`, with what holds to each, and `heard` where the owner corrected one); the captions' groups and overrides; and every anchor with its `flag` " +
            "(`cut`, `missing`, `first`, `conflict`, `outside`, or null when it lands where it says). A scene playing another composition says which (`composition`); `heldIn` lists where this one plays inside others, " +
            "and `target`/`path` say the studio is editing it from inside another (`path` from the open composition down). Read it before an edit; the write tools answer with the composition as it is after.",
          effect: "read",
        },
      },
    },
    async (req, reply) => run(reply, async () => timelineOf(await compositions.read(req.params.name), await compositions.narration(req.params.name), await compositions.where(req.params.name))),
  );
  /** The Script (T3.1): the video's moments in its own seconds, for cutting and cueing on them. */
  app.get<Named>(
    "/api/compositions/:name/script",
    {
      config: {
        tool: {
          name: "script", set: "studio",
          title: "Script",
          description:
            "The video's moments in its own seconds: what was said, done and marked, scene by scene. Cut and cue on these instead of guessing seconds. " +
            "Each moment has an `id`, `at` (and `end` for a sentence, a mark over a range or a comment), its `kind` (`sentence` of the narration, an `action` in the words the producer gives it " +
            "(\"Click the Details button\"), a `beat`, a `mark` people pinned, an open `comment`), the scene `slot` it falls in, its `text`, and `ref`: the shot and its second (`clipSecond`), " +
            "a sentence's first and last word (`<clip>:w<n>`), the comment's id. A scene's moments are placed through its head and speed and left out once a trim or cut takes them out of it. " +
            "Ids stay the same across a refilm (`<slot>/action:<verb>:<who>#n`): `set_anchor` holds a scene's start or a cue to one by `moment`, and `mention` resolves one with `{ kind: \"moment\", id }`.",
          effect: "read",
        },
      },
    },
    async (req, reply) => run(reply, () => compositions.script(req.params.name)),
  );

  const size = { type: "integer", minimum: 16, maximum: 8192 } as const;
  const shots = { type: "array", items: { type: "object", required: ["producer", "shot"], properties: { producer: { type: "string" }, shot: { type: "string" } } } } as const;
  const newBody = {
    type: "object",
    required: ["name", "shots"],
    properties: {
      name: { type: "string" },
      role: { enum: ["show", "film", "copy"] },
      shots,
      width: size,
      height: size,
      spans: { type: "object" },
      title: { type: "string" },
      about: { type: "string" },
      language: { type: "string" },
      producer: { type: "string" },
      project: { type: "string" },
      meta: { type: "object", additionalProperties: { type: "string" } },
    },
  } as const;
  app.post<{ Body: NewComposition }>("/api/compositions", { schema: { body: newBody }, config: { tool: TOOLS.createComposition } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.create(req.body))),
  );

  /** What the video is called, what it's for, its language and its meta (HomeStudio#83). */
  const aboutBody = {
    type: "object",
    additionalProperties: false,
    properties: { title: { type: "string" }, about: { type: "string" }, language: { type: "string" }, meta: { type: "object", additionalProperties: { type: "string" } } },
  } as const;
  app.patch<Named & { Body: CompositionAboutEdit }>("/api/compositions/:name", { schema: { body: aboutBody }, config: { tool: TOOLS.setAbout } }, async (req, reply) => run(reply, () => compositions.setAbout(req.params.name, req.body)));

  /**
   * What it goes out as, and which of its renders goes (HomeStudio#118): one record for the video, not one per
   * take. Only what the body names is changed; `ships` names a render per format, null to ship none, and `formats`
   * what a format says of its own, null to say it the shared way. `sent` is a property nothing may satisfy: the
   * server's validator drops an unknown property without a word, which would let a client believe it had written
   * what has been uploaded, so the body that carries it is refused. Only the upload writes it.
   */
  const deliveryBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      record: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      fields: { type: "array", items: { type: "object", required: ["key", "value"], additionalProperties: false, properties: { key: { type: "string" }, value: { type: "string" } } } },
      destinations: { type: "array", items: { enum: ["hubspot", "youtube", "tiktok"] } },
      ships: { type: "object", additionalProperties: { type: ["string", "null"] } },
      formats: {
        type: "object",
        additionalProperties: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { title: { type: "string" }, description: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
        },
      },
      madeForKids: { type: "boolean" },
      categoryId: { type: "string" },
      sent: false,
    },
  } as const;
  app.get<Named>("/api/compositions/:name/delivery", async (req, reply) => run(reply, () => compositions.delivery(req.params.name)));
  app.put<Named & { Body: CompositionDeliveryEdit }>("/api/compositions/:name/delivery", { schema: { body: deliveryBody } }, async (req, reply) =>
    run(reply, () => compositions.setDelivery(req.params.name, req.body)),
  );
  /**
   * Claude writes the title, description and tags it goes out under, once for the video and once for each format
   * that ships (the formats with a pick in `ships`; every format the composition renders in while none is picked,
   * for a video written about before it is rendered). The answer is written as the owner's own edit would be, over
   * what is there, and read back: the owner changes it before anything is sent. A turn that fails writes nothing.
   */
  app.post<Named>("/api/compositions/:name/delivery/write", async (req, reply) =>
    run(reply, async () => {
      const [detail, kept] = await Promise.all([compositions.read(req.params.name), compositions.delivery(req.params.name)]);
      const picked = Object.keys(kept.ships);
      const formats = picked.length > 0 ? picked : detail.formats.map((f) => f.id);
      const script = scriptForMeta(await compositions.script(req.params.name));
      const edit = await writeMeta(writing?.sessions ?? null, detail, script, formats, writing ?? { cwd: "", mcpUrl: "", timeoutMs: 0 });
      return compositions.setDelivery(req.params.name, edit);
    }),
  );

  /** A scene's own clip copy over its shot's. */
  const copyText = { type: ["string", "null"], maxLength: 2000 } as const;
  const clipCopyBody = { type: "object", additionalProperties: false, properties: { title: copyText, about: copyText } } as const;
  app.put<Slotted & { Body: ClipCopyEdit }>("/api/compositions/:name/scenes/:slot/copy", { schema: { body: clipCopyBody }, config: { tool: TOOLS.setClipCopy } }, async (req, reply) =>
    run(reply, () => compositions.setClipCopy(req.params.name, req.params.slot, req.body)),
  );

  /** A caption on each action of a scene's footage: a tutorial's per-action captions, in one change. */
  app.post<Slotted>("/api/compositions/:name/scenes/:slot/action-captions", { config: { tool: TOOLS.captionActions } }, async (req, reply) =>
    run(reply, () => compositions.captionActions(req.params.name, req.params.slot)),
  );

  /**
   * A scene's camera track applied after, whole (HomeStudio#98): each action a `data-camera` zoom cue. As many actions as the camera
   * follow writes on a long recording (comedy-pass 517: 301 on a 37 minute show, a key every few seconds), up to a three hour one.
   */
  const cameraBody = { type: "object", required: ["actions"], additionalProperties: false, properties: { actions: { type: "array", maxItems: CAMERA_ACTIONS, items: { type: "object" } } } } as const;
  app.put<Slotted & { Body: SetCamera }>("/api/compositions/:name/scenes/:slot/camera", { schema: { body: cameraBody }, config: { tool: TOOLS.setCamera } }, async (req, reply) =>
    run(reply, () => compositions.setCamera(req.params.name, req.params.slot, req.body.actions)),
  );

  /** A scene's joint with the one before it, on its host (scenes-blend 393). */
  const jointBody = {
    type: "object",
    additionalProperties: false,
    properties: { blend: { type: ["number", "null"] }, ease: { type: ["string", "null"] }, carry: { type: ["boolean", "null"] }, transition: { type: ["string", "null"] }, also: { type: "array", maxItems: 500, items: { type: "string" } } },
  } as const;
  app.put<Slotted & { Body: SetSceneJoint }>("/api/compositions/:name/scenes/:slot/joint", { schema: { body: jointBody }, config: { tool: TOOLS.setSceneJoint } }, async (req, reply) =>
    run(reply, () => compositions.setSceneJoint(req.params.name, req.params.slot, req.body)),
  );
  app.post<Named>("/api/compositions/:name/continuous", { config: { tool: TOOLS.makeContinuous } }, async (req, reply) => run(reply, () => compositions.makeContinuous(req.params.name)));

  /** The camera follows whoever talks, from the recordings' speakers (two-new-shows 413). */
  const followBody = {
    type: "object",
    additionalProperties: false,
    properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 }, id: { type: "string", minLength: 1 }, size: { anyOf: [{ type: "string", enum: ["chest", "head", "wide", "medium", "close"] }, { type: "number", exclusiveMinimum: 0, maximum: 1 }] }, gap: { type: "number", minimum: 0, maximum: 30 }, hold: { type: "number", minimum: 0, maximum: 60 }, turn: { type: "number", minimum: 0, maximum: 30 }, after: { type: "number", minimum: 0, maximum: 30 }, least: { type: "number", minimum: 0, maximum: 30 }, zoom: { type: "number", minimum: 1, maximum: 10 }, pan: { type: "number", minimum: 0, maximum: 5 }, cut: { type: "string", enum: ["never", "far"] }, blend: { type: "number", minimum: 0, maximum: 30 }, ease: { type: "string" }, push: { type: "number", minimum: 0, maximum: 0.5 }, lean: { type: "number", minimum: 0, maximum: 1 }, pixels: { type: "number", minimum: 16, maximum: 8192 }, links: { type: "object", maxProperties: 50, additionalProperties: { type: "string", minLength: 1, maxLength: 40 } } },
  } as const;
  type Follow = { from?: number; to?: number; id?: string; size?: "chest" | "head" | "wide" | "medium" | "close" | number; gap?: number; hold?: number; turn?: number; after?: number; least?: number; zoom?: number; pan?: number; cut?: "never" | "far"; blend?: number; ease?: string; push?: number; lean?: number; pixels?: number; links?: Record<string, string> };
  app.post<Named & { Body: Follow }>("/api/compositions/:name/follow-speakers", { schema: { body: followBody }, config: { tool: TOOLS.followSpeakers } }, async (req, reply) =>
    run(reply, () => {
      const { from, to, id, ...opts } = req.body ?? {};
      return compositions.followSpeakers(req.params.name, { from, to, ...(id ? { id } : {}) }, opts);
    }),
  );

  /** The camera's shot list, planned like an editor's from the people boxes, who speaks and the reactions (two-new-shows 441). */
  const planBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      from: { type: "number", minimum: 0 },
      to: { type: "number", minimum: 0 },
      id: { type: "string", minLength: 1 },
      turn: { type: "number", minimum: 0, maximum: 30 },
      after: { type: "number", minimum: 0, maximum: 30 },
      least: { type: "number", minimum: 0, maximum: 30 },
      hold: { type: "number", minimum: 0, maximum: 60 },
      links: { type: "object", maxProperties: 50, additionalProperties: { type: "string", minLength: 1, maxLength: 40 } },
    },
  } as const;
  type Plan = { from?: number; to?: number; id?: string; turn?: number; after?: number; least?: number; hold?: number; links?: Record<string, string> };
  app.post<Named & { Body: Plan }>("/api/compositions/:name/plan-shots", { schema: { body: planBody }, config: { tool: TOOLS.planShots } }, async (req, reply) =>
    run(reply, () => {
      const { from, to, id, ...opts } = req.body ?? {};
      return compositions.planShots(req.params.name, { from, to, ...(id ? { id } : {}) }, opts);
    }),
  );

  const whoSaidBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      from: { type: "number", minimum: 0 },
      to: { type: "number", minimum: 0 },
      holdOut: { type: "array", minItems: 2, maxItems: 2, items: { type: "number", minimum: 0 } },
      language: { type: "string", maxLength: 40 },
      model: { type: "string", maxLength: 80 },
      join: { type: "number", minimum: 0, maximum: 1 },
    },
  } as const;
  type WhoSaid = { from?: number; to?: number; holdOut?: [number, number]; language?: string; model?: string; join?: number };
  app.post<Named & { Body: WhoSaid }>("/api/compositions/:name/who-said", { schema: { body: whoSaidBody }, config: { tool: TOOLS.whoSaid } }, async (req, reply) =>
    run(reply, () => {
      const { from, to, ...opts } = req.body ?? {};
      return compositions.whoSaid(req.params.name, { from, to }, opts);
    }),
  );

  // A stretch's voice words (inspects-runs 460): what the words and first-word-times steps of a workflow read.
  const voiceWordsBody = { type: "object", additionalProperties: false, properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 }, heard: { type: "boolean" } } } as const;
  app.post<Named & { Body: { from?: number; to?: number; heard?: boolean } }>("/api/compositions/:name/voice-words", { schema: { body: voiceWordsBody }, config: { tool: TOOLS.voiceWords } }, async (req, reply) =>
    run(reply, () => compositions.voiceWords(req.params.name, { from: req.body?.from, to: req.body?.to }, req.body?.heard === true)),
  );

  const importBody = {
    type: "object",
    required: ["producer", "path"],
    additionalProperties: false,
    properties: { producer: { type: "string" }, path: { type: "string" }, name: { type: "string" } },
  } as const;
  app.post<Named>("/api/compositions/:name/adopt", async (req, reply) => run(reply, () => compositions.adopt(req.params.name)));
  app.post<{ Body: ImportComposition }>("/api/compositions/import", { schema: { body: importBody } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.importFrom(req.body.producer, req.body.path, req.body.name))),
  );

  const shotsBody = { type: "object", required: ["shots"], properties: { shots, spans: { type: "object" }, in: { type: "string" } } } as const;
  app.post<Named & { Body: Pick<NewComposition, "shots" | "spans"> & Within }>("/api/compositions/:name/shots", { schema: { body: shotsBody }, config: { tool: TOOLS.addShots } }, async (req, reply) =>
    run(reply, () => compositions.addShots(req.params.name, req.body.shots, req.body.spans, req.body.in)),
  );
  app.delete<Slotted>("/api/compositions/:name/shots/:slot", { config: { tool: TOOLS.removeShot } }, async (req, reply) => run(reply, () => compositions.removeShot(req.params.name, req.params.slot)));
  const removeBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      slots: { type: "array", items: { type: "string" } },
      cut: { type: "boolean", const: true },
      sounds: { type: "array", items: { type: "string" } },
      texts: { type: "array", items: { type: "object", required: ["slot", "id"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" } } } },
    },
  } as const;
  app.post<Named & { Body: RemoveItems }>("/api/compositions/:name/delete", { schema: { body: removeBody }, config: { tool: TOOLS.removeItems } }, async (req, reply) =>
    run(reply, () => compositions.removeItems(req.params.name, req.body)),
  );
  const clipSlots = { type: "array", minItems: 1, items: { type: "string" } } as const;
  const liftBody = { type: "object", required: ["slots"], additionalProperties: false, properties: { slots: clipSlots, row: { type: "integer", minimum: 1, maximum: ROWS }, at: { type: "number", minimum: 0 } } } as const;
  app.post<Named & { Body: LiftClips }>("/api/compositions/:name/lift", { schema: { body: liftBody }, config: { tool: TOOLS.liftClips } }, async (req, reply) =>
    run(reply, () => compositions.liftClips(req.params.name, req.body)),
  );
  const lowerBody = { type: "object", required: ["slots"], additionalProperties: false, properties: { slots: clipSlots, before: { type: "string" }, after: { type: "string" } } } as const;
  app.post<Named & { Body: LowerClips }>("/api/compositions/:name/lower", { schema: { body: lowerBody }, config: { tool: TOOLS.lowerClips } }, async (req, reply) =>
    run(reply, () => compositions.lowerClips(req.params.name, req.body)),
  );
  app.post<Named & { Body: MoveAbove }>("/api/compositions/:name/above/move", { schema: { body: liftBody }, config: { tool: TOOLS.moveAbove } }, async (req, reply) =>
    run(reply, () => compositions.moveAbove(req.params.name, req.body)),
  );
  const pasteBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      from: { type: "string" },
      cut: { type: "boolean", const: true },
      before: { type: "string" },
      after: { type: "string" },
      clips: { type: "array", items: { type: "object", required: ["slot"], additionalProperties: false, properties: { slot: { type: "string" }, as: { type: "string" }, names: { type: "object", additionalProperties: { type: "string" } }, start: { type: "number", minimum: 0 }, row: { type: "integer", minimum: 1, maximum: ROWS } } } },
      sounds: { type: "array", items: { type: "object", required: ["id", "start"], additionalProperties: false, properties: { id: { type: "string" }, as: { type: "string" }, start: { type: "number", minimum: 0 }, track: { type: "integer", minimum: 1, maximum: 99 } } } },
      texts: { type: "array", items: { type: "object", required: ["slot", "id", "start"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" }, as: { type: "string" }, start: { type: "number", minimum: 0 } } } },
    },
  } as const;
  app.post<Named & { Body: PasteItems }>("/api/compositions/:name/paste", { schema: { body: pasteBody }, config: { tool: TOOLS.pasteItems } }, async (req, reply) =>
    run(reply, () => compositions.pasteItems(req.params.name, req.body)),
  );
  const moveBody = { type: "object", required: ["to"], additionalProperties: false, properties: { to: { type: "integer", minimum: 0 } } } as const;
  app.post<Slotted & { Body: { to: number } }>("/api/compositions/:name/shots/:slot/move", { schema: { body: moveBody } }, async (req, reply) =>
    run(reply, () => compositions.moveShot(req.params.name, req.params.slot, req.body.to)),
  );
  app.post<Slotted & { Body: Pick<NewComposition, "spans"> }>("/api/compositions/:name/shots/:slot/marks", async (req, reply) =>
    run(reply, () => compositions.refreshMarks(req.params.name, req.params.slot, req.body?.spans)),
  );

  /** A cue, or with `format` only that format's own box and words of it (issue #10). */
  const cueBody = {
    type: "object",
    required: ["slot", "cue"],
    properties: { slot: { type: "string" }, cue: { type: "object", required: ["id"], properties: { id: { type: "string" } } }, format: { type: "string", pattern: "^\\d+x\\d+$" } },
  } as const;
  app.put<Named & { Body: SetCue }>("/api/compositions/:name/cues", { schema: { body: cueBody }, config: { tool: TOOLS.setCue } }, async (req, reply) =>
    run(reply, () => compositions.setCue(req.params.name, req.body.slot, req.body.cue, req.body.format)),
  );
  /** Which cue or element a removal takes out: its scene and its id. */
  const which = { type: "object", required: ["slot", "id"], properties: { slot: { type: "string" }, id: { type: "string" } } } as const;
  app.delete<Named & { Querystring: { slot: string; id: string } }>("/api/compositions/:name/cues", { schema: { querystring: which }, config: { tool: TOOLS.removeCue } }, async (req, reply) =>
    run(reply, () => compositions.removeCue(req.params.name, req.query.slot, req.query.id)),
  );

  /** Any cue element, property by property, on any composition (a brought-in one too): changed, copied, taken out. */
  const words = { type: "array", items: { type: "object", required: ["part", "text"], properties: { part: { type: ["string", "null"] }, text: { type: "string", maxLength: 2000 } } } } as const;
  const elementBody = {
    type: "object",
    required: ["slot", "id"],
    additionalProperties: false,
    properties: {
      slot: { type: "string" },
      id: { type: "string" },
      kind: { type: "string" },
      start: { type: "number", minimum: 0 },
      duration: { type: "number", exclusiveMinimum: 0 },
      props: { type: "object", additionalProperties: { type: ["string", "null"], maxLength: 2000 } },
      words,
    },
  } as const;
  app.patch<Named & { Body: CueElementEdit }>("/api/compositions/:name/elements", { schema: { body: elementBody }, config: { tool: TOOLS.editElement } }, async (req, reply) =>
    run(reply, () => compositions.editElement(req.params.name, req.body)),
  );
  const copyBody = { type: "object", required: ["slot", "id"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" }, start: { type: "number" } } } as const;
  app.post<Named & { Body: CueElementCopy }>("/api/compositions/:name/elements/copy", { schema: { body: copyBody }, config: { tool: TOOLS.copyElement } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.copyElement(req.params.name, req.body))),
  );
  app.delete<Named & { Querystring: { slot: string; id: string } }>("/api/compositions/:name/elements", { schema: { querystring: which }, config: { tool: TOOLS.removeElement } }, async (req, reply) =>
    run(reply, () => compositions.removeElement(req.params.name, req.query.slot, req.query.id)),
  );
  app.delete<Named & { Querystring: { id: string } }>("/api/compositions/:name/overlays", { schema: { querystring: { type: "object", required: ["id"], properties: { id: { type: "string" } } } }, config: { tool: TOOLS.removeOverlay } }, async (req, reply) =>
    run(reply, () => compositions.removeOverlay(req.params.name, req.query.id)),
  );

  /** A scene's HyperFrames variables: its declarations, and its values on its host. */
  // Left open here: the validator would coerce one kind of value into another; the engine checks them.
  const scalar = {} as const;
  const variablesBody = {
    type: "object",
    required: ["slot"],
    additionalProperties: false,
    properties: {
      slot: { type: "string" },
      declared: {
        type: "array",
        maxItems: 200,
        items: {
          type: "object",
          required: ["id", "type", "label", "default"],
          properties: {
            id: { type: "string" },
            type: { enum: ["string", "number", "boolean", "color", "enum"] },
            label: { type: "string" },
            default: scalar,
            min: { type: "number" },
            max: { type: "number" },
            step: { type: "number" },
            unit: { type: "string" },
            options: { type: "array", items: { type: "object", required: ["value", "label"], properties: { value: { type: "string" }, label: { type: "string" } } } },
          },
        },
      },
      values: { type: "object" },
    },
  } as const;
  app.put<Named & { Body: SceneVariables }>("/api/compositions/:name/variables", { schema: { body: variablesBody }, config: { tool: TOOLS.setVariables } }, async (req, reply) =>
    run(reply, () => compositions.setVariables(req.params.name, req.body)),
  );

  /** Authored scenes: HTML written for this composition, linted before each write, one change each. */
  const authoredBody = {
    type: "object",
    required: ["slot", "html", "seconds"],
    additionalProperties: false,
    properties: { slot: { type: "string" }, html: { type: "string", maxLength: 400_000 }, seconds: { type: "number", exclusiveMinimum: 0 }, at: { type: "number", minimum: 0 }, in: { type: "string" } },
  } as const;
  app.post<Named & { Body: { slot: string; html: string; seconds: number; at?: number } & Within }>("/api/compositions/:name/authored", { schema: { body: authoredBody }, config: { tool: TOOLS.addAuthored } }, async (req, reply) =>
    run(reply, async () => {
      const { in: within, ...scene } = req.body;
      return reply.code(201).send(await compositions.addAuthored(req.params.name, scene, within));
    }),
  );
  app.get<Slotted>("/api/compositions/:name/scenes/:slot/html", { config: { tool: TOOLS.readHtml } }, async (req, reply) => run(reply, () => compositions.sceneHtml(req.params.name, req.params.slot)));
  const htmlBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      html: { type: "string", maxLength: 400_000 },
      edits: { type: "array", minItems: 1, maxItems: 50, items: { type: "object", required: ["find", "replace"], additionalProperties: false, properties: { find: { type: "string", minLength: 1 }, replace: { type: "string" } } } },
    },
  } as const;
  app.put<Slotted & { Body: { html?: string; edits?: { find: string; replace: string }[] } }>("/api/compositions/:name/scenes/:slot/html", { schema: { body: htmlBody }, config: { tool: TOOLS.editHtml } }, async (req, reply) =>
    run(reply, () => compositions.editSceneHtml(req.params.name, req.params.slot, req.body)),
  );

  /** What a scene's footage recorded, from the composition's own copy. */
  app.get<Slotted & { Querystring: { slim?: string } }>("/api/compositions/:name/scenes/:slot/data", async (req, reply) =>
    // `?slim=1`: all but its rows (with their count and the regions they measure), for what shows when a scene is picked.
    req.query.slim ? run(reply, () => compositions.sceneSummary(req.params.name, req.params.slot)) : run(reply, () => compositions.sceneData(req.params.name, req.params.slot)),
  );

  /**
   * A scene's rows by column, only the named ones when `columns` lists them (comma-separated): `frames` and a list
   * for each. `presence=1` has an object column say only which of its keys are set.
   */
  app.get<Slotted & { Querystring: { columns?: string; presence?: string } }>("/api/compositions/:name/scenes/:slot/data/rows", async (req, reply) =>
    run(reply, () =>
      compositions.sceneRows(req.params.name, req.params.slot, req.query.columns === undefined ? undefined : req.query.columns.split(",").filter((c) => c !== ""), !!req.query.presence),
    ),
  );

  /** How long a scene plays: its end trimmed, or let out up to its footage's end. */
  const lengthBody = { type: "object", required: ["seconds"], additionalProperties: false, properties: { seconds: { type: "number", exclusiveMinimum: 0 } } } as const;
  app.put<Slotted & { Body: { seconds: number } }>("/api/compositions/:name/scenes/:slot/length", { schema: { body: lengthBody }, config: { tool: TOOLS.sceneLength } }, async (req, reply) =>
    run(reply, () => compositions.setSceneLength(req.params.name, req.params.slot, req.body.seconds)),
  );

  /** Retiming on the timeline (HomeStudio#102): a scene's head and speed, a split, the order, cues moved together. */
  const headBody = { type: "object", required: ["head"], additionalProperties: false, properties: { head: { type: "number" } } } as const;
  app.put<Slotted & { Body: { head: number } }>("/api/compositions/:name/scenes/:slot/head", { schema: { body: headBody }, config: { tool: TOOLS.head } }, async (req, reply) =>
    run(reply, () => compositions.setHead(req.params.name, req.params.slot, req.body.head)),
  );
  const speedBody = { type: "object", required: ["rate"], additionalProperties: false, properties: { rate: { type: "number" } } } as const;
  app.put<Slotted & { Body: { rate: number } }>("/api/compositions/:name/scenes/:slot/speed", { schema: { body: speedBody }, config: { tool: TOOLS.speed } }, async (req, reply) =>
    run(reply, () => compositions.setSpeed(req.params.name, req.params.slot, req.body.rate)),
  );
  const splitBody = {
    type: "object",
    required: ["at"],
    additionalProperties: false,
    properties: { at: { type: "number" }, next: { type: "string" }, nextSounds: { type: "object", additionalProperties: { type: "string" } } },
  } as const;
  app.post<Slotted & { Body: SceneSplit }>("/api/compositions/:name/scenes/:slot/split", { schema: { body: splitBody }, config: { tool: TOOLS.split } }, async (req, reply) =>
    run(reply, () => compositions.splitScene(req.params.name, req.params.slot, req.body)),
  );
  const rangeBody = { type: "object", required: ["start", "end"], additionalProperties: false, properties: { start: { type: "number" }, end: { type: "number" } } } as const;
  app.post<Named & { Body: RangeCut }>("/api/compositions/:name/range/cut", { schema: { body: rangeBody }, config: { tool: TOOLS.cutRange } }, async (req, reply) =>
    run(reply, () => compositions.cutRange(req.params.name, req.body)),
  );
  /** A cut cut again from its source (gig-stress-test 332): its span, or an edge by words, sentences or its marks. */
  const recutBody = {
    type: "object",
    additionalProperties: false,
    properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 }, edge: { type: "string", enum: ["start", "end"] }, by: { type: "string", enum: ["word", "sentence", "unit"] }, step: { type: "integer", minimum: -50, maximum: 50 } },
  } as const;
  app.post<Named & { Body: CutRecut }>("/api/compositions/:name/recut", { schema: { body: recutBody }, config: { tool: TOOLS.recut } }, async (req, reply) =>
    run(reply, () => compositions.recut(req.params.name, req.body)),
  );
  const orderBody = { type: "object", required: ["slots"], additionalProperties: false, properties: { slots: { type: "array", maxItems: 500, items: { type: "string" } }, in: { type: "string" } } } as const;
  app.put<Named & { Body: SceneOrder }>("/api/compositions/:name/order", { schema: { body: orderBody }, config: { tool: TOOLS.order } }, async (req, reply) =>
    run(reply, () => compositions.setOrder(req.params.name, req.body.slots, req.body.in)),
  );
  // Scenes made of scenes: neighbours of one level grouped into one holding scene.
  const groupBody = { type: "object", required: ["slots"], additionalProperties: false, properties: { slots: { type: "array", minItems: 2, maxItems: 500, items: { type: "string" } }, title: { type: "string", maxLength: 2000 } } } as const;
  app.post<Named & { Body: GroupScenes }>("/api/compositions/:name/scenes/group", { schema: { body: groupBody }, config: { tool: TOOLS.group } }, async (req, reply) =>
    run(reply, () => compositions.groupScenes(req.params.name, req.body)),
  );
  app.post<Slotted>("/api/compositions/:name/scenes/:slot/ungroup", { config: { tool: TOOLS.ungroup } }, async (req, reply) => run(reply, () => compositions.ungroupScene(req.params.name, req.params.slot)));
  const timesBody = {
    type: "object",
    required: ["edits"],
    additionalProperties: false,
    properties: {
      edits: {
        type: "array",
        minItems: 1,
        maxItems: 500,
        items: { type: "object", required: ["slot", "id"], additionalProperties: false, properties: { slot: { type: "string" }, id: { type: "string" }, start: { type: "number" }, duration: { type: "number" } } },
      },
    },
  } as const;
  app.patch<Named & { Body: ElementTimes }>("/api/compositions/:name/elements/times", { schema: { body: timesBody }, config: { tool: TOOLS.setTimes } }, async (req, reply) =>
    run(reply, () => compositions.setTimes(req.params.name, req.body.edits)),
  );

  /**
   * Its sound (HomeStudio#103): a file dropped in (its bytes as the body, its name in `?name=`, and
   * with `track` and `start` placed there too), a file's peaks, clips placed, changed and taken off,
   * and a track's name, fader, mute, solo, voice and duck.
   */
  void app.register(async (scope) => {
    scope.addContentTypeParser(["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/ogg", "application/octet-stream"], { parseAs: "buffer", bodyLimit: 512 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    const fileQuery = { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 200 }, track: { type: "integer", minimum: 1, maximum: 99 }, start: { type: "number", minimum: 0 } } } as const;
    scope.post<Named & { Querystring: { name: string; track?: number; start?: number } }>("/api/compositions/:name/audio/files", { schema: { querystring: fileQuery }, bodyLimit: 512 * 1024 * 1024, config: { tool: TOOLS.addAudioFile } }, async (req, reply) =>
      run(reply, async () => {
        if (!Buffer.isBuffer(req.body)) throw new CompositionError(400, "Send the sound file's bytes as the body, its type audio/* (or application/octet-stream).");
        const place = req.query.track !== undefined ? { track: req.query.track, start: req.query.start ?? 0 } : undefined;
        return reply.code(201).send(await compositions.addAudioFile(req.params.name, req.query.name, req.body, place));
      }),
    );
  });
  app.get<{ Params: { name: string; file: string } }>("/api/compositions/:name/audio/files/:file/peaks", async (req, reply) => run(reply, () => compositions.audioPeaks(req.params.name, req.params.file)));
  // A voice's words (HomeStudio#105): its transcript, and transcribing it again.
  app.get<{ Params: { name: string; file: string } }>("/api/compositions/:name/audio/files/:file/transcript", async (req, reply) => run(reply, () => compositions.transcript(req.params.name, req.params.file)));
  app.post<{ Params: { name: string; file: string } }>("/api/compositions/:name/audio/files/:file/transcript", { config: { tool: TOOLS.transcribe } }, async (req, reply) => run(reply, () => compositions.transcribe(req.params.name, req.params.file)));
  const hearAgainBody = { type: "object", required: ["from", "to"], additionalProperties: false, properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 } } } as const;
  app.post<{ Params: { name: string; file: string }; Body: { from: number; to: number } }>("/api/compositions/:name/audio/files/:file/hear-again", { schema: { body: hearAgainBody }, config: { tool: TOOLS.hearAgain } }, async (req, reply) =>
    run(reply, () => compositions.hearAgain(req.params.name, req.params.file, req.body.from, req.body.to)),
  );
  const newClipBody = {
    type: "object",
    required: ["file", "track", "start"],
    additionalProperties: false,
    properties: { file: { type: "string" }, track: { type: "integer", minimum: 1, maximum: 99 }, start: { type: "number", minimum: 0 }, mediaStart: { type: "number", minimum: 0 }, duration: { type: "number", exclusiveMinimum: 0 } },
  } as const;
  app.post<Named & { Body: NewAudioClip }>("/api/compositions/:name/audio/clips", { schema: { body: newClipBody }, config: { tool: TOOLS.addAudioClip } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.addAudioClip(req.params.name, req.body))),
  );
  const clipEditBody = {
    type: "object",
    additionalProperties: false,
    properties: { track: { type: "integer", minimum: 1, maximum: 99 }, start: { type: "number" }, duration: { type: "number" }, mediaStart: { type: "number" }, volume: { type: "number" }, fadeIn: { type: "number" }, fadeOut: { type: "number" } },
  } as const;
  type Clipped = { Params: { name: string; id: string } };
  app.patch<Clipped & { Body: AudioClipEdit }>("/api/compositions/:name/audio/clips/:id", { schema: { body: clipEditBody }, config: { tool: TOOLS.editAudioClip } }, async (req, reply) =>
    run(reply, () => compositions.editAudioClip(req.params.name, req.params.id, req.body)),
  );
  app.delete<Clipped>("/api/compositions/:name/audio/clips/:id", { config: { tool: TOOLS.removeAudioClip } }, async (req, reply) => run(reply, () => compositions.removeAudioClip(req.params.name, req.params.id)));
  const linkBody = { type: "object", required: ["clip"], additionalProperties: false, properties: { clip: { type: "string" } } } as const;
  app.put<Clipped & { Body: { clip: string } }>("/api/compositions/:name/audio/clips/:id/link", { schema: { body: linkBody }, config: { tool: TOOLS.linkSound } }, async (req, reply) =>
    run(reply, () => compositions.linkAudioClip(req.params.name, req.params.id, req.body.clip)),
  );
  app.delete<Clipped>("/api/compositions/:name/audio/clips/:id/link", { config: { tool: TOOLS.unlinkSound } }, async (req, reply) => run(reply, () => compositions.linkAudioClip(req.params.name, req.params.id, null)));
  const splitSoundBody = { type: "object", required: ["at"], additionalProperties: false, properties: { at: { type: "number" }, next: { type: "string" } } } as const;
  app.post<Clipped & { Body: SoundSplit }>("/api/compositions/:name/audio/clips/:id/split", { schema: { body: splitSoundBody }, config: { tool: TOOLS.splitSound } }, async (req, reply) =>
    run(reply, () => compositions.splitAudioClip(req.params.name, req.params.id, req.body)),
  );
  // A voice's words (HomeStudio#106): cut out of its clip.
  const wordId = { type: "string", pattern: "^([A-Za-z][\\w-]*:)?w\\d+$" } as const;
  const cutBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      from: wordId,
      to: wordId,
      runs: { type: "array", minItems: 1, maxItems: 500, items: { type: "object", required: ["from"], additionalProperties: false, properties: { from: wordId, to: wordId } } },
      soundOnly: { type: "boolean" },
    },
  } as const;
  app.post<Clipped & { Body: WordCut }>("/api/compositions/:name/audio/clips/:id/cut", { schema: { body: cutBody }, config: { tool: TOOLS.cutWords } }, async (req, reply) =>
    run(reply, () => compositions.cutWords(req.params.name, req.params.id, req.body)),
  );
  // A word corrected or retimed, kept as the owner's edits in the composition's history (HomeStudio#73).
  const wordEditBody = { type: "object", additionalProperties: false, properties: { start: { type: "number", minimum: 0 }, end: { type: "number", minimum: 0 }, text: { type: "string", maxLength: 200 } } } as const;
  app.patch<{ Params: { name: string; file: string; id: string }; Body: WordEdit }>("/api/compositions/:name/audio/files/:file/transcript/words/:id", { schema: { body: wordEditBody }, config: { tool: TOOLS.editWord } }, async (req, reply) =>
    run(reply, () => compositions.editWord(req.params.name, req.params.file, req.params.id, req.body)),
  );
  app.delete<{ Params: { name: string; file: string } }>("/api/compositions/:name/audio/files/:file/transcript/lost", async (req, reply) => run(reply, () => compositions.forgetLostWords(req.params.name, req.params.file)));

  /** What is held to a voice's words (HomeStudio#106): a scene's start, a cue's start or end, a camera keyframe; and the captions' overrides. */
  const anchorBody = {
    type: "object",
    required: ["slot"],
    additionalProperties: false,
    properties: { slot: { type: "string" }, id: { type: "string" }, end: { type: "boolean" }, word: { type: ["string", "null"] }, moment: { type: ["string", "null"], maxLength: 400 }, edge: { enum: ["start", "end"] }, frames: { type: "integer", minimum: -900, maximum: 900 } },
  } as const;
  app.put<Named & { Body: SetAnchor }>("/api/compositions/:name/anchors", { schema: { body: anchorBody }, config: { tool: TOOLS.setAnchor } }, async (req, reply) => run(reply, () => compositions.setAnchor(req.params.name, req.body)));
  const byWord = (value: object) => ({ type: "object", maxProperties: 2000, additionalProperties: value }) as const;
  const captionsBody = {
    type: "object",
    additionalProperties: false,
    properties: { hide: byWord({ type: "boolean" }), text: byWord({ type: ["string", "null"], maxLength: 200 }), breaks: byWord({ type: "boolean" }) },
  } as const;
  app.patch<Named & { Body: CaptionEdit }>("/api/compositions/:name/captions", { schema: { body: captionsBody }, config: { tool: TOOLS.editCaptions } }, async (req, reply) => run(reply, () => compositions.editCaptions(req.params.name, req.body)));
  const trackEditBody = {
    type: "object",
    additionalProperties: false,
    properties: { label: { type: "string" }, volume: { type: "number" }, muted: { type: "boolean" }, solo: { type: "boolean" }, voice: { type: "boolean" }, duck: { type: "boolean" } },
  } as const;
  app.patch<{ Params: { name: string; n: number }; Body: AudioTrackEdit }>("/api/compositions/:name/audio/tracks/:n", { config: { tool: TOOLS.editAudioTrack }, schema: { body: trackEditBody, params: { type: "object", properties: { name: { type: "string" }, n: { type: "integer", minimum: 1, maximum: 99 } } } } }, async (req, reply) =>
    run(reply, () => compositions.editAudioTrack(req.params.name, req.params.n, req.body)),
  );

  app.patch<{ Params: { name: string; row: string }; Body: SetRow }>("/api/compositions/:name/rows/:row", { config: { tool: TOOLS.setRow }, schema: { body: { type: "object", additionalProperties: false, minProperties: 1, properties: { locked: { type: "boolean" }, hidden: { type: "boolean" } } } } }, async (req, reply) =>
    run(reply, () => compositions.setRow(req.params.name, req.params.row, req.body)),
  );

  /** What Undo would take back, and taking it back; what Redo would bring back, and bringing it back. */
  app.get<Named>("/api/compositions/:name/undo", async (req, reply) =>
    run(reply, async () => {
      const last = await compositions.undoable(req.params.name);
      return { next: last ? last.subject : null };
    }),
  );
  // Its history, each line with what made it (352): what the studio's about panel opens, and Claude's audit.
  app.get<Named & { Querystring: { limit?: number } }>(
    "/api/compositions/:name/history",
    { schema: { querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 1000 } } } }, config: { tool: TOOLS.history } },
    async (req, reply) =>
      run(reply, async (): Promise<CompositionHistory> => {
        await compositions.read(req.params.name); // 404 for none
        const log = await compositions.editLog(req.params.name);
        const entries = log.slice(-(req.query.limit ?? 200)).map(({ id, at, kind, label, files, of, answers, ...by }) => ({ id, at, kind, label, files, ...(of ? { of } : {}), ...(answers ? { answers } : {}), madeBy: madeByOfEdit({ at, ...by }) }));
        return { name: req.params.name, entries, total: log.length };
      }),
  );
  app.post<Named>("/api/compositions/:name/undo", { config: { tool: TOOLS.undo } }, async (req, reply) => run(reply, () => compositions.undo(req.params.name)));
  app.get<Named>("/api/compositions/:name/redo", async (req, reply) =>
    run(reply, async () => {
      const next = await compositions.redoable(req.params.name);
      return { next: next ? next.subject : null };
    }),
  );
  app.post<Named>("/api/compositions/:name/redo", { config: { tool: TOOLS.redo } }, async (req, reply) => run(reply, () => compositions.redo(req.params.name)));

  /** Brings a composition's runtime (GSAP, the cue runtime, the stylesheet) up to this HomeStudio's. */
  app.post<Named>("/api/compositions/:name/runtime", async (req, reply) =>
    run(reply, async () => {
      await compositions.refreshRuntime(req.params.name);
      return compositions.read(req.params.name);
    }),
  );

  const copyCompositionBody = { type: "object", required: ["to", "width", "height"], additionalProperties: false, properties: { to: { type: "string" }, width: size, height: size } } as const;
  app.delete<Named>("/api/compositions/:name", async (req, reply) =>
    run(reply, async () => {
      await compositions.remove(req.params.name);
      // A deleted cut is rejected: a run waiting on it doesn't render it (F3). It is gone either way, so a run that can't hear it now is let be.
      await removed?.(req.params.name).catch(() => undefined);
      return reply.code(204).send();
    }),
  );
  app.post<Named & { Body: { to: string; width: number; height: number } }>("/api/compositions/:name/copy", { schema: { body: copyCompositionBody }, config: { tool: TOOLS.copyComposition } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.copy(req.params.name, req.body.to, req.body.width, req.body.height))),
  );

  /** The shapes it renders in (ADR 0003): one more, or one fewer. Every format plays the same files. */
  const formatBody = { type: "object", required: ["width", "height"], additionalProperties: false, properties: { width: size, height: size, kind: { enum: ["stills"] } } } as const;
  app.post<Named & { Body: { width: number; height: number; kind?: "stills" } }>("/api/compositions/:name/formats", { schema: { body: formatBody }, config: { tool: TOOLS.addFormat } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.addFormat(req.params.name, req.body.width, req.body.height, req.body.kind))),
  );
  app.delete<{ Params: { name: string; id: string } }>("/api/compositions/:name/formats/:id", { config: { tool: TOOLS.removeFormat } }, async (req, reply) => run(reply, () => compositions.removeFormat(req.params.name, req.params.id)));

  /** The languages it keeps its words in (ADR 0008), one more or one fewer; its lines with each language's words, and one line's words in one language. */
  const languageBody = { type: "object", required: ["language"], additionalProperties: false, properties: { language: { type: "string", maxLength: 35 } } } as const;
  app.post<Named & { Body: { language: string } }>("/api/compositions/:name/languages", { schema: { body: languageBody }, config: { tool: TOOLS.addLanguage } }, async (req, reply) =>
    run(reply, async () => reply.code(201).send(await compositions.addLanguage(req.params.name, req.body.language))),
  );
  app.delete<{ Params: { name: string; language: string } }>("/api/compositions/:name/languages/:language", { config: { tool: TOOLS.removeLanguage } }, async (req, reply) => run(reply, () => compositions.removeLanguage(req.params.name, req.params.language)));
  app.get<Named>("/api/compositions/:name/lines", { config: { tool: TOOLS.lines } }, async (req, reply) => run(reply, () => compositions.lines(req.params.name)));
  const lineBody = {
    type: "object",
    required: ["src", "id", "language", "text"],
    additionalProperties: false,
    properties: { src: { type: "string", maxLength: 500 }, id: { type: "string", maxLength: 100 }, language: { type: "string", maxLength: 35 }, text: { type: "string", maxLength: 2000 } },
  } as const;
  app.put<Named & { Body: LineEdit }>("/api/compositions/:name/lines", { schema: { body: lineBody }, config: { tool: TOOLS.setLine } }, async (req, reply) => run(reply, () => compositions.setLine(req.params.name, req.body)));

  /** Each scene's framing, and one format's own framing of one element (ADR 0003). */
  app.get<Named>(
    "/api/compositions/:name/framing",
    { config: { tool: { name: "framing", set: "camera", title: "Framing", description: "Each scene's framed elements as each format frames them (`src`, `index`): shots, zooms and the footage it plays by reference (`kind: footage`, its `element` id and case `ref`). Footage in a format with no `target` of its own is framed by Auto from its film's data track; `losesAction` says, per format, where no crop of the wide film holds the action (film a tall pass there), and `passes` whether one plays. `set_framing` sets a format's own target: region names joined by +, `all` for everyone, or `rect:x,y,w,h`; null goes back to Auto.", effect: "read" } } },
    async (req, reply) => run(reply, () => compositions.framing(req.params.name)));
  const framingBody = {
    type: "object",
    required: ["src", "index", "format"],
    additionalProperties: false,
    properties: {
      src: { type: "string" },
      index: { type: "integer", minimum: 0 },
      format: { type: "string", pattern: "^\\d+x\\d+$" },
      target: { type: ["string", "null"], maxLength: 200 },
      pad: { type: ["number", "null"], minimum: 0, maximum: 4 },
    },
  } as const;
  app.put<Named & { Body: FramingEdit }>("/api/compositions/:name/framing", { schema: { body: framingBody }, config: { tool: TOOLS.setFraming } }, async (req, reply) => run(reply, () => compositions.setFraming(req.params.name, req.body)));

  /** HyperFrames' runtime, as the player document loads it. Its URL names the version, so it is kept for good. */
  app.get<{ Params: { file: string } }>("/api/runtime/:file", async (req, reply) => {
    const source = req.params.file === runtimeUrl()?.split("/").pop() ? await runtimeSource().catch(() => null) : null;
    if (source === null) return reply.code(404).send({ error: "not_found", message: "No such runtime." });
    const gzip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
    reply.type("text/javascript; charset=utf-8").header("cache-control", "public, max-age=31536000, immutable").header("vary", "Accept-Encoding");
    if (gzip) reply.header("content-encoding", "gzip");
    return reply.send(gzip ? source.gzip : source.plain);
  });

  /**
   * The project's files, for the player: relative paths inside it resolve here too. Nothing outside its
   * folder is served. `index.html?format=<id>` is that format's root, made from the cut as it is now; `&language=<tag>`
   * (alone, its own format) plays it in that language (ADR 0008).
   */
  app.get<{ Params: { name: string; "*": string }; Querystring: { format?: string; language?: string } }>("/api/compositions/:name/files/*", async (req, reply) => {
    let folder: string;
    try {
      // A composition is one folder under compositions/: a name that climbs out of it (`a/../..`) names none.
      if (req.params.name !== path.basename(req.params.name) || req.params.name === ".." || req.params.name === ".") throw new Error("Not a composition's name.");
      folder = await realpath(compositions.folder(req.params.name));
    } catch {
      return reply.code(404).send({ error: "not_found", message: `No composition "${req.params.name}".` });
    }
    reply.header("content-security-policy", compositionPolicy(req.headers.host, req.params.name));
    // What it refers to (ADR 0005) is served from where it's kept, each held inside its own root.
    if ((req.params["*"] || "").startsWith("refs/")) {
      const kept = await compositions.resolveRef(req.params["*"]);
      if (!kept) return reply.code(404).send({ error: "not_found", message: `${req.params["*"]} refers to nothing.` });
      return sendFile(req, reply, kept, MEDIA[path.extname(kept).toLowerCase()] ?? "application/octet-stream");
    }
    const wanted = path.resolve(folder, req.params["*"] || "index.html");
    let file: string;
    try {
      file = await realpath(wanted);
    } catch {
      return reply.code(404).send({ error: "not_found", message: `${req.params["*"]} isn't in ${req.params.name}.` });
    }
    if (!file.startsWith(folder + path.sep)) return reply.code(404).send({ error: "not_found", message: "Not in the composition." });
    // The page's player loads HyperFrames' runtime after a root's own scripts run, and a root written for
    // the CLI (a brought-in project's) registers its timeline at once. The player gets the registry made
    // first; the file on disk is left as it is.
    if (path.relative(folder, file) === "index.html") {
      let html = await readFile(file, "utf8");
      const key = req.query.language ? `${req.query.format ?? ""}.${req.query.language}` : req.query.format;
      if (key) {
        const root = await compositions.formatRoot(req.params.name, key).catch(() => null);
        if (!root) return reply.code(404).send({ error: "not_found", message: `"${req.params.name}" doesn't render in ${[req.query.format, req.query.language].filter(Boolean).join(" in ")}.` });
        html = root.html;
      }
      // A composition holding another is played with every level inlined (HomeStudio#115).
      html = await compositions.playerDocument(req.params.name, html, key);
      // HyperFrames' runtime ahead of everything, from here: the player finds it on its first look instead of fetching it from a CDN.
      const runtime = runtimeUrl();
      const load = runtime && !hasRuntime(html) ? `<script src="${runtime}"></script>` : "";
      return reply.type("text/html; charset=utf-8").send(html.replace(/<head([^>]*)>/i, `<head$1><script>window.__timelines = window.__timelines || {};</script>${FILMS_WAIT}${load}`));
    }
    return sendFile(req, reply, file, MEDIA[path.extname(file).toLowerCase()] ?? "application/octet-stream");
  });
}

/**
 * What a composition's page may reach (#688). The player shows it from the engine's own address, so its
 * script could call every route the owner can: edit, delete, post. Its `fetch`, XHR, beacons, sockets
 * and form posts may reach only its own files, the runtime, and https (fonts, a CDN), never the engine's
 * other routes. Media, scripts, styles and fonts load as before: the policy names none of them.
 * IPv6's `[::1]` can't be written in a policy's source, so a page opened there may fetch the whole engine.
 */
export function compositionPolicy(host: string | undefined, name: string): string {
  const here = host && !host.startsWith("[") ? `http://${host.toLowerCase()}` : null;
  const reads = here ? `${here}/api/compositions/${encodeURIComponent(name)}/files/ ${here}/api/runtime/` : "'self'";
  return `connect-src ${reads} https: data: blob:; form-action 'none'`;
}

const BOX = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const TEXT_AT = z.union([z.enum(["above", "below", "top", "middle", "bottom"]), z.object({ x: z.number(), y: z.number() })]);
const nameArg = z.string().describe("A composition's name, from `composition` without a name.");
const slotArg = z.string().describe("A scene's slot, from `composition` or `timeline`.");
const UNDO = "One change Undo takes back.";

/** The composition routes an agent edits a video with, as MCP tools (HomeStudio#107): each served by calling its route. */
const TOOLS = {
  narration: {
    name: "narration_brief", set: "studio",
    title: "Narration brief",
    description:
      "A composition's narration, for composing to it: each voice clip (a clip on a voice track) with the words it plays, in seconds of the composition after its trims " +
      "(id `<clip>:w<n>`, text, start, end, confidence or null, and `anchored`: what holds on to the word), its sentences (text, start, end, first and last word) and its pauses " +
      "(silences in its waveform, with the words either side). A voice not transcribed yet says so in `transcript` and has no words.",
    effect: "read",
  },
  createComposition: {
    name: "create_composition", set: "studio",
    title: "Create a composition",
    description:
      "Makes a new composition, as the studio's New does: of the `shots` given, one scene each in order (with their marks as cues, as `add_shots` does), or empty with its `width` and `height` said " +
      "to take its scenes from recipes (`add_recipe_scene`). Its size is the first shot's unless said. Answers the composition. " +
      "Refused with a 400 for a name that isn't lowercase letters, digits and single dashes, or one with neither a shot nor a size, a 404 for a shot that isn't there, a 409 for a name taken.",
    args: {
      name: "The new composition's name: lowercase letters, digits and single dashes. It names its folder.",
      shots: "Shots by producer and shot id, from `shots`: one scene each, in order. An empty list makes an empty composition (say its `width` and `height`).",
      spans: "Leave out: the studio page's own placing of marks.",
      title: "What it is called; its name when left out.",
      about: "\"What is this video for?\".",
      language: "Its words' language, a BCP 47 tag; `en` when left out.",
      producer: "A producer's id, from `producers`: an empty composition is made under it.",
      project: "The project it is made in, by name (one from `projects`): it stays there whatever footage goes in first. Left out, its footage's folder or producer says.",
      meta: "Free facts it is made with, by key (`<meta name=\"meta:<key>\">`). Leave out: a cut's `source` and `unit` are written by the step that cuts it.",
    },
    editsComposition: (args: Record<string, unknown>) => (typeof args.name === "string" ? args.name : undefined),
  },
  addShots: {
    name: "add_shots", set: "scenes",
    title: "Add shots",
    description: "Appends shots to the composition, each with its marks copied in as cues and saved as a case of <composition>-<recipe>, its case's settings written as the scene's HyperFrames variables, so an edit to them is kept and a newer film of it can go in: at the end of the top level, or with `in` at the end of the scenes inside that scene.",
    args: { shots: "Shots by producer and shot id, from `shots`.", spans: "Leave out: the studio page's own placing of marks.", in: "The scene that holds scenes to add them inside; leave out for the top level." },
  },
  removeShot: { name: "remove_shot", set: "scenes", title: "Remove a shot", description: `Destructive: takes a scene out, at any depth, with every scene inside it; the rest of its level close up end to end, and a scene left holding none goes too. ${UNDO}`, effect: "destroy" },
  removeItems: {
    name: "delete_items", set: "scenes", omit: ["cut"],
    title: "Delete several things",
    description: `Destructive: deletes scenes (each with its linked sound), sounds and cue elements together, all or none. ${UNDO}`,
    effect: "destroy",
    args: { slots: "Scenes' slots.", sounds: "Audio clips' ids.", texts: "Cue elements of any kind." },
  },
  liftClips: {
    name: "lift_clips", set: "scenes",
    title: "Lift clips to a row above",
    description: `Puts clips of recordings from the main row in a row above it, over whatever plays there, with their linked sound and the distances between them; the main row closes up. ${UNDO}`,
    args: { slots: "Clips of the main row.", row: "1 to 3, the top one; the lowest with room when left out.", at: "Where the first starts, in seconds once the main row has closed up; where it played when left out." },
  },
  lowerClips: {
    name: "lower_clips", set: "scenes",
    title: "Bring clips down to the main row",
    description: `Puts clips of the rows above in the main row, end to end, with their linked sound. ${UNDO}`,
    args: { slots: "Clips of the rows above.", before: "The clip of the main row to go before.", after: "Or the one to go after; at the end when neither is said." },
  },
  moveAbove: {
    name: "move_clips_above", set: "scenes",
    title: "Move clips of the rows above",
    description: `Puts clips of the rows above at another moment, in another row or both, with their linked sound and the distances between them; one that lands on another goes a row up. ${UNDO}`,
    args: { slots: "Clips of the rows above.", at: "Where the first starts, in seconds; where it is when left out.", row: "1 to 3, for the lowest of them; the rows they are in when left out." },
  },
  pasteItems: {
    name: "paste_items", set: "scenes", omit: ["cut"],
    title: "Copy and paste several things",
    description: `Puts copies of scenes (each with its trim, speed, cues, look and linked sound), sounds and cue elements in together, all or none. Times are seconds of the composition with the scenes in. \`as\` names a copy; a free name when left out. ${UNDO}`,
    args: {
      from: "The composition to copy from, when another: only scenes of recordings.",
      before: "The top-level scene to put the scenes before.",
      after: "Or after; at the end when neither is said.",
      clips: "Scenes, in order. `names`: names for its linked sounds and the scenes it holds, by the ones they have. With `start`, a recording's clip goes in a row above then: `row`, or the lowest with room.",
      sounds: "Audio clips by themselves.",
      texts: "Cue elements, each put on the scene that plays at `start`.",
    },
  },
  setCue: {
    name: "set_cue", set: "cues",
    title: "Set a cue",
    description:
      "Adds a cue to a shot's slot, or replaces the one with its id. A zoom moves the camera onto its box (following `target`, a region the shot's data " +
      "track records, when set), a caption puts its words on the frame, a highlight outlines its box. `crop` is the box as shares of the target's " +
      "box (0,0,1,1 is all of it), or of the picture without a target. Times are seconds of the shot. " +
      "A format other than the composition's own may give a cue its own `crop` and `textAt` (`cue.formats`, by format id), to keep it in that shape's safe zones; " +
      "with `format`, only that format's own values change, from `cue.formats[format]`, and a field left out there plays the shared one. " +
      "A zoom and a wide are keys of one camera that runs through the whole composition: each blends (`blend`, seconds) from the view before it and holds until the next key, across scene cuts. " +
      "A zoom with no `blend` is an old one that eases in and out inside its scene; `make_tracks_continuous` turns a composition's old zooms into keys.",
    input: {
      name: nameArg,
      slot: slotArg,
      cue: z.object({
        id: z.string().describe("Unique in the slot, e.g. `<slot>-zoom-1`."),
        kind: z.enum(["zoom", "caption", "highlight", "wide"]).describe("`wide` is a camera key back to the whole picture (it needs no box or target)."),
        start: z.number().min(0),
        duration: z.number().positive(),
        blend: z.number().min(0).max(30).optional().describe("Seconds of the composition it blends from the track's previous value to this cue's (`data-blend`). A new zoom or wide says 0.4 when you leave it out; an old cue without one plays as it always has."),
        ease: z.string().optional().describe("The blend's GSAP ease (`power2.inOut`)."),
        text: z.string().describe("The words shown; may be empty for a zoom."),
        target: z.string().nullable().describe("A region name the shot records (see `shots` with an `id`), or null for the picture."),
        crop: BOX,
        pad: z.number().min(0).max(4).describe("Room round the box for a zoom, as a share of its size; 0.25 is usual."),
        textAt: TEXT_AT,
        formats: z.record(z.string().regex(/^\d+x\d+$/), z.object({ crop: BOX.optional(), textAt: TEXT_AT.optional() })).optional().describe("A format's own crop and textAt, by format id (`9x16`), where that shape needs them."),
      }),
      format: z.string().regex(/^\d+x\d+$/).optional().describe("Set only this format's own crop and textAt on the cue with this id, leaving the shared cue as it is."),
    },
  },
  editElement: {
    name: "edit_cue_element", set: "cues",
    title: "Edit any cue",
    description:
      "Changes one cue element in place, whatever its kind and whoever wrote it: its timing (seconds of its scene), its kind, its data-* attributes " +
      "(`props` by name without `data-`, a null taking one away: `target` (a region, or regions joined by `+` for the box round them), `label`, `pad`, `crop`, `text-at`, `var-text` to show a scene variable, a format's own `crop-9x16`; " +
      "a zoom's `hold` (true keeps the box its target had when it started), `ease` (a GSAP ease's name, `power2.inOut`) and `blend` (seconds of the composition it takes to blend from the track's previous value; a camera key's too, and a key without one is an old cue that plays as it always has); a highlight's `label` on its edge; " +
      "a `cursor` cue, which draws a web shot's pointer from its data track, takes `size` (px on a 1080 frame, 32) and `ripple` (frames a press ripples, 16; 0 for none), and `hidden` hides it) " +
      "and the words of its parts (`words`, matched by `part`: the element's own text is part null, a styled caption's kicker or title by its class; a part it hasn't got is added, a `kicker` leading its words as a tag). Works on brought-in compositions too.",
    args: { id: "The element's id, from `composition`'s `elements` or `timeline`'s cues." },
  },
  setSceneJoint: {
    name: "set_scene_joint", set: "scenes",
    title: "Set how a scene joins the one before",
    description:
      "How a scene blends into the scene before it, said on its host: `transition` (`cut`, the default and free, `crossfade`, `slide-left`, `slide-right` or `push`) over `blend` seconds of the composition with `ease`; " +
      "`carry` false starts the scene on the whole picture instead of the view the scene before ended on (right for a card or another screen). " +
      "`also` sets more scenes the same way in the same change. A field given sets it, null takes it away, one left out stays. A cue's own blend is `set_cue`'s or `edit_cue_element`'s `blend` property. Answers the composition. " +
      UNDO,
    input: {
      name: nameArg,
      slot: slotArg,
      blend: z.number().min(0).max(30).nullable().optional().describe("Seconds of the composition."),
      ease: z.string().nullable().optional().describe("A GSAP ease's name."),
      carry: z.boolean().nullable().optional(),
      transition: z.enum(["cut", "crossfade", "slide-left", "slide-right", "push"]).nullable().optional(),
      also: z.array(z.string()).max(500).optional().describe("More scenes, set the same way."),
    },
  },
  makeContinuous: {
    name: "make_tracks_continuous", set: "camera",
    title: "Make tracks continuous",
    description:
      "Turns an older composition's camera into keys of one track that runs through the whole cut, as one change: every zoom gets a `blend` (0.4 s, so it glides from the view before it and holds), " +
      "a Wide key is added where a zoom used to ease out with nothing after it in its scene, a camera key's `move` (footage frames) becomes a `blend` in seconds, " +
      "and a scene's first key that only repeats the view the scene before ended on is dropped. A scene that begins on another picture or says `carry` false still starts wide. " +
      "Applied to a composition already continuous it changes nothing. " +
      UNDO,
    args: {},
  },
  removeOverlay: {
    name: "remove_overlay", set: "cues",
    title: "Remove an overlay",
    description: `Destructive: takes an overlay (a block mounted over a scene, such as a look's tag) off its scene, with its file; \`composition\` lists a scene's \`overlays\` by id. ${UNDO}`,
    effect: "destroy",
    args: { id: "The overlay's id, from a scene's `overlays` in `composition`." },
  },
  removeElement: { name: "remove_cue_element", set: "cues", title: "Remove any cue", description: `Destructive: takes a cue element out, whatever its kind, on any composition. ${UNDO}`, effect: "destroy", args: { id: "The element's id." } },
  addAuthored: {
    name: "add_authored_scene", set: "scenes",
    title: "Add an authored scene",
    description:
      "Puts a one-off designed scene (a card, a chapter title) into the composition as HyperFrames HTML written for it alone, edited in place after with `edit_scene_html`; a card to reuse is a scene recipe instead (`recipe` of the scenes producer). " +
      "`html` is a sub-composition in a `<template>`: its root's `data-composition-id` and its `window.__timelines` key are `slot`, its style and scripts inside the template, one paused GSAP timeline, files it names relative to the composition's compositions/ folder. " +
      "It lasts `seconds`; `at` (seconds of the composition) puts it before the scene playing there, the end when left out. HyperFrames' lint runs first: an error refuses it and nothing is written. " +
      UNDO,
    args: { slot: "The new scene's name: lowercase letters, digits and dashes.", html: "The scene's HyperFrames HTML.", seconds: "How long it plays.", at: "Seconds of the composition it goes in at; the end when left out." },
  },
  readHtml: {
    name: "read_scene_html", set: "scenes",
    title: "Read a scene's HTML",
    description: "A scene's HyperFrames HTML as its file holds it, and whether it's an authored scene (`authored`, the only kind `edit_scene_html` changes).",
    effect: "read",
  },
  editHtml: {
    name: "edit_scene_html", set: "scenes",
    title: "Edit an authored scene's HTML",
    description:
      "Changes an authored scene's HTML, never by writing its file: `html` whole, or `edits`, each `find` there exactly once and replaced (read it first with `read_scene_html`). " +
      "Its length follows its root's `data-duration`. HyperFrames' lint runs first: an error refuses it and nothing is written. " +
      UNDO,
    args: { html: "The scene's whole new HTML.", edits: "Find-and-replace edits, applied in order." },
  },
  setVariables: {
    name: "set_scene_variables", set: "scenes",
    title: "Set a scene's variables",
    description:
      "A scene's HyperFrames variables: `values` sets this scene's values (a null takes one away); `declared` replaces its declarations whole. " +
      "A scene played from a case has its case's settings as its variables, written when it was added: a changed value is an edit the owner films from the page (Film again), and the footage doesn't change until then. " +
      "A scene recipe's scene (a scene with `scene`) declares its `variable` parameters as its variables: a changed value shows at once, with no film. " +
      "A cue's words show one through its `var-text` property.",
  },
  setClipCopy: {
    name: "set_clip_copy", set: "scenes",
    title: "Set a scene's clip copy",
    description:
      "A scene's own title and what it shows, over what its shot's manifest says (`composition` shows both as `copyOf`): the words a title card or the brief uses for the clip. " +
      "A null or empty one goes back to the shot's; one left out stays.",
  },
  captionActions: {
    name: "caption_actions", set: "cues",
    title: "Caption a scene's actions",
    description:
      "Puts a caption on each action of a scene's footage, in the words the producer gives it (\"Add a shape annotation: Frame\": the verb's title and what it was given), " +
      "from the action's second to the next one's (four seconds at most, and never over the next action's), as one change Undo takes back: the per-action captions of a tutorial, where `set_cue` once per action would do. " +
      "A web shot filmed clean already has its cursor drawn; zoom on the clicks with `set_camera`, framing each action's `region` from `shot_brief`. " +
      "Applied again it writes them anew (`<slot>-action-<n>` cues are replaced; any other cue stays). Refused with a 409 when the scene's footage records no actions.",
    idempotent: true,
  },
  setCamera: {
    name: "set_camera", set: "camera",
    title: "Set a scene's camera track",
    description:
      "A scene's camera track applied after, whole: camera actions, each a keyframe the camera blends to over `blend` seconds of the composition (0.4 when unsaid; the older `move`, footage frames, is still taken and converted) with a GSAP `ease`, " +
      "holding until the next one or the scene's end. `frame` a `who` (a region the shot records, regions joined with +, or all) at a shot `size` " +
      "(wide 0.35, medium 0.6, close 0.85, or the share of the frame the subject's box fills), following it unless `follow` is false; `blur` makes its move a whip pan that smears across; `crop` frames a part of its box ({x,y,w,h} shares of it: the top half of a person's body box is their head and shoulders); `wide` goes back to the whole picture. " +
      "Each format re-fits the size to its own shape. Times are seconds of the scene. An empty list takes the track away. " +
      "Never frame what `shot_brief` lists under `camera`: the shot's own camera already filmed it.",
    input: {
      name: nameArg,
      slot: slotArg,
      actions: z.array(
        z.object({
          t: z.number().min(0),
          do: z.enum(["frame", "wide"]),
          who: z.string().optional(),
          shows: z.string().optional().describe("Whom a fixed framing (a crop without a who) shows, regions joined with +: the Camera lane's name for it."),
          size: z.union([z.enum(["wide", "medium", "close"]), z.number().gt(0).max(1)]).optional(),
          crop: BOX.optional(),
          blend: z.number().min(0).max(30).optional(),
          move: z.number().int().min(0).optional(),
          ease: z.string().optional(),
          follow: z.boolean().optional(),
          blur: z.boolean().optional(),
        }),
      ),
    },
  },
  followSpeakers: {
    name: "follow_speakers", set: "camera",
    title: "Camera follows who talks",
    description:
      "On a composition of a recording with two or more people, the camera follows whoever talks: each shot (from the speakers its prep found, linked to the people on stage) is a camera key framing its people at `size` (chest unless said: waist up, the top of the body box the people track gives, as the key's crop; head is head and shoulders; close, medium and wide frame the whole box). " +
      "The shots are the recording's plan (`plan_shots`) where it covers the stretch, else planned the same way here: a single on whoever takes a turn, a two-shot for a short line or one over someone else's, a two-shot through a quick exchange; a talker's framing leans toward a neighbour close by so a slice of them shows at its edge (never cutting the talker); every move between shots is a quick whip pan, the zoom moving with it, landing just before the new talker's first word (`cut: \"far\"` cuts instead between framings that don't overlap). " +
      "Every format it renders in is checked. Over `from`..`to` (seconds of the composition: a cut's range; the whole when unsaid); keys outside stay, and where the stretch ends inside a scene, what was on before comes back. " +
      "The keys are the scenes' camera tracks, as `set_camera` writes them; answers them with why each was written. Refused (409) where nobody can be followed. " +
      UNDO,
    args: {
      from: "Where the stretch starts, seconds of the composition (a cut's `from`); 0 when unsaid.",
      to: "Where it ends (a cut's `to`); the composition's end when unsaid.",
      id: "The cut the stretch is, from `cuts`' `ranges`: what another cut the owner approved plays of it is then left as it is.",
      size: "How close a turn is framed: head (head and shoulders, the default), close, medium or wide (of the whole body), or a share of the frame. One step wider from head is close.",
      gap: "In a two-shot, the push leans toward a new talker only at turns this many seconds apart: 1.5.",
      hold: "When it plans the shots itself (no stored plan from `plan_shots` over the stretch): turns all shorter than this, traded back to back, are one two-shot: 3.",
      turn: "When it plans the shots itself: a line this many seconds or longer is a turn, a single on whoever says it: 2.",
      after: "When it plans the shots itself: seconds a two-shot for a short line holds past its end: 1.5.",
      least: "When it plans the shots itself: the shortest shot, seconds: 1.2.",
      links: "When it plans the shots itself: the picture's person each speaker of the composition's voice is, `{ S4: \"P1\" }`; unsaid, the stored plan's.",
      pan: "Seconds a move between shots takes, a whip pan landing 0.05 s before the new shot's first word: 0.35.",
      cut: "never (every move between shots is a pan, the default) or far (a cut between framings that don't overlap).",
      blend: "Seconds a key put back where the stretch ends inside a scene blends over: 0.5.",
      ease: "How a pan eases, a GSAP ease's name: expo.inOut.",
      zoom: "The most the camera magnifies the picture; unsaid, by the source's resolution: no view narrower than `pixels` source pixels across, at most 3.",
      pixels: "The fewest source pixels across a view shows, for the zoom cap when `zoom` is unsaid: 380.",
      push: "How much each held framing pushes in, slowly, over a hold of 8 s or more, a share of its scale (shorter holds less; never past `zoom`): 0.2; 0 holds still.",
      lean: "In a framing of two or more, the share of the way from its middle toward whoever talks that the push drifts: 0.35.",
    },
  },
  voiceWords: {
    name: "voice_words", set: "sound",
    title: "A stretch's voice words",
    description:
      "The words of the composition's voice over a stretch (`from`, `to`, its seconds; all of it unsaid), per scene that plays a recording: each word's id, text, start and end in the voice recording's seconds, and `shift`, what turns a voice second into the composition's (divided by `rate` first, for a scene at another speed). As the transcriber placed them, or with `heard` as the captions and the camera read them, each line's first word starting where its voice is heard, `was` its transcriber's times where it moved. Changes nothing.",
    effect: "read",
    args: { from: "Seconds of the composition.", to: "Seconds of the composition.", heard: "true for the times the captions and camera use." },
  },
  whoSaid: {
    name: "who_said", set: "sound", undo: false,
    title: "Find who said each word",
    description:
      "Over a stretch of a composition of a recording with people, gives each word of its voice (the composition's voice clip, synced through it, else the recording's own) the person of the picture who said it, from three votes and the conversation: " +
      "each face scored by Light-ASD against the voice's own sound; how like each person's voice the word sounds (voices learned over the whole recording from the stretches the face model is sure of, clustered, so a voice is a person wherever they stand, and lined up with the box each stands in near the word); and the diarization label it falls in. " +
      "The votes are joined over the words with a cost for changing speaker, cheap at a sentence's end or a pause, dear mid-sentence; lines the vote is unsure of go to the agent, which decides from the transcript (a question and its answer, a name addressed, a reaction). " +
      "Writes the voice recording's `who-said` track, one segment a word (label the person, attrs the word, how sure, which signal put whom first, by vote or conversation; tags the signals that disagreed), which `plan_shots` reads in place of the voice's speakers. Slow: scoring the faces takes about half the stretch's length. Refused (409) where no scene has people and words.",
    args: {
      from: "Where the stretch starts, seconds of the composition (a cut's `from`); 0 when unsaid.",
      to: "Where it ends (a cut's `to`); the composition's end when unsaid.",
      holdOut: "Seconds of the voice, [from, to], whose sure stretches are kept out of learning the voices: for checking a stretch honestly.",
      language: "The language the words are in, as the agent is told (\"German\").",
      model: "The agent's model, in place of the engine's.",
      join: "How alike two clusters of stretches must sound to be one voice, a mean cosine: 0.5.",
    },
  },
  planShots: {
    name: "plan_shots", set: "camera", undo: false,
    title: "Plan the camera's shots",
    description:
      "Plans the camera's shots over a stretch of a composition of a recording with two or more people, like an editor, from each person's box over the stretch, who speaks (the speakers linked to the people) and the reactions the audio events heard: " +
      "a turn of `turn` seconds or more is a single on whoever takes it; a shorter line from someone not in shot, or a line over someone else's, is a two-shot of them and the one in shot, held from its start to `after` seconds past its end, then back; turns all under `hold` seconds traded back to back are one two-shot; a reaction right after a line keeps the shot; someone cut by the picture's edge is shown with everyone; no shot is shorter than `least` seconds. " +
      "Writes the list as the recording's `shots` track (label the kind: single, two-shot or wide; tags the people; title why), which `follow_speakers` turns into camera keys; answers it in seconds of the composition. Refused (409) where nobody on stage says anything.",
    args: {
      from: "Where the stretch starts, seconds of the composition (a cut's `from`); 0 when unsaid.",
      to: "Where it ends (a cut's `to`); the composition's end when unsaid.",
      id: "The cut the stretch is, from `cuts`' `ranges`: what another cut the owner approved plays of it is then left as it is.",
      turn: "A line this many seconds or longer is a turn, a single on whoever says it: 2.",
      after: "Seconds a two-shot for a short line holds past its end: 1.5.",
      least: "The shortest shot, seconds: 1.2.",
      hold: "Turns all shorter than this, traded back to back, are one two-shot: 3.",
      links: "The picture's person (a people track region, P1) each speaker of the composition's voice is, `{ S4: \"P1\" }`: the voice clip's speakers are then the lines. Unsaid, the recording's own speakers as they are linked.",
    },
  },
  setAnchor: {
    name: "set_anchor", set: "camera",
    title: "Hold something to a word or a moment",
    description:
      "Holds a scene's start (`slot` alone; never the first scene, which starts at 0), a cue's or camera keyframe's start (`id`), or a cue's end (`id` and `end`) " +
      "to a word of the narration, as `narration_brief` names it (`<clip>:w<n>`), at its `edge` (start unless said) and `frames` after it (negative for before, 30 a second). " +
      "HomeStudio places it again whenever the words or the voice clips move, are retimed or cut. The voice leads: an anchored scene's start sets the cut, " +
      "the scene before it running until there (holding its last frame past its footage if it must). `word` null lets it go where it is. " +
      "Or hold it to a `moment` of the Script instead, by its id as `script` lists it (an action, a beat, a mark; a sentence's id is its first word): it follows the moment when its scene is retimed or trimmed, " +
      "and holds at the join, flagged `cut`, once the moment is cut away. A scene's start holds only to a moment of a scene before it (the scene before runs until the moment). " +
      "Prefer anchoring a scene's start and its key cues to the words or moments they illustrate over loose times.",
    args: {
      id: "A cue's or camera keyframe's id; left out for the scene's own start.",
      end: "Anchor the cue's end instead of its start.",
      word: "`<clip>:w<n>` from narration_brief or timeline, or null to let go.",
      moment: "A moment's id from `script`, in place of `word`; null lets go.",
    },
  },
  sceneLength: { name: "set_scene_length", set: "scenes", title: "Set a scene's length", description: `How long a scene plays, in seconds: its end trimmed, or let out up to its footage's end. The scenes after it move. A scene that holds scenes sets its last one's length. ${UNDO}`, args: { seconds: "How long it plays." } },
  head: {
    name: "trim_scene_head", set: "scenes",
    title: "Trim a scene's head",
    description: `Where a scene starts in its footage, in seconds of the footage (its left edge on the timeline): it plays from there, and cues before it are kept hidden. Its end in the footage stays, so it gets shorter or longer and the scenes after it move. A scene that holds scenes trims its first one's head. ${UNDO}`,
    args: { head: "Seconds into its footage, 0 for its start." },
  },
  recut: {
    name: "recut", set: "scenes",
    title: "Cut a cut again from its source",
    description:
      "Moves a cut's edges by cutting it again from its source (a composition with `cut` in `composition`: a take's stack, or a library recording), every clip together: " +
      "`from` and or `to` set its span in the source's seconds (`cut.source`'s `from` and `to` are where it is now), or `edge` (`start`, `end`) moves one edge `by` a `word`, a `sentence` or a `unit` " +
      "(the cut's own marks, `cut.unit.marks`: its start onto a mark, its end onto a mark with the same tail after it) `step` times, earlier when negative. A cut of a stack places every camera scene and every " +
      "sound (the recorder, a lapel on its voice track) in sync again, as it was cut; a cut of a recording is its scene and its voice. It keeps its name, captions settings, look, formats and meta (`meta:source` " +
      `says the new span); its run's review stands, and a render of it is out of date. Refused (409) for a composition that isn't a cut, or an edge with no word, sentence or mark that way. ${UNDO}`,
    input: {
      name: z.string().describe("The cut's name, from `composition` without a name: a composition whose detail has `cut`."),
      from: z.number().min(0).optional().describe("Where it starts, in its source's seconds."),
      to: z.number().min(0).optional().describe("Where it ends, in its source's seconds."),
      edge: z.enum(["start", "end"]).optional().describe("The edge to move, instead of `from` and `to`."),
      by: z.enum(["word", "sentence", "unit"]).optional().describe("What the edge moves by: the source's words or sentences, or the cut's own marks (`unit`)."),
      step: z.number().int().min(-50).max(50).optional().describe("How many, earlier when negative: -1 starts it a sentence earlier with `edge: start, by: sentence`."),
    },
  },
  speed: { name: "set_scene_speed", set: "scenes", title: "Set a scene's speed", description: `How fast a scene plays its footage (1 is as filmed, 2 twice as fast, 0.5 slow motion); its length changes to match, its linked sound plays at that speed with it (pitch kept) and the scenes after it move. A scene that holds scenes has no speed of its own: set it on one of them. ${UNDO}`, args: { rate: "The playback rate." } },
  cutRange: {
    name: "cut_range", set: "scenes",
    title: "Cut a range",
    description:
      "Destructive: takes a range of the timeline out (`start` to `end`, seconds of the composition, snapped to frames) and closes up after it, " +
      "the studio's I to O and ⌫: scenes inside it go, scenes it cuts into are trimmed or split around it with their cues, and audio clips on every " +
      "track are cut the same way so the sound stays with the picture. The range the owner marked is `studio_state`'s `selection.range`; " +
      `\`mention\` with \`{ kind: "range" }\` says what a range covers before cutting it. ${UNDO}`,
    effect: "destroy",
    args: { start: "Where the range begins, seconds of the composition.", end: "Where it ends, seconds of the composition, after `start`." },
  },
  split: {
    name: "split_scene", set: "scenes",
    title: "Split a scene",
    description: `Splits a scene at \`at\` seconds of it into two neighbouring scenes playing the same shot, which move, trim and go each by itself. The first keeps its slot, title, anchor and comments; each cue goes with the half it falls in, and the sounds linked to the scene are cut there too, each half's linked to it. A scene that holds scenes splits the one under the cut. ${UNDO}`,
    args: { at: "Seconds of the scene, a frame or more from the ends of the scene it cuts.", next: "The second half's slot, one not in use; a free one when left out.", nextSounds: "Ids for the second pieces of the sounds it cuts, by the sound's id; free ones when left out." },
  },
  group: {
    name: "group_scenes", set: "scenes",
    title: "Group scenes",
    description: `Makes neighbouring scenes of one level (the top level, or the scenes inside one scene) one scene that holds them, in their order, in their place: it plays as one block and you go inside it to edit them. Titled \`title\`, else the first scene's title and "…". Its start keeps the first scene's anchor; the others' are let go. ${UNDO}`,
    args: { slots: "Two or more neighbouring slots of one level, in their order.", title: "Its title; leave out for the first scene's and \"…\"." },
  },
  ungroup: { name: "ungroup_scene", set: "scenes", title: "Ungroup a scene", description: `Lifts the scenes a scene holds into its place, in their order, and takes the holding scene away; its anchor goes to the first of them. A scene that plays its own footage holds none to lift. ${UNDO}` },
  order: {
    name: "set_scene_order", set: "scenes",
    title: "Order the scenes",
    description: `Puts the scenes of one level in this order, every slot of it once; they play end to end, a scene that holds scenes with everything inside it. The top level, or with \`in\` the scenes inside that scene. ${UNDO}`,
    args: { slots: "Every slot of the level, in the new order.", in: "The scene whose scenes these are; leave out for the top level." },
  },
  addAudioFile: {
    name: "add_audio_file", set: "sound", undo: false,
    title: "Add a sound file",
    description:
      "Copies a sound file from this machine (a voiceover, music or effect, e.g. one a media-use resolve wrote) into the composition's audio/ folder, and with `track` places it there at `start` " +
      "(a new track when the number is past the last). A file on a voice track is transcribed by itself. Answers the composition; the file is then in `audio.files`.",
    input: {
      name: nameArg,
      path: z.string().describe("The sound file's absolute path on this machine (wav, mp3, m4a, aac, ogg)."),
      file: z.string().min(1).max(200).optional().describe("Its name in audio/; the path's own file name unless said."),
      track: z.number().int().min(1).max(99).optional().describe("Place it as a clip on this audio track (A1 is 1)."),
      start: z.number().min(0).optional().describe("Where it starts, seconds of the composition; 0 unless said."),
    },
    request: async (args: Record<string, unknown>) => ({
      params: { name: args.name },
      query: { name: (args.file as string | undefined) ?? path.basename(String(args.path)), track: args.track, start: args.start },
      body: await readFile(String(args.path)),
      headers: { "content-type": "application/octet-stream" },
    }),
  },
  addAudioClip: {
    name: "add_audio_clip", set: "sound",
    title: "Place a sound",
    description: `Places a file from the composition's audio/ folder as a clip on a track (made if it's new) at \`start\` seconds of the composition, from \`mediaStart\` in the file, for \`duration\` (to its end unless said). ${UNDO}`,
    args: { file: "A file in audio/, from `timeline`'s audio files.", track: "The audio track, A1 is 1.", start: "Seconds of the composition.", mediaStart: "Seconds into the file.", duration: "Seconds it plays." },
  },
  editAudioClip: {
    name: "edit_audio_clip", set: "sound",
    title: "Edit a sound clip",
    description: `Moves (\`start\`, \`track\`), trims (\`mediaStart\`, \`duration\`), fades (\`fadeIn\`, \`fadeOut\`, seconds) or sets the gain (\`volume\`: 1 unity, 0 silent, up to 3.98) of an audio clip; a field left out stays. ${UNDO}`,
    args: { id: "The clip's id, from `timeline`." },
  },
  removeAudioClip: { name: "remove_audio_clip", set: "sound", title: "Remove a sound clip", description: `Destructive: takes an audio clip off its track (its file stays in audio/). ${UNDO}`, effect: "destroy", args: { id: "The clip's id, from `timeline`." } },
  linkSound: {
    name: "link_sound", set: "sound",
    title: "Link a sound to a scene",
    description: `Links an audio clip to a scene, so it moves, trims and is deleted with it; it stays where it is now. ${UNDO}`,
    args: { id: "The clip's id, from `timeline`.", clip: "The scene's slot." },
  },
  unlinkSound: { name: "unlink_sound", set: "sound", title: "Unlink a sound", description: `Unlinks an audio clip from its scene: it stays where it is when the scene moves or goes, until \`link_sound\`. ${UNDO}`, effect: "write", args: { id: "The clip's id, from `timeline`." } },
  splitSound: {
    name: "split_sound", set: "sound",
    title: "Split a sound",
    description: `Splits an audio clip in two at a moment, the picture staying whole: the pieces play on without a gap, both linked to the scene it was linked to, if any. To cut a scene and its sound together, \`split_scene\`. ${UNDO}`,
    args: { id: "The clip's id, from `timeline`.", at: "Seconds of the composition, a frame or more inside the clip.", next: "The second piece's id, one not in use; a free one when left out." },
  },
  editAudioTrack: {
    name: "edit_audio_track", set: "sound",
    title: "Edit an audio track",
    description: `An audio track's \`label\`, fader \`volume\`, \`muted\`, \`solo\`, \`voice\` (a voice track: its clips are transcribed and music ducks under it) and \`duck\` (a music track carved under the voice tracks by HyperFrames' voiceover carve); a field left out stays. ${UNDO}`,
    args: { n: "The track's number, A1 is 1." },
  },
  setRow: {
    name: "set_row", set: "scenes",
    title: "Lock or hide a row",
    description: `A row's \`locked\` (no hand edit changes its clips) and \`hidden\` (out of the picture and the export). ${UNDO}`,
    args: { row: "main, above1 to above3, text, or a sound track as a1." },
  },
  cutWords: {
    name: "cut_words", set: "sound",
    title: "Cut words out of a voice",
    description:
      "Destructive (Undo brings them back): cuts words out, `from` to `to` (one word without `to`), from the middle of the quiet before the first to the middle of the quiet after the last, the file never rewritten. " +
      "On a recording's voice in step with its scene (a clip `add_recording` put on), the picture is cut too, as `cut_range` does: the scene splits into pieces that play the same recording, every sound on every track is cut at the same frame-snapped seconds, and what follows moves up with its cues and anchors. " +
      "On any other voice the clip is split around the words, and the voice after the cut and what holds to it move up. `runs` cuts several runs of words in the same change, one Undo for all; `soundOnly` keeps the picture and cuts only the sound. " +
      "A recording's voice out of step with its scene is refused unless `soundOnly`.",
    effect: "destroy",
    args: {
      id: "The voice clip's id, from `timeline`.",
      from: "The first word of a run, `w<n>` or `<clip>:w<n>`; leave out to give only `runs`.",
      to: "The last word; `from` alone when left out.",
      runs: "More runs of words, each `{ from, to? }`, cut in the same change: any words of this voice, across cuts too.",
      soundOnly: "Cut the sound only: the picture stays where it is.",
    },
  },
  editWord: {
    name: "edit_word", set: "sound",
    title: "Correct or retime a word",
    description: `Corrects a word of a voice's transcript (\`text\`: its times and what holds to it stay; the captions show it) or moves its edges (\`start\`, \`end\`, seconds of the file; what holds to it follows). Kept as the owner's edits apart from what was heard. ${UNDO}`,
    args: { file: "The voice clip's file in audio/, from `timeline`.", id: "The word's id in its transcript: `w<n>`, the part after the colon in `<clip>:w<n>`.", start: "Seconds of the file.", end: "Seconds of the file.", text: "What it should say." },
  },
  editCaptions: {
    name: "edit_captions", set: "sound",
    title: "Caption overrides",
    description: `Overrides on the captions made from the voice's words, by word id (\`<clip>:w<n>\`): \`hide\` a word from the captions (still heard), show it as other \`text\` ("15%" for "fifteen percent"; null goes back), or start a caption group at it (\`breaks\`); false or null takes an override away. ${UNDO}`,
  },
  undo: { name: "undo", set: "studio", undo: false, title: "Undo", description: "Takes back the composition's last change, as the studio's ⌘Z does: answers what it undid and the composition after.", idempotent: false, answers: false },
  // 352: what the studio does that Claude couldn't.
  copyComposition: { name: "copy_composition", set: "studio", undo: false, title: "Copy a composition", description: "Makes a new composition `to`, a copy of this one at `width`×`height` (its framing re-fitted), whose history starts there. `add_format` is how one composition renders in another shape; this makes a second one to change apart. Answers the copy.", answers: false, editsComposition: (args) => (typeof args.to === "string" ? args.to : undefined), args: { to: "The new composition's name.", width: "Pixels.", height: "Pixels." } },
  history: { name: "history", set: "runs", title: "A composition's history", description: "A composition's edit log, newest last (`limit` lines, 200 when left out): each edit, undo and redo with its label, the files it changed, the comment it answered and what made it (`madeBy`: the person in the studio, Claude by a tool and turn, a workflow run's item with its node and prompt, the engine, or a change outside HomeStudio). Its first line, when the log goes back that far, is what made the composition.", effect: "read", args: { limit: "At most this many of the newest lines." } },
  setAbout: { name: "set_about", set: "studio", title: "Set the title and about", description: `Sets the composition's title, its about, its language (a BCP 47 tag) or its meta facts (\`meta\`, each a string; one left out stays, \`meta:project\` is \`move_to_project\`'s). ${UNDO}`, args: { title: "Its title.", about: "A sentence on what it is.", language: "A BCP 47 tag: `en`, `de`.", meta: "Facts by key: `{ channel: \"…\" }`." } },
  copyElement: { name: "copy_cue_element", set: "cues", title: "Copy a cue element", description: `Copies a cue element (its scene's \`slot\` and its \`id\`, from \`timeline\`) in the same scene, at \`start\` seconds of the scene or where it starts. Answers the copy. ${UNDO}`, args: { id: "The element's id.", start: "Where the copy starts, in the scene's seconds." } },
  setTimes: { name: "set_element_times", set: "cues", title: "Move several elements' times", description: `Moves the start and length of several cue elements at once (\`edits\`: each \`{ slot, id, start?, duration? }\` in its scene's seconds), as the studio's drag of a selection does. ${UNDO}` },
  transcribe: { name: "transcribe", set: "sound", undo: false, title: "Transcribe a voice", description: "Transcribes a voice file of the composition's sound (its `file` from `composition`'s audio) again, and answers its words. Its words' edits are kept where they still fit.", openWorld: true, args: { file: "The sound file's name in the composition's audio folder." } },
  hearAgain: {
    name: "hear_again", set: "sound",
    title: "Hear a stretch again",
    description:
      "Hears a stretch of a voice file (`from`, `to`, seconds of the file, 120 s at most) again with Whisper on three windows of different padding, and answers each window's reading, the words most of them agree on (seconds of the file; null when no two agree) and how many agree. Changes nothing: `edit_word` makes a reading the words.",
    effect: "read",
    openWorld: true,
    args: { file: "The sound file's name in the composition's audio folder.", from: "Seconds of the file.", to: "Seconds of the file." },
  },
  removeFormat: { name: "remove_format", set: "camera", title: "Remove a format", description: `Destructive: takes a format the composition renders in away (its id from \`composition\`'s formats); its own shape (\`index.html\`'s) can't be. ${UNDO}`, effect: "destroy", args: { id: "The format's id: `9x16`." } },
  removeCue: { name: "remove_cue", set: "cues", title: "Remove a cue", description: `Destructive: takes a cue out of a scene (\`slot\` and the cue's \`id\`, from \`timeline\`). ${UNDO}`, effect: "destroy", args: { id: "The cue's id." } },
  redo: { name: "redo", set: "studio", title: "Redo", description: "Brings back what the last undo took back, as the studio's ⇧⌘Z does, while nothing else has changed since: answers what it redid and the composition after.", idempotent: false, answers: false },
  addFormat: { name: "add_format", set: "camera", title: "Add a format", description: `Adds a shape the composition renders in (1080×1920 for 9:16, 1080×1080 square…); every format plays the same files, its framing re-fitted. \`kind: "stills"\` (1080×1350 only) adds the carousel instead: \`render\` it in 4x5 for a folder of JPEG slides, three caption groups to a slide and the line before the biggest laugh alone on the last. ${UNDO}`, args: { width: "Pixels.", height: "Pixels.", kind: "`stills` for a carousel; left out for a video format." } },
  lines: {
    name: "lines", set: "sound",
    title: "A composition's lines",
    description:
      "Its languages (ADR 0008, its own first) and its lines: every cue caption, and each text element of an authored scene, by its scene's file (`src`) and `data-hf-id` (`id`), " +
      "and each group of the caption track made from the voice (`kind: \"voice\"`, by the track's file and its first word's id, `at` where it comes on; in another language its words show whole for the group's time), " +
      "with its words in each language (`text`) and the languages it has none in (`missing`, where it plays its own language's words). `missing` counts them per language.",
    effect: "read",
  },
  setLine: {
    name: "set_line", set: "sound",
    title: "Set a line's words",
    description: `Sets one line's words (\`src\` and \`id\`, from \`lines\`) in one of the composition's languages: its own language's are the element's text, another's are kept beside them on the element (a voice line's on the caption track, and its own language's are the voice's: \`edit_captions\`); "" takes another language's words away. ${UNDO}`,
    args: { src: "The line's scene file, from `lines`.", id: "The line's id (its data-hf-id), from `lines`.", language: "One of its languages, from `lines`.", text: "The words, as shown." },
  },
  addLanguage: {
    name: "add_language", set: "sound",
    title: "Add a language",
    description: `Adds a language the composition keeps its words in (a BCP 47 tag: \`es\`, \`de\`, \`pt-br\`); its lines have none in it until \`set_line\` gives them, and play its own language's there. \`render\` then makes one job per format and language. ${UNDO}`,
    args: { language: "A BCP 47 tag." },
  },
  removeLanguage: {
    name: "remove_language", set: "sound",
    title: "Remove a language",
    description: `Destructive: takes a language the composition keeps words in away (not its own). The words kept in it stay in its files and come back with it. ${UNDO}`,
    effect: "destroy",
    args: { language: "The language's tag." },
  },
  setFraming: {
    name: "set_framing", set: "camera",
    title: "Frame an element in a format",
    description: `One format's own framing of one footage element (from \`GET /api/compositions/:name/framing\`, as \`composition\`'s formats say): which region it follows (\`target\`) and the room round it (\`pad\`), null going back to the shared framing. ${UNDO}`,
  },
} satisfies Record<string, ToolDeclaration>;
