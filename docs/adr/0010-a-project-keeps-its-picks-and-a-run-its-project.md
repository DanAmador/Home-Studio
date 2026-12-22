# A project keeps what was picked for it in one store file, and a run says which project started it

Today a project is only guessed: a composition's own `meta:project`, else its footage's library folder's project (set, else the folder's name), else its first producer, else Loose. That can take in a whole folder but not one recording from another folder, nor a producer's shot, and a run doesn't know which project started it. From now on a project holds three kinds of thing, and a run remembers its project.

**What a project holds.**
- **Folders**, whole, as today: a library folder is in the project its `.meta/folder.json` sets, else in the project of its own name. Nothing about this changes, so the folder projects, the producer projects and Loose keep their compositions with no migration.
- **Picks**: single recordings and producer shots chosen for it from anywhere. A pick only points at the thing. Nothing is copied or moved (ADR 0005). One recording or shot may be picked for several projects.
- **Compositions**, as today: each is in exactly one project by the rule above. A pick never moves a composition. A composition made from a project's page names that project in its `meta:project`, so what is cut from picked footage lands there.

Renders are their compositions' and runs are their own (below). Neither is stored on the project.

**Where picks live.** One file for every project, `projects.json` at the store's root, written whole by the engine (staged, then renamed, as `store.writeJson` does), one write at a time:

```json
{
  "projects": {
    "Open Mic Monday": {
      "madeBy": { "by": "person", "at": "2026-11-08T14:02:11.000Z" },
      "picks": [
        { "kind": "recording", "recording": "inbox/crowd-wide.mp4", "madeBy": { "by": "person", "at": "2026-11-08T14:03:40.000Z" } },
        { "kind": "shot", "producer": "game", "shot": "cover-proof/a-home-run-2", "madeBy": { "by": "claude", "at": "2026-11-08T14:05:02.000Z", "tool": "pick_for_project" } }
      ]
    }
  }
}
```

- The key is the project's name, the same string a folder's `project` and a composition's `meta:project` hold (trimmed, at most 100 characters).
- `madeBy` on the project is what made the entry. `madeBy` on a pick is who picked it, the provenance 352 keeps on everything made.
- A recording pick names the recording by its library name, `<folder>/<file>`. A shot pick names its producer's id and the shot's id (its folder under the producer's shots, `cover` or `exp/case`).
- A project that has no folder and no compositions yet exists because it has an entry here: **New project** writes one with no picks. A project only folders or compositions name needs no entry, and gets one the first time something is picked for it.
- One file, not one per project: project names are free text, so a file per project would need a slug that could collide. A few projects with a few dozen picks each is a small file.

**Picks survive renames and deletes.**
- A recording renamed or moved to another folder (`Library.move`) has every pick naming it rewritten to its new name in the same move, the way its track edits already move with it. A pick never stops a move. A composition playing the recording still does, as today.
- A recording taken out of the library (`Library.remove`) is taken out of every project's picks in the same removal. It was made once and is gone, and a pick of nothing would be noise. A pick is only a pointer, so nothing else is lost.
- A linked recording whose original is gone stays picked and is answered `missing`, as the library already marks it.
- A shot is never renamed or overwritten. A picked shot whose folder has gone stays picked and is answered `missing`: it can be filmed again from its case.
- The library calls into the projects module for both, through one callback in its options, as it already calls `usedBy`.

**How picks and guessed membership combine in the projects answer.** `GET /api/projects-list` takes the union of the names that compositions give (today's rule), that folders give (set, else own name) and that `projects.json` keeps. Each project lists its compositions, folders and producers as today, plus its `picks`. A pick of a recording whose folder is already in that project is not written: the add answers the project unchanged, so a recording is listed once. Loose stays the compositions no project holds; it has no folders and no picks.

**How a run gets its project.** It is decided once, when Run is pressed, and kept on the run:
1. **Asked**: the request names it (`WorkflowRunRequest.project`), sent by a project page's Run a workflow or by the graph opened with `?project=`. `null` asks for no project (Loose). A name no project has is refused with 400.
2. **Inputs**: else the run's inputs in the workflow's declared order, a list element by element, and the first that gives a project wins. A recording gives its folder's project (set, else the folder's name). A composition gives its project. A cut gives its source composition's project. Other kinds give none. Picks are not used here: a recording may be picked for several projects, and the project Run was pressed in already names the one meant. A folder's arrival that starts its workflow lands here, with its recording.
3. **None**: else the run is in no project and shows under Loose.

A run made before this has no `project` in its file. It is worked out on read by rule 2, else 3, and not written back. A parked old run that moves on writes it with its next change.

```mermaid
flowchart LR
  folder["library folder<br/>(set project, else its own name)"] --> P(("project"))
  picks["projects.json picks<br/>recording folder/file<br/>shot producer + id"] --> P
  comp["composition<br/>(meta:project, else its footage's folder,<br/>else its first producer)"] --> P
  P --> renders["its renders<br/>(its compositions')"]
  run["workflow run"] -- "1 asked: where Run was pressed<br/>2 inputs: recording's folder, composition's project<br/>3 none: Loose" --> P
  run -- "made by" --> renders
```

**API the next tickets build** (names only; each ticket settles its fields):
- 481, picks: `ProjectPick` (`{ kind: "recording"; recording }` or `{ kind: "shot"; producer; shot }`). `ProjectSummary.picks`: the project's picks, each with `missing?` and `madeBy`. `POST /api/projects` with `NewProjectRequest { name }`, 409 for a name a project already has. `PUT /api/projects/:name/picks` with `ProjectPicksRequest { add?, remove? }`, answering the project's `ProjectSummary`. Claude tools `new_project` and `pick_for_project`, beside `move_to_project`.
- 482, runs: `WorkflowRunRequest.project?: string | null`. `WorkflowRun.project?: string | null` and `WorkflowRun.projectFrom?: RunProjectSource` (`"asked" | "inputs"`, unsaid when none). The same two on `WorkflowRunListing`, always answered. `GET /api/workflow-runs?project=<name>`, where an empty `project=` is Loose, as `ProjectRequest` already reads `""` as none. `run_workflow` and `runs` take `project`.
- 483, project page: composes `projects-list`, `GET /api/exports` and `GET /api/workflow-runs?project=`. `Export` gains `project: string | null`, its composition's project. `Export.madeBy` and `Export.run` already say what made a render. `GET /api/exports` and `#/:exports` keep working.
- 484 and 486 read the same answers. 487 changes no API.

**Not decided here**: renaming or removing a project. A rename would rewrite its key here, the folders set in it and the compositions naming it.

We chose a store file of pointers over folders per project, or copies, because the library is where the raw data lives and stays one place: a project is a choice of things, not a place things are put. The costs:
- a project's membership is read from three places (folder bindings, compositions' meta, `projects.json`), and the projects answer joins them on every read;
- the library has to tell the projects module when a recording moves or goes, or picks go stale;
- a run's project is fixed when it starts, so moving its footage's folder to another project later doesn't move the run (an old run worked out on read does follow it).

Decided 2026-11-08, owner: *"The projects are a place where we choose which assets are part of said project, where we can have a composition out of it, or have the exports from the workflows… the runs… should be filtered by projects. That way we can know which project enqueued which workflow with which data."*
