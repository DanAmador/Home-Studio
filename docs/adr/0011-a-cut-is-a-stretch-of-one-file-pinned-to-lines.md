# A cut is a stretch of one file, its ends pinned to lines

Today a cut exists in two shapes: a stretch marked in the show's `cuts.json` with its ends in the show's seconds, and a copied composition made from that stretch. The two drift: a word fixed in the show is not fixed in the copy, moved edges in one do not reach the other, workflow steps keep their own copy of `from` and `to`, and cutting words out of the show shifts every stretch after them unless its stored seconds are rewritten. From now on a cut has one shape: a stretch of one recording file, kept in the show's `cuts.json`, with its ends in the file's own seconds and pinned to the lines they sit on.

**What a cut is.** A cut is a stretch of one file. Its ends are times in that file's own seconds, each with the line it sits on as its pin. It lives in the show's `cuts.json`. Nothing else stores where a cut starts or ends.

`cuts.json`, version 2 (`packages/engine/src/compositions/ranges.ts`, `CutRange` in `packages/contract/src/api.ts`):

```json
{
  "version": 2,
  "ranges": [
    {
      "id": "r…",
      "name": "…",
      "file": "panel-2025-11-15/en-…-hall.mp4",
      "from": { "t": 243.64, "pin": "w669" },
      "to":   { "t": 277.58, "pin": "w742" },
      "start": { "t": 245.10, "pin": "w672" },
      "out":  [ { "from": { "t": 251.0, "pin": "w690" }, "to": { "t": 253.2, "pin": "w697" } } ],
      "state": "proposed",
      "madeBy": { "by": "…", "at": "…", "run": "…", "item": "…", "node": "…", "workflow": "…" },
      "edited": { "by": "person", "at": "…" },
      "unit": { "reason": "…", "marks": [ { "name": "premise", "t": 243.64, "pin": "w669" } ], "score": 4, "group": "…" },
      "look": {},
      "formats": [],
      "sounds": {},
      "pictures": {},
      "followed": {},
      "detached": "name-of-the-copy"
    }
  ]
}
```

Version 2 keeps the list under today's `ranges` key (and the reader accepts both `ranges` and `cuts`), so only `version` and each cut's fields change.

**Rules.**
1. **`file`** is the library reference of the recording the cut is on. A show with several synced files pins to its reference recording.
2. **`t` is the truth; `pin` follows the word.** `pin` is the id of a line on that file (a word today). When the pinned word's time changes (a re-hear or a retime), `t` is refreshed to the word's edge: `from` to its start, `to` to its end. When the pinned word no longer exists, `t` stays and `pin` is dropped.
3. **Show time is worked out, never stored.** `showTime(file, t)` finds the show's clip of that file that plays `t` (a clip plays file seconds `mediaStart … mediaStart + duration · rate`, where `rate` is 1 for a voice clip and the scene's playback rate for picture) and answers `clipStart + (t − mediaStart) / rate`. If `t` falls in a stretch the show has cut away, it uses the next kept moment; marking the cut `edited` happens when the show's words are cut, never on read. Deleting words in the show therefore moves every later cut with no stored number rewritten.
4. **Taken-out stretches (`out`).** `out` is the list of stretches taken out inside this cut alone, without touching the show. Played length is `to − from − Σ out`. The player skips them on the screen, and an export removes them after rendering via ffmpeg.
5. **State.** `state` (`proposed`, `approved`, `rejected`) is stored once on the cut. `exported` and `stale` are worked out from the renders, as today.
6. **API answers.** The API keeps answering `from`, `to`, `start` and `seconds` in the show's seconds (worked out) so existing screens keep working, and adds `file`, `fromPin`, `toPin` and `out`.
7. **Reading version 1.** When a version 1 `cuts.json` is read, each show second is mapped back to file time through the show's clips and pinned to the nearest word edge within 0.3 s (else no pin), and `promoted` is read as `detached`. Version 2 is written on the first edit; a file is never rewritten only because it was read.
8. **Runs point at the cut by id.** A workflow run's value for a cut is `{ "kind": "cut", "id": "…", "data": { "source": "<show>" } }`. No step keeps its own copy of `from` or `to`.
9. **Detach a copy is the only way a cut becomes a composition.** Promoting a cut (`promoteRange`) makes an ordinary copy composition and records its name in `detached` on the cut. The copy's `meta:source` keeps `{ source, cut }` as where it came from, and nothing reads its `from` or `to`. Existing copied compositions stay as they are.
10. **Opening a cut opens the show's studio held to the cut.** Opening a cut opens the show in the studio with `?cut=<id>`: the timeline axis is cropped to the cut and the clock reads from 0, while the Cuts board is the review view over the same cuts. Words, captions and camera are the show's, and one Undo covers both.

```mermaid
flowchart LR
  F["Recording file<br/>(library folder/file)"] --> L["Lines on the file<br/>(words w669 … w742 in file seconds)"]
  L --> C["Cut in show's cuts.json<br/>from {t, pin}, to {t, pin}, out []"]
  C -- "showTime(file, t)<br/>via show's clips" --> S["Show composition<br/>(?cut=id crops studio to cut)"]
  C --> B["Cuts board<br/>(review view of the same cuts)"]
  R["Workflow run item<br/>{kind: 'cut', id, source}"] --> C
  C -. "Detach a copy (explicit only)" .-> D["Copy composition<br/>(detached name on cut)"]
```

We chose file times pinned to words over show seconds or word ids alone because file time translates across any composition that uses the recording, while the word pin lets an edge snap to a word and follow a re-hear without losing its place if a word is removed. The costs:
- every read of a cut on the show maps file seconds through the show's clips to answer show seconds;
- reading a version 1 file maps show seconds back to file seconds and nearest words until the first edit writes version 2;
- taken-out stretches inside a cut are skipped by the player and trimmed out of the export after rendering rather than splitting the show's own clips.

Decided 2026-11-09, owner: *"Especially moving in forward to not only be able to get clips, but to cut and edit them solely through the text editor and be able to introduce cuts acting as a composition and having a clean data model… i believe pinning it to time relative to the file could translate, using words as timing pins."*
