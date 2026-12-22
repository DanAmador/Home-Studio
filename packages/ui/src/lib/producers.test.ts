import { describe, expect, it } from "vitest";
import type { CompositionSummary } from "@homestudio/contract/api";
import { compositionsOf } from "./producers";

const composition = (name: string, producers: string[]): CompositionSummary => ({ name, title: name, about: "", width: 1920, height: 1080, seconds: 5, shots: 1, producers, project: null, updatedAt: "2026-10-07T00:00:00.000Z", role: "film" });

describe("compositionsOf", () => {
  const list = [composition("concept", ["arcade"]), composition("explorer-tour", ["acme"]), composition("crossover", ["arcade", "acme"]), composition("loose", [])];

  it("lists a producer's compositions, a mixed one under each of its producers", () => {
    expect(compositionsOf(list, "arcade").map((c) => c.name)).toEqual(["concept", "crossover"]);
    expect(compositionsOf(list, "acme").map((c) => c.name)).toEqual(["explorer-tour", "crossover"]);
  });

  it("leaves out one that names no producer", () => {
    expect(compositionsOf(list, "graph-example")).toEqual([]);
  });
});
