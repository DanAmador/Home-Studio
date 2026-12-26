import { describe, expect, it } from "vitest";
import { rowHeight, shareOf } from "./row-height";

const rows = [
  { base: 32, weight: 1, count: 1 },
  { base: 56, weight: 2.5, count: 1 },
  { base: 28, weight: 1, count: 2 },
];
const total = (share: number) => rows.reduce((sum, r) => sum + r.count * rowHeight(r.base, r.weight, share), 0);

describe("the timeline's rows fill its height", () => {
  it("shares what is over by weight, a few pixels short at most", () => {
    const share = shareOf(rows, 0, 400, total(0));
    expect(total(share)).toBeLessThanOrEqual(400);
    expect(total(share)).toBeGreaterThan(400 - 4);
    expect(rowHeight(56, 2.5, share) - 56).toBeGreaterThan(2 * (rowHeight(32, 1, share) - 32));
  });

  it("comes to the same share when measured again after growing", () => {
    const share = shareOf(rows, 0, 400, total(0));
    expect(shareOf(rows, share, 400, total(share))).toBeCloseTo(share);
  });

  it("leaves each row as low as it can be when there is no height over", () => {
    expect(shareOf(rows, 0, 100, total(0))).toBe(0);
  });
});
