import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { BrandKit, CutRange, RenderRecord, RenderRequest } from "@homestudio/contract/api";
import { BrandError } from "../src/brands";
import { registerCuts, type CutsDeps } from "../src/compositions/cuts";
import { listed } from "../src/compositions/ranges";
import type { Ref } from "../src/workflows/nodes";
import { BUILTINS } from "../src/workflows/nodes/builtins";

/**
 * A cut's look (514): set on the range as one change, passed to its render, and a render of another look out of date. What the
 * render makes of it is render-range's (its test); a real render of a panel show copy is the ticket's report.
 */

const KIT = { id: "cellar-club", name: "Cellar Club" } as BrandKit;

describe("set_cut_look on a cut", () => {
  function fixture() {
    const ranges: CutRange[] = [{ id: "c1", name: "The bit", from: 10, to: 20, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } }];
    const labels: string[] = [];
    const compositions = {
      read: async () => ({ seconds: 60, formats: [{ id: "9x16" }], shotsInOrder: [], audio: { tracks: [], clips: [], files: [] } }),
      ranges: async () => ranges,
      changeRanges: async (_name: string, label: string | (() => string), change: (r: CutRange[]) => unknown) => {
        await change(ranges);
        labels.push(typeof label === "string" ? label : label());
      },
    };
    const brands = {
      read: async (id: string) => {
        if (id !== KIT.id) throw new BrandError(404, `No brand "${id}".`);
        return KIT;
      },
    };
    const rendered: RenderRequest[] = [];
    const deps = {
      compositions,
      store: { readJson: async () => null },
      rendersRoot: "/nowhere/renders",
      bits: { brands },
      render: async (request: RenderRequest) => {
        rendered.push(request);
        return [];
      },
    } as unknown as CutsDeps;
    const app = Fastify();
    registerCuts(app, deps);
    const post = (payload: unknown) => app.inject({ method: "POST", url: "/api/compositions/src/cuts/ranges/c1/look", payload: payload as never });
    const render = () => app.inject({ method: "POST", url: "/api/compositions/src/cuts/ranges/c1/render", payload: {} });
    return { ranges, labels, rendered, post, render };
  }

  it("puts the brand on the cut with no end card unless asked, its render dressed in it, and takes it off", async () => {
    const f = fixture();
    const res = await f.post({ brand: KIT.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(f.ranges[0]!.look).toEqual({ brand: KIT.id });
    expect(f.labels).toEqual(['cut "The bit" in the look of Cellar Club']);
    expect((res.json() as { ranges: { look?: unknown }[] }).ranges[0]!.look).toEqual({ brand: KIT.id });

    expect((await f.render()).statusCode).toBe(202);
    expect(f.rendered[0]!.range).toEqual({ from: 10, to: 20, look: { brand: KIT.id } });

    expect((await f.post({ brand: KIT.id, endSeconds: 4 })).statusCode).toBe(200);
    expect(f.ranges[0]!.look).toEqual({ brand: KIT.id, endSeconds: 4 });
    expect(f.labels.at(-1)).toBe('cut "The bit" in the look of Cellar Club with its end card');
    expect((await f.render()).statusCode).toBe(202);
    expect(f.rendered[1]!.range).toEqual({ from: 10, to: 20, look: { brand: KIT.id, endSeconds: 4 } });

    expect((await f.post({ brand: null })).statusCode).toBe(200);
    expect(f.ranges[0]!.look).toBeUndefined();
    expect(f.labels.at(-1)).toBe('cut "The bit" without a look');
  });

  it("refuses a brand there isn't, an end card under half a second or over ten, and no brand said", async () => {
    const f = fixture();
    expect((await f.post({ brand: "nope" })).statusCode).toBe(404);
    expect((await f.post({ brand: KIT.id, endSeconds: 0.2 })).statusCode).toBe(400);
    expect((await f.post({ brand: KIT.id, endSeconds: 11 })).statusCode).toBe(400);
    expect((await f.post({})).statusCode).toBe(400);
    expect(f.ranges[0]!.look).toBeUndefined();
    expect(f.labels).toEqual([]);
  });
});

describe("a cut's renders", () => {
  it("are out of date once its look changes", () => {
    const range: CutRange = { id: "c1", name: "Bit", from: 10, to: 20, state: "proposed", madeBy: { by: "person", at: "2026-11-08T00:00:00.000Z" } };
    const plain = { id: "plain", cut: "c1", range: { from: 10, to: 20 } } as unknown as RenderRecord;
    const dressed = { id: "dressed", cut: "c1", range: { from: 10, to: 20, look: { brand: KIT.id } } } as unknown as RenderRecord;
    const stale = (r: CutRange) => Object.fromEntries(listed([r], 60, [plain, dressed], [])[0]!.renders.map((x) => [x.render, x.stale ?? false]));
    expect(stale(range)).toEqual({ plain: false, dressed: true });
    expect(stale({ ...range, look: { brand: KIT.id } })).toEqual({ plain: true, dressed: false });
    expect(stale({ ...range, look: { brand: KIT.id, endSeconds: 4 } })).toEqual({ plain: true, dressed: true });
  });
});

describe("the Look step on a cut", () => {
  const node = BUILTINS.find((n) => n.id === "look")!;
  const cut: Ref = { kind: "cut", id: "c1", data: { source: "src" } };

  it("writes the cut's look with set_cut_look, a composition's with apply_look as before", () => {
    expect(node.version).toBe("1.4.0");
    expect(node.toolFor!({ cut })).toBe("set_cut_look");
    expect(node.args({ cut }, { brand: KIT.id, title: "T", performer: "P", call: "C", cards: false }, { run: "r", item: "i", workflow: "w" })).toEqual({ name: "src", id: "c1", brand: KIT.id, run: "r", item: "i", node: "look@1.4.0" });
    expect(node.args({ cut }, { brand: KIT.id, endSeconds: 4 }, undefined)).toEqual({ name: "src", id: "c1", brand: KIT.id, endSeconds: 4 });
    expect(node.args({ cut }, {}, undefined)).toBeNull();
    const composition: Ref = { kind: "composition", id: "x" };
    expect(node.toolFor!({ composition })).toBe("apply_look");
    expect(node.args({ composition }, { brand: KIT.id, title: "T" }, undefined)).toEqual({ name: "x", brand: KIT.id, title: "T" });
    expect(node.args({ composition }, { brand: KIT.id, endSeconds: 0 }, undefined)).toEqual({ name: "x", brand: KIT.id });
    expect(node.outputs(undefined, { cut }, async () => null)).toEqual({ cut });
  });
});
