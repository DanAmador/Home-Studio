import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Each test file gets its own home, so a default store (~/HomeStudio) never lands in the owner's real one.
process.env.HOME = realpathSync(mkdtempSync(path.join(tmpdir(), "homestudio-home-")));
// No test keeps the Mac awake.
process.env.HOMESTUDIO_KEEP_AWAKE = "off";
// And none is pointed at the owner's store or config by what their shell exported.
delete process.env.HOMESTUDIO_STORE;
delete process.env.HOMESTUDIO_CONFIG;
