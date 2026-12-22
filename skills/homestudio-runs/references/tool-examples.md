# HomeStudio MCP Worked Examples

Moved out of `tools/list` descriptions to keep tool definitions under 110 KB.

## `save_workflow` / `check_workflow`

Workflow JSON (`{ name, inputs?, nodes }`):

```json
{
  "id": "carousel-set",
  "name": "Carousel",
  "inputs": { "composition": "composition" },
  "nodes": [
    { "id": "review", "node": "review" },
    { "id": "carousel", "node": "carousel", "from": { "approved": "review.approved" }, "params": { "quality": "draft" } }
  ]
}
```

A `"workflow"` node embeds another saved workflow: `{ "id": "short", "node": "workflow", "params": { "workflow": "<id>" } }`.

## `plan_run` / `run_workflow`

Run a workflow whole:

```json
{ "id": "find-moments", "preset": "talk", "input": { "recording": { "kind": "recording", "id": "devlog/set.mp4" } } }
```

Start mid-workflow at a step (`startFrom` binds that step's input ports directly; `approved` skips Review):

```json
{ "id": "carousel-set", "startFrom": "carousel", "input": { "approved": { "kind": "approved", "id": "my-short" } } }
```

## `cut_bits`

```json
{
  "recording": "show/set.mp4",
  "name": "bit-short",
  "segments": ["bits-3"],
  "look": { "brand": "comedy", "title": "Opening bit", "performer": "Ana" }
}
```

## `track_query`

```json
{ "recording": "show/set.mp4", "query": { "op": "minLength", "of": { "op": "spans", "track": "bits" }, "seconds": 3 }, "withWords": true }
```
