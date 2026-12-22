import { describe, expect, it } from "vitest";
import type { Hold, ProducerStatus } from "@homestudio/contract/api";
import { workerFor } from "../src/workers";
import { filmJob } from "./fake-producer";

const status = (over: Partial<ProducerStatus>): ProducerStatus => ({ state: "ready", ready: true, refusal: null, detail: null, details: {}, checkedAt: "2026-10-05T10:00:00.000Z", ...over });
const hold = (reason: Hold["reason"]): Hold => ({ producer: "a", reason, detail: reason === "halted" ? "Halted." : null, since: "2026-10-05T10:00:00.000Z" });

describe("workerFor", () => {
  it("says what the worker runs first, then a hold, then the producer's last status", () => {
    const filming = filmJob({ shot: "one", state: "filming" });
    expect(workerFor("a", filming, hold("owner"), status({}))).toMatchObject({ id: "a/live-editor", state: "filming", job: { shot: "one" }, hold: { reason: "owner" } });
    expect(workerFor("a", null, hold("halted"), status({}))).toMatchObject({ state: "halted", detail: "Halted.", job: null });
    expect(workerFor("a", null, hold("owner"), status({}))).toMatchObject({ state: "held" });
    expect(workerFor("a", null, null, status({}))).toMatchObject({ state: "free" });
    expect(workerFor("a", null, null, status({ state: "busy", ready: false, refusal: "busy", detail: "Compiling." }))).toMatchObject({ state: "busy", detail: "Compiling." });
    expect(workerFor("a", null, null, status({ state: "offline", ready: false, refusal: "not_ready", detail: "No Editor." }))).toMatchObject({ state: "unreachable", detail: "No Editor." });
    expect(workerFor("a", null, null, null)).toMatchObject({ state: "unknown" });
  });
});
