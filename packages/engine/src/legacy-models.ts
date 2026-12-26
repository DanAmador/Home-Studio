import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Model files the owner's Mac already holds in the places the program used before the store's one models folder: read once as a
 * fallback, by linking each into `models` when it is absent there, so nothing is downloaded twice. Nothing is moved, copied or deleted.
 * Each entry is [old folder, folder in `models` its entries go to].
 */
function oldPlaces(root: string): [string, string][] {
  const hf = path.join(homedir(), ".cache", "hyperframes");
  return [
    [path.join(root, ".homestudio", "cache", "models"), "."],
    [path.join(hf, "parakeet"), "."],
    [path.join(hf, "whisper", "models"), "whisper"],
    [path.join(homedir(), "HomeStudio-sets", "models"), "."],
  ];
}

/** Links a Whisper model kept in `models` to where HyperFrames' Whisper looks, so it doesn't fetch it a second time. A link that can't be made is passed over. */
export function lendWhisper(models: string, name: string): void {
  const theirs = path.join(homedir(), ".cache", "hyperframes", "whisper", "models");
  try {
    if (existsSync(path.join(theirs, name))) return;
    mkdirSync(theirs, { recursive: true });
    symlinkSync(path.join(models, "whisper", name), path.join(theirs, name));
  } catch {
    // It fetches its own, after the person agreed to this very download.
  }
}

/** Links what the old places hold into `models`; a place that is not there, or a link that cannot be made (no right to on Windows), is passed over. */
export function adoptLegacyModels(models: string, root: string): void {
  for (const [from, into] of oldPlaces(root)) {
    try {
      if (!existsSync(from) || path.resolve(from) === path.resolve(models)) continue;
      const to = path.join(models, into);
      for (const name of readdirSync(from)) {
        if (name.startsWith(".") || name.endsWith(".part") || existsSync(path.join(to, name))) continue;
        mkdirSync(to, { recursive: true });
        symlinkSync(path.join(from, name), path.join(to, name));
      }
    } catch {
      // A fallback only: the model is fetched when it is missing.
    }
  }
}
