import { describe, expect, it } from "vitest";
import type { DataColumn } from "../src/api";
import { eventsByRules, kindsOf } from "../src/events";
import type { DataRow, EventRule } from "../src/generated";

/** Rules as a producer with bodies, hands and a picture-presence column would declare them. */
const rules: EventRule[] = [
  { kind: "hit", label: "hit", icon: "swords", columns: "*Damage", when: "rises", by: 0.5, detail: "+{by} damage" },
  { kind: "exit", label: "leaves", icon: "log-out", columns: "regions", when: "leaves", gap: 5, detail: "leaves the picture" },
  { kind: "enter", label: "enters", icon: "log-in", columns: "regions", when: "appears", detail: "comes into the picture" },
  { kind: "push", label: "presses", icon: "move-right", columns: "*Right", when: "on", detail: "pressed {rest}" },
  { kind: "landing", label: "lands", icon: "arrow-down-to-line", columns: "*Grounded", when: "on", gap: 4, detail: "touches down", minor: true },
];
const col = (name: string, type: DataColumn["type"]): DataColumn => ({ name, type, min: null, max: null, constant: false });
const columns = [col("fatDamage", "number"), col("fatGrounded", "boolean"), col("bulkyRight", "boolean"), col("regions", "object")];
const row = (frame: number, o: Partial<DataRow>): DataRow => ({ frame, t: frame / 30, fatDamage: 0, fatGrounded: true, bulkyRight: false, regions: { p1: [0, 0, 1, 1] }, ...o });

describe("events read by a recipe's declared rules", () => {
  const rows: DataRow[] = [
    row(0, {}),
    row(1, { fatGrounded: false }),
    row(2, { fatGrounded: false, bulkyRight: true }),
    row(3, { fatDamage: 8.2 }),
    row(4, { fatDamage: 8.2 }),
    row(5, { fatDamage: 8.3 }),
    row(6, { fatDamage: 20 }),
    ...[7, 8, 9, 10, 11, 12].map((f) => row(f, { fatDamage: 20, regions: { p1: null } })),
  ];

  it("finds blows, presses and who leaves the picture, with ids that stay the same when the shot is filmed again", () => {
    const events = eventsByRules(rules, rows, columns);
    expect(events.map((e) => e.id)).toEqual(["push:bulky#1", "hit:fat#1", "hit:fat#2", "exit:p1#1"]);
    expect(events.find((e) => e.id === "hit:fat#2")).toMatchObject({ frame: 6, nth: 2, of: 2, detail: "+11.7 damage" });
    expect(events.find((e) => e.kind === "push")).toMatchObject({ subject: "bulky", detail: "pressed right" });
    expect(eventsByRules(rules, rows, columns).map((e) => e.id)).toEqual(events.map((e) => e.id));
  });

  it("counts a landing only after a real fall, as too small to pin a mark to", () => {
    const fall = [row(0, {}), ...[1, 2, 3, 4, 5].map((f) => row(f, { fatGrounded: false })), row(6, {}), row(7, {})];
    expect(eventsByRules(rules, fall, columns).filter((e) => e.kind === "landing")).toEqual([expect.objectContaining({ id: "landing:fat#1", frame: 6, minor: true })]);
  });

  it("lists one frame's events in the rules' order, and leaves a flicker of the picture out", () => {
    const flicker = [row(0, {}), row(1, { regions: { p1: null } }), row(2, {}), row(3, {})];
    expect(eventsByRules(rules, flicker, columns).map((e) => e.kind)).toEqual(["enter"]);
    const same = [row(0, {}), row(1, { fatDamage: 5, bulkyRight: true })];
    expect(eventsByRules(rules, same, columns).map((e) => e.kind)).toEqual(["hit", "push"]);
  });

  it("reads a web shot's beats as events, the words being the subject, even when only one frame has any", () => {
    const beats: EventRule[] = [{ kind: "beat", label: "beat", columns: "beat", when: "says" }];
    const said = [row(0, { beat: "open" }), row(1, {}), row(2, { beat: "zoom in" }), row(3, { beat: "open" })];
    const beatColumn = { ...col("beat", "text"), constant: false };
    expect(eventsByRules(beats, said, [beatColumn]).map((e) => [e.id, e.frame])).toEqual([["beat:open#1", 0], ["beat:zoom in#1", 2], ["beat:open#2", 3]]);
    const once = [row(0, {}), row(1, { beat: "open" })];
    expect(eventsByRules(beats, once, [{ ...beatColumn, constant: true }]).map((e) => e.id)).toEqual(["beat:open#1"]);
  });

  it("keys a web shot's actions by their verb and who, so a mark keeps to one whose words changed, and shows their words", () => {
    const actions: EventRule[] = [{ kind: "action", label: "action", columns: "action", when: "says", key: "action_key" }];
    const columnsOf = [{ ...col("action", "text") }, { ...col("action_key", "text") }];
    const old = [row(0, { action: "Click testid details", action_key: "click:testid:details" }), row(1, {}), row(2, { action: "Click Play", action_key: "click:button:play" })];
    const refilm = [row(0, { action: "Click Details", action_key: "click:testid:details" }), row(2, { action: "Click Play", action_key: "click:button:play" }), row(3, { action: "Click Play", action_key: "click:button:play" })];
    expect(eventsByRules(actions, old, columnsOf).map((e) => e.id)).toEqual(["action:click:testid:details#1", "action:click:button:play#1"]);
    expect(eventsByRules(actions, refilm, columnsOf).map((e) => [e.id, e.subject, e.nth, e.of])).toEqual([
      ["action:click:testid:details#1", "Click Details", 1, 1],
      ["action:click:button:play#1", "Click Play", 1, 2],
      ["action:click:button:play#2", "Click Play", 2, 2],
    ]);
    // A shot filmed before actions had keys: its events are by their words, as they were.
    expect(eventsByRules(actions, [row(0, { action: "Click Play" })], [col("action", "text")]).map((e) => e.id)).toEqual(["action:Click Play#1"]);
  });

  it("names each kind with its words and icon", () => {
    expect(kindsOf(rules).landing).toEqual({ label: "lands", icon: "arrow-down-to-line" });
  });
});
