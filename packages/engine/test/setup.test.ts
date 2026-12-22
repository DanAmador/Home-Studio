import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { describe, expect, inject, it } from "vitest";

describe("the test setup", () => {
  it("runs every test file under a home of its own, so no test reaches the owner's ~/HomeStudio", async () => {
    // Both read the same way: a Windows runner's temp folder has a short name (RUNNER~1) and a long one.
    expect((await realpath(homedir())).startsWith(await realpath(tmpdir()))).toBe(true);
    expect(process.env.HOMESTUDIO_KEEP_AWAKE).toBe("off");
  });

  it("makes its temp folders in the run's, which goes when the run ends", () => {
    expect(tmpdir()).toBe(inject("runTmp"));
  });

  it("clears the variables that would point a test at the owner's store or config", () => {
    expect(process.env.HOMESTUDIO_STORE).toBeUndefined();
    expect(process.env.HOMESTUDIO_CONFIG).toBeUndefined();
  });
});
