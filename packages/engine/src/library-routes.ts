import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AddRecordings, BringFolder, BringIn, FilesPicked, NewRecordingScene, ProjectRequest, RecordingMove, Requester } from "@homestudio/contract/api";
import { ROWS } from "@homestudio/contract/scenes";
import { CompositionError, type Compositions } from "./compositions/compositions";
import { browseOf } from "./browse";
import { sendFile } from "./files";
import { INBOX, Library, LibraryError } from "./library";
import { fromThisMachine, openFileWindow, type FileWindow } from "./pick-files";
import * as z from "zod/v4";
import type { ToolDeclaration } from "./operations";

/**
 * The library's routes (HomeStudio#112): what is in it, a recording dropped in (its bytes as the body),
 * moved in from a path on this machine or linked, its thumbnail, waveform and words, renamed, moved,
 * taken out; and a recording put on a composition by reference. Two are tools: `library` and `add_recording`.
 * The owner's own file window links what they pick (789): no tool, and only for a request from this machine.
 */
export function registerLibrary(app: FastifyInstance, library: Library, compositions: Compositions, fileWindow: FileWindow = openFileWindow): void {
  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof LibraryError || error instanceof CompositionError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : error.status === 507 ? "no_room" : "bad_request", message: error.message });
    throw error;
  };
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      return fail(reply, error);
    }
  };
  type Which = { Params: { folder: string; file: string } };
  const at = (req: { params: { folder: string; file: string } }) => `${req.params.folder}/${req.params.file}`;

  app.get<{ Querystring: { q?: string } }>(
    "/api/library",
    {
      schema: { querystring: { type: "object", properties: { q: { type: "string", maxLength: 200 } } } },
      config: { tool: TOOLS.library },
    },
    async (req, reply) => run(reply, () => library.list(req.query.q)),
  );

  // A recording dropped in: its bytes streamed to disk, whatever their type says.
  void app.register(async (scope) => {
    scope.addContentTypeParser("*", (_req, payload, done) => done(null, payload));
    const query = { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 200 }, folder: { type: "string", maxLength: 100 } } } as const;
    scope.post<{ Querystring: { name: string; folder?: string } }>("/api/library/recordings", { schema: { querystring: query }, bodyLimit: 1 << 40 }, async (req, reply) =>
      run(reply, async () => {
        const body = req.body as NodeJS.ReadableStream | undefined;
        if (!body || typeof body.pipe !== "function") throw new LibraryError(400, "Send the recording's bytes as the body.");
        // Its size, when the page says it, checked against the disk before a byte is written (696).
        const size = Number(req.headers["content-length"]);
        if (Number.isFinite(size) && size > 0) library.mustHaveRoom(size, req.query.name);
        return reply.code(201).send(await library.bringStream(req.query.folder ?? INBOX, req.query.name, body as never));
      }),
    );
  });

  const bringBody = {
    type: "object",
    required: ["path"],
    additionalProperties: false,
    properties: { path: { type: "string", minLength: 1 }, folder: { type: "string", maxLength: 100 }, link: { type: "boolean" }, name: { type: "string", maxLength: 200 }, requestedBy: { enum: ["ui", "cli", "agent"] } },
  } as const;
  app.post<{ Body: BringIn & { requestedBy?: Requester } }>("/api/library/recordings/from-path", { schema: { body: bringBody }, config: { tool: TOOLS.bringRecording } }, async (req, reply) =>
    run(reply, async () => {
      const link = req.body.link === true;
      const made = await library.bringPath(req.body.path, req.body.folder ?? INBOX, req.body.name, link, req.body.requestedBy);
      // Says which: the original stays where it was either way.
      return reply.code(201).send({ ...made, brought: link ? "linked" : "copied", note: link ? "Linked: the original stays where it is and the library points at it." : "Copied: the original stays where it is." });
    }),
  );

  const folderBody = {
    type: "object",
    required: ["path"],
    additionalProperties: false,
    properties: { path: { type: "string", minLength: 1 }, folder: { type: "string", maxLength: 100 }, recursive: { type: "boolean" }, requestedBy: { enum: ["ui", "cli", "agent"] } },
  } as const;
  // A directory's files linked where they are, one library folder for all: what was added, what was a copy, what was refused and why.
  app.post<{ Body: BringFolder & { requestedBy?: Requester } }>("/api/library/folders/from-path", { schema: { body: folderBody }, config: { tool: TOOLS.bringFolder } }, async (req, reply) =>
    run(reply, () => library.bringFolder(req.body.path, req.body.folder, req.body.recursive === true, req.body.requestedBy)),
  );

  // The owner's own file window: what they pick is linked where it is into `folder`, which is put in `project` as the first file lands.
  let choosing = false;
  const pickBody = { type: "object", required: ["folder", "project"], additionalProperties: false, properties: { folder: { type: "string", minLength: 1, maxLength: 100 }, project: { type: "string", minLength: 1, maxLength: 100 } } } as const;
  app.post<{ Body: { folder: string; project: string } }>("/api/library/pick-files", { schema: { body: pickBody } }, async (req, reply) =>
    run(reply, async (): Promise<FilesPicked | FastifyReply> => {
      if (!fromThisMachine(req)) return reply.code(403).send({ error: "forbidden", message: "A file window opens only for this computer's own screen." });
      if (choosing) throw new LibraryError(409, "A file window is open already: look for it behind this one.");
      choosing = true;
      const picked = await fileWindow().finally(() => (choosing = false));
      const out: FilesPicked = { window: picked !== null, added: [], refused: [] };
      const { folder, project } = req.body;
      const held = new Set((await library.list()).folders.find((f) => f.name === folder)?.recordings.map((r) => r.linked));
      let inProject = false;
      for (const file of picked ?? []) {
        try {
          // Picked a second time, it is there already.
          if (held.has(await realpath(file))) continue;
          const made = await library.bringPath(file, folder, undefined, true, "ui");
          if (!inProject) await library.setFolderProject(made.folder, project);
          inProject = true;
          out.added.push(made);
        } catch (error) {
          out.refused.push({ file: path.basename(file), why: error instanceof Error ? error.message : String(error) });
        }
      }
      return out;
    }),
  );

  // The folder picker's list (555): the sub-folders of a path, or where footage usually lives. Read-only; the engine listens on 127.0.0.1 only, so it lists what this user's own account can read.
  app.get<{ Querystring: { path?: string } }>("/api/library/browse", async (req, reply) => {
    const found = await browseOf(req.query.path || undefined);
    if (!found) return reply.code(404).send({ error: "not_found", message: `${req.query.path} is not a folder.` });
    const files = found.path ? await readdir(found.path, { withFileTypes: true }).catch(() => []) : [];
    const videos = await Promise.all(files.filter((f) => f.isFile() && /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name)).map(async (f) => ({
      name: f.name, seconds: await library.browseVideoSeconds(path.join(found.path, f.name)).catch(() => null),
    })));
    return { ...found, platform: process.platform, videos };
  });

  app.get<Which>("/api/library/recordings/:folder/:file", async (req, reply) => run(reply, () => library.read(at(req))));
  app.get<Which>("/api/library/recordings/:folder/:file/transcript", async (req, reply) => run(reply, () => library.transcriptOf(at(req))));
  app.post<Which>("/api/library/recordings/:folder/:file/transcript", async (req, reply) =>
    run(reply, async () => {
      await library.read(at(req));
      await library.transcribe(at(req), true);
      return library.read(at(req));
    }),
  );
  app.get<Which>("/api/library/recordings/:folder/:file/peaks", async (req, reply) => run(reply, () => library.peaksOf(at(req))));
  app.get<Which>("/api/library/recordings/:folder/:file/thumbnail", async (req, reply) =>
    run(reply, async () => {
      const jpeg = await library.thumbnailOf(at(req));
      if (!jpeg) return reply.code(404).send({ error: "not_found", message: `${at(req)} has no picture.` });
      return sendFile(req, reply, jpeg, "image/jpeg");
    }),
  );
  const moveBody = { type: "object", additionalProperties: false, properties: { name: { type: "string", maxLength: 200 }, folder: { type: "string", maxLength: 100 } } } as const;
  app.patch<Which & { Body: RecordingMove }>("/api/library/recordings/:folder/:file", { schema: { body: moveBody }, config: { tool: TOOLS.moveRecording } }, async (req, reply) => run(reply, () => library.move(at(req), req.body)));
  app.delete<Which>("/api/library/recordings/:folder/:file", async (req, reply) =>
    run(reply, async () => {
      await library.remove(at(req));
      return reply.code(204).send();
    }),
  );

  // A folder put in a project (gig-stress-test 347): its recordings, and what is made of them, are in it.
  const projectBody = { type: "object", required: ["project"], additionalProperties: false, properties: { project: { type: ["string", "null"], maxLength: 100 } } } as const;
  app.put<{ Params: { folder: string }; Body: ProjectRequest }>("/api/library/folders/:folder/project", { schema: { body: projectBody }, config: { tool: TOOLS.folderProject } }, async (req, reply) =>
    run(reply, () => library.setFolderProject(req.params.folder, req.body.project)),
  );

  // A recording put on a composition, by reference: one at the end, or with `recordings` or a place, a list there (828).
  const recording = { type: "string", minLength: 3 } as const;
  const span = { type: "object", required: ["from", "to"], additionalProperties: false, properties: { from: { type: "number", minimum: 0 }, to: { type: "number", minimum: 0 } } } as const;
  const sceneBody = {
    type: "object",
    additionalProperties: false,
    properties: {
      recording,
      in: { type: "string", minLength: 1 },
      slot: { type: "string", minLength: 1, maxLength: 200 },
      span,
      recordings: { type: "array", minItems: 1, items: { type: "object", required: ["recording"], additionalProperties: false, properties: { recording, span, as: { type: "string" }, sound: { type: "string" } } } },
      before: { type: "string" },
      after: { type: "string" },
      start: { type: "number", minimum: 0 },
      row: { type: "integer", minimum: 1, maximum: ROWS },
      track: { type: "integer", minimum: 1, maximum: 99 },
    },
  } as const;
  app.post<{ Params: { name: string }; Body: Partial<NewRecordingScene & AddRecordings> }>("/api/compositions/:name/recordings", { schema: { body: sceneBody }, config: { tool: TOOLS.addRecording } }, async (req, reply) =>
    run(reply, async () => {
      const { recording: one, in: within, slot, span: part, recordings, ...place } = req.body;
      if ((one === undefined) === (recordings === undefined)) throw new CompositionError(400, "Say which: one `recording`, or a list of `recordings`.");
      if (one !== undefined && Object.keys(place).length === 0) return reply.code(201).send(await compositions.addRecording(req.params.name, one, within, part, slot));
      if (within !== undefined || (recordings && (slot !== undefined || part !== undefined))) throw new CompositionError(400, "`in` takes one recording and no place, and each of `recordings` says its own `span` and name.");
      return reply.code(201).send(await compositions.addRecordings(req.params.name, { ...place, recordings: recordings ?? [{ recording: one!, span: part, called: slot }] }));
    }),
  );
}

const TOOLS = {
  library: {
    name: "library", set: "library",
    title: "The library",
    description:
      "The owner's library of recordings (footage made outside HomeStudio: a screen capture, a camera clip, a voiceover, a picture), in folders, one folder per devlog by default; they belong to no producer. " +
      "Each folder's `project` is the project it is set in (`set_folder_project`); null when it names none, and the folder's own name is its project. " +
      "Each is `<folder>/<file>` (`path`, what `add_recording` takes), its `kind`, `seconds`, picture size, `voice` (it has sound, so it is transcribed), `transcript` state, " +
      "`linked` (where its original is, when it's pointed at rather than held) and `ref`, the `refs/library/…` path a scene plays it by. `q` keeps those whose folder or file name holds it. " +
      "`prep` says how far each prep step of a recording is (done, stale, queued, running, failed). What a prep learned of a recording are its tracks (words, sounds, who speaks, its bits): `recording_tracks` lists them, `track_query` reads a saved or ad-hoc query over them, `track_lines` reads the words as numbered lines with where a query's spans begin, and `cut_bits` cuts its segments into a new composition.",
    effect: "read",
    args: { q: "Part of a folder or file name, any case." },
  },
  // 352: what the Library page does that Claude couldn't.
  bringRecording: {
    name: "bring_recording", set: "library",
    title: "Bring a recording in",
    description:
      "Brings a file on this machine into the library (into `folder`, `inbox` when left out): moved in, or with `link` left where it is (footage on another disk), named `name` or its own name. Its folder's prep runs on it as on any arrival. Answers the recording.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: { path: "The file's absolute path on this machine.", folder: "A library folder's name; `inbox` when left out.", link: "Leave the file where it is and point at it.", name: "Its name in the library." },
  },
  bringFolder: {
    name: "bring_folder", set: "library",
    title: "Bring a folder in",
    description:
      "Links every media file of a directory on this machine into one library folder (its own name, or `folder`), left where they are; `recursive` takes its subfolders' too. Answers what was added, what was a copy of one there already and what was refused, with why.",
    openWorld: true,
    fixed: { requestedBy: "agent" },
    args: { path: "The directory's absolute path on this machine.", folder: "The library folder; the directory's name when left out.", recursive: "Its subfolders' files too." },
  },
  moveRecording: {
    name: "move_recording", set: "library",
    title: "Rename or move a recording",
    description: "Renames a library recording in its folder (`name`), moves it to another folder (`folder`), or both. One a composition plays stays where it is (they refer to it by where it is): refused then. Answers the recording.",
    // The path's folder and the body's are both `folder`: the tool calls the new one `to`.
    input: {
      folder: z.string().describe("The recording's folder now, from `library`."),
      file: z.string().describe("The recording's file now."),
      name: z.string().max(200).optional().describe("Its new file name."),
      to: z.string().max(100).optional().describe("The folder to move it to."),
    },
    request: (args) => ({ params: { folder: args.folder, file: args.file }, body: { ...(args.name ? { name: args.name } : {}), ...(args.to ? { folder: args.to } : {}) } }),
  },
  folderProject: {
    name: "set_folder_project", set: "projects",
    title: "Put a folder in a project",
    description:
      "Puts a library folder in a project by name (one from `projects`, or a new name, which makes that project): its recordings, and the compositions made of them that name no project of their own, are in it. " +
      "Null or empty takes it off: the folder's own name is its project again. Its prep binding is kept. Answers the folder's binding, `project` the one set (null: none, its name is its project).",
    args: { folder: "A library folder's name, from `library`.", project: "The project's name, at most 100 characters; null or empty to take it off." },
  },
  addRecording: {
    name: "add_recording", set: "library",
    title: "Add a recording",
    description:
      "Puts a library recording on the composition as a scene at its end (or, with `in`, at the end of a holding scene), playing it by reference (nothing is copied), as long as it is. A recording with a voice also puts its voice on a voice track (made if there is none) under the scene, " +
      "with its words: transcribed already when it came in, else heard now; its clip says which recording it is the voice of, so `cut_words` cuts the picture with the words. A voiceover (sound alone) goes on the voice track from 0 s. A picture can't be put on yet. " +
      "With `span` only that slice of the recording is put on, the scene starting `from` seconds into it and lasting to `to`, its voice over the same slice, cut as a small sound file of the span and 2 s either side, with its words (a bit of a set; a later span that file covers plays it). Several at once or a place: `recordings`, `before`, `after`, `start`, `row`, `track`. One change Undo takes back. Answers the composition.",
    args: { recording: "`<folder>/<file>`, from `library`.", in: "The holding scene to put it last inside (a scene made of scenes); the top level when left out.", span: "A slice of the recording, `{ from, to }` in the recording's own seconds; the whole recording when left out.", slot: "What to call the scene (a bit's title): slugged, and made unique among the composition's slots; the recording's file name when left out.", recordings: "Instead of `recording`: several, one after another, all or none. `as` and `sound` name its scene and its sound.", before: "The top-level scene to put them before.", after: "Or after; at the end when no place is said.", start: "Or a second of the composition, in a row above or on a sound track.", row: "The row above, 1 to 3; the lowest with room when left out.", track: "The sound track to put only their sound on." },
  },
} satisfies Record<string, ToolDeclaration>;
