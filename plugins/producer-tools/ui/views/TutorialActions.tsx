import { useState } from "react";
import { Clapperboard, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProjectActionsProps } from "@/lib/extensions";
import { recipesHref } from "@/lib/route";
import { NewTutorial } from "./NewTutorial";

/** A tutorial project's header actions, in place of Run: New tutorial (its dialog), and Film a recipe (or Film again). */
export function TutorialActions({ project, producer, next, compositions }: ProjectActionsProps) {
  const [making, setMaking] = useState(false);
  const filming = next.key === "film" || next.key === "film-again";
  return (
    <>
      <Button variant="outline" disabled={!producer} onClick={() => setMaking(true)}>
        <Plus className="size-4" /> New tutorial
      </Button>
      <Button asChild>
        <a href={filming ? next.href : recipesHref(producer?.id ?? "")}>
          <Clapperboard className="size-4" /> {next.key === "film-again" ? "Film again" : "Film a recipe"}
        </a>
      </Button>
      {making && producer && <NewTutorial project={project} producer={producer} taken={compositions} onOpenChange={setMaking} />}
    </>
  );
}
