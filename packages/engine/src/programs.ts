import type { ProgramStatus } from "@homestudio/contract/api";
import type { Config } from "./config";
import { isPackaged } from "./program-root";
import { browserToUse } from "./render-browser";

/** Each program the studio needs: found or missing, and what to do about it. AI agents have a list of their own (`/api/agents`). */
export function programsOf(config: Pick<Config, "ffmpeg" | "ffmpegFrom">): ProgramStatus[] {
  return [
    config.ffmpegFrom === "missing"
      ? { id: "ffmpeg", name: "ffmpeg", ok: false, detail: "Not found. Re-download the HomeStudio package — ffmpeg comes inside it — and restart HomeStudio." }
      : { id: "ffmpeg", name: "ffmpeg", ok: true, detail: config.ffmpegFrom === "bundled" ? "Included with HomeStudio" : `${config.ffmpeg} (${config.ffmpegFrom})` },
    ...(isPackaged() ? [browserStatus()] : []),
  ];
}

/** What draws the exported videos. None on the computer is no reason to stop: the first export brings one. */
function browserStatus(): ProgramStatus {
  const found = browserToUse();
  const it = { id: "browser", name: "a browser to draw your exports" };
  return found ? { ...it, ok: true, detail: `${found.name}, already on this computer` } : { ...it, ok: false, detail: "Nothing to do: your first export downloads a small Chrome, about 120 MB, once." };
}
