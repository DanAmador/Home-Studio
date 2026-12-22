# A project is a stored record, a composition has a role, and everything points one way

Today a project is only a name worked out from a library folder, a producer or a composition's `meta:project` unless something was picked for it in `projects.json`; each workflow run makes another copy of a show composition; and an export's cut name is not kept when a cut is renamed or removed. This decision extends ADR 0005 (compositions refer to what they use, never copy it) and ADR 0010 (a project keeps its picks in `projects.json`, and a run remembers its project) so that the project, its compositions, its cuts, its runs and its exports hang together in one one-way model.

```mermaid
flowchart TD
  P[Project] --> F[Footage: files]
  F --> L[Lines]
  P --> C[Compositions]
  C --> SH[show: a recording laid out whole]
  C --> FI[film: authored]
  C --> CO[copy: a detached cut]
  SH --> CU[Cuts]
  P --> R[Runs: a workflow preset over this project's footage]
  P --> E[Exports]
  E -->|of| CU
  E -->|of| C
  CU -->|on| F
  R -.madeBy.-> L
  R -.madeBy.-> CU
  R -.madeBy.-> E
```

**Three record shapes.**

1. **Project (`projects.json` in the store root, extending ADR 0010):**
   ```ts
   type StoredProject = {
     id: string                              // the key in projects.json (today's name string)
     title: string                           // shown name; renaming a project changes title, never id
     footage?: FootageRef[]                  // folders set in it + picks (recording folder/file or producer shot)
     picks: ProjectPick[]                    // kept as in ADR 0010
     brand?: string
     workflow?: { id: string; preset?: string } // the workflow and preset this project runs
     createdAt: string
     madeBy: MadeBy
   }
   ```
   Projects stay in the single `projects.json` file ADR 0010 chose (rather than one file per project, which would need a slug id while `meta:project`, `folder.json` and `run.project` all hold the name string). A project found the old way (from a library folder, a producer, or a composition's `meta:project`) is read as a project with that `id` and a `title` made from the name, and is written to `projects.json` only when edited. This also settles ADR 0010's open question on renaming: renaming a project updates its `title` in `projects.json` without rewriting its `id`, folder bindings or compositions. The workflow preset lives in `workflow: { id, preset }` (no separate top-level `preset` field).

2. **Composition role (`role` in `composition.json`):**
   ```ts
   type CompositionRole = "show" | "film" | "copy"
   ```
   - `show`: one recording, or one synced set of recordings, laid out whole; the only composition role that holds cuts.
   - `film`: an authored composition—a tutorial, a trailer, an explainer, a devlog.
   - `copy`: a cut detached into its own composition via Detach a copy; remembers `{ source, cut }` in `meta:source`.
   The role is stored in `composition.json` when a composition is made. Existing compositions get their role on read: has `cuts.json` or was wrapped from a recording for a workflow run → `show`; has `meta:source` with a `cut` → `copy`; else `film`.

3. **Export (`render.json` and `GET /api/exports`):**
   ```ts
   type ExportRecord = {
     id: string
     of: { composition: string; cut?: string }
     name: string                            // the cut's name at export time (or composition title)
     shape: string
     quality: "draft" | "final"
     seconds: number
     madeBy: MadeBy
     file: string
   }
   ```
   `render.json` already records `cut` (the cut's id) and `label` (a slug of the cut's name); it gains `name`—the cut's human-readable name at export time—so a renamed or removed cut's export still reads right.

**Rules.**
1. **A project is a stored record** in `projects.json`, keyed by `id`, with `title`, `picks` (and folders set in it), `brand?`, `workflow?: { id, preset? }` and `createdAt`. ADR 0010's pick survival rules (on library move and remove) and run-project resolution (`asked`, then `inputs`, then `none`) stay unchanged.
2. **A composition has a role (`show`, `film`, `copy`).** Only a `show` holds cuts.
3. **One show per recording per project.** A workflow that needs a show for a recording uses the project's existing show for that recording instead of creating a second composition. A run never makes a duplicate show; its cuts on that show are told apart by `madeBy.run`. Running again replaces that workflow's untouched `proposed` cuts and keeps any cut a person approved, rejected or edited.
4. **Everything points one way; nothing is copied (extends ADR 0005).** Export → cut → show → file. A workflow run owns no data: each line, cut and export carries `madeBy { by, at, run, workflow, node, item }`, and "what did this run make" is a query over those records rather than a list stored inside the run.
5. **An export says what it is of (`of: { composition, cut? }`) and keeps `name`.**
6. **A workflow is a recipe; a preset is its setting for a use case; a run is one pass.** None of them stores footage, cuts or pictures.
7. **Each screen answers one question.** Project page: what do I have and what is next. Studio: one composition over time, every kind of data a lane. Cuts board and Script: review and text views of the same composition. Workflow viewer: how things get made, and what each run did.

We chose extending `projects.json`, `composition.json` and `render.json` in place over introducing per-project files or storing run outputs inside `workflow-runs/` because every existing reference (`meta:project`, `folder.json`, `run.project`, `render.json`) keeps working without a store migration, and querying `madeBy.run` cannot drift from the cuts and exports on disk. The costs:
- old compositions without `role` in `composition.json` infer `show`, `copy` or `film` on read until next written;
- finding what a run made scans the project's cuts and exports for `madeBy.run` rather than reading a list on the run record.

Decided 2026-11-09, owner: *"How do we bring everything together ? The workflow, the projects and the compositions. Does this already account for a clean data model ?"*
