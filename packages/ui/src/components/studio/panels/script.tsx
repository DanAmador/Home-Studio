import { ScrollText } from "lucide-react";
import { registerPanel, type PanelDef } from "../library";
import { ScriptTab } from "../script-tab";
import { usePanelState } from "./state";

export function ScriptPanel() {
  const s = usePanelState();
  return (
    <ScriptTab
      moments={s.moments}
      failed={s.scriptFailed}
      comments={s.comments}
      scope={s.scriptScope}
      pick={s.pick}
      setMarked={s.setMarked}
      cut={s.cutSpan}
      reorder={s.reorder}
      askAbout={s.askAbout}
      addAt={s.fromSource ? null : (kind, at, slot) => s.addNative(kind, at, slot)}
      pickComment={s.pickComment}
      refilm={s.refilm}
    />
  );
}

export const scriptPanelDef: PanelDef = {
  id: "script",
  label: "Script",
  icon: ScrollText,
  order: 0,
  Panel: ScriptPanel,
  visible: (state) => !!state,
};

registerPanel(scriptPanelDef);
