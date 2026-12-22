import { runFile } from "../processes";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { totalmem } from "node:os";
import path from "node:path";
import type { StepNeeds } from "@homestudio/contract/api";
import type { PrepModuleManifest, PrepRequirements } from "@homestudio/contract/prep";

/** What a module's `requires` is asked of: this machine, or a stand-in a test gives. */
export interface Machine {
  platform: string;
  arch: string;
  memoryGB: number;
  /** Whether a program is on PATH or in the tool folders. */
  hasBinary(name: string): Promise<boolean>;
  /** Whether `nvidia-smi` answers. */
  hasCuda(): Promise<boolean>;
  env(name: string): string | undefined;
  /** Runs a module's own `check` in its folder: it answers `{ ok, detail? }` as JSON within 10 s. */
  check(command: string[], cwd: string): Promise<{ ok: boolean; detail?: string }>;
}

const exists = (file: string) => access(file, constants.X_OK).then(() => true, () => false);

/** This machine: `process.platform` and `arch`, `os.totalmem`, PATH (and `toolFolders`) for programs, `nvidia-smi` for CUDA. */
export function thisMachine(toolFolders: string[] = []): Machine {
  const found = new Map<string, Promise<boolean>>();
  let cuda: Promise<boolean> | null = null;
  return {
    platform: process.platform,
    arch: process.arch,
    memoryGB: totalmem() / 1024 ** 3,
    hasBinary: (name) => {
      const known = found.get(name);
      if (known) return known;
      const folders = [...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean), ...toolFolders];
      const lookup = (async () => {
        const names = process.platform === "win32" ? [name, `${name}.exe`] : [name];
        for (const folder of folders) for (const n of names) if (await exists(path.join(folder, n))) return true;
        return false;
      })();
      found.set(name, lookup);
      return lookup;
    },
    hasCuda: () =>
      (cuda ??= new Promise<boolean>((resolve) => runFile("nvidia-smi", ["-L"], { timeout: 5000 }, (error) => resolve(!error)))),
    env: (name) => process.env[name],
    check: (command, cwd) =>
      new Promise((resolve) =>
        runFile(command[0]!, command.slice(1), { cwd, timeout: 10_000 }, (error, stdout) => {
          if (error) return resolve({ ok: false, detail: `its check failed: ${error.message.split("\n")[0]}` });
          try {
            const answer = JSON.parse(stdout) as { ok?: unknown; detail?: unknown };
            resolve({ ok: answer.ok === true, ...(typeof answer.detail === "string" ? { detail: answer.detail } : {}) });
          } catch {
            resolve({ ok: false, detail: "its check didn't answer JSON" });
          }
        }),
      ),
  };
}

/** Whether DirectX 12's DirectML is here: any Windows on x64 or arm64 carries it, whatever card (onnxruntime-node's Windows build has `dml`). Whether a card answers is the session's to find; the module says which provider ran. */
export const hasDirectML = (m: Pick<Machine, "platform" | "arch">): boolean => m.platform === "win32" && (m.arch === "x64" || m.arch === "arm64");

/** "darwin arm64, metal", "win32 x64, directml": what the machine is, for a `why` that says where a module was chosen. */
export const describeMachine = (m: Machine): string =>
  m.platform === "darwin" && m.arch === "arm64" ? "darwin arm64, metal" : hasDirectML(m) ? `${m.platform} ${m.arch}, directml` : `${m.platform} ${m.arch}`;

/** Whether a module's requirements hold here, and if not the first one that doesn't, in words. `check` runs last. */
export async function runsHere(requires: PrepRequirements, m: Machine, dir: string): Promise<{ ok: true } | { ok: false; why: string }> {
  if (requires.os && !requires.os.includes(m.platform as never)) return { ok: false, why: `needs ${requires.os.join(" or ")}, this is ${m.platform}` };
  if (requires.arch && !requires.arch.includes(m.arch as never)) return { ok: false, why: `needs ${requires.arch.join(" or ")}, this is ${m.arch}` };
  if (requires.gpu) {
    const metal = m.platform === "darwin" && m.arch === "arm64";
    const has = (g: string) => (g === "metal" ? metal : g === "directml" ? hasDirectML(m) : m.hasCuda());
    let any = false;
    for (const g of requires.gpu) if (await has(g)) any = true;
    if (!any) return { ok: false, why: `needs ${requires.gpu.join(" or ")}, which this machine hasn't` };
  }
  for (const name of requires.binaries ?? []) if (!(await m.hasBinary(name))) return { ok: false, why: `needs "${name}" on PATH` };
  for (const name of requires.env ?? []) if (!m.env(name)) return { ok: false, why: `needs the environment variable ${name}` };
  if (requires.memoryGB !== undefined && m.memoryGB < requires.memoryGB) return { ok: false, why: `needs ${requires.memoryGB} GB of memory, this has ${Math.floor(m.memoryGB)}` };
  if (requires.check?.length) {
    const answer = await m.check(requires.check, dir);
    if (!answer.ok) return { ok: false, why: answer.detail ?? "its own check said no" };
  }
  return { ok: true };
}

/** Whether a workflow step can run here (561): its `needs` read as a module's `requires`, the first thing this machine lacks in words. `tracks` never make it unavailable: `without` says what it does instead. */
export async function stepRunsHere(needs: StepNeeds | undefined, m: Machine): Promise<{ ok: true } | { ok: false; why: string }> {
  if (!needs) return { ok: true };
  const asked = await runsHere({ ...(needs.os ? { os: needs.os } : {}), ...(needs.gpu ? { gpu: needs.gpu } : {}), ...(needs.programs ? { binaries: needs.programs } : {}) }, m, "");
  if (!asked.ok && needs.models?.length) return { ok: false, why: `${asked.why} (it runs ${needs.models.join(", ")})` };
  return asked;
}

/** Whether a manifest's step is *heavy* (ticket 155): it needs a GPU or 4 GB or more, so it waits while a render or film runs. */
export const isHeavy = (manifest: PrepModuleManifest): boolean => (manifest.requires.gpu?.length ?? 0) > 0 || (manifest.requires.memoryGB ?? 0) >= 4;
