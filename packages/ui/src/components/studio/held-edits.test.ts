import { describe, expect, it, vi } from "vitest";
import { heldEdits } from "./held-edits";

/** Edits to footage inside an authored scene, held until it's filmed again: kept in this browser, so a reload keeps them (spec Goal 16). */

const memory = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const KEY = "tour/open/footage:t:trail/open/trail/open";

describe("edits held for footage inside an authored scene", () => {
  it("are kept across a reload of the page", () => {
    const storage = memory();
    heldEdits(storage).set(KEY, { seconds: 3 });
    expect(heldEdits(storage).get(KEY)).toEqual({ seconds: 3 });
  });

  it("go when they're put back or filmed", () => {
    const storage = memory();
    const held = heldEdits(storage);
    held.set(KEY, { seconds: 3 });
    held.set(KEY, undefined);
    expect(heldEdits(storage).get(KEY)).toBeUndefined();
    expect(storage.m.size).toBe(0);
  });

  it("read as the same object until they change, as React's store wants, and tell who listens", () => {
    const held = heldEdits(memory());
    const heard = vi.fn();
    const stop = held.subscribe(heard);
    held.set(KEY, { seconds: 3 });
    expect(held.get(KEY)).toBe(held.get(KEY));
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    held.set(KEY, { seconds: 4 });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("stay for the page's life when storage refuses them, and ignore what isn't edits", () => {
    const refusing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    const held = heldEdits(refusing);
    held.set(KEY, { seconds: 3 });
    expect(held.get(KEY)).toEqual({ seconds: 3 });
    const junk = memory();
    junk.m.set(`homestudio.held-edits:${KEY}`, "[1,2]");
    junk.m.set("homestudio.held-edits:other", "not json");
    expect(heldEdits(junk).get(KEY)).toBeUndefined();
    expect(heldEdits(junk).get("other")).toBeUndefined();
    expect(heldEdits(null).get(KEY)).toBeUndefined();
  });
});
