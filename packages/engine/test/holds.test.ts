import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Hold } from "@homestudio/contract/api";
import { Holds } from "../src/holds";
import { Store } from "../src/store";
import { makeStore } from "./fixtures";

const at = () => new Date("2026-10-05T10:00:00.000Z");

async function holdsIn(root?: string) {
  const store = new Store(root ?? (await makeStore()));
  await store.ensure();
  const events: [string, Hold | null][] = [];
  const holds = new Holds(store, (p, h) => events.push([p, h]), at);
  return { store, holds, events };
}

describe("Holds", () => {
  it("puts a producer on hold and off again, announcing each change once", async () => {
    const { holds, events } = await holdsIn();
    holds.set("arcade", "owner", null);
    holds.set("arcade", "owner", null);
    expect(holds.isHeld("arcade")).toBe(true);
    holds.clear("arcade");
    holds.clear("arcade");
    expect(holds.isHeld("arcade")).toBe(false);
    expect(events.map(([p, h]) => `${p}:${h?.reason ?? "off"}`)).toEqual(["arcade:owner", "arcade:off"]);
  });

  it("lets a halt replace the owner's switch, never the other way round, so the reason for a halt stays shown", async () => {
    const { holds } = await holdsIn();
    holds.set("arcade", "owner", null);
    holds.set("arcade", "halted", "The scene's camera is missing.");
    holds.set("arcade", "owner", null);
    expect(holds.get("arcade")).toEqual({ producer: "arcade", reason: "halted", detail: "The scene's camera is missing.", since: at().toISOString() });
  });

  it("keeps the holds in queue/holds.json, so the next engine still has them for the producers it knows", async () => {
    const { store, holds } = await holdsIn();
    holds.set("arcade", "halted", "Halted.");
    holds.set("gone", "owner", null);
    await holds.flush();
    expect(JSON.parse(await readFile(path.join(store.root, "queue", "holds.json"), "utf8"))).toMatchObject({ version: 1, holds: [{ producer: "arcade" }, { producer: "gone" }] });

    const next = await holdsIn(store.root);
    await next.holds.load(new Set(["arcade"]));
    expect([next.holds.get("arcade")?.reason, next.holds.isHeld("gone")]).toEqual(["halted", false]);
  });
});
