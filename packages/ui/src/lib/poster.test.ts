import { describe, expect, it } from "vitest";
import { makePosters, readCache, writeCache, type PosterCache } from "./poster";

/** A grab that waits until the test lets it go, so what runs at once can be counted. */
function held() {
  const open: { src: string; at: number; done: (url: string | null) => void }[] = [];
  const grab = (src: string, at: number) => new Promise<string | null>((done) => open.push({ src, at, done }));
  return { grab, open };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("makePosters", () => {
  it("takes each source's frame once, however often it's asked", async () => {
    const { grab, open } = held();
    const posters = makePosters(grab);
    const a = posters.get("a.mp4");
    const b = posters.get("a.mp4");
    expect(open).toHaveLength(1);
    open[0]!.done("blob:a");
    expect(await a).toBe("blob:a");
    expect(await b).toBe("blob:a");
    expect(posters.peek("a.mp4")).toBe("blob:a");
    await posters.get("a.mp4");
    expect(open).toHaveLength(1);
  });

  it("takes at most `limit` frames at once and the next as one finishes", async () => {
    const { grab, open } = held();
    const posters = makePosters(grab, 2);
    for (const s of ["a", "b", "c", "d"]) void posters.get(s);
    expect(open.map((o) => o.src)).toEqual(["a", "b"]);
    open[0]!.done("blob:a");
    await tick();
    expect(open.map((o) => o.src)).toEqual(["a", "b", "c"]);
    open[1]!.done(null);
    await tick();
    expect(open.map((o) => o.src)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps a frame that couldn't be taken as null, and asks no more for it", async () => {
    const posters = makePosters(async () => {
      throw new Error("no codec");
    });
    expect(posters.peek("x.mp4")).toBeUndefined();
    expect(await posters.get("x.mp4")).toBeNull();
    expect(posters.peek("x.mp4")).toBeNull();
  });

  it("peeks only what is already kept without starting a grab until asked", async () => {
    const { grab, open } = held();
    const posters = makePosters(grab, 4, Promise.resolve(new Map([["kept.mp4", "blob:kept"]])));
    await tick();
    expect(posters.peek("kept.mp4")).toBe("blob:kept");
    expect(posters.peek("cold.mp4")).toBeUndefined();
    expect(open).toHaveLength(0);
    const p = posters.get("cold.mp4");
    expect(open).toHaveLength(1);
    open[0]!.done("blob:cold");
    expect(await p).toBe("blob:cold");
  });
});

/** A Cache Storage with only what the posters use, keyed by the request's URL. */
function fakeCache(): PosterCache {
  const kept = new Map<string, Response>();
  return {
    keys: async () => [...kept.keys()].map((u) => new Request(`http://x/${u}`)),
    match: async (req) => kept.get(new URL((req as Request).url).pathname.slice(1))?.clone(),
    put: async (req, res) => void kept.set(String(req), res),
  };
}

describe("persisted posters", () => {
  it("reads back what was written, by the source it was taken from", async () => {
    const cache = fakeCache();
    await writeCache(cache, "a.mp4", new Blob(["jpeg"], { type: "image/jpeg" }));
    const kept = await readCache(cache, (b) => `blob:${b.size}`);
    expect([...kept]).toEqual([["a.mp4", "blob:4"]]);
  });

  it("peeks a kept frame as soon as it's read, and never grabs it again", async () => {
    const { grab, open } = held();
    const posters = makePosters(grab, 4, Promise.resolve(new Map([["a.mp4", "blob:kept"]])));
    const a = posters.get("a.mp4");
    const b = posters.get("b.mp4");
    expect(await a).toBe("blob:kept");
    expect(posters.peek("a.mp4")).toBe("blob:kept");
    await tick();
    expect(open.map((o) => o.src)).toEqual(["b.mp4"]);
    open[0]!.done("blob:b");
    expect(await b).toBe("blob:b");
  });

  it("falls back to grabbing when the cache can't be read", async () => {
    const { grab, open } = held();
    const posters = makePosters(grab, 4, Promise.reject(new Error("private window")));
    void posters.get("a.mp4");
    await tick();
    expect(open.map((o) => o.src)).toEqual(["a.mp4"]);
  });
});

describe("the poster cache's limit", () => {
  it("lets go of the least recently used frame past `keep`, revoking its URL", async () => {
    const { grab, open } = held();
    const released: string[] = [];
    const posters = makePosters(grab, 8, undefined, 2, (u) => released.push(u));
    for (const s of ["a", "b", "c"]) void posters.get(s);
    open[0]!.done("blob:a");
    open[1]!.done("blob:b");
    await tick();
    posters.peek("a"); // a is now newer than b
    open[2]!.done("blob:c");
    await tick();
    expect(released).toEqual(["blob:b"]);
    expect(posters.peek("b")).toBeUndefined();
    expect(posters.peek("a")).toBe("blob:a");
  });

  it("keys a frame by the file's stamp, so a replaced file is taken again", async () => {
    const { grab, open } = held();
    const posters = makePosters(grab);
    void posters.get("a.mp4", 0.4, 1);
    open[0]!.done("blob:old");
    await tick();
    void posters.get("a.mp4", 0.4, 2);
    expect(open).toHaveLength(2);
    expect(posters.peek("a.mp4", 1)).toBe("blob:old");
    expect(posters.peek("a.mp4", 2)).toBeUndefined();
  });

  it("holds 1,500 shots' frames to the limit, however many are scrolled past", async () => {
    const posters = makePosters((src) => Promise.resolve(`blob:${src}`), 4, undefined, 300, () => {});
    for (let round = 0; round < 2; round++) for (let i = 0; i < 1500; i++) await posters.get(`s${i}.mp4`);
    let held = 0;
    for (let i = 0; i < 1500; i++) if (posters.peek(`s${i}.mp4`) !== undefined) held++;
    expect(held).toBe(300);
  });

  it("drops the oldest frames from the Cache Storage past `keep`", async () => {
    const store = new Map<string, Response>();
    const cache = {
      keys: async () => [...store.keys()].map((k) => new Request(`http://x/${k}`)),
      match: async () => undefined,
      put: async (k: string, r: Response) => void store.set(k, r),
      delete: async (r: Request) => store.delete(new URL(r.url).pathname.slice(1)),
    };
    for (const k of ["a", "b", "c", "d"]) await writeCache(cache as never, k, new Blob(["x"]), 2);
    expect([...store.keys()]).toEqual(["c", "d"]);
  });
});
