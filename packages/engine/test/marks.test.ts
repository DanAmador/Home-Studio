import { describe, expect, it } from "vitest";
import { MarksError, MAX_MARKS, parseMarks } from "../src/marks";
import { mark } from "./fixtures";

const reason = (value: unknown): string => {
  try {
    parseMarks(value);
  } catch (error) {
    if (error instanceof MarksError) return error.message;
    throw error;
  }
  throw new Error("parsed");
};

describe("parseMarks", () => {
  it("keeps each kind of pin as it was sent, an event pin with its event id", () => {
    const marks = [
      mark(),
      mark({ id: "m2", kind: "highlight", pin: { type: "range", from: 40, to: 10 } }),
      mark({ id: "m3", kind: "caption", pin: { type: "event", event: "hit:fat#2", before: 6, after: 18 }, target: "p2", textAt: "above" }),
      mark({ id: "m4", kind: "note", text: "", textAt: { x: 0.2, y: 0.8 } }),
    ];
    expect(parseMarks(marks)).toEqual(marks);
    expect(parseMarks([])).toEqual([]);
  });

  it("keeps only a mark's own fields", () => {
    expect(parseMarks([mark({ resolvesTo: "12-12", extra: true })])).toEqual([mark()]);
    expect(parseMarks([mark({ pin: { type: "frame", frame: 3, stray: 1 } })])[0]!.pin).toEqual({ type: "frame", frame: 3 });
  });

  it("reads a mark from before marks were cues: a zoom's scale and spot become the box it filled", () => {
    const old = { id: "m1", kind: "zoom", pin: { type: "frame", frame: 3 }, text: "", scale: 2, focus: { x: 0.9, y: 0.5 }, rect: { x: 0, y: 0, w: 1, h: 1 }, captionAt: "top" };
    expect(parseMarks([old])[0]).toEqual({ id: "m1", kind: "zoom", pin: { type: "frame", frame: 3 }, text: "", target: null, crop: { x: 0.5, y: 0.25, w: 0.5, h: 0.5 }, pad: 0, textAt: "top" });
    const highlight = { ...old, kind: "highlight", rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } };
    expect(parseMarks([highlight])[0]).toMatchObject({ crop: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, pad: 0.25, textAt: "top" });
  });

  it("refuses what isn't a list of marks, saying where", () => {
    expect(reason({})).toMatch(/must be a list/);
    expect(reason([mark(), mark()])).toMatch(/share the id "m1"/);
    expect(reason([mark({ kind: "arrow" })])).toMatch(/marks\[0\]\.kind/);
    expect(reason([mark({ id: "" })])).toMatch(/marks\[0\]\.id/);
    expect(reason([mark({ pin: { type: "frame", frame: -1 } })])).toMatch(/marks\[0\]\.pin\.frame/);
    expect(reason([mark({ pin: { type: "frame", frame: 1.5 } })])).toMatch(/whole frame/);
    expect(reason([mark({ pin: { type: "event", event: " ", before: 0, after: 0 } })])).toMatch(/pin\.event/);
    expect(reason([mark({ pin: { type: "beat" } })])).toMatch(/pin\.type/);
    expect(reason([mark({ pad: -1 })])).toMatch(/pad/);
    expect(reason([mark({ target: "" })])).toMatch(/target/);
    expect(reason([mark({ crop: { x: 2, y: 0, w: 1, h: 1 } })])).toMatch(/crop\.x/);
    expect(reason([mark({ crop: { x: 0, y: 0, w: 0.5 } })])).toMatch(/crop\.h/);
    expect(reason([mark({ crop: { x: 0, y: 0, w: 0, h: 0.5 } })])).toMatch(/width and height/);
    expect(reason([mark({ textAt: "left" })])).toMatch(/textAt/);
    expect(reason([mark({ text: 3 })])).toMatch(/text/);
    expect(reason(Array.from({ length: MAX_MARKS + 1 }, (_, i) => mark({ id: `m${i}` })))).toMatch(/at most/);
  });
});
