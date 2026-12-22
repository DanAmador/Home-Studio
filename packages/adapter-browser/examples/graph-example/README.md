# graph.example.com, filmed by HomeStudio

An example web producer: semantic-graph's deployed app, filmed through HomeStudio's browser
adapter. It is not semantic-graph's repo; it holds only the recipe.
`graph.example.com` is a placeholder: set `url` to your own deployment of that app before filming.
 Register it in
`homestudio.config.json`:

```json
{ "id": "graph-example", "name": "graph.example.com", "adapter": "browser",
  "path": "/abs/path/to/HomeStudio/packages/adapter-browser/examples/graph-example",
  "shotsDir": "shots", "url": "https://graph.example.com" }
```

`homestudio/graph-scene.recipe.ts` opens `/scene`, loads the sample graph, waits for its layout
to rest, and films its `schedule` of camera actions (`point`, `zoom-in`, `zoom-out`, `orbit`,
`hold`), each at its `t`. Each action is a beat on the data track; each frame's row has the node
count, the group labels' spread and centre, and each label's box.
