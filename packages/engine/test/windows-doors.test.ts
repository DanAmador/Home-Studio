import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { browseOf } from "../src/browse";
import { readHtml } from "../src/compositions/authored";
import { importFrom } from "../src/compositions/brought-in";
import { Compositions } from "../src/compositions/compositions";
import { snapshot as formatSnapshot } from "../src/compositions/formats";
import { CompositionFolders } from "../src/compositions/record";
import { writeRangeRoot } from "../src/compositions/render-range";
import { accountFile, replaceFile, whyNotAccountName, writeAccount } from "../src/connections/files";
import { flyModule } from "../src/prep/flight";
import { launchOf, pidLookups, revealCommand, runFile } from "../src/processes";
import * as processes from "../src/processes";
import { cliArgs } from "../src/agent/claude-cli";
import { passPrompt, passTurn } from "../src/comment-pass";
import { parseAdd } from "../src/hyperframes-items";
import { ProducerFiles } from "../src/producer-files";
import { moveFile } from "../src/replace-file";
import { Store } from "../src/store";
import { makeStore } from "./fixtures";

/**
 * What this map adds works on Windows (one-studio-every-maker 640): a program that is a .cmd starts, Reveal selects
 * the file in Explorer, account files have names every system can hold and are put in place while Windows holds
 * the old one, and the folder picker starts at the owner's folders and drives. Asked of the pure parts with
 * `platform: "win32"`, so a Mac proves them too; the CI's Windows runner runs the rest for real.
 */

describe("starting a program on Windows", () => {
  it("starts a .cmd on the PATH (pnpm, npx) through cmd.exe, each argument quoted for it", async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "hs-bin-"));
    await writeFile(path.join(bin, "pnpm.cmd"), "@echo off\r\n");
    const env = { PATH: bin, PATHEXT: ".EXE;.CMD", ComSpec: "C:\\Windows\\system32\\cmd.exe" };
    const run = launchOf("pnpm", ["tsx", "a b & c"], env, "win32");
    expect(run.command).toBe("C:\\Windows\\system32\\cmd.exe");
    expect(run.verbatim).toBe(true);
    expect(run.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    const line = run.args[3]!;
    expect(line.startsWith('"') && line.endsWith('"')).toBe(true);
    // The program, then each argument in carets-escaped quotes: cmd reads `&` as text, not "and then".
    expect(line).toContain("pnpm.cmd");
    expect(line).toContain('^"tsx^"');
    expect(line).toContain('^"a^ b^ ^&^ c^"');
  });

  it("escapes twice for a node_modules/.bin shim, which hands its arguments to a second cmd", () => {
    const run = launchOf("C:\\p\\node_modules\\.bin\\tsx.cmd", ["a&b"], {}, "win32");
    expect(run.args[3]).toContain('^^^"a^^^&b^^^"');
  });

  it("doubles the backslashes before a quote and at an argument's end, as the C runtime reads them", () => {
    const line = launchOf("C:\\x\\a.cmd", ["C:\\out\\", 'say \\"hi'], {}, "win32").args[3]!;
    expect(line).toContain('^"C:\\out\\\\^"');
    expect(line).toContain('^"say^ \\\\\\^"hi^"');
  });

  it("leaves an .exe, a named node and every program on a Mac or Linux as they are", () => {
    expect(launchOf("C:\\Program Files\\nodejs\\node.exe", ["x"], {}, "win32")).toEqual({ command: "C:\\Program Files\\nodejs\\node.exe", args: ["x"], verbatim: false });
    expect(launchOf("pnpm", ["x"], { PATH: "/nowhere" }, "darwin")).toEqual({ command: "pnpm", args: ["x"], verbatim: false });
    expect(launchOf("not-on-path-xyz", ["x"], { PATH: "" }, "win32")).toEqual({ command: "not-on-path-xyz", args: ["x"], verbatim: false });
  });

  it("knows a producer started through cmd.exe after a restart by its whole command line, not cmd.exe's name alone", () => {
    const [first, second] = pidLookups(4242, "win32");
    expect(first![0]).toBe("powershell.exe");
    expect(first![1].at(-1)).toBe("(Get-CimInstance Win32_Process -Filter 'ProcessId=4242').CommandLine");
    expect(second).toEqual(["tasklist", ["/FI", "PID eq 4242", "/FO", "CSV", "/NH"]]);
    expect(pidLookups(4242, "darwin")).toEqual([["ps", ["-p", "4242", "-o", "command="]]]);
    expect(pidLookups(-1, "win32")).toEqual([]);
    // What that command line is for a pnpm producer: it names pnpm, which is what a restarted engine looks for.
    const bin = "C:\\Users\\me\\AppData\\Roaming\\npm";
    const run = launchOf(`${bin}\\pnpm.cmd`, ["tsx", "producer.ts", "film"], {}, "win32");
    expect([run.command, ...run.args].join(" ")).toContain("pnpm");
  });

  it("runs a program through the door on this system and answers what it wrote", async () => {
    const out = await new Promise<string>((resolve, reject) => runFile(process.execPath, ["-e", "process.stdout.write(process.argv[1])", "a & b"], {}, (error, stdout) => (error ? reject(error) : resolve(stdout))));
    expect(out).toBe("a & b");
  });
});

describe("Reveal", () => {
  it("selects a file in Explorer with one /select, argument, the path quoted inside it", () => {
    expect(revealCommand("C:\\Users\\me\\HomeStudio\\renders\\a b\\video.mp4", "file", "win32")).toEqual({ command: "explorer.exe", args: ['/select,"C:\\Users\\me\\HomeStudio\\renders\\a b\\video.mp4"'], verbatim: true });
    expect(revealCommand("C:/Users/me/out", "folder", "win32")).toEqual({ command: "explorer.exe", args: ['"C:\\Users\\me\\out"'], verbatim: true });
  });

  it("selects it in Finder on a Mac, opens its folder on a Linux desktop, and offers the path on a server", () => {
    expect(revealCommand("/r/video.mp4", "file", "darwin")).toEqual({ command: "open", args: ["-R", "/r/video.mp4"], verbatim: false });
    expect(revealCommand("/r/video.mp4", "file", "linux", { DISPLAY: ":0" })).toEqual({ command: "xdg-open", args: ["/r"], verbatim: false });
    expect(revealCommand("/r/video.mp4", "file", "linux", {})).toBeNull();
  });
});

describe("account files", () => {
  it("are named after the destination, in a name every system can hold", () => {
    expect(accountFile("youtube")).toBe("connections/youtube.json");
    expect(accountFile("hubspot")).toBe("connections/hubspot.json");
    for (const bad of ["con", "NUL", "com1", "lpt9", "aux", "You/Tube", "a:b", "a\\b", "x.", "x ", "", "-x", "a--b", "a".repeat(65)]) expect(whyNotAccountName(bad), bad).not.toBeNull();
    expect(() => accountFile("con")).toThrow(/Windows/);
  });

  it("are put in place while Windows still holds the old file, and the staged copy is gone when it never frees", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "hs-acct-"));
    const staged = path.join(folder, "a.json.tmp");
    await writeFile(staged, "{}");
    let tries = 0;
    const held = Object.assign(new Error("held"), { code: "EPERM" });
    await replaceFile(staged, path.join(folder, "a.json"), "win32", async () => {
      if (++tries < 3) throw held;
    });
    expect(tries).toBe(3);
    await expect(replaceFile(staged, path.join(folder, "a.json"), "win32", async () => Promise.reject(held))).rejects.toThrow("held");
    expect(await readdir(folder)).toEqual([]);
    // On a Mac or Linux a refused rename is an answer at once, not something to wait out.
    await writeFile(staged, "{}");
    let once = 0;
    await expect(replaceFile(staged, path.join(folder, "a.json"), "darwin", async () => (once++, Promise.reject(held)))).rejects.toThrow("held");
    expect(once).toBe(1);
  });

  it("are written under the store's connections/, out of its git, with nothing staged left beside them", async () => {
    const store = new Store(await makeStore());
    await writeAccount(store, "hubspot", { account: "a" });
    await writeAccount(store, "hubspot", { account: "b" });
    expect(await readdir(store.path("connections"))).toEqual(["hubspot.json"]);
    expect(await store.readJson("connections/hubspot.json")).toEqual({ account: "b" });
    await expect(writeAccount(store, "con", {})).rejects.toThrow(/Windows/);
  });
});

describe("the app's own folder picker", () => {
  it("starts at the owner's folders on Windows as on a Mac, then each drive", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "hs-home-"));
    await mkdir(path.join(home, "Videos"));
    await mkdir(path.join(home, "Desktop"));
    const mac = await browseOf(undefined, "darwin", home);
    expect(mac?.entries.map((e) => e.name)).toEqual(["Home", "Desktop", "Videos"]);
    const win = await browseOf(undefined, "win32", home);
    expect(win?.entries.slice(0, 3).map((e) => e.name)).toEqual(["Home", "Desktop", "Videos"]);
    // On a real Windows the C: drive follows the owner's folders.
    if (process.platform === "win32") expect(win?.entries.some((e) => /^[A-Z]:$/.test(e.name))).toBe(true);
    // Asked of drives that answer, on any system: each one after the owner's folders, as `C:` at `C:\`.
    const drives = await browseOf(undefined, "win32", home, async (root) => root === "C:\\" || root === "D:\\");
    expect(drives?.entries.map((e) => [e.name, e.path]).slice(3)).toEqual([["C:", "C:\\"], ["D:", "D:\\"]]);
    expect((await browseOf(undefined, "darwin", home, async () => true))?.entries.map((e) => e.name)).toEqual(["Home", "Desktop", "Videos"]);
  });

  it("leaves out Windows' own folders at a drive's root", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hs-drive-"));
    for (const name of ["$Recycle.Bin", "System Volume Information", "Users", ".git"]) await mkdir(path.join(root, name));
    expect((await browseOf(root, "win32"))?.entries.map((e) => e.name)).toEqual(["Users"]);
    expect((await browseOf(root, "darwin"))?.entries.map((e) => e.name)).toEqual(["$Recycle.Bin", "System Volume Information", "Users"]);
  });
});

/**
 * What CI run 50917811698's Windows job failed on, and the hazards read in the code before it (release-candidate 764).
 * Each case runs on any system; the Windows runner proves the ones that depend on its paths for real.
 */
describe("what the first Windows CI run failed on (764)", () => {
  const SRC = path.join(import.meta.dirname, "..", "src");
  const sources = async (): Promise<Array<[string, string]>> => {
    const files = (await readdir(SRC, { recursive: true })).filter((f) => f.endsWith(".ts"));
    return Promise.all(files.map(async (f) => [f.split(path.sep).join("/"), await readFile(path.join(SRC, f), "utf8")] as [string, string]));
  };

  async function emptyComposition() {
    const store = new Store(await makeStore());
    const compositions = new Compositions(store, () => null, new ProducerFiles(store));
    await compositions.create({ name: "first", shots: [], width: 1080, height: 1920 });
    return { store, compositions };
  }

  it("moves a file in place while Windows holds it, and leaves it where it was when it never frees", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "hs-move-"));
    const held = Object.assign(new Error("held"), { code: "EBUSY" });
    let tries = 0;
    await moveFile(path.join(folder, "a"), path.join(folder, "b"), "win32", async () => {
      if (++tries < 4) throw held;
    });
    expect(tries).toBe(4);
    await writeFile(path.join(folder, "a"), "x");
    await expect(moveFile(path.join(folder, "a"), path.join(folder, "b"), "win32", async () => Promise.reject(held))).rejects.toThrow("held");
    expect(await readdir(folder)).toEqual(["a"]);
    let once = 0;
    await expect(moveFile(path.join(folder, "a"), path.join(folder, "b"), "linux", async () => (once++, Promise.reject(held)))).rejects.toThrow("held");
    expect(once).toBe(1);
  });

  it("renames files only through replace-file.ts, bar the log's own rotation, which may fail", async () => {
    const renaming = (await sources()).filter(([file, text]) => file !== "replace-file.ts" && /import\s*\{[^}]*\brename(Sync)?\b[^}]*\}\s*from\s*"node:fs(\/promises)?"/.test(text)).map(([file]) => file);
    expect(renaming).toEqual(["server.ts"]);
    const server = (await sources()).find(([file]) => file === "server.ts")![1];
    expect(server.match(/renameSync\(/g)?.length).toBe(2);
  });

  it("starts a .js, .mjs or .cjs file through node on Windows, which has no other program for it", () => {
    expect(launchOf("C:\\tools\\fake-claude.mjs", ["-p"], {}, "win32")).toEqual({ command: process.execPath, args: ["C:\\tools\\fake-claude.mjs", "-p"], verbatim: false });
    expect(launchOf("C:\\npm\\cli.js", [], {}, "win32").command).toBe(process.execPath);
    expect(launchOf("/tools/fake-claude.mjs", ["-p"], {}, "darwin")).toEqual({ command: "/tools/fake-claude.mjs", args: ["-p"], verbatim: false });
  });

  it("starts every agent CLI through the door, so a claude.cmd starts on Windows and its whole tree stops", async () => {
    const files = Object.fromEntries(await sources());
    for (const [file, door] of [
      ["agent/run-cli.ts", /startProgram\(/],
      ["agent/claude-cli.ts", /runCli\(/],
      ["agent/agy-cli.ts", /runCli\(/],
      ["agent/codex-cli.ts", /runCli\(/],
      ["comment-pass.ts", /sessions\s*\.run\(/],
    ] as const) {
      expect(files[file], file).toMatch(door);
      expect(files[file], file).not.toMatch(/\bspawn\(/);
      expect(files[file], file).not.toMatch(/\.kill\(/);
    }
  });

  it("hides every spawned console window in app/src/main.ts, comment-pass.ts, claude-cli.ts and agy-cli.ts (778)", async () => {
    const packagesDir = path.join(import.meta.dirname, "..", "..");
    const read = (rel: string) => readFile(path.join(packagesDir, rel), "utf8");
    // The one door sets windowsHide: true after ...rest inside startProgram's own spawn(...) call, so callers never flash a console on Windows.
    const processesSrc = await read("engine/src/processes.ts");
    const startIdx = processesSrc.indexOf("export function startProgram(");
    expect(startIdx).toBeGreaterThan(-1);
    const nextExportIdx = processesSrc.indexOf("\nexport ", startIdx + 1);
    const startProgramBody = nextExportIdx === -1 ? processesSrc.slice(startIdx) : processesSrc.slice(startIdx, nextExportIdx);
    const spawnCalls = [...startProgramBody.matchAll(/\bspawn\(([^;]+)\)/g)];
    expect(spawnCalls.length).toBeGreaterThan(0);
    for (const [, args] of spawnCalls) {
      expect(args).toMatch(/\{[^;]*\.\.\.rest[^;]*\bwindowsHide:\s*true\b/);
    }
    // Each file starts outside programs only through startProgram (or runCli -> startProgram), never raw spawn().
    for (const [rel, door] of [
      ["app/src/main.ts", /\bstartProgram\(/],
      ["engine/src/comment-pass.ts", /\bsessions\s*\.run\(/],
      ["engine/src/agent/claude-cli.ts", /\brunCli\(/],
      ["engine/src/agent/agy-cli.ts", /\brunCli\(/],
      ["engine/src/agent/run-cli.ts", /\bstartProgram\(/],
    ] as const) {
      const text = await read(rel);
      expect(text, rel).toMatch(door);
      expect(text, rel).not.toMatch(/\bspawn\(/);
    }
  });

  it("hands the comment pass its prompt on standard input: cmd.exe cuts a command line at 8191 characters", () => {
    const prompt = passPrompt("Work the comments.", null);
    const args = cliArgs("sonnet", { sessionId: "s", first: true, prompt, cwd: "/app", ...passTurn("http://127.0.0.1:1/mcp") });
    expect(args).not.toContain(prompt);
    expect(args[0]).toBe("-p");
    expect(args.join(" ").length).toBeLessThan(8191);
  });

  it("answers the paths HyperFrames installed with forward slashes, as the scenes name them", () => {
    const folder = path.resolve(tmpdir(), "comp");
    const answer = JSON.stringify({ ok: true, written: [path.join(folder, "compositions", "card.html"), "assets/a.png"], preserved: [] });
    expect(parseAdd(answer, folder)).toEqual({ written: ["compositions/card.html", "assets/a.png"], preserved: [] });
  });

  it("reports an authored scene's file with forward slashes", async () => {
    const { store, compositions } = await emptyComposition();
    await compositions.addAuthored("first", {
      slot: "intro",
      seconds: 2,
      html: `<div id="intro-root" data-composition-id="intro" data-width="1080" data-height="1920">
        <script>window.__timelines["intro"] = gsap.timeline({ paused: true });</script>
      </div>`,
    });

    const scene = await compositions.sceneHtml("first", "intro");
    expect(scene).toMatchObject({ authored: true, file: "compositions/intro.html" });
    expect(scene.html).toBe(await store.readText(`compositions/first/${scene.file}`));
  });

  it("uses forward slashes in the range root and cleanup paths for shifted and wound scenes", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "hs-range-"));
    await mkdir(path.join(folder, "compositions"));
    await writeFile(path.join(folder, "index.html"), `<html><body>
      <div id="root" data-composition-id="first" data-start="0" data-duration="900">
        <div id="camera" data-composition-id="camera" data-composition-src="compositions/camera.html" data-start="0" data-duration="900"></div>
      </div>
    </body></html>`);
    await writeFile(path.join(folder, "compositions", "camera.html"), `<template id="camera">
      <div id="camera-root" data-composition-id="camera" data-start="0" data-duration="900">
        <video id="footage" src="refs/library/gig/take.mp4" data-start="0" data-media-start="30" muted playsinline></video>
        <script>window.__timelines["camera"] = gsap.timeline({ paused: true });</script>
      </div>
    </template>`);

    const copy = "homestudio-made/range/compositions/camera.html";
    for (const [from, head, mediaStart] of [[5, 5, 29], [700, 0, 729]] as const) {
      const made = await writeRangeRoot(folder, "index.html", { from, to: from + 15, shifts: { "gig/take.mp4": -1 } });
      expect(made).toEqual({ entry: "index.range.html", head, files: [copy, "index.range.html"] });
      expect(await readFile(path.join(folder, made.entry), "utf8")).toContain(`data-composition-src="${copy}"`);
      expect(await readFile(path.join(folder, copy), "utf8")).toContain(`data-media-start="${mediaStart}"`);
    }
  });

  it("reports a format snapshot's native output path with forward slashes", async () => {
    const { store, compositions } = await emptyComposition();
    const snapshot = await compositions.snapshot("first", "9x16", [1], async (_, __, out) => {
      const frame = path.join(out, "frame.png");
      await writeFile(frame, "frame");
      return [frame];
    });

    expect(snapshot.files).toEqual([expect.stringMatching(/^\.hyper\/snapshots\/9x16-[a-z0-9]+\/frame\.png$/)]);
    expect(await store.readText(`compositions/first/${snapshot.files[0]}`)).toBe("frame");
  });

  it("reads a prep child's exit code when its pid vanishes before Node delivers exit", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "hs-prep-exit-"));
    const child = Object.assign(new EventEmitter(), { pid: 0x7fffffff, unref() {} });
    const start = vi.spyOn(processes, "startProgram").mockReturnValue(child as unknown as ReturnType<typeof processes.startProgram>);
    const stop = vi.spyOn(processes, "stopPid").mockReturnValue(false);
    const kill = process.kill.bind(process);
    let exit: ReturnType<typeof setTimeout> | undefined;
    const liveness = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid !== child.pid || signal !== 0) return kill(pid, signal);
      exit = setTimeout(() => child.emit("exit", 0, null), 100);
      throw Object.assign(new Error("No such process"), { code: "ESRCH" });
    });
    try {
      const result = await flyModule({
        dir: path.join(folder, "flight"),
        command: [process.execPath],
        cwd: folder,
        env: process.env,
        request: {
          version: 1,
          recording: { path: "take.mp4", real: path.join(folder, "take.mp4"), kind: "video", seconds: null, width: null, height: null },
          inputs: {},
          params: {},
          outputs: {},
          scratch: folder,
          cache: folder,
          models: folder,
          tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe", agent: null },
        },
        key: "take",
        adopt: null,
        signal: new AbortController().signal,
        timeoutMs: 5000,
        onLine: () => undefined,
        onSpawn: () => undefined,
      });

      expect(liveness).toHaveBeenCalledWith(child.pid, 0);
      expect(result).toMatchObject({ code: 0, signal: null, timedOut: false });
    } finally {
      clearTimeout(exit);
      liveness.mockRestore();
      stop.mockRestore();
      start.mockRestore();
    }
  });

  it("refuses to list a folder whose path goes through a file, where Windows says ENOENT and not ENOTDIR", async () => {
    const store = new Store(await makeStore());
    await store.writeJson("producers/p/review.json", {});
    await expect(store.list("producers/p/review.json/inside")).rejects.toThrow();
    expect(await store.list("producers/p/none")).toEqual([]);
  });

  it("checks the repo out with LF endings everywhere, so the schema, captions and licence read the same on Windows", async () => {
    const attributes = await readFile(path.join(import.meta.dirname, "..", "..", "..", ".gitattributes"), "utf8");
    expect(attributes).toMatch(/^\* text=auto eol=lf$/m);
  });

  it("gives each test file its own temp folder and home on Windows too, which reads TEMP, TMP and USERPROFILE", () => {
    expect(process.env.TEMP).toBe(tmpdir());
    expect(process.env.TMP).toBe(tmpdir());
    expect(process.env.USERPROFILE).toBe(homedir());
  });

  it("retries the store's save on Windows when a rename fails twice with EPERM and then succeeds (779)", async () => {
    const held = Object.assign(new Error("held by antivirus"), { code: "EPERM" });
    let jsonTries = 0;
    let textTries = 0;
    const store = new Store(await makeStore(), {
      platform: "win32",
      rename: async (from, to) => {
        if (to.endsWith("project.json") && ++jsonTries < 3) throw held;
        if (to.endsWith("notes.txt") && ++textTries < 3) throw held;
        await rename(from, to);
      },
    });

    await store.writeJson("compositions/first/project.json", { saved: true });
    expect(jsonTries).toBe(3);
    expect(await store.readJson("compositions/first/project.json")).toEqual({ saved: true });

    await store.writeText("compositions/first/notes.txt", "hello");
    expect(textTries).toBe(3);
    expect(await store.readText("compositions/first/notes.txt")).toBe("hello");
    expect(await store.list("compositions/first")).toEqual(["notes.txt", "project.json"]);
  });

  it("returns forward-slash paths from authored.ts, formats.ts and brought-in.ts when path.sep is a backslash (path.win32) (779)", async () => {
    const store = new Store(await makeStore());
    const producerRoot = await mkdtemp(path.join(tmpdir(), "hs-prod-"));
    const nested = path.join(producerRoot, "demos", "intro");
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, "index.html"), `<div id="root" data-composition-id="intro" data-width="1080" data-height="1920"></div>`);

    const producerOf = (id: string) =>
      id === "demo" ? { id, name: "Demo", path: producerRoot, adapter: "web", shotsDir: path.join(producerRoot, "shots"), module: null, settings: {} } : null;
    const files = new ProducerFiles(store);
    const compositions = new Compositions(store, producerOf, files);
    const io = new CompositionFolders(store, producerOf, files, "ffmpeg", (n) => compositions.read(n));

    await compositions.create({ name: "first", shots: [], width: 1080, height: 1920 });
    await compositions.addAuthored("first", {
      slot: "intro",
      seconds: 2,
      html: `<div id="intro-root" data-composition-id="intro" data-width="1080" data-height="1920">
        <script>window.__timelines["intro"] = gsap.timeline({ paused: true });</script>
      </div>`,
    });

    // Confirm path.win32.relative produces backslashes for nested paths before checking each module's output.
    expect(path.win32.relative(producerRoot, nested)).toContain("\\");

    const authored = await readHtml(io, "first", "intro", path.win32);
    expect(authored.file).toBe("compositions/intro.html");
    expect(authored.file).not.toContain("\\");

    const snap = await formatSnapshot(
      io,
      "first",
      "9x16",
      [1],
      async (_, __, out) => {
        const frame = path.join(out, "frame.png");
        await writeFile(frame, "frame");
        return [frame];
      },
      path.win32,
    );
    expect(snap.files).toEqual([expect.stringMatching(/^\.hyper\/snapshots\/9x16-[a-z0-9]+\/frame\.png$/)]);
    for (const f of snap.files) expect(f).not.toContain("\\");

    const brought = await importFrom(io, "demo", path.join("demos", "intro"), "brought", path.win32);
    expect(brought.source?.path).toBe("demos/intro");
    expect(brought.source?.path).not.toContain("\\");
  });
});
