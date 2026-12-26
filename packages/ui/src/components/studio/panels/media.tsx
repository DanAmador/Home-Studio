import { FolderOpen } from "lucide-react";
import { MediaBody, Projects, SceneRecipes, Templates, useLibraryView, registeredMediaSections, registerMediaSection, registerPanel, type PanelDef } from "../library";
import { HyperframesTab } from "../hyperframes-tab";
import { RecordingsTab } from "../recordings-tab";
import { useStudio } from "../studio-context";
import { usePanelState } from "./state";

export function MediaPanel() {
  return <MediaBody />;
}

export const mediaPanelDef: PanelDef = {
  id: "media",
  label: "Media",
  icon: FolderOpen,
  order: 1,
  Panel: MediaPanel,
  pinned: true,
};

registerPanel(mediaPanelDef);

function RecordingsSection() {
  const { detail, putIn } = useStudio();
  const view = useLibraryView();
  const lists = registeredMediaSections().filter((s) => s.id !== "recordings" && (!s.visible || s.visible(view)));
  return <RecordingsTab detail={detail} putIn={putIn} lists={lists} onShow={view.show} />;
}

function HyperframesSection() {
  const { detail, run, playhead } = useStudio();
  const { picked } = usePanelState();
  return <HyperframesTab detail={detail} run={run} at={() => playhead.get()} picked={picked} />;
}

function RecipesSection() {
  const { producer, open, onAddTake, onAddRecipe } = useLibraryView();
  return <Templates producer={producer} media="footage" open={open} onAddTake={onAddTake} onAddRecipe={onAddRecipe && ((r) => onAddRecipe(r, producer.id))} />;
}

function ScenesSection() {
  const { producer, open, onAddTake, onAddRecipe } = useLibraryView();
  return <SceneRecipes producer={producer} open={open} onAddTake={onAddTake} onAddRecipe={onAddRecipe} />;
}

function CompositionsSection() {
  const { producer, open, onAddComposition } = useLibraryView();
  return <Projects producer={producer} current={open.composition ?? null} onAdd={onAddComposition} />;
}

// Media's lists, in the order Media shows them. A devlog has no recipes of its own to add; a comedian's show has its videos only.
registerMediaSection({ id: "recipes", label: "Recipes", order: 1, Section: RecipesSection, visible: (v) => !v.devlog && !v.simpleShow });
registerMediaSection({ id: "scenes", label: "Scenes", order: 2, Section: ScenesSection, visible: (v) => !v.simpleShow });
registerMediaSection({ id: "recordings", label: "Recordings", showLabel: "Videos", order: 3, Section: RecordingsSection, visible: (v) => v.inStudio });
registerMediaSection({ id: "compositions", label: "Compositions", order: 4, Section: CompositionsSection, visible: (v) => !v.simpleShow });
registerMediaSection({ id: "hyperframes", label: "HyperFrames", order: 5, Section: HyperframesSection, visible: (v) => v.inStudio && !v.simpleShow });
