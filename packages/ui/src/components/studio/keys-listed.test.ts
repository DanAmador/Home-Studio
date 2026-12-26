// The keys are said once, in keys.ts: what the page answers, what the ? sheet lists and what a press does can't drift apart.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShortcutsList } from "../ShortcutsSheet";
import { type Held, KEYS, keyOf, type KeyId, type PageKeyId, pressed, type StudioKey } from "./keys";
import { isMac, keycaps } from "./palette-entries";
import { bindKeys, type KeyAct } from "./use-studio-keys";

const ALL: readonly StudioKey[] = KEYS;
const HELD = ["element", "moments", "range", "words", "picked", "copiedMoments"] as const;
/** Everything that can be held at once, each way. */
const holds = Array.from({ length: 2 ** HELD.length }, (_, n) => Object.fromEntries(HELD.map((k, i) => [k, !!(n & (1 << i))])) as unknown as Held);

const letters = [..."abcdefghijklmnopqrstuvwxyz"].map((k) => ({ key: k, code: `Key${k.toUpperCase()}` }));
const others = ["Delete", "Backspace", "Escape", "Enter", "Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].map((k) => ({ key: k, code: k }));
const signs = [{ key: " ", code: "Space" }, { key: "?", code: "Slash" }, { key: ",", code: "Comma" }, { key: ".", code: "Period" }, { key: "[", code: "BracketLeft" }, { key: "]", code: "BracketRight" }, { key: "=", code: "Equal" }, { key: "+", code: "Equal" }, { key: "-", code: "Minus" }];
const yes = [false, true];
const presses = [...letters, ...others, ...signs].flatMap((k) =>
  yes.flatMap((command) => yes.flatMap((shiftKey) => yes.map((altKey) => ({ ...k, key: shiftKey && k.key.length === 1 ? k.key.toUpperCase() : k.key, metaKey: command, ctrlKey: false, shiftKey, altKey })))),
);

/** Files of the studio that listen for keys on the whole window, and what for. A new one goes through keys.ts, then here. */
const LISTENERS: Record<string, string> = {
  "use-studio-keys.ts": "the page's keys, bound from keys.ts",
  "comments-studio.tsx": "keys.ts, by: comments",
  "moment-lane.tsx": "keys.ts, by: moments",
  "timeline-dnd.tsx": "keys.ts, by: snapping; Escape while something is carried",
  "edge-drag.tsx": "Escape while an edge is held",
  "pick-box.tsx": "Escape while a box is drawn",
};
const FROM_THE_LIST = { comments: "comments-studio.tsx", moments: "moment-lane.tsx", snapping: "timeline-dnd.tsx" } as const;

const here = import.meta.dirname;
const read = (file: string) => readFileSync(path.join(here, file), "utf8");

describe("every key of the page", () => {
  it("is in keys.ts: nothing else in the studio listens for keys", () => {
    const listening = (readdirSync(here, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes(".test.") && /(?:window|document)\.addEventListener\("keydown"/.test(read(f)));
    expect(listening.sort()).toEqual(Object.keys(LISTENERS).sort());
    for (const k of ALL) if (k.by) expect(read(FROM_THE_LIST[k.by]), k.id).toContain(`pressed("${k.id}"`);
    // The page writes no key of its own beside the list.
    const page = read("composition-studio.tsx");
    expect(page).not.toMatch(/keys: "/);
    expect(page).not.toMatch(/e\.key(\.toLowerCase\(\))? === "([a-z]|Delete|Backspace|Home|End|Escape)"/);
  });

  it("is bound with the words and the caps it has there", () => {
    const acts = Object.fromEntries(ALL.filter((k) => !k.by).map((k) => [k.id, { run: () => {} }])) as unknown as Record<PageKeyId, KeyAct>;
    const bound = bindKeys({ element: false, moments: false, range: false, words: false, picked: true, copiedMoments: false }, acts);
    expect(bound.map((b) => [b.id, b.keys])).toEqual(ALL.filter((k) => !k.by).map((k) => [k.id, k.keys]));
  });

  it("is in the ? sheet, with its words", () => {
    const sheet = renderToStaticMarkup(createElement(ShortcutsList));
    const rows = new Map(sheet.split('data-key="').slice(1).map((row) => [row.slice(0, row.indexOf('"')), row]));
    const plain = (html: string) => html.replace(/&#x27;/g, "'");
    expect([...rows.keys()].sort()).toEqual(ALL.map((k) => k.id).sort());
    for (const k of ALL) {
      const row = plain(rows.get(k.id)!);
      expect(row).toContain(k.words);
      const caps = [...row.matchAll(/<kbd[^>]*data-slot="kbd"[^>]*>([^<]*)<\/kbd>/g)].map((m) => m[1]);
      expect(caps, k.id).toEqual(keycaps(k.keys, isMac()).flat());
    }
  });
});

describe("a press", () => {
  it("is taken by one key at most, whatever is held", () => {
    const clashes = holds.flatMap((held) =>
      presses.flatMap((e) => {
        const takers = ALL.filter((k) => (k.when?.(held) ?? true) && pressed(k.id as KeyId, e)).map((k) => k.id);
        return takers.length > 1 ? [`${JSON.stringify(e)} with ${HELD.filter((k) => held[k]).join(" and ") || "nothing"}: ${takers.join(", ")}`] : [];
      }),
    );
    expect(clashes).toEqual([]);
  });

  it("reaches every key of the list", () => {
    const reached = new Set(holds.flatMap((held) => presses.flatMap((e) => ALL.filter((k) => (k.when?.(held) ?? true) && pressed(k.id as KeyId, e)).map((k) => k.id))));
    expect(ALL.filter((k) => !reached.has(k.id)).map((k) => k.id)).toEqual([]);
  });

  it("takes Ctrl for ⌘", () => {
    const e = { key: "a", code: "KeyA", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false };
    expect(pressed("pick-all", e)).toBe(true);
    expect(pressed("pick-all", { ...e, ctrlKey: false })).toBe(false);
    expect(keycaps(keyOf("pick-all").keys, false)).toEqual([["Ctrl", "A"]]);
  });
});
