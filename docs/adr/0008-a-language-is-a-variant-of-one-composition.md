# A language is a variant of one composition, beside its formats

A composition lists the **languages** it speaks in `composition.json` (`languages: ["en", "es"]`, the first its own, matching the page's `lang`). Its words in its own language stay where they are today: a cue caption's text, a card's text in its scene file. A word in another language sits on the same element as an override, `data-text-<lang>`, the way a format's overrides already sit there as `data-<name>-<format>`. An element that belongs to one language only, such as a voice clip recorded in Spanish, says `data-language="es"` and plays only in that language.

A **line** is any element whose text a person reads on the picture: a cue caption, a text element in an authored scene (a title, a subtitle, a call to action), a look's bound text. It is addressed by its scene file and its `data-hf-id`, which HyperFrames already gives every element. The engine lists a composition's lines with each language's text, sets one line in one language as one Undo, and flags a line with no text in a language. Such a line plays its own language's words, and Export says how many lines are missing.

A render takes a language as well as a format. Building it runs a language pass before the format pass: each element's `data-text-<lang>` replaces its text, its other `data-<name>-<lang>` overrides replace their attributes, elements of other languages are dropped, and the root's `lang` is set. A render of a language other than the composition's own makes scene copies even in the composition's own shape, in `homestudio-made/formats/<format>.<lang>/`. Output and delivery details are named `<format>.<lang>` once a composition has more than one language; a composition with one language keeps today's names.

```mermaid
flowchart LR
  scene["scene file<br/>caption: 'Cut the model'<br/>data-text-es='Corta el modelo'"] --> lang["language pass<br/>(es)"]
  lang --> fmt["format pass<br/>(16x9, 9x16)"]
  fmt --> root["index.16x9.es.html"]
  root --> render["render job<br/>format x language"]
  render --> out["Exports: 16x9.es"]
  json["composition.json<br/>languages: en, es"] --> lang
```

Words captioned from a transcript are timed per word; in another language a caption group shows as one line, whole for the group's time, keyed by its first word's id. A voice per language plugs in as clips marked `data-language`, with that language's transcript captioning it.

We chose this over a copy per language because copies drift, which [one cut, many formats](0003-one-cut-many-formats.md) and [refer, never copy](0005-compositions-refer-never-copy.md) already ruled against: a recut or a moved caption lands in every language at once. We chose overrides on the element over a side file of translations because a scene put inside another composition carries its translations with it, and nothing can point at a line that no longer exists. The costs:
- a scene file grows by one attribute per line per language;
- an authored scene's text must sit in elements of its own (no loose text beside markup) for its lines to be found;
- longer languages can overflow a card laid out for English, so a language is checked against each format's safe widths before it renders.

Decided on the speaks-languages map, 2026-11-05, owner: *"render both the English and Spanish version from it … so that the caption and translation layer can be extended"*.
