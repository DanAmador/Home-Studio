import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogItem } from "@homestudio/contract/catalog";
import { Catalog } from "../src/catalog";
import { registerCatalog } from "../src/catalog-routes";
import { Stills, stillOfBlock, type MakeStill } from "../src/catalog-stills";

/**
 * A picture of a block the registry has none of (HomeStudio#135). Everything here runs on a stand-in for the
 * snapshot, so no test opens a browser; the real one, which installs a real block and takes it, is behind
 * HOMESTUDIO_CLI_TESTS like the catalog's.
 */

const block = (name: string): CatalogItem => ({ name, type: "block", title: name, description: "", tags: [], dimensions: { width: 1920, height: 1080 }, duration: 8 });
const FIXTURE: CatalogItem[] = [block("a"), block("b"), block("c"), { name: "agent-cursor", type: "component", title: "Agent cursor", description: "", tags: [] }];

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "stills-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
/** A snapshot that waits to be let go, so a test can see what the queue does while one is running. */
function held() {
  const made: string[] = [];
  const gates: (() => void)[] = [];
  const make: MakeStill = (item, out) =>
    new Promise<void>((resolve) => {
      made.push(item.name);
      gates.push(() => void writeFile(out, `picture of ${item.name}`).then(resolve));
    });
  return { made, make, release: async () => { gates.shift()!(); await settle(); } };
}

describe("a picture of a block", () => {
  it("is made when it is asked for, and then it is there", async () => {
    const stills = new Stills(dir, new Catalog(async () => FIXTURE), async (item, out) => void (await writeFile(out, `picture of ${item.name}`)));
    expect(await stills.ask("a")).toBe("making");
    // Written in its own time: a busy disk takes past any fixed wait.
    await vi.waitFor(async () => expect(await stills.ask("a")).toBe("ready"), { timeout: 5000 });
    expect(await readFile(stills.file("a"), "utf8")).toBe("picture of a");
  });

  it("is never made for a component or an item the registry does not have", async () => {
    const { made, make } = held();
    const stills = new Stills(dir, new Catalog(async () => FIXTURE), make);
    expect(await stills.ask("agent-cursor")).toBeNull();
    expect(await stills.ask("nothing")).toBeNull();
    expect(await stills.ask("../../etc")).toBeNull();
    await settle();
    expect(made).toEqual([]);
  });

  it("is made one at a time, the block asked about last first", async () => {
    let clock = 0;
    const { made, make, release } = held();
    const stills = new Stills(dir, new Catalog(async () => FIXTURE), make, () => clock);
    await stills.ask("a");
    await settle();
    clock = 1000;
    await stills.ask("b");
    clock = 2000;
    await stills.ask("c");
    await settle();
    expect(made).toEqual(["a"]);
    // The next one starts once the last picture is written, which a busy disk can take past `settle` to do.
    await release();
    await vi.waitFor(() => expect(made).toEqual(["a", "c"]), 5_000);
    await release();
    await vi.waitFor(() => expect(made).toEqual(["a", "c", "b"]), 5_000);
  });

  it("is not made for a tile that stopped asking: what nobody asked about lately is dropped", async () => {
    let clock = 0;
    const { made, make, release } = held();
    const stills = new Stills(dir, new Catalog(async () => FIXTURE), make, () => clock);
    await stills.ask("a");
    await settle();
    clock = 1000;
    await stills.ask("b");
    clock = 60_000;
    await release();
    expect(made).toEqual(["a"]);
  });

  it("is asked for twice and made once", async () => {
    const { made, make, release } = held();
    const stills = new Stills(dir, new Catalog(async () => FIXTURE), make);
    await stills.ask("a");
    await stills.ask("a");
    await settle();
    await release();
    await stills.ask("a");
    await settle();
    expect(made).toEqual(["a"]);
  });

  it("is told as none when it could not be made, and not tried again", async () => {
    let tries = 0;
    const stills = new Stills(dir, new Catalog(async () => FIXTURE), async () => {
      tries += 1;
      throw new Error("offline");
    });
    await stills.ask("a");
    await settle();
    expect(await stills.ask("a")).toBe("none");
    await settle();
    expect(tries).toBe(1);
    expect(await stat(stills.file("a")).catch(() => null)).toBeNull();
  });

  it("is kept from one run of the engine to the next", async () => {
    const make: MakeStill = async (item, out) => void (await writeFile(out, item.name));
    await new Stills(dir, new Catalog(async () => FIXTURE), make).ask("b");
    await vi.waitFor(() => stat(new Stills(dir, new Catalog(async () => FIXTURE), make).file("b")), { timeout: 5000 });
    expect(await new Stills(dir, new Catalog(async () => FIXTURE), async () => { throw new Error("must not run"); }).ask("b")).toBe("ready");
  });
});

describe("the routes of a block's picture", () => {
  const serve = async () => {
    const app = Fastify();
    registerCatalog(app, new Catalog(async () => FIXTURE), new Stills(dir, new Catalog(async () => FIXTURE), async (item, out) => void (await writeFile(out, `picture of ${item.name}`))));
    await app.ready();
    return app;
  };

  it("makes the picture, says so, and serves it as an image when it is there", async () => {
    const app = await serve();
    expect((await app.inject({ method: "GET", url: "/api/hyperframes/stills/a/picture" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/hyperframes/stills/a" })).json()).toEqual({ state: "making" });
    await vi.waitFor(async () => expect((await app.inject({ method: "POST", url: "/api/hyperframes/stills/a" })).json()).toEqual({ state: "ready" }), { timeout: 5000 });
    const picture = await app.inject({ method: "GET", url: "/api/hyperframes/stills/a/picture" });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers["content-type"]).toBe("image/jpeg");
    expect(picture.body).toBe("picture of a");
  });

  it("says 404 for a component, which is not given one", async () => {
    const app = await serve();
    const refused = await app.inject({ method: "POST", url: "/api/hyperframes/stills/agent-cursor" });
    expect(refused.statusCode).toBe(404);
    expect(refused.json().message).toContain("only a block is given a picture");
    expect((await app.inject({ method: "GET", url: "/api/hyperframes/stills/agent-cursor/picture" })).statusCode).toBe(404);
  });
});

const real = process.env.HOMESTUDIO_CLI_TESTS === "1";
describe.skipIf(!real)("with the pinned CLI", () => {
  it("installs a block in a folder of its own, takes it and leaves nothing behind", async () => {
    const { addWithCli } = await import("../src/hyperframes-items");
    const out = path.join(dir, "bar-chart-race.jpg");
    const took: number[] = [];
    for (let run = 0; run < 3; run++) {
      const before = Date.now();
      await stillOfBlock(addWithCli)({ ...block("bar-chart-race"), duration: 12 }, out);
      took.push(Date.now() - before);
    }
    console.log(`a still of bar-chart-race, add and snapshot and cut: ${took.join(", ")} ms`);
    expect([...(await readFile(out)).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect((await stat(out)).size).toBeGreaterThan(2000);
    console.log(`its picture is ${(await stat(out)).size} bytes`);
  }, 180_000);
});
