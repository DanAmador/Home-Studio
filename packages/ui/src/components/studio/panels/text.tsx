import { Type } from "lucide-react";
import { registerPanel, type PanelDef } from "../library";
import { useStudio } from "../studio-context";
import { TextTab } from "../text-tab";
import { usePanelState } from "./state";

export function TextPanel() {
  const { detail, busy } = useStudio();
  const s = usePanelState();
  return <TextTab detail={detail} onAddNative={s.addNative} onCamera={s.frameCamera ?? null} onCopy={s.copyCue} busy={busy} />;
}

export const textPanelDef: PanelDef = {
  id: "text",
  label: "Text",
  icon: Type,
  order: 2,
  Panel: TextPanel,
  visible: (state) => !!state,
};

registerPanel(textPanelDef);
