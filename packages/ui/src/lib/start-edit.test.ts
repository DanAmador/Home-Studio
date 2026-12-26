import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { shapeFor, startEdit } from "./start-edit";

const videos = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `trip/${i + 1}.mp4`, width: 1920, height: 1080 }));
/** The engine's calls, stood in for; e2e/first-edit.e2e.ts makes an edit on a real one. */
const engine = (taken: string[] = []) => {
  vi.spyOn(api, "compositions").mockResolvedValue(taken.map((name) => ({ name })) as never);
  return {
    make: vi.spyOn(api, "newComposition").mockImplementation(async (c) => ({ name: c.name }) as never),
    add: vi.spyOn(api, "addRecordings").mockResolvedValue({} as never),
    remove: vi.spyOn(api, "deleteComposition").mockResolvedValue(undefined as never),
  };
};
afterEach(() => void vi.restoreAllMocks());

describe("Start editing", () => {
  it("puts up to ten videos in, and opens empty with more", async () => {
    const { make, add } = engine(["trip"]);
    expect(await startEdit("Trip", videos(10))).not.toBe("trip");
    expect(make.mock.calls[0]![0]).toMatchObject({ title: "Trip", project: "Trip" });
    expect(add.mock.calls[0]![1]).toEqual({ recordings: videos(10).map((v) => ({ recording: v.path })) });
    await startEdit("Trip", videos(11));
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("leaves no half-made edit behind when a video can't go in, and names an edit of any alphabet", async () => {
    const { make, add, remove } = engine();
    add.mockRejectedValue(new Error("2.mp4 can't be read"));
    await expect(startEdit("旅行", videos(2))).rejects.toThrow("2.mp4 can't be read");
    const { name } = make.mock.calls[0]![0];
    expect(name).toMatch(/^[a-z0-9-]+$/);
    expect(remove).toHaveBeenCalledWith(name);
  });

  it.each([
    [undefined, "1920x1080"],
    [{ width: 3840, height: 2160 }, "1920x1080"],
    [{ width: 1080, height: 1920 }, "1080x1920"],
    [{ width: 1000, height: 1000 }, "1080x1080"],
    [{ width: 1080, height: 1350 }, "1080x1350"],
  ])("takes the first video's shape: %o is %s", (first, is) => {
    const { width, height } = shapeFor(first);
    expect(`${width}x${height}`).toBe(is);
  });
});
