import type { ProgramStatus } from "@homestudio/contract/api";
import type { Config } from "./config";

/** Each program the studio needs: found or missing, and what to do about it. AI agents have a list of their own (`/api/agents`). */
export function programsOf(config: Pick<Config, "ffmpeg" | "ffmpegFrom">): ProgramStatus[] {
  return [
    config.ffmpegFrom === "missing"
      ? { id: "ffmpeg", name: "ffmpeg", ok: false, detail: "Not found. Re-download the HomeStudio package — ffmpeg comes inside it — and restart HomeStudio." }
      : { id: "ffmpeg", name: "ffmpeg", ok: true, detail: config.ffmpegFrom === "bundled" ? "Included with HomeStudio" : `${config.ffmpeg} (${config.ffmpegFrom})` },
  ];
}
