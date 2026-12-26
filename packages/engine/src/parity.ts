import type { OperationRoute } from "./operations";

/**
 * Everything a person can do, Claude can do (gig-stress-test 352): every write `/api` route has its MCP tool, declared on
 * the route (`operations.ts`), or is named here with the reason it has none. `test/parity.test.ts` walks every route, so
 * a new button without a tool, or a reason that names no route, fails the build. The owner-only list is reviewable here.
 */

/** What an assistant may approve, said the same wherever it is said (mcp.ts, `set_cut_state`, the page's list). */
export const ONLY_A_PERSON = "Only a person passes a run's review";

/**
 * What only a person can do (352 R1, HomeStudio#107): approvals, deletes, account settings, the queue's order. Each with what it is
 * and why, in words a page shows as they are (`onlyAPerson`).
 */
const OWNER = {
  gate: { what: "Pass a run's review", why: `${ONLY_A_PERSON}: the run waits there for your yes.` },
  posting: { what: "Pick what goes in your post folder", why: "You post by hand: which folder your phone sees, and which approved video goes into it, are your picks." },
  remove: { what: "Delete a recording, an edit, an export, a prep or a formula", why: "Undo can't bring these back, so Claude leaves them to you." },
  trash: { what: "Empty the trash, or put something back from it", why: "Claude never empties the trash or puts deleted files back." },
  storage: { what: "Clear room on the disk", why: "Claude never removes caches, models or snapshots." },
  download: { what: "Say yes or not now to a download", why: "A model is big and stays on your disk, so HomeStudio asks you first." },
  words: { what: "Change or delete your comments", why: "Claude answers and resolves a comment, and never rewrites your words." },
  queue: { what: "Say what goes first in the queue, or hold it", why: "Claude asks for work; you say what goes first." },
  account: { what: "Connect or disconnect your YouTube account", why: "The account is yours, and so is who may use it." },
  agent: { what: "Choose which assistant and account does the work", why: "Which account does the work, and is paid for, is never the assistant's own to change." },
  configuration: { what: "Change how HomeStudio is set up", why: "It changes every page, and every tool Claude sees." },
  runPreset: { what: "Save your answers to a workflow as a shortcut", why: "Claude passes its choices straight to the workflow." },
  review: { what: "Flag a shot as good or bad", why: "The flag is your own verdict on a shot." },
  marks: { what: "Pin marks on a shot", why: "The marks you pin on a shot are yours." },
  values: { what: "Save a recipe's settings as yours", why: "The settings you keep for a recipe are yours." },
  experiments: { what: "Set up experiments with a producer", why: "What a producer tries out is yours to plan." },
} as const satisfies Record<string, { what: string; why: string }>;

/** Claude's own lanes: Claude starting Claude (352 R2). */
const CLAUDE = "Claude's own lane: the drawer, a comment pass, compose and variations are Claude at work, not something Claude asks for (352 R2).";
/** Delivery belongs to ticket 354's connectors (352 R3). */
const DELIVERY = "What a composition goes out as is 354's (connectors): `send_to_youtube` sends; the delivery's picks and words are the owner's on the page for now.";
/** What only a page does, by nature. */
const PAGE = {
  studio: "The page telling the engine what it has open: `studio_state` reads it, nothing else writes it.",
  bytes: "A file's bytes from the browser: Claude brings a file in by its path (`bring_recording`).",
  picture: "A picture's bytes from the browser: the brand's picture is put on the page.",
  still: "A registry block's still for the page's picker.",
  folder: "Opens a window on the owner's screen (the file manager at a render's folder): Claude reads the path from `exports`.",
  pick: "Opens a file window on the owner's screen for the owner to pick in: Claude brings a file in by its path (`bring_recording`).",
} as const;
/** Done by a tool already, another way. */
const COVERED = {
  move: "The drag that moves a scene: `set_scene_order` does it.",
  pass: "One scene's format pass: `film_format_passes` films them all, `refilm` one.",
  oldRender: "Rendering again a render made before formats: `render` the composition.",
  prepRetry: "A prep job tried again: `prep` the recording again.",
  preset: "Taking a shipped preset's changes: `save_prep` with `preset`.",
  libraryWords: "A library recording's words: the prep's words step makes them (`prep` with `steps`).",
} as const;
/** Housekeeping and a producer's QA: not worth a tool (the design's "not worth"). */
const HOUSEKEEPING = {
  lost: "Letting go of edits that no longer fit: housekeeping the page offers when it finds some.",
  backfill: "A one-time backfill of old cuts.",
  runtime: "Bringing a composition's runtime up to this HomeStudio's: housekeeping.",
  bringIn: "Bringing a producer's own HyperFrames project in, or adopting one to edit: rare, and the owner's choice of what HomeStudio holds.",
  qa: "A producer's QA (cases, second films, takes, determinism): the owner checks a producer with it.",
  producerCheck: "Checking that a producer starts and answers (Settings): the owner's setup step; Claude reads `producers` for what is there.",
  marks: "Refreshing a scene's marks from its shot: low worth.",
} as const;

/** Every write route with no tool, by `<METHOD> <url>`, with why. */
export const NO_TOOL: Record<string, string> = {
  // Owner-only (R1).
  "POST /api/workflow-runs/:run/continue": OWNER.gate.why,
  "PUT /api/review": OWNER.review.why,
  "PUT /api/marks": OWNER.marks.why,
  "PUT /api/values": OWNER.values.why,
  "DELETE /api/values": OWNER.values.why,
  "POST /api/experiments/check": OWNER.experiments.why,
  "POST /api/experiments": OWNER.experiments.why,
  "POST /api/experiments/views": OWNER.experiments.why,
  "POST /api/experiments/from-shots": OWNER.experiments.why,
  "PATCH /api/compositions/:name/comments/:id": OWNER.words.why,
  "DELETE /api/compositions/:name/comments/:id": OWNER.words.why,
  "DELETE /api/compositions/:name/comments": OWNER.words.why,
  "DELETE /api/compositions/:name": OWNER.remove.why,
  "DELETE /api/library/recordings/:folder/:file": OWNER.remove.why,
  "DELETE /api/preps/:id": OWNER.remove.why,
  "DELETE /api/formulas/:id": OWNER.remove.why,
  "DELETE /api/renders/:composition/:id": OWNER.remove.why,
  "DELETE /api/renders/:composition/:format/:id": OWNER.remove.why,
  "DELETE /api/trash": OWNER.trash.why,
  "POST /api/trash/restore": OWNER.trash.why,
  "POST /api/storage/:id/clear": OWNER.storage.why,
  "POST /api/models/:id/download": OWNER.download.why,
  "POST /api/models/not-now": OWNER.download.why,
  "POST /api/workflows/:id/presets": OWNER.runPreset.why,
  "DELETE /api/connections/youtube": OWNER.account.why,
  "PATCH /api/connections/youtube": OWNER.account.why,
  "POST /api/prep-jobs/:id/run-next": OWNER.queue.why,
  "POST /api/render-jobs/:id/run-next": OWNER.queue.why,
  "POST /api/films/:id/run-next": OWNER.queue.why,
  "PUT /api/producers/:id/hold": OWNER.queue.why,
  "POST /api/agents": OWNER.agent.why,
  "POST /api/agents/signin": OWNER.agent.why,
  "POST /api/configuration/reload": OWNER.configuration.why,
  "POST /api/configuration/switch": OWNER.configuration.why,
  "POST /api/configuration/import": OWNER.configuration.why,
  "POST /api/producers/:id/check": HOUSEKEEPING.producerCheck,
  // Claude's own lanes (R2).
  "POST /api/compositions/:name/conversation": CLAUDE,
  "POST /api/compositions/:name/conversation/stop": CLAUDE,
  "DELETE /api/compositions/:name/conversation": CLAUDE,
  "POST /api/compositions/:name/conversation/turns/:n/undo": CLAUDE,
  "POST /api/comment-passes": CLAUDE,
  "POST /api/comment-passes/:id/stop": CLAUDE,
  "POST /api/agent/variations": CLAUDE,
  "POST /api/agent/compose": CLAUDE,
  "POST /api/agent/jobs/:id/cancel": CLAUDE,
  "POST /api/compositions/:name/delivery/write": CLAUDE,
  // Delivery (R3).
  "PUT /api/compositions/:name/delivery": DELIVERY,
  // The page's own.
  "PUT /api/studio": PAGE.studio,
  "POST /api/library/recordings": PAGE.bytes,
  "POST /api/library/pick-files": PAGE.pick,
  "PUT /api/brands/:id/picture": PAGE.picture,
  "POST /api/exports/:composition/:format/:id/show-in-folder": PAGE.folder,
  "PUT /api/post-folder": OWNER.posting.why,
  "POST /api/exports/save-to-folder": OWNER.posting.why,
  "POST /api/hyperframes/stills/:name": PAGE.still,
  // Covered by another tool.
  "POST /api/compositions/:name/shots/:slot/move": COVERED.move,
  "POST /api/compositions/:name/scenes/:slot/footage/pass": COVERED.pass,
  "POST /api/exports/:composition/:id/render-again": COVERED.oldRender,
  "POST /api/prep-jobs/:id/retry": COVERED.prepRetry,
  "POST /api/preps/:id/update-from-preset": COVERED.preset,
  "POST /api/library/recordings/:folder/:file/transcript": COVERED.libraryWords,
  // Housekeeping and QA.
  "DELETE /api/compositions/:name/audio/files/:file/transcript/lost": HOUSEKEEPING.lost,
  "DELETE /api/library/recordings/:folder/:file/tracks/edits/lost": HOUSEKEEPING.lost,
  "POST /api/cuts/backfill": HOUSEKEEPING.backfill,
  "POST /api/compositions/:name/runtime": HOUSEKEEPING.runtime,
  "POST /api/compositions/import": HOUSEKEEPING.bringIn,
  "POST /api/compositions/:name/adopt": HOUSEKEEPING.bringIn,
  "POST /api/compositions/:name/cases": HOUSEKEEPING.qa,
  "POST /api/compositions/:name/second-films": HOUSEKEEPING.qa,
  "POST /api/compositions/:name/takes": HOUSEKEEPING.qa,
  "POST /api/determinism": HOUSEKEEPING.qa,
  "POST /api/compositions/:name/shots/:slot/marks": HOUSEKEEPING.marks,
};

/** What only a person can do, from `NO_TOOL`: each reason that keeps a route the owner's, said once. The other reasons name what Claude does another way, or never needs. */
export function onlyAPerson(): { what: string; why: string }[] {
  const kept = new Set(Object.values(NO_TOOL));
  return Object.values(OWNER).filter((o) => kept.has(o.why));
}

/** HyperFrames Studio's own routes, which the engine proxies to its bridge as they are: not HomeStudio's. */
export const BRIDGED = ["/api/projects", "/api/projects/*", "/api/render/*"];

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** What breaks parity: write routes with neither a tool nor a reason, and reasons that name no route without a tool. */
export function parityGaps(routes: OperationRoute[]): { untooled: string[]; stale: string[] } {
  const writes = routes.filter((r) => WRITES.has(r.method) && !BRIDGED.includes(r.url));
  const untooled = writes.filter((r) => !r.tool && !Object.hasOwn(NO_TOOL, `${r.method} ${r.url}`)).map((r) => `${r.method} ${r.url}`);
  const bare = new Set(writes.filter((r) => !r.tool).map((r) => `${r.method} ${r.url}`));
  const stale = Object.keys(NO_TOOL).filter((key) => !bare.has(key));
  return { untooled, stale };
}
