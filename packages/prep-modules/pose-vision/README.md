# pose-vision

What a person is doing in a few frames of a recording: body pose, how open the eyes are and Apple Vision's face capture quality. The carousel's stills renderer (`packages/engine/src/carousel/`) runs it on the candidate frames of each panel; nothing else uses it yet.

- `requires: os darwin`. It is Apple's Vision framework, on this Mac with no download. Anywhere else, or when it isn't built, the renderer picks frames by sharpness and motion alone and says so in `stills.json`.
- It is **not a prep module and has no `prep-module.json`**: a manifest here would make the prep catalog list it as a module for a capability, and no recipe step wants a pose track yet. If one does, add the manifest and a `run.mjs` like `people-boxes-vision`'s; the binary stays the same.
- Build: `sh build.sh <dir>` writes `<dir>/pose-vision` (the engine builds it into its cache on first use).
- Run: one JSON request on stdin, one JSON array on stdout, one object per requested time.

```
{"video": "/path/set.mp4", "times": [12.4, 12.5], "crop": [x, y, w, h]}
```

`crop` (pixels of the frame) is optional and keeps the reader on one person; every coordinate answered is in the whole frame's pixels. Each object is `{t, W, H, pose: {joint: [x, y, confidence]}, open, quality, face: [x, y, w, h]}`, with `pose`, `open`, `quality` and `face` left out where nothing was found, or `{t, error}` for a frame that would not decode. `open` is the eyes' height over width (about 0.1 shut, 0.3 wide).
