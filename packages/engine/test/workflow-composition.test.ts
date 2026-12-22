import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Workflow } from "@homestudio/contract/api";
import { Store } from "../src/store";
import { Conductor } from "../src/workflows/conductor";
import { EventHub } from "../src/events";
import type { CallTool, Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";
import { type BitsEngine, REC, startBits } from "./bits-fixtures";

/** The Composition node (workflows map, ticket 285), on a throwaway store: a source by name, and a template that makes one new composition per recording. */

const card = `<template id="chapter">
  <style>#chapter-root { position: absolute; inset: 0; background: #101418; color: #fff; }</style>
  <div id="chapter-root" data-composition-id="chapter" data-width="1080" data-height="1920"><h2 id="chapter-words">Intro</h2></div>
  <script>window.__timelines["chapter"] = gsap.timeline({ paused: true });</script>
</template>`;

describe("the composition node", () => {
  let b: BitsEngine;
  beforeAll(async () => {
    b = await startBits();
  });
  afterAll(() => b.close());
  const call: CallTool = async (name, args) => {
    const tool = b.engine.operations.tools(true).find((t) => t.name === name)!;
    const { status, body } = await tool.call(args, "localhost:80");
    if (status >= 300) throw new Error(`${name} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const node = BUILTINS.find((n) => n.id === "composition")!;
  const ctx = { call, ask: null, file: async () => "" };
  const tl = async (name: string) => (await call("timeline", { name })) as { scenes: { slot: string; recording?: string; start: number }[]; audio: { tracks: { clips: { id: string; recording?: string; start: number }[] }[] } };
  const rec: Ref = { kind: "recording", id: REC };

  it("makes an existing composition by name, and refuses one there isn't", async () => {
    await call("create_composition", { name: "tpl", shots: [], width: 1080, height: 1920 });
    expect(await node.run!({}, { composition: "tpl" }, ctx)).toEqual({ composition: { kind: "composition", id: "tpl" } });
    await expect(node.run!({}, { composition: "nope" }, ctx)).rejects.toThrow();
  });

  it("makes a new composition per recording shaped like the template, which stays as it was, each change Undo-able", async () => {
    await call("add_authored_scene", { name: "tpl", slot: "chapter", html: card, seconds: 2 });
    await call("add_recording", { name: "tpl", recording: REC });
    await call("add_authored_scene", { name: "tpl", slot: "outro", html: card.replaceAll("chapter", "outro"), seconds: 1 });
    const head = async (n: string) => ((await b.call("GET", `/api/compositions/${n}`)).json() as { history?: { head: string | null } }).history?.head;
    const shape = JSON.stringify(await tl("tpl"));
    const tplHead = await head("tpl");

    const made = await node.run!({ recording: rec }, { composition: "tpl" }, ctx);
    const again = await node.run!({ recording: rec }, { composition: "tpl" }, ctx);
    const out = (r: Awaited<ReturnType<NonNullable<typeof node.run>>>) => r.composition as Ref;
    expect([out(made).id, out(again).id]).toEqual(["tpl-set", "tpl-set-2"]);
    expect(out(made).data).toEqual({ template: "tpl", recording: REC });

    const scenes = (await tl("tpl-set")).scenes;
    // The card, the recording and the outro, in the template's order; the voice plays with the recording's scene.
    expect(scenes.map((s) => s.slot)).toEqual(["chapter", "set", "outro"]);
    expect(scenes[1]!.recording).toBe(REC);
    const voices = (await tl("tpl-set")).audio.tracks.flatMap((t) => t.clips).filter((c) => c.recording === REC);
    expect(voices).toHaveLength(1);
    expect(voices[0]!.start).toBeCloseTo(scenes[1]!.start, 2);
    // The template is as it was.
    expect(JSON.stringify(await tl("tpl"))).toBe(shape);
    expect(await head("tpl")).toBe(tplHead);

    // Each change of the new composition is Undo-able: the recording goes back out.
    await call("undo", { name: "tpl-set" });
    expect(JSON.stringify(await tl("tpl"))).toBe(shape);
  }, 150_000);

  it("runs in a workflow: one composition per recording sent, the template unchanged", async () => {
    const conductor = new Conductor({ store: new Store(b.store), nodes: () => BUILTINS, call, hub: new EventHub(), job: async () => null, cancelJob: () => undefined, exists: () => false, compositionHead: async () => null });
    const flow: Workflow = { id: "tpl-flow", name: "Template", inputs: { recording: "recording" }, nodes: [{ id: "make", node: "composition", from: { recording: "recording" }, params: { composition: "tpl" } }] };
    const run = await conductor.run(flow, { input: { recording: [rec] } });
    for (let i = 0; i < 300; i++) {
      const r = (await conductor.get(run.id))!;
      if (r.state !== "running") {
        expect(r.state, JSON.stringify(r.items.map((x) => [x.id, x.state, x.error]))).toBe("done");
        expect((r.items.find((x) => x.id.startsWith("make"))!.outputs?.composition as Ref).data).toMatchObject({ template: "tpl" });
        return;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("never ended");
  });
});
