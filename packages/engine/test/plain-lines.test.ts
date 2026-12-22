import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NODES } from "../src/workflows/nodes";
import { plainLine } from "../src/workflows/prep-workflows";

// The first sentence of an about: what the Workflows page shows; the rest is behind More (588).
const first = (about: string) => about.trim().match(/^.*?[.!?](?=\s+[A-Z`"(\[]|$)/s)?.[0] ?? about;
const BAD = /\(|\)|`|\d{3}|ADR|ticket|comedy-pass|_|DPDFNet|hqdn3d|ffmpeg|Parakeet|Whisper|Claude|heldBy/;

describe("plain lines (588)", () => {
  it("opens every step's about on one plain line of twelve words or fewer", () => {
    for (const n of NODES) {
      const line = first(n.about);
      expect(line.split(/\s+/).length, n.id).toBeLessThanOrEqual(12);
      expect(line, n.id).not.toMatch(BAD);
    }
  });

  it("gives every step its own name, a plain summary of twelve words or fewer and a stage (559)", () => {
    for (const n of NODES) {
      expect(n.name, n.id).toBeTruthy();
      expect(n.name, n.id).not.toBe(n.id);
      expect(n.stage, n.id).toBeTruthy();
      expect(n.summary!.split(/\s+/).length, n.id).toBeLessThanOrEqual(12);
      expect(n.summary, n.id).not.toMatch(/\(|\)|`|\d{3}|ADR|ticket|_|DPDFNet|hqdn3d|ffmpeg|ffprobe|Parakeet|Whisper|Claude|heldBy/);
    }
    const name = (id: string) => NODES.find((n) => n.id === id)?.name;
    expect([name("render"), name("carousel"), name("cuts-from-lines"), name("caption-lines"), name("cut-bits"), name("prep"), name("promote")]).toEqual([
      "Export",
      "Export a carousel",
      "Cuts from lines",
      "Caption lines",
      "Mark cuts",
      "Analyse footage",
      "Make it a composition",
    ]);
  });

  it("gives each built-in workflow and preset a plain summary that fits two lines", () => {
    const dir = join(__dirname, "../configurations/parts/workflows");
    const summaries: string[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) k === "summary" && typeof x === "string" ? summaries.push(x) : walk(x);
    };
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) walk(JSON.parse(readFileSync(join(dir, f), "utf8")));
    expect(summaries.length).toBeGreaterThan(8);
    for (const s of summaries) {
      expect(s.split(/\s+/).length, s).toBeLessThanOrEqual(14);
      expect(s, s).not.toMatch(BAD);
    }
  });

  it("strips ticket asides and backticks from a recipe's line", () => {
    expect(plainLine("A throwaway, ticket 416 recipe (comedy-pass 516) with `words`.")).toBe("A throwaway recipe with words.");
    expect(plainLine(undefined)).toBeUndefined();
  });
});
