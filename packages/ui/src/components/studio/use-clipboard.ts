import { useRef } from "react";
import type { CompositionDetail } from "@homestudio/contract/api";
import { timelineOf } from "@homestudio/contract/hand-edits";
import { type LiveValue, useLiveSelect } from "@/lib/live-value";
import { clipboard, type Copied, copyOf, pasteRefusal, planPaste } from "./clipboard";
import { forgetMoments, useMomentClipboard } from "./moment-lane";
import type { Pick } from "./selection";
import type { DeleteTarget } from "./toolbar";
import { useStable } from "./tracks";
import type { EditByHand } from "./use-hand-edits";

/** Copy, cut, paste and duplicate, for the keys and the right-click menus alike. */
export interface ClipActions {
  copy: (t: DeleteTarget) => void;
  cut: (t: DeleteTarget) => void;
  /** A copy at the playhead, whatever is on the clipboard left there. */
  duplicate: (t: DeleteTarget) => void;
  /** What was copied or cut, put in at the playhead. */
  paste: () => void;
  canPaste: boolean;
  /** The last thing copied is moments: ⌘V is theirs. */
  moments: boolean;
}

export function useClipboard({
  name,
  detail,
  edit,
  remove,
  pickAll,
  refuse,
  playhead,
}: {
  name: string;
  detail: CompositionDetail | undefined;
  edit: EditByHand;
  /** Deletes it, the engine keeping it for a paste. False when nothing was deleted. */
  remove: (t: DeleteTarget, cut: Copied) => Promise<boolean>;
  pickAll: (picks: Pick[]) => void;
  refuse: (why: string) => void;
  /** Seconds. */
  playhead: LiveValue<number>;
}): ClipActions {
  const copied = useLiveSelect(clipboard, (c) => c);
  const moments = !!useMomentClipboard();
  const now = useRef(detail);
  now.current = detail;
  /** What's picked, made ready to paste; null when it can't be, which it says. */
  const made = (t: DeleteTarget): Copied | null => {
    if (!now.current) return null;
    const c = copyOf(name, timelineOf(now.current), t);
    if (typeof c !== "string") return c;
    refuse(c);
    return null;
  };
  const keep = (c: Copied) => {
    clipboard.set(c);
    forgetMoments();
  };
  // A paste is drawn when the engine answers, so the next one waits for it: it goes beside what the first put in.
  const last = useRef<Promise<CompositionDetail | null> | null>(null);
  const putIn = (c: Copied) => {
    const at = playhead.get();
    const mine: Promise<CompositionDetail | null> = (last.current ?? Promise.resolve(null)).then(async (answer) => {
      const on = answer ?? now.current;
      if (!on) return null;
      const plan = planPaste(c, { name, timeline: timelineOf(on) }, at);
      if (typeof plan === "string") return refuse(plan), null;
      const d = await edit(plan.edit);
      if (d) pickAll(plan.picks);
      return d;
    });
    last.current = mine;
    void mine.finally(() => {
      if (last.current === mine) last.current = null;
    });
  };
  const copy = useStable((t: DeleteTarget) => {
    const c = made(t);
    if (c) keep(c);
  });
  const cut = useStable((t: DeleteTarget) => {
    const c = made(t);
    if (!c) return;
    const was = clipboard.get();
    const now: Copied = { ...c, cut: true };
    keep(now);
    void remove(t, now).then((gone) => !gone && clipboard.get() === now && clipboard.set(was));
  });
  const duplicate = useStable((t: DeleteTarget) => {
    const c = made(t);
    if (c) putIn(c);
  });
  const paste = useStable(() => {
    const c = clipboard.get();
    if (c) putIn(c);
  });
  return { copy, cut, duplicate, paste, canPaste: !!copied && !pasteRefusal(copied, name), moments };
}
