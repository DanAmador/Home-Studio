# One cut, rendered in formats; the view is never part of a case

A **composition** is one cut (shots in order, cues, titles, music, timing) rendered in one or more **formats**: 16:9, 9:16 and so on. HyperFrames gives a project one aspect, and its `--resolution` only scales, so HomeStudio keeps the cut as data and generates one HyperFrames project per format. Formats differ only in how each shot is framed and where words sit. A cut with different content is another composition.

A format frames a shot by cropping its **view**, the picture size and keyframed camera it was filmed with, following the regions its data track records. By default every shot is filmed once in a wide 4K view that every format crops from. A format gives a shot its own view only where a crop loses the action, and that films the same case once more. The camera moves only what is seen (staging), so a case never holds a view. The producer marks its view parameters, and an experiment keeps its views by name.

We chose this over keeping one HyperFrames project per shape because those duplicate everything that should be one: concept and concept-tiktok had saved the same cases twice, with identical values, and their edits drifted apart. We chose cropping one film over filming per format because filming is the slow, Editor-bound part of the pipeline. The costs:
- scenes written by hand must be responsive (sized by the format, laid out in safe zones) instead of laid out in pixels for one frame;
- brought-in projects become HomeStudio compositions only once they're rebuilt that way.

Decided on One shot in 16:9 and 9:16, and the camera as a parameter, 2026-10-05: *"in the end this is just a 16:9 to 9:16 switch … we could have different ways to render the compositions to have the same video in different formats, that way we can collapse duplicates"*.
