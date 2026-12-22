import type { ParameterSpec, RecipeSpec } from "@homestudio/contract";

/** A game producer's `cover` as its describe answered on 2026-10-03, cut to what the editor's tests need. */

/** What cover declares about how it reads (the producer's HomeStudioGroups.cs), as its describe answered on 2026-10-04. */
const DECLARED: Record<string, Partial<ParameterSpec>> = {
  seconds: { group: "stage", title: "Clip ends", short: "Ends" },
  title: { group: "stage", title: "Title" },
  fat: { group: "fat", title: "Body cards" },
  fatColour: { group: "fat", title: "Colour" },
  fatHolds: { group: "fat", title: "Holds", itemLabels: ["R hand", "L hand"] },
  bulkyHolds: { group: "bulky", title: "Holds", itemLabels: ["R hand", "L hand"] },
  hiddenHolds: { group: "hidden", title: "Holds", itemLabels: ["R hand", "L hand"] },
  explosive: { group: "stage", title: "Explosive rounds" },
  blast: { group: "stage", title: "Blast" },
  fatDrop: { group: "fat", title: "Drop height (m)" },
  fatRight: { group: "fat" },
  bulkyRight: { group: "bulky" },
  fatJump: { group: "fat", title: "Fat body hops" },
  hiddenRight: { group: "hidden" },
  hiddenAims: { group: "hidden", title: "Hidden shooter turns to aim", short: "Aims", role: "moment" },
  faceOff: { group: "stage", title: "Bodies turn to face each other", short: "Face off", role: "moment" },
  holdUntil: { group: "stage", title: "The exchange turns real", short: "Turns real", role: "moment" },
  pitch: { group: "camera", title: "Tilt down (°)" },
  size: { group: "camera", title: "Picture size" },
  tuning: { group: "stage", title: "Tuning" }
};

const p = (name: string, type: ParameterSpec["type"], def?: unknown, extra: Partial<ParameterSpec> = {}): ParameterSpec => ({ name, type, ...(def !== undefined ? { default: def } : {}), ...DECLARED[name], ...extra });

export const cover: RecipeSpec = {
  name: "cover",
  about: "The itch.io cover.",
  needs: { ui: false, stage: null },
  parameters: [
    p("seconds", { kind: "number" }, 10),
    p("title", { kind: "text" }, "UN-DE-CA|B-R-A-W-L"),
    p("fat", { kind: "entries", of: "bodyCard", tag: "wearable" }, ["Barrel", "Barrel"]),
    p("fatColour", { kind: "colour" }, "#7DB33F"),
    p("fatHolds", { kind: "values", name: "weapon", max: 2 }, [{ item: "Revolver" }]),
    p("bulkyHolds", { kind: "values", name: "weapon", max: 2 }, [{ item: "Bat" }]),
    p("hiddenHolds", { kind: "values", name: "weapon", max: 2 }, [{ item: "Revolver" }]),
    p("explosive", { kind: "choices", options: [{ id: "fat" }, { id: "bulky" }, { id: "hidden" }] }, ["fat", "hidden"]),
    p("blast", { kind: "entry", of: "item", tag: "blast" }, "Grenade"),
    p("fatDrop", { kind: "number" }, 30),
    p("fatRight", { kind: "times" }, []),
    p("bulkyRight", { kind: "times" }, [6.5]),
    p("fatJump", { kind: "times" }, [3.8]),
    p("hiddenRight", { kind: "times" }, [7.5, 7.8]),
    p("hiddenAims", { kind: "number" }, 7.1),
    p("faceOff", { kind: "number" }, 5),
    p("holdUntil", { kind: "number" }, 6.1),
    p("pitch", { kind: "number" }, 12),
    p("size", { kind: "size" }, "1920x1080", { universal: true }),
    p("tuning", { kind: "tuning" }, {}, { universal: true }),
  ],
  groups: [
    {
      id: "fat",
      title: "Fat body",
      short: "FAT",
      about: "The body dropped in on the left",
      sections: [
        {
          title: "Holds",
          parameters: [
            "fatHolds"
          ]
        },
        {
          title: "Body",
          parameters: [
            "fat",
            "fatColour",
            "fatDrop"
          ]
        }
      ]
    },
    {
      id: "bulky",
      title: "Bulky body",
      short: "BLK",
      about: "The body dropped in on the right",
      sections: [
        {
          title: "Holds",
          parameters: [
            "bulkyHolds"
          ]
        }
      ]
    },
    {
      id: "hidden",
      title: "Hidden shooter",
      short: "HID",
      about: "Waits off the left edge of the picture until the fat body is batted out, then shoots",
      sections: [
        {
          title: "Holds",
          parameters: [
            "hiddenHolds"
          ]
        }
      ]
    },
    {
      id: "stage",
      title: "Stage",
      short: "ST",
      about: "The whole shot: how long it runs, its title and tiles, when the fight turns real",
      sections: [
        {
          title: "Title and tiles",
          parameters: [
            "title"
          ]
        },
        {
          title: "The fight",
          parameters: [
            "blast"
          ]
        },
        {
          title: "Hands and tuning",
          parameters: [
            "tuning"
          ]
        }
      ]
    },
    {
      id: "camera",
      title: "Camera",
      short: "CAM",
      about: "How the shot is framed: the picture's size, the tilt, where heads and feet land",
      sections: [
        {
          title: "Framing",
          parameters: [
            "size",
            "pitch"
          ]
        }
      ]
    }
  ],
  main: "stage",
  length: "seconds",
  columns: [
    {
      name: "fatDamage",
      title: "Damage taken",
      group: "fat"
    },
    {
      name: "fatAcross",
      title: "Sideways position",
      group: "fat"
    },
    {
      name: "fatDeep",
      title: "Depth",
      group: "fat"
    },
    {
      name: "fatUp",
      title: "Height",
      group: "fat"
    },
    {
      name: "fatGrounded",
      title: "On the ground",
      group: "fat"
    },
    {
      name: "fatToMark",
      title: "Distance from its mark",
      group: "fat"
    },
    {
      name: "fatRight",
      title: "Right hand pressed",
      group: "fat"
    },
    {
      name: "fatLeft",
      title: "Left hand pressed",
      group: "fat"
    },
    {
      name: "bulkyDamage",
      title: "Damage taken",
      group: "bulky"
    },
    {
      name: "bulkyAcross",
      title: "Sideways position",
      group: "bulky"
    },
    {
      name: "bulkyDeep",
      title: "Depth",
      group: "bulky"
    },
    {
      name: "bulkyUp",
      title: "Height",
      group: "bulky"
    },
    {
      name: "bulkyGrounded",
      title: "On the ground",
      group: "bulky"
    },
    {
      name: "bulkyToMark",
      title: "Distance from its mark",
      group: "bulky"
    },
    {
      name: "bulkyRight",
      title: "Right hand pressed",
      group: "bulky"
    },
    {
      name: "bulkyLeft",
      title: "Left hand pressed",
      group: "bulky"
    },
    {
      name: "hiddenDamage",
      title: "Damage taken",
      group: "hidden"
    },
    {
      name: "hiddenAcross",
      title: "Sideways position",
      group: "hidden"
    },
    {
      name: "hiddenDeep",
      title: "Depth",
      group: "hidden"
    },
    {
      name: "hiddenUp",
      title: "Height",
      group: "hidden"
    },
    {
      name: "hiddenGrounded",
      title: "On the ground",
      group: "hidden"
    },
    {
      name: "hiddenToMark",
      title: "Distance from its mark",
      group: "hidden"
    },
    {
      name: "hiddenRight",
      title: "Right hand pressed",
      group: "hidden"
    },
    {
      name: "hiddenLeft",
      title: "Left hand pressed",
      group: "hidden"
    }
  ],
};

export const spec = (name: string): ParameterSpec => cover.parameters.find((s) => s.name === name)!;

/** `cover` as a producer that declares nothing about how it reads (the same producer before 2026-10-04): what the generic reading gets. */
export const undeclared: RecipeSpec = {
  name: cover.name,
  about: cover.about,
  needs: cover.needs,
  parameters: cover.parameters.map(({ group: _group, title: _title, short: _short, role: _role, itemLabels: _labels, ...rest }) => rest),
};
