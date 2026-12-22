import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newMark, type Mark } from "./model";
import { MarksSaver } from "./saver";

const mark = (frame: number): Mark => newMark("note", { type: "frame", frame });

/** A store whose answers the test hands out one at a time. */
function fakeStore(stored: Mark[] = []) {
  const saves: { marks: Mark[]; resolve: () => void; reject: (e: Error) => void }[] = [];
  const io = {
    load: vi.fn(async () => stored),
    save: vi.fn(
      (marks: Mark[]) =>
        new Promise<Mark[]>((resolve, reject) => {
          saves.push({ marks, resolve: () => resolve(marks), reject });
        }),
    ),
    explain: (e: unknown) => (e as Error).message,
    delay: 600,
  };
  return { io, saves };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("MarksSaver", () => {
  it("takes no edit until the store's marks are read", async () => {
    const { io } = fakeStore([mark(1)]);
    const saver = new MarksSaver(io);
    expect(saver.edit([mark(2)])).toBe(false);
    await saver.load();
    expect(saver.state).toMatchObject({ loaded: true, dirty: false });
    expect(saver.state.marks).toHaveLength(1);
    expect(saver.edit([mark(2)])).toBe(true);
  });

  it("keeps edits off when the store's marks can't be read", async () => {
    const saver = new MarksSaver({ ...fakeStore().io, load: async () => Promise.reject(new Error("409 unreadable")) });
    await saver.load();
    expect(saver.state).toMatchObject({ loaded: false, loadError: "409 unreadable" });
    expect(saver.edit([mark(1)])).toBe(false);
  });

  it("saves once editing pauses: many edits, one save, of the latest", async () => {
    const { io, saves } = fakeStore();
    const saver = new MarksSaver(io);
    await saver.load();
    saver.edit([mark(1)]);
    await vi.advanceTimersByTimeAsync(300);
    saver.edit([mark(1), mark(2)]);
    await vi.advanceTimersByTimeAsync(599);
    expect(io.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saves).toHaveLength(1);
    expect(saves[0]!.marks).toHaveLength(2);
    expect(saver.state).toMatchObject({ saving: true, dirty: true });
    saves[0]!.resolve();
    await settle();
    expect(saver.state).toMatchObject({ saving: false, dirty: false, saveError: null });
  });

  it("saves at once what is waiting when the shot is left", async () => {
    const { io, saves } = fakeStore();
    const saver = new MarksSaver(io);
    await saver.load();
    saver.edit([mark(1)]);
    const left = saver.flush();
    expect(saves).toHaveLength(1);
    saves[0]!.resolve();
    await left;
    expect(saver.state.dirty).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(io.save).toHaveBeenCalledTimes(1);
  });

  it("stays dirty after an edit made while a save was in flight, and saves that edit next", async () => {
    const { io, saves } = fakeStore();
    const saver = new MarksSaver(io);
    await saver.load();
    saver.edit([mark(1)]);
    await vi.advanceTimersByTimeAsync(600);
    saver.edit([mark(1), mark(2)]);
    saves[0]!.resolve();
    await settle();
    expect(saver.state).toMatchObject({ dirty: true, saving: false });
    await vi.advanceTimersByTimeAsync(600);
    expect(saves).toHaveLength(2);
    expect(saves[1]!.marks).toHaveLength(2);
    saves[1]!.resolve();
    await settle();
    expect(saver.state.dirty).toBe(false);
  });

  it("sends again after the save in flight when asked to flush during it", async () => {
    const { io, saves } = fakeStore();
    const saver = new MarksSaver(io);
    await saver.load();
    saver.edit([mark(1)]);
    const first = saver.flush();
    saver.edit([mark(1), mark(2)]);
    const second = saver.flush();
    expect(saves).toHaveLength(1);
    saves[0]!.resolve();
    await settle();
    expect(saves).toHaveLength(2);
    saves[1]!.resolve();
    await Promise.all([first, second]);
    expect(saver.state.dirty).toBe(false);
    expect(saves[1]!.marks).toHaveLength(2);
  });

  it("keeps the edits after a failed save, says why, and sends them again on retry", async () => {
    const { io, saves } = fakeStore();
    const saver = new MarksSaver(io);
    await saver.load();
    saver.edit([mark(1)]);
    const left = saver.flush();
    saves[0]!.reject(new Error("The engine isn't answering"));
    await left;
    expect(saver.state).toMatchObject({ dirty: true, saveError: "The engine isn't answering" });
    expect(saver.state.marks).toHaveLength(1);
    const retried = saver.retry();
    saves[1]!.resolve();
    await retried;
    expect(saver.state).toMatchObject({ dirty: false, saveError: null });
  });

  it("doesn't let a reload replace edits not yet saved", async () => {
    const { io } = fakeStore([mark(1)]);
    const saver = new MarksSaver(io);
    await saver.load();
    saver.edit([]);
    await saver.load();
    expect(saver.state.marks).toEqual([]);
    expect(io.load).toHaveBeenCalledTimes(1);
  });
});
