// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentsAnswer, CompositionDetail } from "@homestudio/contract/api";
import { applyEdit, commentsAfter, type HandEdit, playedIn, timelineOf } from "@homestudio/contract/hand-edits";
import { api, ApiError } from "@/lib/api";
import recorded from "./fixtures/hand.details.json";
import turned from "./fixtures/hand.turns.json";
import { drawOn, type HandQueue, named, queueOf, useHandEdits } from "./use-hand-edits";

/** What the engine really answered: an edit of recordings, and after each of a run of edits by hand (recorded by the engine's `hand-edits-agree.test.ts`). */
const STEPS = recorded as unknown as { edit?: HandEdit; detail: CompositionDetail; comments: CommentsAnswer }[];
/** The same, another window's edits among the page's, one the engine refuses, then two Undos and two Redos: its real answers. */
const [START, TRIM, OTHERS, HEAD, GONE, SECOND, REFUSED, LAST, UNDONE, UNDONE_TWICE] = turned as unknown as [Turn, Turn, Turn, Turn, Turn, Turn, Turn, Turn, Turn, Turn];
interface Turn {
  edit?: HandEdit;
  detail: CompositionDetail;
  refused?: { status: number; error: string; message: string };
}
const FRAME = 1 / 30;

/** Where the drawn composition isn't the engine's by more than a frame, over everything the page draws; empty when it is. */
function differences(drawn: unknown, engines: unknown, at = "", out: string[] = []): string[] {
  if (typeof drawn === "number" && typeof engines === "number") {
    if (Math.abs(drawn - engines) > FRAME) out.push(`${at}: ${drawn}, the engine ${engines}`);
  } else if (drawn && engines && typeof drawn === "object" && typeof engines === "object") {
    for (const k of new Set([...Object.keys(drawn), ...Object.keys(engines)])) differences((drawn as never)[k], (engines as never)[k], `${at}/${k}`, out);
  } else if (drawn !== engines) out.push(`${at}: ${JSON.stringify(drawn)}, the engine ${JSON.stringify(engines)}`);
  return out;
}

/** What a clip or text is held to. Where its word now stands and a warning about it come with the engine's answer: no edit is drawn from them. */
const heldTo = <T extends { anchor?: object; anchorEnd?: object }>(x: T) => ({ ...x, anchor: pin(x.anchor), anchorEnd: pin(x.anchorEnd) });
const pin = (a?: object) => a && { ...a, at: undefined, flag: undefined };

/** What of a composition the timeline, the inspector and the picks are drawn from. */
const shownOf = (d: CompositionDetail) => ({
  seconds: d.seconds,
  shots: d.shots,
  footage: d.footage,
  tracks: d.audio.tracks,
  above: d.above?.map((s) => ({ slot: s.slot, row: s.row, over: s.over, at: s.at, start: s.start, seconds: s.seconds, head: s.head, elements: s.elements.map(heldTo) })),
  scenes: d.shotsInOrder.map(function scene(s): unknown {
    // The engine writes a scene's own file for each; its name isn't drawn.
    return { slot: s.slot, start: s.start, seconds: s.seconds, head: s.head, rate: s.rate, hold: s.hold, anchor: pin(s.anchor), camera: s.camera, copy: s.copy, elements: s.elements.map(heldTo), scenes: s.scenes?.map(scene) };
  }),
  // A cut sound's file and its stretch in it are the engine's to make; what of the recording it plays is the same.
  sounds: Object.fromEntries(d.audio.clips.map((c) => [c.id, { track: c.track, start: c.start, duration: c.duration, from: (c.fileFrom ?? 0) + c.mediaStart, clip: c.clip, rate: c.rate, volume: c.volume, wordsOf: c.wordsOf }])),
});

describe("an edit drawn", () => {
  it.each(STEPS.slice(1).map((s, i) => [`${i + 1}: ${JSON.stringify(s.edit)}`, i] as const))("is what the engine answers, %s", (_, i) => {
    const was = STEPS[i]!;
    const next = STEPS[i + 1]!;
    const t = timelineOf(was.detail);
    const edit = named(t, next.edit!);
    const after = applyEdit(t, edit);
    expect(after).not.toBe(t);
    expect(differences(shownOf(drawOn(was.detail, after, edit)), shownOf(next.detail))).toEqual([]);
    expect(differences(commentsAfter(was.comments.comments, playedIn(t), playedIn(after)).map((c) => [c.start, c.end]), next.comments.comments.map((c) => [c.start, c.end]))).toEqual([]);
  });

  it("keeps what it leaves alone as the same objects, so it isn't drawn again", () => {
    const { detail } = STEPS[0]!;
    const same = drawOn(detail, timelineOf(detail));
    expect(same.shotsInOrder).toBe(detail.shotsInOrder);
    expect(same.audio.clips).toBe(detail.audio.clips);
    const last = detail.shotsInOrder.length - 1;
    const moved = drawOn(detail, applyEdit(timelineOf(detail), { do: "trimEnd", slot: detail.shotsInOrder[last]!.slot, seconds: 1 }));
    expect(moved.shotsInOrder[0]).toBe(detail.shotsInOrder[0]);
    expect(moved.shotsInOrder[last]).not.toBe(detail.shotsInOrder[last]);
  });
});

describe("the queue", () => {
  const [before, trimmed, headed] = STEPS as [(typeof STEPS)[0], (typeof STEPS)[0], (typeof STEPS)[0]];
  const KEY = ["composition", "edit"];
  let client: QueryClient;
  let queue: HandQueue;
  beforeEach(() => {
    client = new QueryClient();
    client.setQueryData(KEY, before.detail);
    client.setQueryData(["comments", "edit"], before.comments);
    queue = queueOf(client, "edit");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  /** An answer held back until it is let go. */
  function held<T>() {
    let give!: (v: T) => void;
    let refuse!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => ([give, refuse] = [a, b]));
    return { promise, give, refuse };
  }
  const read = () => client.getQueryData<CompositionDetail>(KEY)!;
  const lengthOf = (d: CompositionDetail | null, slot: string) => d?.shotsInOrder.find((s) => s.slot === slot)?.seconds;
  const a = before.detail.shotsInOrder[0]!.slot;

  it("draws at once and sends one at a time, in order", async () => {
    const [one, two] = [held<CompositionDetail>(), held<CompositionDetail>()];
    const length = vi.spyOn(api, "setSceneLength").mockReturnValue(one.promise);
    const head = vi.spyOn(api, "setHead").mockReturnValue(two.promise);
    const first = queue.edit(trimmed.edit!);
    expect(lengthOf(queue.now().detail, a)).toBe(2);
    void queue.edit(headed.edit!);
    expect(queue.now().waiting).toBe(2);
    expect(length).toHaveBeenCalledTimes(1);
    expect(head).not.toHaveBeenCalled();
    // Nothing the page read is replaced until the last answer.
    expect(read()).toBe(before.detail);
    one.give(trimmed.detail);
    await first;
    expect(head).toHaveBeenCalledTimes(1);
    expect(read()).toBe(before.detail);
    two.give(headed.detail);
    await vi.waitFor(() => expect(queue.now().waiting).toBe(0));
    expect(queue.now().detail).toBeNull();
    expect(read()).toEqual(headed.detail);
  });

  it("takes a refused edit off again and keeps the ones after it", async () => {
    const one = held<CompositionDetail>();
    vi.spyOn(api, "setSceneLength").mockReturnValue(one.promise);
    const two = held<CompositionDetail>();
    vi.spyOn(api, "setHead").mockReturnValue(two.promise);
    const first = queue.edit(trimmed.edit!);
    void queue.edit(headed.edit!);
    one.refuse(new Error("no"));
    await expect(first).rejects.toThrow("no");
    const drawn = queue.now().detail;
    expect(lengthOf(drawn, a)).toBe(before.detail.shotsInOrder[0]!.seconds);
    expect(drawn!.shotsInOrder.find((s) => s.slot === (headed.edit as { slot: string }).slot)!.head).toBe(9);
    two.give(headed.detail);
    await vi.waitFor(() => expect(queue.now().waiting).toBe(0));
  });

  it("goes back to what the engine last said when the only edit is refused", async () => {
    vi.spyOn(api, "setSceneLength").mockRejectedValue(new Error("no"));
    await expect(queue.edit(trimmed.edit!)).rejects.toThrow("no");
    expect(queue.now()).toMatchObject({ detail: null, comments: null, waiting: 0 });
    expect(read()).toBe(before.detail);
  });

  it("names the new half of a split, so a delete of it right after finds it", async () => {
    const [split, gone] = [STEPS[3]!, STEPS[4]!];
    client.setQueryData(KEY, headed.detail);
    const one = held<CompositionDetail>();
    const send = vi.spyOn(api, "splitScene").mockReturnValue(one.promise);
    const remove = vi.spyOn(api, "removeItems").mockResolvedValue(gone.detail);
    void queue.edit(split.edit!);
    const next = send.mock.calls[0]![2].next!;
    expect(split.detail.shotsInOrder.map((s) => s.slot)).toContain(next);
    void queue.edit({ do: "delete", slots: [next] });
    expect(queue.now().detail!.shotsInOrder.map((s) => s.slot)).toEqual(gone.detail.shotsInOrder.map((s) => s.slot));
    one.give(split.detail);
    await vi.waitFor(() => expect(queue.now().waiting).toBe(0));
    expect(remove).toHaveBeenCalledWith("edit", { slots: [next] });
  });

  it("moves a clip above and names the new half of one cut there, never as another clip above", async () => {
    const i = STEPS.findIndex((x) => x.edit?.do === "moveAbove");
    const [was, moved, cut] = [STEPS[i - 1]!, STEPS[i]!, STEPS[i + 1]!];
    client.setQueryData(KEY, was.detail);
    const move = vi.spyOn(api, "moveAbove").mockResolvedValue(moved.detail);
    const split = vi.spyOn(api, "splitScene").mockResolvedValue(cut.detail);
    void queue.edit(moved.edit!);
    void queue.edit(cut.edit!);
    const drawn = queue.now().detail!.above!.map((s) => s.slot);
    expect(drawn).toEqual(cut.detail.above!.map((s) => s.slot));
    await vi.waitFor(() => expect(queue.now().waiting).toBe(0));
    const { do: _, ...clips } = moved.edit as Extract<HandEdit, { do: "moveAbove" }>;
    expect(move).toHaveBeenCalledWith("edit", clips);
    expect(split.mock.calls[0]![2].next).toBe(drawn[1]);
    // Cut again, the next half gets a name of its own.
    const again = named(timelineOf(cut.detail), { ...cut.edit!, at: 0.2 } as HandEdit) as { next?: string };
    expect(again.next).toBeDefined();
    expect(drawn).not.toContain(again.next);
  });

  it("sends a paste, without the timeline it was copied from, and draws it with its answer", async () => {
    const one = held<CompositionDetail>();
    const paste = vi.spyOn(api, "pasteItems").mockReturnValue(one.promise);
    const sent = queue.edit({ do: "paste", source: timelineOf(before.detail), from: "other", clips: [{ slot: a }] });
    expect(paste).toHaveBeenCalledWith("edit", { from: "other", clips: [{ slot: a }] });
    expect(queue.now().detail!.shotsInOrder).toBe(before.detail.shotsInOrder);
    one.give(headed.detail);
    await sent;
    expect(read()).toEqual(headed.detail);
  });

  it("sends a sound's place in its file as the file is when it is sent", async () => {
    const voice = headed.detail.audio.clips.find((c) => c.clip === (headed.edit as { slot: string }).slot)!;
    client.setQueryData(KEY, headed.detail);
    const recut = structuredClone(headed.detail);
    Object.assign(recut.audio.clips.find((c) => c.id === voice.id)!, { fileFrom: voice.fileFrom! - 1, mediaStart: voice.mediaStart + 1, holds: { ...voice.holds!, from: voice.holds!.from - 1 } });
    const one = held<CompositionDetail>();
    vi.spyOn(api, "setHead").mockReturnValue(one.promise);
    const sound = vi.spyOn(api, "editAudioClip").mockResolvedValue(recut);
    void queue.edit(headed.edit!);
    void queue.edit({ do: "trimSound", id: voice.id, mediaStart: voice.mediaStart });
    one.give(recut);
    await vi.waitFor(() => expect(sound).toHaveBeenCalled());
    expect(sound.mock.calls[0]![2].mediaStart).toBeCloseTo(voice.mediaStart + 1, 3);
    await vi.waitFor(() => expect(queue.now().waiting).toBe(0));
  });

  it("moves the comments with their clips, and a change of them waits its turn", async () => {
    const one = held<CompositionDetail>();
    vi.spyOn(api, "setSceneLength").mockReturnValue(one.promise);
    void queue.edit(trimmed.edit!);
    expect(differences(queue.now().comments!.comments.map((c) => c.start), trimmed.comments.comments.map((c) => c.start))).toEqual([]);
    const work = vi.fn(async () => ({ ...trimmed.comments, comments: [] }));
    const answered = queue.beside(work);
    expect(work).not.toHaveBeenCalled();
    one.give(trimmed.detail);
    await answered;
    expect(client.getQueryData<CommentsAnswer>(["comments", "edit"])!.comments).toEqual([]);
  });

  it("says it is slow after a second, and asks before the tab closes while something is still to send", async () => {
    vi.useFakeTimers();
    const one = held<CompositionDetail>();
    vi.spyOn(api, "setSceneLength").mockReturnValue(one.promise);
    const closing = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(closing()).toBe(false);
    const sent = queue.edit(trimmed.edit!);
    expect(closing()).toBe(true);
    vi.advanceTimersByTime(990);
    expect(queue.now().slow).toBe(false);
    vi.advanceTimersByTime(20);
    expect(queue.now().slow).toBe(true);
    one.give(trimmed.detail);
    await sent;
    expect(queue.now().slow).toBe(false);
    expect(closing()).toBe(false);
  });

  it("asks again for a read begun before the last answer, which may be from before it", async () => {
    const answers = [held<CompositionDetail>(), held<CompositionDetail>()];
    let asked = 0;
    const one = held<CompositionDetail>();
    vi.spyOn(api, "setSceneLength").mockReturnValue(one.promise);
    const sent = queue.edit(trimmed.edit!);
    void client.fetchQuery({ queryKey: KEY, queryFn: () => answers[asked++]!.promise }).catch(() => {});
    await vi.waitFor(() => expect(asked).toBe(1));
    one.give(trimmed.detail);
    await sent;
    answers[0]!.give(before.detail);
    await new Promise((r) => setTimeout(r, 20));
    expect(lengthOf(read(), a)).toBe(2);
  });
});

/** Undo, Redo, a refusal and another window: through the page's own hold on the queue, so what it says is held to as well. */
describe("the page", () => {
  const KEY = ["composition", "edit"];
  let client: QueryClient;
  let root: Root;
  let page: ReturnType<typeof useHandEdits>;
  /** What it says by the timeline now, and all it ever said. */
  let why: string | null;
  const said: (string | null)[] = [];
  const refused = (x: string | null) => void said.push((why = x));
  const landed = () => {};
  function Page() {
    page = useHandEdits({ name: "edit", outer: null, landed, refused });
    return null;
  }
  const open = (detail: CompositionDetail) => {
    client.setQueryData(KEY, detail);
    act(() => root.render(createElement(QueryClientProvider, { client }, createElement(Page))));
  };
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    client = new QueryClient();
    root = createRoot(document.createElement("div"));
    why = null;
    said.length = 0;
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
  });
  /** The engine's answers, each given when the test says so, whichever call asks. */
  function engine() {
    const asked: { call: string; give: (d: CompositionDetail) => Promise<void>; refuse: (e: unknown) => Promise<void> }[] = [];
    const wait = (call: string) =>
      new Promise<CompositionDetail>((give, no) => {
        const then = (settle: () => void) => act(async () => (settle(), void (await new Promise((r) => setTimeout(r, 5)))));
        asked.push({ call, give: (d) => then(() => give(d)), refuse: (e) => then(() => no(e)) });
      });
    for (const call of ["setSceneLength", "setHead", "setSpeed"] as const) vi.spyOn(api, call).mockImplementation(() => wait(call));
    return { asked, step: (way: "undo" | "redo") => act(() => void page.step(way, () => wait(way))) };
  }
  const make = (turn: Turn) => act(() => void page.edit(turn.edit!));
  /** The timeline as the page shows it: the drawn one, or the composition as read. */
  const shown = () => page.drawn.detail ?? client.getQueryData<CompositionDetail>(KEY)!;
  const sameAs = (d: CompositionDetail) => expect(differences(shownOf(shown()), shownOf(d))).toEqual([]);

  it("has the second of three edits refused: the timeline is the other two's, and the reason stays said", async () => {
    // The page hasn't read that another window deleted the clip its second edit speeds up.
    open(HEAD.detail);
    const { asked } = engine();
    make(SECOND);
    make(REFUSED);
    make(LAST);
    const fast = (REFUSED.edit as { slot: string }).slot;
    expect(shown().shotsInOrder.find((s) => s.slot === fast)!.rate).toBe(1.5);
    expect(asked.map((x) => x.call)).toEqual(["setSceneLength"]);
    await asked[0]!.give(SECOND.detail);
    expect(why).toBeNull();
    const { status, message, error } = REFUSED.refused!;
    await asked[1]!.refuse(new ApiError(status, message, error));
    expect(why).toBe(message);
    // The third is still drawn, on what the engine last said.
    sameAs(LAST.detail);
    await asked[2]!.give(LAST.detail);
    expect(page.drawn.waiting).toBe(0);
    sameAs(LAST.detail);
    expect(why).toBe(message);
    expect(asked.map((x) => x.call)).toEqual(["setSceneLength", "setSpeed", "setSceneLength"]);
    // The next edit lets go of it.
    make(TRIM);
    expect(why).toBeNull();
  });

  it("has another window change the edit between two of its own: all three are there", async () => {
    open(START.detail);
    const { asked } = engine();
    make(TRIM);
    make(HEAD);
    const block = (OTHERS.edit as { slot: string }).slot;
    const length = () => shown().shotsInOrder.find((s) => s.slot === block)!.seconds;
    await asked[0]!.give(TRIM.detail);
    expect(length()).toBe(START.detail.shotsInOrder.find((s) => s.slot === block)!.seconds);
    // The other window's edit reached the engine now; the page hears of files changed and reads, while its second is on its way.
    client.setQueryData(KEY, OTHERS.detail);
    expect(asked).toHaveLength(2);
    await asked[1]!.give(HEAD.detail);
    expect(page.drawn).toMatchObject({ detail: null, waiting: 0 });
    sameAs(HEAD.detail);
    const at = (slot: string) => shown().shotsInOrder.find((s) => s.slot === slot)!;
    expect(at((TRIM.edit as { slot: string }).slot).seconds).toBe(2);
    expect(length()).toBe(3);
    expect(at((HEAD.edit as { slot: string }).slot).head).toBe(9);
    expect(said.filter(Boolean)).toEqual([]);
  });

  it("shows what Undo and Redo bring at once, and sends them after the edits still to send", async () => {
    open(GONE.detail);
    const { asked, step } = engine();
    make(SECOND);
    make(LAST);
    step("undo");
    sameAs(SECOND.detail);
    step("undo");
    sameAs(GONE.detail);
    step("redo");
    sameAs(SECOND.detail);
    expect(asked.map((x) => x.call)).toEqual(["setSceneLength"]);
    for (const [i, turn] of [SECOND, LAST, UNDONE, UNDONE_TWICE, UNDONE].entries()) {
      expect(asked).toHaveLength(i + 1);
      await asked[i]!.give(turn.detail);
      // Never anything else on the way there.
      sameAs(SECOND.detail);
    }
    expect(asked.map((x) => x.call)).toEqual(["setSceneLength", "setSceneLength", "undo", "undo", "redo"]);
    expect(page.drawn.waiting).toBe(0);
    // Answered long since, both are known still: by the engine's names for them.
    step("redo");
    sameAs(LAST.detail);
    step("undo");
    step("undo");
    sameAs(GONE.detail);
    expect(shown().history).toMatchObject({ undo: GONE.detail.history!.undo, redo: SECOND.detail.history!.undo });
  });

  it("doesn't send the Undo of an edit that was refused: it would take back the one before", async () => {
    open(SECOND.detail);
    const { asked, step } = engine();
    make(LAST);
    step("undo");
    await asked[0]!.refuse(new ApiError(409, "no", "conflict"));
    expect(asked).toHaveLength(1);
    expect(page.drawn.waiting).toBe(0);
    sameAs(SECOND.detail);
    expect(why).toBe("no");
  });

  it("sends an Undo of a change it never saw made, and shows its answer", async () => {
    open(LAST.detail);
    const { asked, step } = engine();
    step("undo");
    sameAs(LAST.detail);
    await asked[0]!.give(UNDONE.detail);
    sameAs(UNDONE.detail);
    // Seen now, so its Redo is drawn at once.
    step("redo");
    sameAs(LAST.detail);
  });
});
