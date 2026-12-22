import type { WebRecorder } from "@homestudio/contract/browser";

/** A recorder that only says what it was asked: where to start and the fixture's parameters. */
export default {
  async record(request) {
    return { state: "failed", message: JSON.stringify({ start: request.start ?? null, parameters: request.parameters ?? null }) };
  },
} satisfies WebRecorder;
