# One step definition, one file per step, and prep parts on one list

Today a workflow step is written six different ways in `packages/engine/src/workflows/nodes/builtins.ts` (1263 lines), its shown name and description live in a separate screen table (`PALETTE_NAMES` in `packages/ui/src/components/workflows/graph.ts`), aliases are duplicate registry entries, and prep is a second system with its own list, its own recipe file shape (`PrepRecipe` in `packages/contract/src/prep.ts`) and a drawn-only workflow copy that is swapped back to a prep recipe at run time (`packages/engine/src/workflows/prep-workflows.ts`). From now on a step has one definition in one file, prep parts sit on the same list, and a prep recipe is stored as a workflow.

**What a step definition is.** Every step is one default export in `packages/engine/src/workflows/nodes/<id>.ts`; `nodes/index.ts` only imports and lists them. Today's `nodes/builtins.ts` (`NodeEntry` in `packages/engine/src/workflows/nodes.ts`) is split by move, not rewritten.

```ts
type StepDef = {
  id: string
  was?: string[]            // old ids that still load (replaces alias entries)
  name: string              // shown name, plain words
  about: string             // one sentence, no ticket numbers, no model names
  stage: "bring-in" | "read" | "find" | "review" | "dress" | "export" | "glue"
  lane: "instant" | "analyser" | "agent" | "renderer" | "film" | "gate" | "none"
  takes: Port[]; makes: Port[]; params: Param[]
  needs?: {
    os?: ("darwin" | "win32" | "linux")[]
    gpu?: boolean
    programs?: string[]     // "ffmpeg", "swiftc", "python"
    models?: { id: string; url: string; bytes: number }[]
    tracks?: string[]       // lines or tracks it reads: "people", "audio-events"
    without?: string        // what it does when a needed track is absent
  }
  run: (ctx) => Promise<Outputs>
}
```

**Rules.**
1. **One file per step, names in the definition.** Each step lives in `packages/engine/src/workflows/nodes/<id>.ts`. Its shown `name` and one-sentence `about` move from `PALETTE_NAMES` into the definition, and the contract carries `name`, `about`, `stage` and `needs` (plus the machine's readiness report) to the screens through `GET /api/nodes`.
2. **Aliases on the definition.** Old step ids live in `was?: string[]` on the definition they resolve to, never as a second entry in the registry.
3. **Lanes and call shape.** `lane` keeps `"none"` alongside `"instant" | "analyser" | "agent" | "renderer" | "film" | "gate"` because `review`, `review-sync`, `workflow`, `clips` and `reference-recording` use `"none"` today. `run(ctx)` in the sketch above represents today's `NodeEntry` execution shape (`run?`, or a tool call through `args`, `before` and `outputs` in `packages/engine/src/workflows/nodes.ts`), not a new call convention.
4. **Stage is a tag for colour and filtering, never a column.** The workflow viewer stays a free node graph with its wires (`@xyflow/react`). A step's `stage` (`bring-in`, `read`, `find`, `review`, `dress`, `export`, `glue`) colours its card and filters or dims the graph and the steps shelf; it never sets where a card sits.
5. **Prep parts on the same list.** A prep module (`packages/prep-modules/*/prep-module.json`) is read into a `StepDef` with `stage: "read"` and `id: "prep:<capability>"`. `who-said` and `pose-vision` each get a `prep-module.json` manifest so every prep part enters the same `GET /api/nodes` list, the same machine check and the same graph shelf.
6. **A prep recipe is stored as a workflow.** A prep is a workflow whose steps are `prep:<capability>` steps. When the conductor runs a `prep:<capability>` step, it asks the prep runner for that capability on that recording, keeping the prep runner's sidecar cache, queue and per-machine module choice underneath. The drawn-only workflow copy and the run-time swap in `prep-workflows.ts` are removed. Old `PrepRecipe` files and old ids keep loading through a reader that turns them into the workflow shape.
7. **Build order.**
   - **559**: split `nodes/builtins.ts` into one file per step, move `name`, `about`, `stage` and `was` onto each definition, read prep module manifests into the same list, and store prep recipes as workflows.
   - **560**: remove unused steps (`clips` stays as a real source step; `passes.mjs` and `vote.mjs` stay for comedy-pass; the three old workflow ids stay hidden rather than dropped because past runs name them).
   - **561**: fill `needs` on every step, attach the machine report to `GET /api/nodes`, and grey out steps this machine cannot run with the reason.
   - **537** (one Prep with variations, on `steps-and-workflows`): runs after **559** on the unified shape.

```mermaid
flowchart LR
  S["workflows/nodes/&lt;id&gt;.ts<br/>StepDef (name, about, stage, lane, needs, was)"] --> L["One step registry<br/>GET /api/nodes"]
  P["prep-modules/*/prep-module.json<br/>(including who-said, pose-vision)"] -- "stage: 'read'<br/>id: 'prep:&lt;capability&gt;'" --> L
  L --> G["Free node graph &amp; Steps shelf<br/>(stage colours &amp; filters; PALETTE_NAMES gone)"]
  W["Saved workflow or Prep workflow<br/>(old PrepRecipe read into workflow shape)"] --> C["Workflow conductor"]
  C -- "ordinary step" --> S
  C -- "prep:&lt;capability&gt; step" --> R["Prep runner<br/>(sidecar cache, queue, per-machine module choice)"]
```

We chose one step definition and storing prep recipes as workflows over keeping two parallel registries and a drawn-only workflow view of prep because what the graph draws is now what the conductor runs, and adding a step or checking what a machine can run touches one file and one list. The costs:
- `nodes/builtins.ts` splits into one file per step, and `who-said` and `pose-vision` need manifest files;
- the conductor routes `prep:<capability>` steps to the prep runner instead of swapping the whole workflow before starting;
- a reader must keep turning existing `PrepRecipe` files and `was` aliases into the workflow shape so saved data keeps opening.

Decided 2026-11-09, owner: *"And audit all nodes and write a plan on unifying them in a clean manner, remove redundancy and make the windows port easier… I feel having this kanban style make it less obvious what is connected to what. I do like the different types of steps, why not have them be in a way to quickly filter nodes but still have the node workflow?"*
