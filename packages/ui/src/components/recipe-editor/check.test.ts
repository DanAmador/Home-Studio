import { describe, expect, it } from "vitest";
import { initialCheck, reduceCheck, retryDelay, verdict, type CheckEvent, type CheckState } from "./check";

const ok = { ok: true, problems: [] };
const problem = { code: "invalid_parameter" as const, parameter: "fatColour", message: "not a colour" };
const state = (over: Partial<CheckState>): CheckState => ({ ...initialCheck, status: "done", want: "{}", key: "{}", result: ok, took: 10, ...over });
const run = (events: CheckEvent[], from: CheckState = initialCheck) => events.reduce(reduceCheck, from);
const A = "{}";
const B = '{"fatDrop":12}';

describe("verdict", () => {
  it("turns Film on only for a passed check of exactly the values on the page", () => {
    expect(verdict(state({}), A)).toMatchObject({ canFilm: true, why: "Check passed for these values." });
    expect(verdict(state({}), B)).toMatchObject({ canFilm: false, current: null });
  });

  it("keeps Film off while check is asked again, even over an answer that passed", () => {
    expect(verdict(state({ status: "waiting" }), A).canFilm).toBe(false);
    expect(verdict(state({ status: "checking" }), A)).toMatchObject({ canFilm: false, why: "Checking these values…" });
  });

  it("says how many problems keep Film off", () => {
    const v = verdict(state({ result: { ok: false, problems: [problem, problem] } }), A);
    expect(v).toMatchObject({ canFilm: false, why: "Check found 2 problems. Fix them to film." });
    expect(v.current?.problems).toHaveLength(2);
  });

  it("says check couldn't be asked, or waits for a busy Editor, and Film stays off", () => {
    const down = verdict(state({ status: "error", result: null, error: { title: "The engine isn't answering", detail: "", busy: false } }), A);
    expect(down).toMatchObject({ canFilm: false, current: null });
    expect(down.why).toMatch(/isn't answering/);
    const busy = verdict(state({ status: "error", error: { title: "The Editor is filming", detail: "", busy: true } }), A);
    expect(busy).toMatchObject({ canFilm: false, current: null });
    expect(busy.why).toMatch(/asked again by itself/);
  });
});

describe("reduceCheck", () => {
  it("drops an answer for values that changed while it was in flight, and waits for the check of the new ones", () => {
    const s = run([{ type: "edit", key: A }, { type: "ask", key: A }, { type: "edit", key: B }, { type: "answer", key: A, result: ok, took: 5 }]);
    expect(s).toMatchObject({ status: "waiting", want: B, key: null, result: null });
    expect(verdict(s, B).canFilm).toBe(false);
    const done = run([{ type: "ask", key: B }, { type: "answer", key: B, result: ok, took: 5 }], s);
    expect(verdict(done, B).canFilm).toBe(true);
  });

  it("keeps the last answer shown while the next is asked, without letting it film", () => {
    const s = run([{ type: "edit", key: A }, { type: "ask", key: A }, { type: "answer", key: A, result: { ok: false, problems: [problem] }, took: 5 }, { type: "edit", key: B }]);
    expect(s.result?.problems).toHaveLength(1);
    expect(verdict(s, B).canFilm).toBe(false);
  });

  it("ignores a failure of values the page no longer has", () => {
    const s = run([{ type: "edit", key: A }, { type: "edit", key: B }, { type: "fail", key: A, error: { title: "x", detail: "" }, busy: false }]);
    expect(s).toMatchObject({ status: "waiting", error: null });
  });

  it("counts busy refusals for the backoff, and starts again from nothing on an edit", () => {
    const busy = { type: "fail" as const, key: A, error: { title: "The Editor is filming", detail: "" }, busy: true };
    const s = run([{ type: "edit", key: A }, busy, busy, busy]);
    expect(s).toMatchObject({ status: "error", attempt: 3, retryIn: 8_000 });
    expect(run([{ type: "edit", key: B }], s)).toMatchObject({ attempt: 0, retryIn: null, status: "waiting" });
  });

  it("waits longer each time the Editor is busy, up to 30 s", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(retryDelay)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });
});
