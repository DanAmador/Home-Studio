import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** Windows has no unzip; its own tar reads a zip, and fails on a wrong CRC as it unpacks (764). */
const TAR = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

/** What unzip makes of the bytes: `-t` tests every CRC, `-Z1` lists the names, `-p` prints one file. */
export async function unzipped(bytes: Buffer, args: ["-t"] | ["-Z1"] | ["-p"], ...names: string[]): Promise<Buffer> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "homestudio-zip-")));
  const file = path.join(dir, "test.zip");
  await writeFile(file, bytes);
  const o = { maxBuffer: 1 << 28 };
  if (process.platform !== "win32") return execFileSync("unzip", [...args, file, ...names], o);
  const out = execFileSync(TAR, [args[0] === "-Z1" ? "-tf" : "-xOf", file, ...names], o);
  return args[0] === "-t" ? Buffer.from("No errors detected in compressed data") : out;
}
