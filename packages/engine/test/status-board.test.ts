import { describe, expect, it, vi } from "vitest";
import type { Producer } from "@homestudio/contract";
import type { ProducerStatus } from "@homestudio/contract/api";
import { EventHub, StatusBoard } from "../src/events";

describe("the status of a producer of any adapter", () => {
  const answering = (over: Partial<Producer>): Producer => ({
    describe: () => Promise.reject(new Error("not asked")),
    catalog: () => Promise.reject(new Error("not asked")),
    check: () => Promise.reject(new Error("not asked")),
    film: () => Promise.reject(new Error("not asked")),
    status: () => Promise.resolve({ ready: true, refusal: null, detail: null }),
    ...over,
  });
  const board = (producer: Producer) => new StatusBoard(new Map([["w", producer]]), new EventHub());

  it("asks the producer's status when it has no probe", async () => {
    const b = board(answering({ status: () => Promise.resolve({ ready: false, refusal: "filming", detail: "Filming in the browser." }) }));
    expect(await b.get("w")).toMatchObject({ state: "busy", ready: false, refusal: "filming", detail: "Filming in the browser.", details: {} });
    b.stop();
  });

  it("takes the probe's answer over its status", async () => {
    const probe = vi.fn(() => Promise.resolve({ state: "ready", ready: true, refusal: null, detail: null, details: { url: "http://localhost:5173" }, checkedAt: "x" } as ProducerStatus));
    const statusCall = vi.fn(() => Promise.resolve({ ready: false, refusal: "not_ready" as const, detail: null }));
    const b = board(answering({ probe, status: statusCall }));
    expect(await b.get("w")).toMatchObject({ state: "ready", details: { url: "http://localhost:5173" } });
    expect(statusCall).not.toHaveBeenCalled();
    b.stop();
  });

  it("calls a producer that rejects or throws offline, in its own words", async () => {
    const rejects = board(answering({ status: () => Promise.reject(new Error("The app on :5173 isn't answering.")) }));
    expect(await rejects.get("w")).toMatchObject({ state: "offline", ready: false, refusal: "not_ready", detail: "The app on :5173 isn't answering." });
    const throws = board(
      answering({
        probe: () => {
          throw new Error("The probe threw before it could answer.");
        },
      }),
    );
    expect(await throws.get("w")).toMatchObject({ state: "offline", detail: "The probe threw before it could answer." });
    rejects.stop();
    throws.stop();
  });

  it("knows no producer it wasn't given", async () => {
    expect(await board(answering({})).get("nope")).toBeNull();
  });
});
