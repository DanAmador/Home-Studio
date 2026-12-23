import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { programRoot } from "../program-root";

/** Which ffmpeg the engine runs, its ffprobe, and where they came from. */
export interface MediaTools {
  ffmpeg: string;
  ffprobe: string;
  from: "setting" | "bundled" | "path" | "missing";
}

const isFile = (p: string) => statSync(p, { throwIfNoEntry: false })?.isFile() === true;

/** A program's file names on this system: `name` on Mac and Linux, `name` with each PATHEXT ending on Windows. */
function namesOf(name: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform !== "win32" || path.extname(name)) return [name];
  const exts = (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean).map((e) => e.toLowerCase());
  return exts.map((e) => `${name}${e}`);
}

/** A program on the PATH, as a full path, or null. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  for (const dir of dirs) for (const n of namesOf(name, platform, env)) if (isFile(path.join(dir, n))) return path.join(dir, n);
  return null;
}

/** The ffprobe that goes with `ffmpeg`: the one beside it, else the PATH's. */
export function ffprobeOf(ffmpeg: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const next = beside(ffmpeg, "ffprobe");
  return path.isAbsolute(ffmpeg) && isFile(next) ? next : onPath("ffprobe", env, platform) ?? "ffprobe";
}

/** The tools for a caller handed no config's (a test, a standalone module): `findMedia` from HomeStudio's own folder, looked up once. */
let host: MediaTools | null = null;
export const hostMedia = (): MediaTools => (host ??= findMedia(programRoot()));

/** A program beside `file` (ffprobe beside the ffmpeg that won), with the same ending. */
function beside(file: string, name: string): string {
  return path.join(path.dirname(file), `${name}${path.extname(file)}`);
}

/**
 * Where ffmpeg comes from (leans-on-packages 451), in order: the `HOMESTUDIO_FFMPEG` setting; ffmpeg bundled beside
 * the app in `vendor/ffmpeg/<platform>-<arch>/`; the PATH, looked up once to a full path. ffprobe is taken from beside
 * whichever ffmpeg won, else the PATH. The setting wins over the bundle: it is written on purpose (the tests point it
 * at a missing ffmpeg), while a stray ffmpeg can only come from the PATH, which is last. Nothing found keeps the bare
 * names, so the first run fails and says which program is missing, as before.
 */
export function findMedia(root: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, arch: string = process.arch): MediaTools {
  const exe = platform === "win32" ? ".exe" : "";
  const probeFor = (ffmpeg: string) => ffprobeOf(ffmpeg, env, platform);
  const set = env.HOMESTUDIO_FFMPEG;
  if (set) {
    const ffmpeg = set.includes("/") || set.includes("\\") ? set : onPath(set, env, platform) ?? set;
    return { ffmpeg, ffprobe: probeFor(ffmpeg), from: "setting" };
  }
  const bundled = path.join(root, "vendor", "ffmpeg", `${platform}-${arch}`, `ffmpeg${exe}`);
  if (existsSync(bundled)) return { ffmpeg: bundled, ffprobe: probeFor(bundled), from: "bundled" };
  const found = onPath("ffmpeg", env, platform);
  if (found) return { ffmpeg: found, ffprobe: probeFor(found), from: "path" };
  return { ffmpeg: "ffmpeg", ffprobe: "ffprobe", from: "missing" };
}

/** A browser HyperFrames can draw with, already on this computer. */
export interface InstalledBrowser {
  name: string;
  file: string;
}

/**
 * The Chrome installed on this computer, else on Windows the Edge that comes with it; null when there is neither. The
 * downloads carry no browser of their own: without one of these, HyperFrames downloads a small Chrome with the first render.
 */
export function installedBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, there: (file: string) => boolean = isFile): InstalledBrowser | null {
  const places: InstalledBrowser[] = [];
  if (platform === "darwin") {
    for (const root of [...(env.HOME ? [path.posix.join(env.HOME, "Applications")] : []), "/Applications"]) places.push({ name: "Google Chrome", file: `${root}/Google Chrome.app/Contents/MacOS/Google Chrome` });
  } else if (platform === "win32") {
    const roots = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter((root): root is string => Boolean(root));
    for (const root of roots) places.push({ name: "Google Chrome", file: path.win32.join(root, "Google", "Chrome", "Application", "chrome.exe") });
    for (const root of roots) places.push({ name: "Microsoft Edge", file: path.win32.join(root, "Microsoft", "Edge", "Application", "msedge.exe") });
  }
  return places.find(({ file }) => there(file)) ?? null;
}
