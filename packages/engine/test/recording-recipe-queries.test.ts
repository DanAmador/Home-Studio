import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrepJob } from "@homestudio/contract/api";
import { LAUGHS, REC, SCORED, startBits, type BitsEngine } from "./bits-fixtures";

/**
 * A recording's saved queries come from the recipe that prepped it, not the recipe its folder is bound to (ticket 257): the Comedian set
 * preps with `standup-set` in a folder that runs `default`. And a folder bound to a workflow preps, by hand, with the recipe of that
 * workflow's prep step. Needs ffmpeg on PATH.
 */

let b: BitsEngine;
beforeEach(async () => {
  b = await startBits();
  const saved = await b.call("PUT", "/api/preps/standup-set", { id: "standup-set", name: "Stand-up", steps: [{ id: "probe", capability: "probe" }], queries: [LAUGHS, SCORED] });
  expect(saved.statusCode, saved.body).toBe(200);
});
afterEach(async () => {
  await b.close();
});

describe("which recipe a recording's saved queries come from", () => {
  it("is the one that prepped it, in a folder left on default", async () => {
    const query = () => b.call("POST", `/api/library/recordings/${REC}/tracks/query`, { handle: "@bits-scored" });
    expect((await query()).statusCode).toBe(400);
    const file = path.join(b.store, "library", "devlog", ".meta", "set.mp4.prep.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), recipe: "standup-set" }));
    const answered = await query();
    expect(answered.statusCode, answered.body).toBe(200);
  });

  it("is, for a hand prep in a folder bound to a workflow, the recipe of the workflow's prep step", async () => {
    expect((await b.call("PUT", "/api/library/folders/devlog/prep-binding", { prep: "workflow:comedian-set" })).statusCode).toBe(200);
    const job = await b.call("POST", `/api/library/recordings/${REC}/prep`, { steps: ["probe"], force: true });
    expect(job.statusCode, job.body).toBe(202);
    expect((job.json() as PrepJob).recipe).toBe("standup-set");
  });
});
