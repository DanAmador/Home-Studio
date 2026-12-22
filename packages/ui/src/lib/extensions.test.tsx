import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CONFIGURATIONS } from "./configuration";
import { DESTINATIONS } from "./deliveries";
import { projectKindOf, projectTabs, registerConfiguration, registerDestination, registerProjectKind, registerSlot, Slot, slotted } from "./extensions";
import { KINDS } from "./projects";
import { layoutForKind } from "@/components/studio/layouts";

describe("what a plug-in adds (757)", () => {
  it("is nothing while none is loaded: every place empty, the lists the app's own", () => {
    expect(renderToStaticMarkup(<Slot name="header.below" props={{ producers: [], producer: null }} />)).toBe("");
    expect(slotted("settings.engine")).toEqual([]);
    expect(projectTabs()).toEqual([]);
    expect(KINDS.map((k) => k.id)).toEqual(["show", "trailer", "blank"]);
    expect(DESTINATIONS.map((d) => d.id)).toEqual(["youtube", "tiktok"]);
  });

  it("shows each component a place holds, in order, given the place's props", () => {
    registerSlot("project.footage", ({ producers }) => <p>a:{producers.length}</p>);
    registerSlot("project.footage", ({ producers }) => <p>b:{producers.length}</p>);
    expect(renderToStaticMarkup(<Slot name="project.footage" props={{ producers: [{ id: "x" } as never] }} />)).toBe("<p>a:1</p><p>b:1</p>");
  });

  it("adds a kind Full offers, with its layout, and a configuration and a destination once each", () => {
    registerProjectKind({ id: "lesson" as never, label: "Lesson", blurb: "b", layout: "steps" });
    registerProjectKind({ id: "lesson" as never, label: "Lesson", blurb: "b", layout: "steps" });
    expect(KINDS.filter((k) => k.id === ("lesson" as never))).toHaveLength(1);
    expect(CONFIGURATIONS.full!.kinds).toContain("lesson");
    expect(projectKindOf("lesson" as never)?.label).toBe("Lesson");
    expect(layoutForKind("lesson" as never)).toBe("steps");
    registerConfiguration({ id: "school", name: "School", kinds: ["lesson" as never], namePlaceholder: "" });
    expect(CONFIGURATIONS.school?.name).toBe("School");
    registerDestination({ id: "crm" as never, name: "CRM", purpose: "", approval: false });
    registerDestination({ id: "crm" as never, name: "CRM", purpose: "", approval: false });
    expect(DESTINATIONS.map((d) => d.id)).toEqual(["youtube", "tiktok", "crm"]);
  });
});
