import type { PlanError } from "./plan";

/** The request can't be done: `400` a bad request or recipe, `404` no such recording, recipe, step or job, `409` a job that can't be cancelled, a recipe that is there already, `507` no room on the disk for it (696). */
export class PrepError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 507,
    message: string,
  ) {
    super(message);
    this.name = "PrepError";
  }
}

/** The recipe can't be planned: its steps don't fit together. The message says each thing wrong, naming the step and take. */
export class PrepPlanError extends PrepError {
  constructor(readonly errors: PlanError[]) {
    super(400, errors.map((e) => e.message).join(" "));
    this.name = "PrepPlanError";
  }
}
