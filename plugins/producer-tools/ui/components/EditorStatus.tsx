import type { ProducerStatus } from "@homestudio/contract/api";

export const REFUSAL_WORDS: Record<string, string> = {
  busy: "Busy",
  filming: "Filming",
  halted: "Filming halted",
  not_ready: "Not ready",
};

/** A busy producer's detail says what it is doing ("The Editor is in Play mode."); short ones make a better label than "Busy". */
const SHORT_DETAIL = 32;

export function describeStatus(s: ProducerStatus): { label: string; tone: "ok" | "wait" | "off" } {
  if (s.state === "ready") return { label: s.details.port ? `Ready · :${s.details.port}` : "Ready", tone: "ok" };
  if (s.state === "offline") return { label: "Offline", tone: "off" };
  const detail = s.detail?.replace(/\.$/, "");
  if (s.refusal === "busy" && detail && detail.length <= SHORT_DETAIL) return { label: detail, tone: "wait" };
  return { label: REFUSAL_WORDS[s.refusal ?? "not_ready"] ?? "Busy", tone: "wait" };
}
