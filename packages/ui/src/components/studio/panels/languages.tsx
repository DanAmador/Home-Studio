import { Languages } from "lucide-react";
import { LanguagesPanel } from "../languages-panel";
import { registerPanel, type PanelDef } from "../library";
import { usePanelState } from "./state";

export function LanguagesTab() {
  const s = usePanelState();
  return <LanguagesPanel language={s.language} setLanguage={s.setLanguage} onEdited={s.reload} />;
}

export const languagesPanelDef: PanelDef = {
  id: "languages",
  label: "Languages",
  icon: Languages,
  order: 4,
  Panel: LanguagesTab,
  /** A cut of one recording has no other languages; a comedian's show has the tab once it has a second one. */
  visible: (state) => !!state && !state.fromSource && (!state.simpleShow || !!state.translated),
};

registerPanel(languagesPanelDef);
