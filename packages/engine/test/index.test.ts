import { describe, expect, it } from "vitest";
import * as engine from "../src";
import * as errors from "../src/errors";
import * as queueFiles from "../src/queue-files";

describe("the engine's library entry", () => {
  it("exports the errors an adapter throws, as the very classes the queue and routes test for", () => {
    expect(engine.ProducerUnavailable).toBe(errors.ProducerUnavailable);
    expect(engine.ContractViolation).toBe(errors.ContractViolation);
  });

  it("exports StoreBusy, the very class createEngine rejects with when another engine runs the store", () => {
    expect(engine.StoreBusy).toBe(queueFiles.StoreBusy);
  });
});
