import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { editing, Edits, filesOf } from "../src/compositions/edits";

async function setup(options: ConstructorParameters<typeof Edits>[1] = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "homestudio-edits-"));
  const folder = path.join(root, "demo");
  await mkdir(path.join(folder, "compositions"), { recursive: true });
  await writeFile(path.join(folder, "index.html"), "<root>one</root>");
  await writeFile(path.join(folder, "compositions", "a.html"), "<a>first</a>");
  const edits = new Edits(() => folder, options);
  const write = (rel: string, text: string) => writeFile(path.join(folder, rel), text);
  const read = (rel: string) => readFile(path.join(folder, rel), "utf8");
  const log = () =>
    readFileSync(path.join(folder, "edits.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  // The baseline is what the files were when the composition was first touched.
  await edits.stale("demo");
  return { root, folder, edits, write, read, log };
}

describe("Edits", () => {
  it("makes each edit a command and a line of edits.jsonl, and no change no command", async () => {
    const { edits, write, log } = await setup();
    await write("index.html", "<root>two</root>");
    const entry = await edits.record("demo", "root edited");
    expect(entry).toMatchObject({ kind: "edit", label: "root edited", by: "studio", files: ["index.html"] });
    expect(await edits.record("demo", "nothing")).toBeNull();
    expect(log()).toEqual([expect.objectContaining({ id: entry!.id, kind: "edit", label: "root edited", files: ["index.html"] })]);
    expect(edits.undoable("demo")).toEqual({ id: entry!.id, label: "root edited" });
    expect(await edits.head("demo")).toBe(entry!.id);
  });

  it("says who edited: the request's editor, the comment it answers and Claude's turn", async () => {
    const { edits, write } = await setup({ turnOf: () => 4 });
    await write("index.html", "<root>two</root>");
    const entry = await editing.run({ by: "agent", tool: "edit_scene_html" }, () => edits.record("demo", "root edited", { answers: "c23" }));
    expect(entry).toMatchObject({ by: "claude", tool: "edit_scene_html", turn: 4, answers: "c23" });
  });

  it("undoes by writing what was before (a file the edit made goes) and redoes by writing what came after", async () => {
    const { folder, edits, write, read } = await setup();
    await write("index.html", "<root>two</root>");
    await write("compositions/b.html", "<b/>");
    const made = await edits.record("demo", "b added");
    const undone = await edits.undo("demo");
    expect(undone).toMatchObject({ kind: "undo", of: made!.id, label: "b added" });
    expect(await read("index.html")).toBe("<root>one</root>");
    expect(existsSync(path.join(folder, "compositions", "b.html"))).toBe(false);
    expect(edits.undoable("demo")).toBeNull();
    expect(edits.redoable("demo")).toEqual({ id: made!.id, label: "b added" });
    await edits.redo("demo");
    expect(await read("compositions/b.html")).toBe("<b/>");
    expect(edits.redoable("demo")).toBeNull();
    expect(edits.undoable("demo")?.label).toBe("b added");
  });

  it("clears Redo on an edit after an undo, and refuses an undo or a redo there isn't (409)", async () => {
    const { edits, write } = await setup();
    await expect(edits.undo("demo")).rejects.toMatchObject({ status: 409 });
    await write("index.html", "<root>two</root>");
    await edits.record("demo", "two");
    await edits.undo("demo");
    await write("index.html", "<root>three</root>");
    await edits.record("demo", "three");
    expect(edits.redoable("demo")).toBeNull();
    await expect(edits.redo("demo")).rejects.toMatchObject({ status: 409 });
  });

  it("passes over a follow: Undo takes back the edit before it, and a follow doesn't clear Redo", async () => {
    const { edits, write, read } = await setup();
    await write("index.html", "<root>two</root>");
    await edits.record("demo", "two");
    await write("compositions/a.html", "<a>followed</a>");
    await edits.record("demo", "a follows inner", { follow: true });
    expect(edits.undoable("demo")?.label).toBe("two");
    await edits.undo("demo");
    expect(await read("index.html")).toBe("<root>one</root>");
    expect(await read("compositions/a.html")).toBe("<a>followed</a>");
    await write("compositions/a.html", "<a>followed again</a>");
    await edits.record("demo", "a follows inner", { follow: true });
    expect(edits.redoable("demo")?.label).toBe("two");
  });

  it("records a change made behind its back as a command of its own, and stale says so", async () => {
    const { folder, edits, write, read } = await setup();
    expect(await edits.stale("demo")).toBe(false);
    await write("index.html", "<root>outside!</root>");
    await utimes(path.join(folder, "index.html"), new Date(), new Date(Date.now() + 5000));
    expect(await edits.stale("demo")).toBe(true);
    expect(await edits.outside("demo")).toMatchObject({ kind: "outside", by: "outside", label: "changed outside HomeStudio" });
    expect(await edits.stale("demo")).toBe(false);
    await write("compositions/a.html", "<a>mine</a>");
    await edits.record("demo", "a edited");
    await edits.undo("demo");
    expect(await read("index.html")).toBe("<root>outside!</root>");
    await edits.undo("demo");
    expect(await read("index.html")).toBe("<root>one</root>");
  });

  it("undoes a turn as one command, and Redo brings the turn back", async () => {
    const { edits, write, read } = await setup();
    const from = await edits.head("demo");
    for (const n of ["two", "three", "four"]) {
      await write("index.html", `<root>${n}</root>`);
      await edits.record("demo", n);
    }
    await write("compositions/a.html", "<a>by the turn</a>");
    const to = (await edits.record("demo", "a"))!.id;
    const undone = await edits.undoTurn("demo", from, to, "Claude's turn 2");
    expect(undone).toMatchObject({ kind: "undo", label: "Claude's turn 2" });
    expect(await read("index.html")).toBe("<root>one</root>");
    expect(await read("compositions/a.html")).toBe("<a>first</a>");
    expect(edits.undoable("demo")).toBeNull();
    expect(edits.redoable("demo")?.label).toBe("Claude's turn 2");
    await edits.redo("demo");
    expect(await read("index.html")).toBe("<root>four</root>");
    expect(await read("compositions/a.html")).toBe("<a>by the turn</a>");
  });

  it("refuses a turn with an edit after it, or one it no longer holds (409)", async () => {
    const { root, folder, edits, write } = await setup();
    const from = await edits.head("demo");
    await write("index.html", "<root>two</root>");
    const to = (await edits.record("demo", "two"))!.id;
    await write("index.html", "<root>three</root>");
    await edits.record("demo", "three");
    await expect(edits.undoTurn("demo", from, to, "turn")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("three") });
    // A new engine holds no commands: the turn's are gone.
    const again = new Edits(() => folder);
    await expect(again.undoTurn("demo", from, to, "turn")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("restarted") });
    expect(root).toBeTruthy();
  });

  it("makes no command of the edit that made a composition, nor of a copy's start: there's nothing before them", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "homestudio-edits-"));
    const folder = path.join(root, "fresh");
    await mkdir(folder, { recursive: true });
    const edits = new Edits(() => folder);
    await edits.stale("fresh");
    await writeFile(path.join(folder, "index.html"), "<root/>");
    expect(await edits.record("fresh", "made")).toMatchObject({ kind: "edit", label: "made", files: ["index.html"] });
    expect(edits.undoable("fresh")).toBeNull();
    await writeFile(path.join(folder, "index.html"), "<root>copied</root>");
    expect(await edits.created("fresh", "a copy of demo")).toMatchObject({ label: "a copy of demo", files: ["index.html"] });
    expect(edits.undoable("fresh")).toBeNull();
    await writeFile(path.join(folder, "index.html"), "<root>edited</root>");
    await edits.record("fresh", "edited");
    await edits.undo("fresh");
    expect(await readFile(path.join(folder, "index.html"), "utf8")).toBe("<root>copied</root>");
  });

  it("undoes a turn that began on the edit that made the composition", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "homestudio-edits-"));
    const folder = path.join(root, "fresh");
    await mkdir(folder, { recursive: true });
    const edits = new Edits(() => folder);
    await edits.stale("fresh");
    await writeFile(path.join(folder, "index.html"), "<root/>");
    const made = (await edits.record("fresh", "made"))!.id;
    await writeFile(path.join(folder, "index.html"), "<root>turn</root>");
    const to = (await edits.record("fresh", "by Claude"))!.id;
    await edits.undoTurn("fresh", made, to, "Claude's turn 1");
    expect(await readFile(path.join(folder, "index.html"), "utf8")).toBe("<root/>");
  });

  it("keeps the newest commands only, and reads head from the log after a restart", async () => {
    const { folder, edits, write } = await setup({ limit: 3 });
    let last = "";
    for (let n = 0; n < 5; n++) {
      await write("index.html", `<root>${n}</root>`);
      last = (await edits.record("demo", `edit ${n}`))!.id;
    }
    for (let n = 0; n < 3; n++) await edits.undo("demo");
    await expect(edits.undo("demo")).rejects.toMatchObject({ status: 409 });
    expect(await new Edits(() => folder).head("demo")).not.toBe(last);
    expect((await new Edits(() => folder).log("demo")).filter((e) => e.kind === "edit")).toHaveLength(5);
  });

  it("keeps a bundle whole past the undo limit: its first state is never let go while it runs (prep-recipes#181 D5)", async () => {
    const { folder, edits, write, read } = await setup({ limit: 3 });
    await write("index.html", "<root>owner</root>");
    await edits.record("demo", "owner edit");
    await edits.bundle("demo", "cut 5 bits", async () => {
      for (let i = 1; i <= 5; i++) {
        await write(`compositions/scene-${i}.html`, `s${i}`);
        await write("index.html", `<root>${i}</root>`);
        await edits.record("demo", `bit ${i}`);
      }
    });
    expect(edits.undoable("demo")?.label).toBe("cut 5 bits");
    await edits.undo("demo");
    expect(await read("index.html")).toBe("<root>owner</root>");
    for (let i = 1; i <= 5; i++) expect(existsSync(path.join(folder, "compositions", `scene-${i}.html`))).toBe(false);
    expect(edits.undoable("demo")?.label).toBe("owner edit");
  });

  it("leaves a follow inside a bundle a follow of its own, which Undo passes over (prep-recipes#181 D5)", async () => {
    const { edits, write, read } = await setup();
    await edits.bundle("demo", "two scenes", async () => {
      await write("index.html", "<root>scene one</root>");
      await edits.record("demo", "one");
      await write("compositions/a.html", "<a>followed</a>");
      await edits.record("demo", "a followed", { follow: true });
      await write("index.html", "<root>scene two</root>");
      await edits.record("demo", "two");
    });
    expect(edits.undoable("demo")?.label).toBe("two scenes");
    await edits.undo("demo");
    expect(await read("index.html")).toBe("<root>one</root>");
    // The follow is the engine's, not the bundle's: it stays.
    expect(await read("compositions/a.html")).toBe("<a>followed</a>");
    expect(edits.undoable("demo")).toBeNull();
  });
});

describe("filesOf", () => {
  it("reads what the store keeps in history, and leaves out what its .gitignore does", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "homestudio-files-"));
    const files = ["index.html", "composition.json", "compositions/a.html", "words/v.wav.json", ".hyperframes/studio-motion.json", ".hyperframes/studio-manual-edits.json"];
    const left = [".hyperframes/backup/2026-10-15T14-08-16-770Z-alpha.html", "shots/x/clip.mp4", ".hyper/gsap.min.js", "audio/v.wav", "refs/shots/a", "snapshots/1.png", "renders/r.mp4", "index.9x16.html", ".thumbnails/t.jpg", ".hyperframes/cache.json", "edits.jsonl", "clip.mp4", "x.json.123.tmp", ".DS_Store"];
    for (const f of [...files, ...left]) {
      await mkdir(path.dirname(path.join(root, f)), { recursive: true });
      await writeFile(path.join(root, f), f);
    }
    expect([...(await filesOf(root)).keys()].sort()).toEqual([...files].sort());
  });
});
