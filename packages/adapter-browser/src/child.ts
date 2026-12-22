/**
 * The recipes' own process. The browser adapter starts one per `describe`, `catalog`, `check` and `film`,
 * as `node --import tsx` with `TSX_TSCONFIG_PATH` set to the producer's tsconfig and the
 * producer's folder as its working directory. tsx's hooks are then registered process-wide,
 * without a namespace, so a recipe's imports go through the producer's `paths` whether its repo
 * loads it as ES or CommonJS. That registration can't be undone or scoped, and each producer has
 * a tsconfig of its own, which is why it is a process of its own and not the engine's.
 *
 * It takes one request over IPC, answers it, and exits. A film's progress, its start, a
 * recording's progress and a cancel cross as messages too.
 */
import { failed, message, RecipeHost } from "./host";
import type { FromRecipes, ToRecipes } from "./ipc";

const send = (m: FromRecipes) =>
  new Promise<void>((resolve) => {
    if (!process.send) return resolve();
    process.send(m, undefined, undefined, () => resolve());
  });

let cancelled = false;
let busy = false;
/** Aborted on a cancel: what a recorder listens to. */
const cancelling = new AbortController();

process.on("message", (m: ToRecipes) => {
  if (m.op === "cancel") {
    cancelled = true;
    cancelling.abort();
    return;
  }
  if (busy) return;
  busy = true;
  void answer(m).then(async (value) => {
    await send({ type: "done", value });
    process.exit(0);
  });
});
// The engine went away: nothing is left to answer.
process.on("disconnect", () => process.exit(0));

async function answer(m: Exclude<ToRecipes, { op: "cancel" }>): Promise<unknown> {
  const host = new RecipeHost(m.settings);
  try {
    if (m.op === "describe") return await host.describe();
    if (m.op === "catalog") return await host.catalog();
    if (m.op === "check") return await host.check(m.request);
    if (m.op === "record") return await host.record(m.request, (progress) => void send({ type: "recording", progress }), cancelling.signal);
    return await host.film(
      m.request,
      (phase, frames = null) => void send({ type: "progress", progress: { phase, frames } }),
      () => void send({ type: "started" }),
      () => cancelled,
    );
  } catch (error) {
    if (m.op === "film") return failed("stage_failed", `The recipes' process failed: ${message(error)}`);
    if (m.op === "record") return { state: "failed", message: `The recipes' process failed: ${message(error)}` };
    return { error: message(error) };
  }
}
