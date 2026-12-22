import { execFileSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ShotManifest } from "@homestudio/contract";
import type { WebDataRow } from "@homestudio/contract/browser";
import { BrowserProducer } from "../src";
import { serveSite } from "./site";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "fixtures/producer");

let url: string;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ url, close } = await serveSite());
});
afterAll(() => close());

const frameCount = (file: string) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file]).toString().trim());

describe("the filming page", () => {
  const producer = () => new BrowserProducer("fixture", root, { url, recipes: "filming/*.recipe.ts" });
  const film = async () => {
    const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-filming-")), "shots", "helpers-1");
    const outcome = await producer().film({ recipe: "helpers", parameters: {}, folder });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
    return {
      manifest: JSON.parse(await readFile(path.join(folder, "manifest.json"), "utf8")) as ShotManifest,
      // Page time from the first frame: before it, the stage ran on the real clock.
      rows: (JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[]).map((r, _, all): WebDataRow => ({ ...r, now: (r.now as number) - (all[0]!.now as number) })),
      frames: frameCount(path.join(folder, "clip.mp4")),
    };
  };

  it("films a test helper as it is, the same twice: fill typed, the click through the pointer, the response and expect waited for in frames, waitForTimeout held, a drag held across an expect", async () => {
    const one = await film();
    const two = await film();
    expect(one.rows.length).toBe(one.frames);
    expect(two.frames).toBe(one.frames);
    expect(two.rows).toEqual(one.rows);
    expect(two.manifest.beats).toEqual(one.manifest.beats);

    const { rows } = one;
    const beats = Object.fromEntries((one.manifest.beats as { name: string; frame: number }[]).map((b) => [b.name, b.frame]));
    // fill: the pointer's move to the field (18 frames), a shown press (3), then "Ada" typed at 2 frames a key.
    expect(rows[18]!.typed).toBe("");
    expect(rows.slice(18, 30).map((r) => r.typed)).toContain("A");
    expect(rows.slice(18, 30).map((r) => r.typed)).toContain("Ad");
    // The click is the pointer's: pressed on its landing frame, at the Save button.
    const pressed = rows.findIndex((r, i) => i > 25 && r.pointer.down);
    expect(rows[pressed]!.status).toBe("Saving…");
    // The response landed and the app's 300 ms of its own passed in page time before the expect let go.
    const saved = rows.findIndex((r) => r.status === "Saved Ada");
    expect(saved).toBeGreaterThan(pressed + 8);
    expect((rows[saved]!.now as number) - (rows[saved - 1]!.now as number)).toBeLessThanOrEqual(34);
    expect(rows.find((r) => r.agreed)).toBeDefined();
    // waitForTimeout(500) is 15 frames held before "saved".
    expect(beats.saved! - beats.start!).toBeGreaterThan(saved);
    // The drag: pressed across the expect that waited for the app's hint, then released at its end.
    const dragging = rows.filter((r) => r.dragging);
    expect(dragging.length).toBeGreaterThan(3);
    expect(dragging.every((r) => r.pointer.down)).toBe(true);
    expect(rows.at(-1)).toMatchObject({ dragging: false, from: "750,350", to: "1050,450" });
    // fill 18 + 3 + 6, click 18 + 12, check 18 + 12, waitForTimeout(500) 15; the drag's move 18, the hint's 100 ms 3, its steps 10.
    expect(one.manifest.beats).toEqual([{ name: "start", frame: 0 }, { name: "saved", frame: 102 }, { name: "dragged", frame: 133 }]);
    expect(one.frames).toBe(136);
  }, 120_000);

  it("films a helper that awaits a frame of the page between the press and the move, as main's dragOnCanvas does, the same twice", async () => {
    const film = async () => {
      const folder = path.join(await mkdtemp(path.join(tmpdir(), "hs-filming-")), "shots", "drawing-1");
      const outcome = await producer().film({ recipe: "drawing", parameters: {}, folder });
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "done", folder });
      return JSON.parse(await readFile(path.join(folder, "data.json"), "utf8")) as WebDataRow[];
    };
    const [one, two] = [await film(), await film()];
    expect(one.at(-1)).toMatchObject({ from: "750,350", to: "1050,450" });
    expect(two).toEqual(one);
  }, 60_000);
});
