import { describe, expect, it } from "vitest";
import type { CompositionSummary, Recording } from "@homestudio/contract/api";
import { asksMoreThanRecording, cutWorkflowFor, recordingInputs, bitsName, broughtWords, bitsStep, devlogsOf, DEVLOGS, distinctNames, folderFor, isRecordingFile, lengthWords, prepWords, projectScope, searchFolders, sizeWords, staleSteps, takesOneRecording, thumbnailOf } from "./library";
import { parseHash } from "./route";

const composition = (name: string, producers: string[]): CompositionSummary => ({ name, title: name, about: "", width: 1920, height: 1080, seconds: 5, shots: 1, producers, project: null, updatedAt: "2026-10-07T00:00:00.000Z", role: "film" });
const recording = (path: string, over: Partial<Recording> = {}): Recording => {
  const [folder = "", file = ""] = path.split("/");
  return { path, folder, file, kind: "video", seconds: 2, width: 320, height: 180, size: 1000, voice: false, transcript: { state: "none" }, linked: null, missing: false, ref: `refs/library/${path}`, thumbnail: `/api/library/recordings/${path}/thumbnail`, addedAt: "2026-10-09T00:00:00.000Z", ...over };
};

describe("devlogs", () => {
  it("are the compositions that name no producer: made of recordings alone", () => {
    const list = [composition("concept", ["arcade"]), composition("devlog-7", []), composition("mixed", ["arcade"]), composition("devlog-8", [])];
    expect(devlogsOf(list).map((c) => c.name)).toEqual(["devlog-7", "devlog-8"]);
  });

  it("old #/devlogs/ links still land where they did", () => {
    expect(parseHash("#/devlogs/:compositions/devlog-7")).toMatchObject({ producer: DEVLOGS, page: "composition", composition: "devlog-7" });
    expect(parseHash("#/devlogs/:compositions")).toMatchObject({ producer: DEVLOGS, page: "compositions" });
  });
});

describe("the folder a drop goes into", () => {
  it("is the one picked, else one named after the composition, made safe", () => {
    expect(folderFor("devlog-7", null)).toBe("devlog-7");
    expect(folderFor("Devlog 7", "")).toBe("devlog-7");
    expect(folderFor("devlog-7", "b-roll")).toBe("b-roll");
    expect(folderFor("devlog-7", "  Screen Caps ")).toBe("screen-caps");
  });
});

describe("what can be dropped", () => {
  it("is the footage, sound and pictures the library knows by their extension, any case", () => {
    for (const f of ["a.mp4", "A.MOV", "voice.wav", "x.m4a", "logo.PNG", "clip.webm", "a.mkv"]) expect(isRecordingFile(f), f).toBe(true);
    for (const f of ["notes.txt", "a.pdf", "mp4", "folder.mp4.zip"]) expect(isRecordingFile(f), f).toBe(false);
  });
});

describe("a recording's size and picture", () => {
  it("is said in the largest unit that keeps it short", () => {
    expect(sizeWords(0)).toBe("0 B");
    expect(sizeWords(900)).toBe("900 B");
    expect(sizeWords(1536)).toBe("1.5 KB");
    expect(sizeWords(25 * 1024 * 1024)).toBe("25 MB");
    expect(sizeWords(3.4 * 1024 ** 3)).toBe("3.4 GB");
  });

  it("is its thumbnail, cached by when it came, or nothing for sound", () => {
    expect(thumbnailOf(recording("d/a.mp4"))).toBe("/api/library/recordings/d/a.mp4/thumbnail?v=2026-10-09T00%3A00%3A00.000Z");
    expect(thumbnailOf(recording("d/a.wav", { kind: "audio", thumbnail: null }))).toBeNull();
  });
});

describe("searching folders", () => {
  const folders = [{ name: "devlog-7", recordings: [recording("devlog-7/screen.mp4"), recording("devlog-7/camera.mp4")] }, { name: "brand", recordings: [recording("brand/logo.png")] }];
  it("keeps the recordings whose folder or file holds the words, and drops the folders left empty", () => {
    expect(searchFolders(folders, "cam").map((f) => [f.name, f.recordings.map((r) => r.file)])).toEqual([["devlog-7", ["camera.mp4"]]]);
    expect(searchFolders(folders, "BRAND").map((f) => f.name)).toEqual(["brand"]);
    expect(searchFolders(folders, "  ").length).toBe(2);
    expect(searchFolders(folders, "zzz")).toEqual([]);
  });
});

describe("a recording's row", () => {
  it("shows what tells a folder's files apart, cut where a word ends, and a lone file whole", () => {
    const files = ["en-20250316-191121-night-owls-kira-002.mp4", "en-20250316-191121-night-owls-nathan-kira-003.mp4", "en-20250316-191121-night-owls-felix-kira-005.mp4"];
    expect([...distinctNames(files).values()]).toEqual(["kira-002.mp4", "nathan-kira-003.mp4", "felix-kira-005.mp4"]);
    expect(distinctNames(["take-1.mp4"]).get("take-1.mp4")).toBe("take-1.mp4");
    expect([...distinctNames(["a1.mp4", "a2.mp4"]).values()]).toEqual(["a1.mp4", "a2.mp4"]);
  });

  it("says its length as a clock", () => {
    expect(lengthWords(1014)).toBe("16:54");
    expect(lengthWords(3723.4)).toBe("1:02:03");
    expect(lengthWords(5)).toBe("0:05");
  });

  const step = (id: string, capability: string, state: "done" | "stale" | "running" | "failed") => ({ id, capability, module: null, why: "", state, progress: null });
  it("names its stale steps and the step that cut its bits", () => {
    const r = recording("sets/a.mp4", { prep: { recipe: "standup-set", steps: [step("words", "words", "done"), step("laughter", "audio-events", "stale"), step("bits", "sections", "done")] } });
    expect(staleSteps(r)).toEqual(["laughter"]);
    expect(bitsStep(r)?.id).toBe("bits");
    expect(bitsStep(recording("sets/b.mp4"))).toBeUndefined();
  });

  it("summarises its prep state in plain words", () => {
    expect(prepWords(recording("sets/a.mp4", { missing: true }))).toEqual({ text: "original is gone", tone: "warn" });
    expect(prepWords(recording("sets/a.mp4"))).toEqual({ text: "Getting ready", tone: "dim" });
    expect(prepWords(recording("sets/a.mp4", { prep: { recipe: "standup-set", steps: [step("words", "words", "running")] } }))).toEqual({ text: "Getting ready", tone: "run" });
    expect(prepWords(recording("sets/a.mp4", { prep: { recipe: "standup-set", steps: [step("words", "words", "stale")] } }))).toEqual({ text: "Needs a refresh", tone: "warn" });
    expect(prepWords(recording("sets/a.mp4", { prep: { recipe: "standup-set", steps: [step("words", "words", "done")] } }))).toEqual({ text: "Ready", tone: "ok" });
  });

  it("cuts its bits into a name that is free", () => {
    expect(bitsName("Night Owls Kira 002.mp4", new Set())).toBe("bits-night-owls-kira-002");
    expect(bitsName("a.mp4", new Set(["bits-a", "bits-a-2"]))).toBe("bits-a-3");
  });
});

describe("what adding a folder from disk did", () => {
  it("is said in a line: added, skipped as copies, refused", () => {
    const rec = recording("gig/a.mp4");
    expect(broughtWords({ folder: "gig", added: [rec], duplicates: [], refused: [] })).toBe("1 recording added to gig.");
    expect(broughtWords({ folder: "gig", added: [rec, rec], duplicates: [{ file: "b.mp4", of: "a.mp4" }], refused: [{ file: "n.txt", why: "no" }] })).toBe("2 recordings added to gig, 1 file skipped as a copy, 1 refused.");
    expect(broughtWords({ folder: "gig", added: [], duplicates: [{ file: "b.mp4", of: "a.mp4" }, { file: "c.mp4", of: "a.mp4" }], refused: [] })).toBe("0 recordings added to gig, 2 files skipped as copies.");
  });
});

describe("cutting a recording into parts (358)", () => {
  it("runs the workflow its prep recipe calls for, Recording → cuts otherwise", () => {
    expect(cutWorkflowFor("standup-set")).toBe("comedian-set");
    expect(cutWorkflowFor("podcast")).toBe("recording-to-cuts");
    expect(cutWorkflowFor("toString")).toBe("recording-to-cuts");
    expect(cutWorkflowFor(undefined)).toBe("recording-to-cuts");
    expect(cutWorkflowFor(null)).toBe("recording-to-cuts");
  });

  it("binds the recording to each of the workflow's recording inputs and nothing else", () => {
    expect(recordingInputs({ recording: "recording", composition: "composition", cast: "text" }, "sets/a.mp4")).toEqual({ recording: { kind: "recording", id: "sets/a.mp4" } });
    expect(recordingInputs(undefined, "sets/a.mp4")).toEqual({});
  });

  it("opens the Run dialog when the workflow asks for more than a recording", () => {
    expect(asksMoreThanRecording({ recording: "recording" })).toBe(false);
    expect(asksMoreThanRecording({ recording: "recording", cast: "text" })).toBe(true);
    expect(asksMoreThanRecording(undefined)).toBe(false);
  });
});

describe("takesOneRecording (493)", () => {
  it("offers a workflow whose open input is one recording, not a gig's clips or a cut", () => {
    expect(takesOneRecording({ inputs: { recording: "recording", composition: "composition", cast: "text" } })).toBe(true);
    expect(takesOneRecording({ inputs: { clips: "recording", cast: "text" } })).toBe(false);
    expect(takesOneRecording({ inputs: { cut: "cut" } })).toBe(false);
    expect(takesOneRecording({ inputs: { composition: "composition" } })).toBe(false);
    expect(takesOneRecording({})).toBe(false);
  });
});

describe("projectScope", () => {
  const folders = [
    { name: "acme-clipping", recordings: [recording("acme-clipping/car-configs.mp4")] },
    { name: "panel", recordings: [recording("panel/show.mp4"), recording("panel/b.mp4")] },
    { name: "misc", recordings: [recording("misc/picked.mp4"), recording("misc/played.mp4"), recording("misc/other.mp4")] },
  ] as unknown as Parameters<typeof projectScope>[0];
  const project = { folders: [{ name: "panel" }], picks: [{ kind: "recording", recording: "misc/picked.mp4" }, { kind: "shot" }] };

  it("holds the project's folders, picks and what its compositions play, played first, and nothing else", () => {
    const out = projectScope(folders, project, new Set(["misc/played.mp4"]));
    expect(out.map((f) => f.name)).toEqual(["misc", "panel"]);
    expect(out[0]!.recordings.map((r) => r.path)).toEqual(["misc/played.mp4", "misc/picked.mp4"]);
    expect(out.flatMap((f) => f.recordings.map((r) => r.path))).not.toContain("acme-clipping/car-configs.mp4");
  });
});
