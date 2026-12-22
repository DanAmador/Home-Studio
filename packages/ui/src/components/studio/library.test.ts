import { ListOrdered } from "lucide-react";
import { describe, expect, it } from "vitest";
import { registeredMediaSections, registeredPanels, registerPanel, tabOrder, unregisterPanel, type PanelDef } from "./library";
import type { PanelState } from "./panels/state";

/** A composition is open: the panel state is provided (its content does not matter to which tabs show). */
const inStudio = { fromSource: false } as PanelState;

describe("studio side-panel registry", () => {
  it("registers the default panels, Media among them, in order", () => {
    expect(registeredPanels().map((p) => p.id)).toEqual(["script", "media", "text", "audio", "languages"]);
    expect(tabOrder(registeredPanels(), undefined, inStudio)).toEqual(["script", "media", "text", "audio", "languages"]);
  });

  it("hides panels whose node is null or whose visible() returns false", () => {
    expect(tabOrder(registeredPanels(), { languages: null }, inStudio)).toEqual(["script", "media", "text", "audio"]);
    const templateNodes = {
      ...Object.fromEntries(registeredPanels().map((p) => [p.id, null])),
      text: "marks",
    };
    expect(tabOrder(registeredPanels(), templateNodes)).toEqual(["media", "text"]);

    const custom: PanelDef[] = [
      ...registeredPanels(),
      { id: "hidden-panel", label: "Hidden", icon: ListOrdered, order: 5, visible: () => false, Panel: () => null },
    ];
    expect(tabOrder(custom, undefined, inStudio)).toEqual(["script", "media", "text", "audio", "languages"]);
  });

  it("shows a comedian's show Languages only once it has a second one", () => {
    const show = { ...inStudio, simpleShow: true };
    expect(tabOrder(registeredPanels(), undefined, show)).toEqual(["script", "media", "text", "audio"]);
    expect(tabOrder(registeredPanels(), undefined, { ...show, translated: true })).toContain("languages");
  });

  it("plugs in and removes a throwaway panel definition at its order", () => {
    registerPanel({
      id: "setlist",
      label: "Set list",
      icon: ListOrdered,
      order: 5,
      Panel: () => null,
    });
    try {
      expect(registeredPanels().map((p) => p.id)).toEqual(["script", "media", "text", "audio", "languages", "setlist"]);
      expect(tabOrder(registeredPanels(), undefined, inStudio)).toEqual(["script", "media", "text", "audio", "languages", "setlist"]);
    } finally {
      unregisterPanel("setlist");
    }
    expect(registeredPanels().map((p) => p.id)).toEqual(["script", "media", "text", "audio", "languages"]);
  });

  it("shows Media alone, always, where no composition is open", () => {
    expect(tabOrder(registeredPanels())).toEqual(["media"]);
    // The take studio nulls every registered panel by id, Media's too: it stays.
    expect(tabOrder(registeredPanels(), Object.fromEntries(registeredPanels().map((p) => [p.id, null])))).toEqual(["media"]);
  });

  it("hides the languages tab for a cut of one recording", () => {
    expect(tabOrder(registeredPanels(), undefined, { fromSource: true } as PanelState)).toEqual(["script", "media", "text", "audio"]);
  });

  it("removing a panel's registration removes its tab and nothing else", () => {
    const audio = registeredPanels().find((p) => p.id === "audio")!;
    unregisterPanel("audio");
    try {
      expect(tabOrder(registeredPanels(), undefined, inStudio)).toEqual(["script", "media", "text", "languages"]);
    } finally {
      registerPanel(audio);
    }
    expect(tabOrder(registeredPanels(), undefined, inStudio)).toEqual(["script", "media", "text", "audio", "languages"]);
  });

  it("registers Media's lists in order", () => {
    expect(registeredMediaSections().map((s) => s.id)).toEqual(["recipes", "scenes", "recordings", "compositions", "hyperframes"]);
  });
});
