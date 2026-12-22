import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, explain } from "@/lib/api";
import { newMark, type Mark, type MarkKind, type MarkPin } from "./model";
import { anyUnsaved, failedSaves, saverFor, subscribeSavers, type MarksSaver, type SaverState } from "./saver";

export type MarksSave = "none" | "loading" | "unreadable" | "saved" | "unsaved" | "saving" | "failed";

export interface MarksApi {
  marks: Mark[];
  /** The store's marks are in, so the marks can be edited. */
  ready: boolean;
  selectedId: string | null;
  /** Drawing the picked zoom's spot or highlight's region straight on the picture. */
  aim: boolean;
  save: MarksSave;
  /** Why the marks couldn't be read or saved, in words. */
  error: string | null;
  /** Reads the marks again after they couldn't be read, or sends the edits again after a failed save. */
  retry: () => void;
  add: (kind: MarkKind, pin: MarkPin, patch?: Partial<Mark>) => Mark | null;
  update: (id: string, patch: Partial<Mark>) => void;
  remove: (id: string) => void;
  select: (id: string | null) => void;
  setAim: (aim: boolean) => void;
}

const words = (error: unknown) => {
  const { title, detail } = explain(error);
  return `${title}. ${detail}`;
};

const NO_STATE: SaverState = { marks: [], loaded: false, loading: false, loadError: null, dirty: false, saving: false, saveError: null };

function statusOf(shot: string | null, s: SaverState): MarksSave {
  if (shot === null) return "none";
  if (s.loadError) return "unreadable";
  if (!s.loaded) return "loading";
  if (s.saveError) return "failed";
  if (s.saving) return "saving";
  return s.dirty ? "unsaved" : "saved";
}

/**
 * A shot's marks, kept in the store (`GET`/`PUT /api/marks`) through its `MarksSaver`. Edits show at
 * once and are saved once editing pauses; leaving the shot saves what is waiting, and a save that
 * fails keeps the edits (the page says so, with a Retry).
 */
export function useShotMarks(producer: string, shot: string | null): MarksApi {
  const saver: MarksSaver | null = useMemo(
    () =>
      shot === null
        ? null
        : saverFor(`${producer}/${shot}`, () => ({
            load: async () => (await api.marks(producer, shot)).marks,
            save: async (marks) => (await api.saveMarks(producer, shot, marks)).marks,
            explain: words,
          })),
    [producer, shot],
  );
  const state = useSyncExternalStore(
    useCallback((l: () => void) => saver?.subscribe(l) ?? (() => undefined), [saver]),
    () => saver?.state ?? NO_STATE,
  );
  const [selectedId, setSelected] = useState<string | null>(null);
  const [aim, setAim] = useState(false);

  // Read the store's marks when the shot opens (a shot with edits still waiting keeps them), and save what waits when it is left.
  useEffect(() => {
    if (!saver) return;
    void saver.load();
    return () => void saver.flush();
  }, [saver]);

  const picked = useRef(selectedId);
  picked.current = selectedId;

  const add = useCallback(
    (kind: MarkKind, pin: MarkPin, patch?: Partial<Mark>) => {
      const mark = newMark(kind, pin, patch);
      if (!saver?.edit([...saver.state.marks, mark])) return null;
      setSelected(mark.id);
      setAim(false);
      return mark;
    },
    [saver],
  );
  const update = useCallback((id: string, patch: Partial<Mark>) => void saver?.edit(saver.state.marks.map((m) => (m.id === id ? { ...m, ...patch } : m))), [saver]);
  const remove = useCallback(
    (id: string) => {
      if (!saver?.edit(saver.state.marks.filter((m) => m.id !== id))) return;
      setSelected((s) => (s === id ? null : s));
      setAim(false);
    },
    [saver],
  );
  const select = useCallback((id: string | null) => {
    if (id !== picked.current) setAim(false);
    setSelected(id);
  }, []);
  const retry = useCallback(() => void (saver?.state.loadError ? saver.load() : saver?.retry()), [saver]);

  return useMemo(
    () => ({ marks: state.marks, ready: state.loaded, selectedId, aim, save: statusOf(shot, state), error: state.loadError ?? state.saveError, retry, add, update, remove, select, setAim }),
    [state, shot, selectedId, aim, retry, add, update, remove, select],
  );
}

/**
 * The shots whose marks couldn't be saved, wherever you are on the page, and a warning before the
 * page is left with marks not yet in the store.
 */
export function useUnsavedMarks(): [string, MarksSaver][] {
  const version = useSyncExternalStore(subscribeSavers, () => failedSaves().map(([k, s]) => `${k}:${s.state.saveError}`).join("|"));
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!anyUnsaved()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => failedSaves(), [version]);
}
