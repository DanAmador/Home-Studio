import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** What unzip makes of the bytes: `-t` tests every CRC, `-p` prints one file. */
export async function unzipped(bytes: Buffer, args: string[], ...names: string[]): Promise<Buffer> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-zip-")));
  const file = path.join(dir, "test.zip");
  await writeFile(file, bytes);
  return execFileSync(UNZIP, [...args, file, ...names], { maxBuffer: 1 << 28 });
}

/** Windows has no unzip on its PATH; Git for Windows, which the runner has, brings one (764). */
const GIT_UNZIP = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "usr", "bin", "unzip.exe");
const UNZIP = process.platform === "win32" && existsSync(GIT_UNZIP) ? GIT_UNZIP : "unzip";
