import type { FilmJob } from "@homestudio/contract/api";
import type { Ref, StepDef } from "../nodes";
import path from "node:path";

import { port, schema } from "./shared";

const film: StepDef = {
  id: "film",
  name: "Film a recipe",
  summary: "Films a recipe from a producer's app.",
  stage: "bring-in",
  hidden: true,
  version: "1.0.0",
  about: "Films a recipe from a producer's app. Films a producer's recipe into its shots folder, as the `film` tool does, and makes the shots it landed. Checked with the producer before it is queued: a refused check fails the item with the producer's problems; a producer on hold or offline parks it, and Continue tries again. It plays in the owner's app, so film only what the workflow needs.",
  takes: [],
  makes: [port("shots", "shots", "Every shot the film landed (a take lands one per clip), as the producer's shot ids.", true)],
  // ponytail: `values` is a generic object; the recipe's own parameters are read with `recipe` and checked by the producer's check before the film is queued, not by this schema.
  params: schema(
    {
      producer: { type: "string", minLength: 1, description: "A producer's id, from `producers`." },
      recipe: { type: "string", minLength: 1, description: "The recipe's name, from `recipe`." },
      values: { type: "object", description: "The recipe's parameters by name, as `recipe` describes them; the recipe's defaults for any left out." },
    },
    ["producer", "recipe"],
  ),
  lane: "film",
  tool: "film",
  // Filming the same recipe twice makes two takes, so the answer is never reused.
  cache: false,
  family: "source",
  args: (_inputs, params) => ({ producer: params.producer, recipe: params.recipe, parameters: params.values ?? {} }),
  // ponytail: shots only; the outcome doesn't say a take has sound, so no `recording` is made of one.
  outputs: (answer) => {
    const job = answer as FilmJob;
    const done = job.outcome?.state === "done" ? job.outcome : null;
    if (!done) throw new Error(`The film ${job.id} landed no shot.`);
    // The shots folder is what `shot` is under, and a take's other shots stand beside the first.
    const root = done.folder.endsWith(job.shot) ? done.folder.slice(0, done.folder.length - job.shot.length) : null;
    const folders = (done.shots ?? [{ folder: done.folder }]).map((s) => s.folder);
    return { shots: folders.map((folder): Ref => ({ kind: "shots", id: root === null ? job.shot : path.relative(root, folder).split(path.sep).join("/"), data: { producer: job.producer, recipe: job.recipe } })) };
  },
};

export default film;
