import type { Refusal } from "@homestudio/contract";

/**
 * What any producer's adapter throws, so the film queue and the HTTP routes handle a Unity
 * project and a web app alike and name no adapter.
 */

/** The producer can't take the call now; nothing happened and it may be tried later. */
export class ProducerUnavailable extends Error {
  constructor(
    readonly refusal: Refusal,
    message: string,
  ) {
    super(message);
    this.name = "ProducerUnavailable";
  }
}

/** The producer and HomeStudio disagree: a command is missing, refused its arguments, threw, or answered what the schema rejects. */
export class ContractViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractViolation";
  }
}
