import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RenderJob, RenderRecord } from "@homestudio/contract/api";
import { CAPTIONS_SRC, captionsHtml, castNames, groupCaptions, NEVER_CAPTIONED, neverCaptioned, neverCaptionedWarning, spelledAsCast } from "../src/compositions/captions";
import { RenderLane } from "../src/renders";

/** Captions as the engine writes them, of these words said a second apart from `from`. */
function captionsOf(texts: string[], from = 0): string {
  const words = texts.map((text, i) => ({ id: `voice:w${i}`, text, start: from + i, end: from + i + 0.5 }));
  return captionsHtml(groupCaptions(words, {}), words, {}, { width: 1080, height: 1920 }, from + texts.length);
}

describe("caption words never to be posted (427)", () => {
  it("keeps the list as data, and finds a word on it as the captions show it, with when it's said", () => {
    expect(NEVER_CAPTIONED.length).toBeGreaterThan(5);
    expect(NEVER_CAPTIONED.every((w) => w === w.toLowerCase() && !w.startsWith("#"))).toBe(true);
    const html = captionsOf(["So", "our", "little", "nigga", "being", "here"], 1784);
    expect(neverCaptioned(html)).toEqual([{ text: "nigga", start: 1787 }]);
    // Its plural, possessive and capitals are the word too; a word only containing it is not.
    expect(neverCaptioned(captionsOf(["Niggas,", "nigga's", "Snigger"])).map((w) => w.text)).toEqual(["Niggas,", "nigga's"]);
    expect(neverCaptioned(captionsOf(["our", "little", "Tamsin"]))).toEqual([]);
  });

  it("checks only the range rendered, and reads captions that don't parse as none", () => {
    const html = captionsOf(["a", "nigga", "b"], 10);
    expect(neverCaptioned(html, undefined, { from: 0, to: 11 })).toEqual([]);
    expect(neverCaptioned(html, undefined, { from: 11, to: 12 })).toHaveLength(1);
    expect(neverCaptioned("<template></template>")).toEqual([]);
    expect(neverCaptioned("const TRANSCRIPT = [nope;")).toEqual([]);
  });

  it("says so in plain words, the word by its first letter and when it's said", () => {
    expect(neverCaptionedWarning([])).toBeNull();
    const one = neverCaptionedWarning([{ text: "nigga", start: 1785.95 }])!;
    expect(one).toContain('"n****" at 29:45');
    expect(one).not.toContain("nigga");
    expect(one).toMatch(/must never be posted/);
    expect(neverCaptionedWarning([1, 2, 3, 4].map((i) => ({ text: "fag", start: i * 60 })))).toContain("and 1 more");
  });

  it("puts it on a render asked for, and keeps it in the render's record", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-never-")));
    const folder = path.join(root, "compositions", "panel");
    await mkdir(path.join(folder, "compositions"), { recursive: true });
    await writeFile(path.join(folder, "index.html"), `<div id="root" data-composition-id="panel" data-start="0" data-duration="10"></div>`);
    await writeFile(path.join(folder, CAPTIONS_SRC), captionsOf(["our", "little", "nigga"]));
    const events: RenderJob[] = [];
    let release: () => void = () => undefined;
    const lane = new RenderLane({
      root: path.join(root, "renders"),
      renderer: { version: "test", render: (_f, _e, output) => new Promise((resolve) => (release = () => void writeFile(output, "mp4").then(resolve))) },
      emit: (job) => events.push(job),
      normalize: undefined,
      context: {
        folderOf: (name) => (name === "panel" ? folder : null),
        describe: async () => ({ width: 1080, height: 1920, seconds: 10, shots: [] }),
        producerCommits: async () => ({}),
        lastEdit: async () => null,
        captionWarning: async (name, range) => neverCaptionedWarning(neverCaptioned(readFileSync(path.join(folder, CAPTIONS_SRC), "utf8"), undefined, range)),
      },
    });
    const job = lane.enqueue({ composition: "panel", loudness: null });
    await vi.waitFor(() => expect(events.some((e) => e.id === job.id && e.warning)).toBe(true));
    release();
    await vi.waitFor(() => expect(events.at(-1)?.state).toBe("done"));
    const done = events.at(-1)!;
    expect(done.warning).toContain('"n****" at 0:02');
    const record = JSON.parse(await readFile(path.join(root, "renders", "panel", done.render!, "render.json"), "utf8")) as RenderRecord;
    expect(record.warning).toBe(done.warning);
  });
});

describe("names heard near the cast (427)", () => {
  it("reads each word of a name of two words", () => {
    expect(castNames("host: Omar Calder; comedians: Kira, Nathan")).toEqual(["Omar", "Calder", "Kira", "Nathan"]);
  });

  it("spells a name that sounds near one on the cast as the cast does, and never one cast name as another", () => {
    const cast = castNames("host: Omar Calder; comedians: Kira, Nathan");
    expect(spelledAsCast("Nagan,", cast)).toBe("Nathan,");
    expect(spelledAsCast("Nathen", cast)).toBe("Nathan");
    for (const word of ["Kira", "Kirk", "Nat", "Nassa", "Nathaniel", "nagan", "Nearby"]) expect(spelledAsCast(word, cast), word).toBe(word);
  });
});
