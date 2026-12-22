import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

let dying = false;
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const writeFile = handle.writeFile.bind(handle);
      handle.writeFile = (async (data: string | Uint8Array) => {
        // The power goes out after half the bytes are down.
        await writeFile(typeof data === "string" ? data.slice(0, Math.ceil(data.length / 2)) : data.subarray(0, Math.ceil(data.length / 2)));
        if (dying) throw new Error("power cut");
        await writeFile(typeof data === "string" ? data.slice(Math.ceil(data.length / 2)) : data.subarray(Math.ceil(data.length / 2)));
      }) as typeof handle.writeFile;
      return handle;
    },
  };
});

import { writeAtomic } from "../src/compositions/atomic";

afterEach(() => {
  dying = false;
});

describe("writeAtomic", () => {
  it("replaces the file whole", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "atomic-"));
    const file = path.join(dir, "sub", "a.json");
    await writeAtomic(file, "one");
    await writeAtomic(file, "two");
    expect(await readFile(file, "utf8")).toBe("two");
    expect(await readdir(path.join(dir, "sub"))).toEqual(["a.json"]);
  });

  it("a write killed midway leaves the old file intact and no stray file", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "atomic-"));
    const file = path.join(dir, "comments.json");
    await writeFile(file, '{"comments":[1,2,3]}\n');
    dying = true;
    await expect(writeAtomic(file, '{"comments":[4,5,6,7,8,9]}\n')).rejects.toThrow("power cut");
    expect(await readFile(file, "utf8")).toBe('{"comments":[1,2,3]}\n');
    expect(await readdir(dir)).toEqual(["comments.json"]);
  });
});
