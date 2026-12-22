import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkOrCopy } from "../src/links";

const refuse = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};
let dir: string;
beforeEach(async () => void (dir = await mkdtemp(path.join(tmpdir(), "links-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("linkOrCopy", () => {
  it("links when the system allows", async () => {
    await writeFile(path.join(dir, "a"), "x");
    expect(await linkOrCopy(path.join(dir, "a"), path.join(dir, "b"))).toBe("symlink");
    expect(await linkOrCopy(path.join(dir, "a"), path.join(dir, "c"), { hard: true })).toBe("hardlink");
  });

  it("copies a file where the symlink is refused", async () => {
    await writeFile(path.join(dir, "a"), "x");
    expect(await linkOrCopy(path.join(dir, "a"), path.join(dir, "b"), { fs: { symlink: refuse("EPERM") as never } })).toBe("copy");
    expect(await readFile(path.join(dir, "b"), "utf8")).toBe("x");
  });

  it("copies a folder where the symlink is refused, and uses a junction on Windows", async () => {
    await mkdir(path.join(dir, "d"));
    await writeFile(path.join(dir, "d", "f"), "y");
    expect(await linkOrCopy(path.join(dir, "d"), path.join(dir, "e"), { fs: { symlink: refuse("EPERM") as never, platform: "linux" } })).toBe("copy");
    expect(await readFile(path.join(dir, "e", "f"), "utf8")).toBe("y");
    const calls: unknown[][] = [];
    let first = true;
    const symlink = (async (...args: unknown[]) => {
      calls.push(args);
      if (first) return void (first = false, (() => { throw Object.assign(new Error("x"), { code: "EPERM" }); })());
    }) as never;
    expect(await linkOrCopy(path.join(dir, "d"), path.join(dir, "g"), { fs: { symlink, platform: "win32" } })).toBe("junction");
    expect(calls[1]![2]).toBe("junction");
  });

  it("an exclusive copy after a refused hard link still refuses a taken name", async () => {
    await writeFile(path.join(dir, "a"), "x");
    await writeFile(path.join(dir, "taken"), "z");
    const fs = { link: refuse("EXDEV") as never };
    await expect(linkOrCopy(path.join(dir, "a"), path.join(dir, "taken"), { hard: true, exclusive: true, fs })).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(path.join(dir, "taken"), "utf8")).toBe("z");
    expect(await linkOrCopy(path.join(dir, "a"), path.join(dir, "free"), { hard: true, exclusive: true, fs })).toBe("copy");
    expect((await stat(path.join(dir, "free"))).isFile()).toBe(true);
  });

  it("other errors pass through", async () => {
    await expect(linkOrCopy(path.join(dir, "none"), path.join(dir, "b"), { fs: { symlink: refuse("ENOENT") as never } })).rejects.toMatchObject({ code: "ENOENT" });
  });
});
