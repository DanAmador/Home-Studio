import type { OperationRoute } from "./operations";

/**
 * Everything a person can do, Claude can do (gig-stress-test 352): every write `/api` route has its MCP tool, declared on
 * the route (`operations.ts`), or is named here with the reason it has none. `test/parity.test.ts` walks every route, so
 * a new button without a tool, or a reason that names no route, fails the build. The owner-only list is reviewable here.
 */

/** A person's gate Claude can't pass: approvals, deletes, account settings, the queue's order (352 R1, HomeStudio#107). */
const OWNER = {
  agent: "The owner's: which agent and account does the work, and is paid for, is never the agent's own to change.",
  gate: "The owner's gate: a run waits on the owner's own yes, which is what makes it checkable (352 R1).",
  review: "The owner's own review flag on a shot (HomeStudio#107).",
  marks: "The owner's pinned marks on a shot (HomeStudio#107).",
  values: "The owner's saved recipe values (HomeStudio#107).",
  experiments: "The owner's experiments with a producer (HomeStudio#107).",
  words: "The owner's own words in a comment: Claude answers and resolves, never rewrites or deletes them.",
  remove: "Deleting what was made (footage, a composition, a render, a prep, a formula) stays the owner's: Undo can't bring it back.",
  trash: "Emptying or restoring from the store's trash stays the owner's: Claude never empties the trash or puts deleted files back.",
  storage: "Clearing what takes room on the disk (Settings → Storage, 696) stays the owner's: Claude never removes caches, models or snapshots.",
  runPreset: "Saving the owner's own Run form answers as a named shortcut: Claude passes its choices straight to the workflow.",
  posting: "The owner posts by hand (posting-queue 816): which folder their phone sees, and which approved video goes into it, are the owner's picks on the page.",
  account: "The owner's YouTube account: connecting, disconnecting, the audit flag.",
  queue: "The queue's order and holds are the owner's (HomeStudio#107): Claude asks for work; the owner says what goes first.",
  configuration: "Which configuration this HomeStudio runs (reload, switch, import a bundle) is the owner's setup: it changes every page and tool Claude sees.",
} as const;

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
  "POST /api/workflow-runs/:run/continue": OWNER.gate,
  "PUT /api/review": OWNER.review,
  "PUT /api/marks": OWNER.marks,
  "PUT /api/values": OWNER.values,
  "DELETE /api/values": OWNER.values,
  "POST /api/experiments/check": OWNER.experiments,
  "POST /api/experiments": OWNER.experiments,
  "POST /api/experiments/views": OWNER.experiments,
  "POST /api/experiments/from-shots": OWNER.experiments,
  "PATCH /api/compositions/:name/comments/:id": OWNER.words,
  "DELETE /api/compositions/:name/comments/:id": OWNER.words,
  "DELETE /api/compositions/:name/comments": OWNER.words,
  "DELETE /api/compositions/:name": OWNER.remove,
  "DELETE /api/library/recordings/:folder/:file": OWNER.remove,
  "DELETE /api/preps/:id": OWNER.remove,
  "DELETE /api/formulas/:id": OWNER.remove,
  "DELETE /api/renders/:composition/:id": OWNER.remove,
  "DELETE /api/renders/:composition/:format/:id": OWNER.remove,
  "DELETE /api/trash": OWNER.trash,
  "POST /api/trash/restore": OWNER.trash,
  "POST /api/storage/:id/clear": OWNER.storage,
  "POST /api/models/:id/download": OWNER.storage,
  "POST /api/workflows/:id/presets": OWNER.runPreset,
  "DELETE /api/connections/youtube": OWNER.account,
  "PATCH /api/connections/youtube": OWNER.account,
  "POST /api/prep-jobs/:id/run-next": OWNER.queue,
  "POST /api/render-jobs/:id/run-next": OWNER.queue,
  "POST /api/films/:id/run-next": OWNER.queue,
  "PUT /api/producers/:id/hold": OWNER.queue,
  "POST /api/agents": OWNER.agent,
  "POST /api/agents/signin": OWNER.agent,
  "POST /api/configuration/reload": OWNER.configuration,
  "POST /api/configuration/switch": OWNER.configuration,
  "POST /api/configuration/import": OWNER.configuration,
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
  "PUT /api/post-folder": OWNER.posting,
  "POST /api/exports/save-to-folder": OWNER.posting,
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
