# Compositions refer to what they use, never copy it

A composition's files point at its footage where it is kept: a recording in the library, a producer's shot in its folder, another composition in its own. They never take a copy of it. The engine resolves these references when the studio plays the composition, and links them in only for the length of a render. We chose this because copies churn: every shot added used to be copied into the composition's folder, a composition put inside another would have been a second copy that drifted from the first, and large devlog footage would be duplicated for every cut that uses it. A shot is never overwritten and a recording is made once, so what a reference points at stays as it was.

The cost: a composition folder alone is no longer a whole HyperFrames project. Opening it elsewhere, or anything else that needs every file inside it, has to resolve its references first, and a composition whose footage is deleted loses it rather than keeping its own copy.

Decided 2026-10-09, owner: *"i would like to use references as much as possible so avoid churn and copies"*.
