import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { zipOf } from "../src/zip";
import { unzipped } from "./unzip";

describe("the zip writer", () => {
  it("writes a zip unzip accepts: stored files of many chunks, an empty one, a folder in a name, a name that isn't ASCII", async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-zip-in-")));
    const big = Buffer.alloc(300_000, "homestudio ");
    await writeFile(path.join(dir, "big.mp4"), big);
    await writeFile(path.join(dir, "empty.jpg"), "");
    await writeFile(path.join(dir, "small.jpg"), "slide");
    const chunks: Buffer[] = [];
    for await (const chunk of zipOf([
      { name: "teaser-9x16.mp4", file: path.join(dir, "big.mp4") },
      { name: "carousel-1x1/slide-1.jpg", file: path.join(dir, "small.jpg") },
      { name: "kein-Bär.jpg", file: path.join(dir, "empty.jpg") },
    ])) chunks.push(chunk);
    const zip = Buffer.concat(chunks);

    expect((await unzipped(zip, ["-t"])).toString()).toMatch(/No errors detected in compressed data/);
    const listed = (await unzipped(zip, ["-Z1"])).toString().trim().split(/\r?\n/);
    // macOS unzip prints a UTF-8 name with `+?`; the bytes are what the UTF-8 flag says.
    expect(listed.slice(0, 2)).toEqual(["teaser-9x16.mp4", "carousel-1x1/slide-1.jpg"]);
    expect(listed).toHaveLength(3);
    expect(zip.includes(Buffer.from("kein-Bär.jpg"))).toBe(true);
    expect((await unzipped(zip, ["-p"], "teaser-9x16.mp4")).equals(big)).toBe(true);
    expect((await unzipped(zip, ["-p"], "carousel-1x1/slide-1.jpg")).toString()).toBe("slide");
  });
});
