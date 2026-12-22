import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";

/**
 * Chromium's switches for filming: no smooth scrolling or scrollbars, sRGB, and WebGL in software
 * where there is no GPU.
 */
const ARGS = ["--disable-smooth-scrolling", "--hide-scrollbars", "--force-color-profile=srgb", "--enable-unsafe-swiftshader"];

const missing = (error: unknown) => error instanceof Error && /Executable doesn't exist|browserType\.launch.*install/s.test(error.message);

/**
 * Playwright's headless Chromium, the one this package's playwright-core pins. `pnpm install`
 * fetches it (this package's postinstall); if it isn't there anyway (a cleared cache, an offline
 * install), the first film fetches it, saying so through `onPhase`. A web producer installs nothing.
 */
export async function launchChromium(onPhase?: (phase: string) => void): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true, args: ARGS });
  } catch (error) {
    if (!missing(error)) throw error;
  }
  onPhase?.("Getting Chromium for HomeStudio (once, about 100 MB)");
  await installChromium();
  return chromium.launch({ headless: true, args: ARGS });
}

/** Runs playwright-core's own installer for its headless shell. */
export async function installChromium(): Promise<void> {
  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "cli.js");
  const child = spawn(process.execPath, [cli, "install", "--only-shell", "chromium"], { stdio: ["ignore", "inherit", "pipe"] });
  const said: string[] = [];
  child.stderr.on("data", (d: Buffer) => said.push(d.toString()));
  const [code] = await once(child, "exit");
  if (code !== 0) throw new Error(`Couldn't get Chromium for HomeStudio: ${said.join("").trim().split("\n").slice(-2).join(" ")}`);
}
