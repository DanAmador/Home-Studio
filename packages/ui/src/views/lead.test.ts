import { describe, expect, it } from "vitest";
import type { CompositionSummary, ProjectSummary } from "@homestudio/contract/api";
import { leadOf } from "./lead";

const comp = (name: string, updatedAt: string) => ({ name, updatedAt }) as CompositionSummary;

describe("leadOf: the composition a project card shows a frame of", () => {
  const p = { compositions: ["a", "b", "c"] } as ProjectSummary;
  it("is the project's newest composition, whatever it holds or whether it has a render", () => {
    expect(leadOf(p, [comp("a", "2026-01-01"), comp("b", "2026-03-01"), comp("c", "2026-02-01"), comp("other", "2026-09-01")])?.name).toBe("b");
  });
  it("is nothing for a project with no composition", () => {
    expect(leadOf({ compositions: [] } as unknown as ProjectSummary, [comp("a", "2026-01-01")])).toBeUndefined();
  });
});
