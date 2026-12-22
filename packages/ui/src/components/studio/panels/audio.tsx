import { AudioLines } from "lucide-react";
import { AudioTab } from "../audio-lane";
import { registerPanel, type PanelDef } from "../library";
import { useStudio } from "../studio-context";

export function AudioPanel() {
  const { detail, run } = useStudio();
  return <AudioTab detail={detail} run={run} />;
}

export const audioPanelDef: PanelDef = {
  id: "audio",
  label: "Audio",
  icon: AudioLines,
  order: 3,
  Panel: AudioPanel,
  visible: (state) => !!state,
};

registerPanel(audioPanelDef);
