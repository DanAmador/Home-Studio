import { afterEach, describe, expect, it, vi } from "vitest";
import type { Comment, CompositionDetail } from "@homestudio/contract/api";
import { engineAddress } from "@/lib/api";
import { briefFor, commentTarget, sceneTarget, scopedUrl } from "./claude-brief";

const comment = (id: string, start: number, end: number, extra: Partial<Comment> = {}): Comment => ({ id, start, end, words: `${id} words`, who: "owner", state: "open", at: "2026-10-13T10:00:00Z", thread: [], answeredBy: [], ...extra });
const detail = (source: CompositionDetail["source"] = null) =>
  ({
    name: "playtest",
    folder: "/store/compositions/playtest",
    source,
    shotsInOrder: [
      { slot: "open", start: 0, seconds: 3.917 },
      { slot: "round1", start: 3.917, seconds: 13.44 },
      { slot: "shop", start: 17.357, seconds: 3.84 },
    ],
  }) as unknown as CompositionDetail;

describe("a brief for Claude Code", () => {
  const comments = [
    comment("c1", 0, 4.4),
    comment("c2", 5, 6, { element: { slot: "round1", id: "logo" }, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, thread: [{ who: "claude", words: "Did it.", at: "" }, { who: "owner", words: "Nothing landed.", at: "" }] }),
    comment("c3", 18, 19),
    comment("c4", 6, 7, { state: "resolved" }),
  ];

  it("for a scene names the open comments pinned to it or meeting it", () => {
    expect(sceneTarget(detail(), "round1", comments).comments.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(sceneTarget(detail(), "shop", comments).comments.map((c) => c.id)).toEqual(["c3"]);
  });

  it("for a comment is held to its scene, or the scenes its span meets, and its span", () => {
    expect(commentTarget(detail(), comments[1]!)).toMatchObject({ slots: ["round1"], range: { start: 5, end: 6 } });
    expect(commentTarget(detail(), comments[0]!)).toMatchObject({ slots: ["open", "round1"], range: { start: 0, end: 4.4 } });
    expect(scopedUrl("127.0.0.1:4710", "playtest", commentTarget(detail(), comments[0]!))).toBe("http://127.0.0.1:4710/mcp/compose?scope=playtest:open,round1@0-4.4");
  });

  it("says the composition, the scene, the comments with their pins and threads, and the scoped server", () => {
    const text = briefFor({ detail: detail(), target: sceneTarget(detail(), "round1", comments), engine: "127.0.0.1:4710" });
    expect(text).toContain('composition "playtest": the scene round1 (3.917–17.357 s of the cut)');
    expect(text).toContain("http://127.0.0.1:4710/mcp/compose?scope=playtest:round1");
    expect(text).toContain("- c2, 5–6 s, pinned to the cue logo of round1; a box on the picture at x 0.1, y 0.2");
    expect(text).toContain('Owner: "Nothing landed."');
    expect(text).toContain("answers:");
    expect(text).toContain("Leave it open");
    expect(text).not.toContain("c4");
    expect(text).not.toContain("build script's function");
  });

  it("for a brought-in composition says to change only the scene's function in its build script and check the diff", () => {
    const text = briefFor({ detail: detail({ producer: "arcade", path: "video/videos/playtest", commit: null }), target: sceneTarget(detail(), "round1", comments), engine: "127.0.0.1:4710" });
    expect(text).toContain("Edit only the build script's function that writes compositions/round1.html");
    expect(text).toContain('git -C "/store/compositions/playtest" diff --stat -- .');
    expect(text).toContain("answer_comment");
    expect(text).toContain("Leave it open");
  });
});

describe("the address in a brief", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is the page's own: the port HomeStudio really runs on, never one fixed when the page was built", () => {
    vi.stubGlobal("window", { location: { host: "127.0.0.1:4987" } });
    const text = briefFor({ detail: detail(), target: sceneTarget(detail(), "round1", []), engine: engineAddress("") });
    expect(text).toContain("claude mcp add --transport http homestudio-clip 'http://127.0.0.1:4987/mcp/compose?scope=playtest:round1'");
    expect(text).not.toContain("4710");
  });

  it("is the engine behind the dev server's proxy, which doesn't pass on /mcp", () => {
    vi.stubGlobal("window", { location: { host: "localhost:4711" } });
    expect(engineAddress("127.0.0.1:4712")).toBe("127.0.0.1:4712");
  });
});

describe("a brief for a scene at depth", () => {
  const grouped = {
    name: "playtest",
    folder: "/store/compositions/playtest",
    source: null,
    shotsInOrder: [
      { slot: "open", start: 0, seconds: 20 },
      { slot: "round3", start: 20, seconds: 20, scenes: [{ slot: "round3-a", start: 0, seconds: 8 }, { slot: "round3-b", start: 8, seconds: 12 }] },
    ],
  } as unknown as CompositionDetail;

  it("names the scene with its span from the start of the cut, and the open comments meeting it", () => {
    const c = [comment("c1", 29, 31), comment("c2", 21, 22)];
    const t = sceneTarget(grouped, "round3-b", c);
    expect(t).toMatchObject({ slots: ["round3-b"] });
    expect(t.comments.map((x) => x.id)).toEqual(["c1"]);
    expect(briefFor({ detail: grouped, target: t, engine: "127.0.0.1:4710" })).toContain("round3-b (28–40 s of the cut)");
  });

  it("holds a comment's span to the scenes that play there, not the group", () => {
    expect(commentTarget(grouped, comment("c3", 25, 30))).toMatchObject({ slots: ["round3-a", "round3-b"] });
  });
});
