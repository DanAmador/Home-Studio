import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerLinesRoutes } from "../src/lines-routes";

const rows = [
  { frame: 0, t: 0, action: "Open the details", action_key: "open-details:page", stepName: "Look" },
  { frame: 30, t: 1, beat: "Open the details", stepName: "Look" },
  { frame: 60, t: 2, action: "Press play", action_key: "press-play:page", stepName: "Play" },
  { frame: 120, t: 4, stepName: "Play" },
];
const dataJs = `window.__homestudioData["s"] = ${JSON.stringify({ fps: 30, rows })};`;

async function app() {
  const server = Fastify();
  const leaf = { slot: "s1", producer: "acme", shot: "motor/take-1", start: 10, seconds: 3, head: 1, rate: 1, path: undefined };
  registerLinesRoutes(server, {
    library: {} as never,
    store: { readText: async (rel: string) => (rel === "compositions/demo/shots/s1/data.js" ? dataJs : null) } as never,
    compositions: { read: async () => ({ shotsInOrder: [leaf] }) } as never,
    producerOf: (id: string) => (id === "acme" ? ({ shotsDir: "/nowhere" } as never) : null),
  });
  return server;
}

describe("the lines routes", () => {
  it("places a take's lines in the composition's seconds, keeping those inside the scene (head 1, plays 3 s)", async () => {
    const res = await (await app()).inject("/api/compositions/demo/script/lines?kinds=action,step");
    const lines = res.json().lines as { id: string; at: number; until: number; slot: string; kind: string }[];
    // Scene shows footage 1 to 4 at composition 10 to 13: the action at 0 s is cut off by the head, the one at 2 s is at 11.
    expect(lines.filter((l) => l.kind === "action").map((l) => [l.id, l.at, l.slot])).toEqual([["a1", 11, "s1"]]);
    expect(lines.filter((l) => l.kind === "step").map((l) => [l.id, l.at, l.until])).toEqual([["st0", 10, 11], ["st1", 11, 13]]);
  });

  it("serves a shot's own seconds on /api/lines, and says so when a file has no lines", async () => {
    const server = await app();
    // The producer's shot has nothing on disk here and no composition is asked, so it has none and says why.
    const none = (await server.inject("/api/lines?file=acme/motor/take-1")).json();
    expect(none.lines).toEqual([]);
    expect(none.note).toMatch(/neither a voice nor recorded actions/);
  });
});
