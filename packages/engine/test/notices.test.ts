import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The licence and the third-party notices, held to the code that really downloads each model and the engine's own dependencies. */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (f: string) => readFileSync(path.join(repo, f), "utf8");
const notices = read("THIRD_PARTY_NOTICES.md");

function pnpmLicensesProd(): Record<string, Array<{ name: string; versions: string[]; paths: string[] }>> {
  const realHome = userInfo().homedir;
  const env = { ...process.env, HOME: realHome, USERPROFILE: realHome };
  const own = process.env.npm_execpath;
  const out =
    own && /pnpm/i.test(own) && /\.c?js$/.test(own)
      ? execFileSync(process.execPath, [own, "licenses", "list", "--prod", "--json"], { cwd: repo, env, encoding: "utf8", maxBuffer: 16 << 20 })
      : execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], { cwd: repo, env, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 16 << 20 });
  return JSON.parse(out);
}

/** Every source file that fetches a model, as the engine and the prep modules ship them. */
const downloaders = [
  "packages/engine/src/compositions/parakeet.ts",
  "packages/engine/src/compositions/transcript.ts",
  "packages/prep-modules/audio-events-onnx/run.mjs",
  "packages/prep-modules/clean-sound-dpdfnet/run.mjs",
  "packages/prep-modules/people-boxes-onnx/run.mjs",
  "packages/prep-modules/speakers-sherpa/models.mjs",
];

/** Where each model comes from, read from the code: a Hugging Face repo, or a sherpa-onnx release tag. */
function origins(): string[] {
  const found = new Set<string>();
  for (const f of downloaders) {
    const src = read(f);
    for (const m of src.matchAll(/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve/g)) found.add(m[1]!);
    for (const m of src.matchAll(/const REPO = "([\w.-]+\/[\w.-]+)"/g)) found.add(m[1]!);
    for (const m of src.matchAll(/(?:releases\/download|\$\{RELEASES\})\/([\w-]+-models)\//g)) found.add(m[1]!);
  }
  return [...found].sort();
}

describe("the licence and the notices", () => {
  it("HomeStudio is MIT-licensed at the repo root and in every workspace package", () => {
    expect(read("LICENSE")).toMatch(/^MIT License\n\nCopyright \(c\) \d{4} /);
    expect(JSON.parse(read("package.json")).license).toBe("MIT");
    for (const dir of readdirSync(path.join(repo, "packages"), { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const pkgFile = path.join(repo, "packages", dir.name, "package.json");
      if (!existsSync(pkgFile)) continue;
      expect(JSON.parse(readFileSync(pkgFile, "utf8")).license, `packages/${dir.name}/package.json`).toBe("MIT");
    }
  });

  it("credits ffmpeg with a written offer of its source pointing at the repo's Issues", () => {
    expect(notices).toMatch(/## ffmpeg/);
    expect(notices).toMatch(/Written offer of source/);
    expect(notices).toMatch(/GPL-3\.0-or-later/);
    expect(notices).toContain("https://github.com/DanAmador/Home-Studio/issues");
  });

  it("names the origin of every model the code downloads, with a licence on its row", () => {
    const found = origins();
    expect(found.length).toBeGreaterThanOrEqual(6);
    for (const origin of found) {
      const row = notices.split("\n").find((l) => l.startsWith("|") && l.includes(origin));
      expect(row, `${origin} has no row in THIRD_PARTY_NOTICES.md`).toBeDefined();
      expect(row).toMatch(/\| (MIT|Apache-2\.0|CC-BY-4\.0) \|/);
    }
  });

  it("credits GSAP, mediabunny, libvips, Chrome and Parakeet with their licences", () => {
    expect(JSON.parse(read("packages/engine/package.json")).dependencies.gsap).toBeDefined();
    expect(notices).toMatch(/GSAP[\s\S]*gsap\.com\/standard-license/);
    expect(notices).toMatch(/mediabunny[\s\S]*MPL-2\.0/);
    expect(notices).toMatch(/libvips[\s\S]*LGPL-3\.0-or-later/);
    expect(notices).toMatch(/Chrome[\s\S]*BSD 3-clause/);
    expect(notices).toMatch(/Parakeet[\s\S]*CC-BY-4\.0/);
  });

  it("production npm packages carry no GPL licence and every Unknown package has a verified LICENSE file in notices", () => {
    const byLicense = pnpmLicensesProd();
    const gpl = Object.keys(byLicense).filter((k) => /\bGPL\b|(?<!L)GPL/i.test(k));
    expect(gpl).toEqual([]);
    for (const pkg of byLicense.Unknown ?? []) {
      const licPath = path.join(pkg.paths[0]!, "LICENSE");
      expect(existsSync(licPath), `${pkg.name} has no package.json license and no LICENSE file`).toBe(true);
      const text = readFileSync(licPath, "utf8");
      expect(text, `${pkg.name} LICENSE is not Apache-2.0`).toMatch(/Apache License[\s\S]*Version 2\.0/);
      expect(notices, `${pkg.name} is missing from THIRD_PARTY_NOTICES.md`).toContain(pkg.name);
    }
  });

  it("the README links both files", () => {
    const readme = read("README.md");
    expect(readme).toContain("](LICENSE)");
    expect(readme).toContain("](THIRD_PARTY_NOTICES.md)");
  });
});
