import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Each test file gets its own home, so a default store (~/HomeStudio) never lands in the owner's real one.
// Windows reads USERPROFILE, not HOME (764).
process.env.HOME = process.env.USERPROFILE = realpathSync(mkdtempSync(path.join(tmpdir(), "homestudio-home-")));
// No test keeps the Mac awake.
process.env.HOMESTUDIO_KEEP_AWAKE = "off";
// And none is pointed at the owner's store or config by what their shell exported.
delete process.env.HOMESTUDIO_STORE;
delete process.env.HOMESTUDIO_CONFIG;
// Nor its cache folder or a stand-in for the disk's free space (696): the cache is each test home's own.
delete process.env.HOMESTUDIO_CACHE;
delete process.env.HOMESTUDIO_FREE_BYTES;
