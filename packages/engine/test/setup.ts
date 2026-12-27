import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inject, vi } from "vitest";

// Every temp folder goes in the run's (see global-setup.ts), which is removed when the run ends;
// children the engine starts inherit it too. Windows reads TEMP and TMP, not TMPDIR (764).
process.env.TMPDIR = process.env.TEMP = process.env.TMP = inject("runTmp");
// Each test file gets its own home, so a default store (~/HomeStudio) never lands in the owner's real one.
// Windows reads USERPROFILE, not HOME (764).
process.env.HOME = process.env.USERPROFILE = realpathSync(mkdtempSync(path.join(tmpdir(), "homestudio-home-")));
// With that home, git is the real one, not macOS's xcrun shim (see global-setup.ts): the engine finds git on PATH.
const realGit = inject("realGit");
if (realGit) {
  const bin = path.join(process.env.HOME, ".bin");
  mkdirSync(bin);
  symlinkSync(realGit, path.join(bin, "git"));
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
}
// No test keeps the Mac awake.
process.env.HOMESTUDIO_KEEP_AWAKE = "off";
// And none is pointed at the owner's store or config by what their shell exported.
delete process.env.HOMESTUDIO_STORE;
delete process.env.HOMESTUDIO_CONFIG;
// The plug-ins are the tests' own (758), not what the owner keeps beside the app: configurations of a made-up company and game.
process.env.HOMESTUDIO_PLUGINS = path.join(import.meta.dirname, "plugins");
// Nor its cache folder or a stand-in for the disk's free space (696): the cache is each test home's own.
delete process.env.HOMESTUDIO_CACHE;
delete process.env.HOMESTUDIO_FREE_BYTES;
// What a test waits for comes in milliseconds, but on a busy machine not always in the one second `waitFor` gives by itself.
const waitFor = vi.waitFor;
vi.waitFor = (callback, options) => waitFor(callback, typeof options === "number" ? options : { timeout: 10_000, ...options });
