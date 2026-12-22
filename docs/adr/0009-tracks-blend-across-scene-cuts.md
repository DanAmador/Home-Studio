# Tracks run through the whole composition, and every change blends from what was before

A composition's camera, its highlights and its on-picture text are **tracks** that run through the whole cut, not things each scene starts afresh. A cue changes a track's value and **blends** there from whatever the track showed just before, over its `data-blend` (seconds of the composition, 0.4 when unsaid) with its `data-ease`. Between cues a track holds. Scenes blend into each other with the same two fields on the scene's host.

Today every scene is its own HyperFrames timeline whose camera starts wide, and a zoom eases in and back out over 12 footage frames inside its scene, so each cut pumps out and in, a cue that spans a cut blinks, and sped-up scenes jolt because the ease counts footage frames. The Section View film needed ten hand-placed hold keys to hide it.

**Camera.**
- A zoom is a key: it blends from the previous view to its box and holds until the next key. It never eases out by itself.
- **Wide** is a cue of its own, a key back to the whole picture. Zoom to zoom glides straight from one framing to the next.
- At a scene cut the camera carries on: the next scene starts at the view the last one ended on, through the runtime's existing `restAt`. A scene starts wide instead when it is an authored scene (a card), when its picture has a different shape, or when its host says `data-carry="false"`. A carried view is a share of the frame, so carrying is right between takes of the same screen and wrong onto a card.

**Highlights and text.** A highlight or caption fades in and out over its blend. Where one ends at a cut and the next scene's same kind starts there, the two crossfade instead of blinking out and in.

**Scenes.** A scene's host may say `data-transition` (`cut`, `crossfade`, `slide-left`, `slide-right`, `push`) with a `data-blend`: it overlaps the scene before it by that long and blends in. A cut is the default and costs nothing. Two hosts may overlap on one HyperFrames track, the later painted on top (tried on hyperframes 0.8.106, 2026-11-05): the scene before plays on under the entering one for the blend, on its own footage where it has more, else its last frame held, so no scene moves and the cut keeps its length.

**Where it lives.** The runtime plays tracks across scenes: one pass at load chains each scene's camera keys to the scene before (its end view becomes the next scene's rest), skips the fade at a crossfading joint, and times blends in composition seconds. Nested compositions play their scenes under renamed ids, and the pass follows those names.

**Old compositions.** A zoom without `data-blend` plays as it always has, eased in and out inside its scene, so nothing changes under the owner's feet. One operation, *make tracks continuous* (one Undo), turns an older composition's zooms into keys, adds a Wide key where a zoom used to ease out with nothing after it, and drops hold keys that only repeat the view before them.

```mermaid
flowchart LR
  subgraph A["scene A"]
    z1["zoom key<br/>blend 0.4 s"] --> hold1["holds"]
  end
  subgraph B["scene B (same screen)"]
    carry["starts at A's end view"] --> z2["zoom key<br/>glides from z1"] --> w["Wide key"]
  end
  subgraph C["card"]
    wide0["starts wide<br/>(does not carry)"]
  end
  hold1 -- "cut: camera carries" --> carry
  w -- "transition: crossfade 0.5 s" --> wide0
```

**On the timeline.** Every blend draws as a slope at the start of its cue, from the track's previous value, and at a scene joint as a slope across the joint. Dragging the slope's edge sets `data-blend`; one drag is one Undo. A track's chips sit on one row per kind, so the line from one value to the next is what you see.

We chose blends on the cue over transition objects between clips (Premiere's and Canva's model) because HomeStudio's cues already carry their start and length, and a track that holds between cues needs no second object to say how it gets anywhere. Scene transitions are the one place an NLE's joint object fits, and they sit on the scene host, which is the joint. The costs:
- a scene's look at its start now depends on the scene before it, so moving or deleting a scene can change how the next one opens; the timeline's slope shows it;
- the runtime does work across scenes that each scene used to do alone, which nested compositions make harder;
- older compositions play the old way until converted.

Decided on the scenes-blend map, 2026-11-05, owner: *"every single track should be in some way or another blendable with itself so that it's easier to just have transitions between them. Because right now, especially with the zooming, it's just in and out, and annoying."*
