# HomeStudio

A programmable bridge between real apps and HyperFrames. It records footage from real apps, such as a Unity game through the Unity CLI or a web app through a browser, by driving each app through that app's own tools. You and Claude then compose that footage into videos for YouTube and TikTok and render them. HomeStudio never films anything itself.

## Language

### Making footage

**HomeStudio**:
This app. Always the full name.
_Avoid_: studio (in a game that may be the scene a shot is filmed in; HyperFrames Studio is another app)

**Producer**:
A codebase (a game, an app) or website HomeStudio films footage from, registered by its path on disk, or a website by its URL alone: a game through a plug-in's adapter, a web app through a browser. A producer with no path keeps its recipes and shots in the store. The studio opens on every producer, and picking one shows only its compositions, recipes, shots and work.
_Avoid_: source, client, target

**Recipe**:
A named script, kept in its producer, that stages one piece of footage and runs with parameters, so it films the same way again after the producer changes. In a game it may be a class. In a web producer it's a module of its own, written by hand or generated from a performance. A recipe's shot may be a scene instead of a clip: a designed card, such as a game's title, that it writes as HyperFrames HTML. Shots are grouped by the recipe that filmed them.
_Avoid_: shot recipe, scene, runnable scene; generator, template, set piece (a reusable designed card is a recipe whose shot is a scene)

**Shot**:
The footage one run of a recipe recorded, with its data track and a manifest of the recipe, parameters and commit it came from. A scene recipe's shot is a scene: `scene.html`, a HyperFrames sub-composition, with the files it names (fonts, a logo) and a thumbnail, written in a moment and checked by HyperFrames' lint as it lands. Its parameters marked `variable` stay the scene's HyperFrames variables, which a composition changes per use without filming again; the rest are baked in when it's filmed. Each shot carries a review flag, new, kept or dropped, so the good cases of an experiment stand out without deleting the rest. Filming a case again makes a new shot beside the old one. No shot is ever overwritten.
_Avoid_: take (one run that films several shots), clip (the clip is the video file inside a shot)

**Take**:
One run of a recipe that films several shots, one per clip of its performance, with its stage and the setups between clips played unfilmed. Each shot is a shot like any other, with its own folder, data track and manifest, which names its take and its clip. Each shot's case is the take's values with its own clip named, so a shot of a take is filmed again alone. A take filmed as an experiment's case lands one shot per clip beside it, each read as that case's clip, never a case of its own. A filmed take is footage, read into action and step lines.
_Avoid_: session, batch, recording

**Second film**:
A case filmed again, unchanged, beside its first film, so the two can be compared to prove its recipe films the same twice (determinism). Each film of a case is a shot of its own; the composition keeps the one it plays.
_Avoid_: take (one run that films several shots), retake, rerun

**Catalog**:
Everything a producer's recipe parameters can name, such as a game's weapons, items, rounds and tuning knobs. Each entry has its title, text and picture.
_Avoid_: registry, assets, content

**Mark**:
A note pinned to a moment of a shot: a frame, a range, or an event on its data track such as a hit, an action or a beat. It might be a zoom, a highlight, a caption or a plain note. Compositions apply marks. A mark pinned to an event belongs to the shot's case, so every shot of the case shows it, a newer one too (a take's shots, each clip its own); a mark pinned to a frame or a range stays with its shot. A mark pinned to an action keeps to it by its verb and who, not its words, so it lands on a refilm whose words changed.
_Avoid_: annotation, marker, cue (an edit placed on a beat)

**Recording**:
Footage made outside HomeStudio and brought into its library: the owner's microphone, with or without the camera, a screen capture, a phone clip. One with a voice has its transcript: a voiceover is a recording too. It's made once and can't be filmed again, unlike a shot.
_Avoid_: take, shot, clip, asset, upload; and a "recording" of a user's gestures, which is a performance

**Transcript**:
The words spoken in a recording, each with its start and end time. A transcript is a file's word lines. Correcting a misheard word changes the word, never its times. Cutting a word removes it from what plays: the recording is split around it, never rewritten, and what follows moves up.
_Avoid_: captions, subtitles (those are what a video shows of it)

**Anchor**:
What holds a scene's start, a cue, a camera action or a caption group to a word of a recording: the word, which edge of it, and an offset. When the word is retimed the anchor moves with it; when it's cut the anchor sits where the cut closed up, flagged, and comes back with undo. In a narrated composition the voice leads, so the cut follows the anchors.
_Avoid_: pin (a mark's), sync point, marker

**Caption**:
What a composition shows of a transcript. Each word is hidden (still heard, not shown, such as a filler), on the rail (an ordinary subtitle) or embedded (a rare peak word set behind the person speaking). A caption may show other text than was spoken ("15%" for "fifteen percent") without changing the transcript.
_Avoid_: subtitle, transcript; drop (for hiding, since a cut word is gone from the audio too)

**Performance**:
What someone played into a producer, recorded as their inputs, so a recipe can replay it: a player's ticks in a game, a user's gestures in a web app. A web performance becomes its recipe's default schedule, paced the house way rather than at the performer's speed, and is kept as it was played. Its clip markers cut it into shots of one run; its moments become beats.
_Avoid_: take, recording, replay, ghost

**Record**:
Playing a performance into a producer's app from the studio, in its recorder's own window (a web producer's `record.ts` beside its recipes): Record and Stop there cut clips, and Done keeps the performance and writes a recipe from it, which opens as a draft, verified, ready to film. A producer without a recorder offers no Record.
_Avoid_: recording (the owner's voice), capture

**Schedule**:
A recipe's timed actions: when, on whom, and what to do, such as click, drag or type. The producer says what each action can be; the composition says when, so retiming a schedule never touches the recipe.
_Avoid_: script, timeline (the composition's), steps

**Vocabulary**:
A producer's words for a thing to click on, such as a sequencer's step or a part in a hierarchy, so a schedule names a target as the app knows it rather than by position on screen. The producer turns each word back into the thing on screen when it films. It may also give a word a name people read ("the Details button"); an action's words use it, else the name the page gives its target, else the word itself. What an action does beyond a click is a verb.
_Avoid_: selector, locator, target

**Provider**:
What a web producer offers beside its recipes (`homestudio/provider.ts`): the fixtures a film needs made first (a user signed in, a product from a sample), its places, its verbs, its vocabulary, its per-frame state and the catalog entries its parameters name. With it, any place of the app can be filmed or recorded without a recipe file (the built-in `route` recipe). A producer without one films as before.
_Avoid_: plugin, adapter (HomeStudio's side), driver

**Place**:
Where a web producer's film or recording starts: one of its app's routes with the params it takes (a product's tab, a preassembly), opened by the producer's own code and known ready by the app's own signal. A recipe's `start` names one.
_Avoid_: route (the app's word for the path alone), page, start URL

**Verb**:
What a schedule's action does, named by its `do`: one of HomeStudio's pointer gestures (click, drag, type…) or one of the producer's own operations, such as an existing test helper ("request a review") or, where the app has them, a command ("select this part"). A producer's verb is filmed as it runs: HomeStudio hands it a page whose clicks go through the shot's pointer and whose waits are filmed frames. It lands on the data track as an ordinary action, so it's a moment, marks pin to it and Verify reaches it.
_Avoid_: command (one kind of verb), step, gesture (the house verbs only)

**Data track**:
The producer's own numbers, one row per frame of a shot, taken from the same run as the footage.
_Avoid_: telemetry, metadata

**Verify**:
Running a recipe with its parameters without keeping the footage, to learn whether it would film and, if not, why: a dry film, down the same path, that says which of its schedule's actions were reached and shows the page where it stopped.
_Avoid_: test, preview

**Outdated**:
A shot filmed before its recipe's file, or a part of the app its producer names, last changed. It is only said, in the shot's health and a composition's footage; nothing refilms by itself, and a newer film of the case is offered, never swapped in.
_Avoid_: stale, expired, dirty

**Check**:
The half of verify that never runs the game: whether the recipe exists, its parameters are valid and its scene exists, answered per parameter.
_Avoid_: validate, lint

**Experiment**:
A written set of variations over one recipe: named cases (each a set of changed parameters), a grid of parameters with their values, or cases crossed with a grid. Every resulting combination is filmed as its own shot. It's the only way shots are grouped below their recipe: shots filmed together form an experiment, and a shot filmed on its own belongs to none.
_Avoid_: matrix, sweep, batch, folder (as a kind of group); and never for comparing published videos against each other

**Case**:
One named variation in an experiment: the game parameters it changes from the recipe's defaults. It never holds a view: the same case filmed with two views is the same fight, seen twice. Every shot is filmed from one, so a shot that's gone can be filmed again from its case.
_Avoid_: variant, scenario, preset (a workflow's setting)

**View**:
What a shot is filmed through: the picture's size and the camera (its position, angle and lens, keyframed over the clip). The producer says which of a recipe's parameters are view parameters; changing them moves only what the camera sees, never the game. A shot records the view it was filmed with. The **wide** view (4K, 16:9) is the default, the one every format can crop from.
_Avoid_: camera settings, framing (a format's framing is a crop of the view), presentation

**Camera action**:
A timed entry on a shot's camera track: frame a subject at a shot size, moving there with an ease, and following it or holding still. A shot never cuts, but its camera may reframe as often as it likes, one camera action after another. The same entry is either filmed into the picture by a producer that can move a real camera, or applied after as a zoom in the composition; the manifest says which.
_Avoid_: camera move (for the entry), shot (the footage), cut (a stretch of a show; a cut between framings is a camera cut)

**Shot size**:
How much of the frame a subject's box fills, in the frame's own shape: wide, medium or close, or any share between. It means the same for a button, a person and a part of a model.
_Avoid_: zoom level, framing (a format's crop of the view)

**Draft (recipe)**:
A recipe's values that haven't been filmed yet: what a shot's page becomes once you change any of its values, or what a recipe with no shots opens as. Filming a draft makes a shot; keeping its changes by name makes a case.
_Avoid_: recipe (for the values; the recipe is the code), variation, edit

**Value type**:
A shape a producer declares for parameters richer than one name or number, built from catalog kinds. A game's may be its weapon: an item plus its cards, its round and its build steps.
_Avoid_: struct, compound, custom type

**Producer contract**:
The five things HomeStudio can ask any producer: which recipes it has, what its catalog holds, whether a recipe with these parameters would film (check), to film one shot, and whether it is ready. It is defined apart from any one producer, so a Unity project and a web app answer the same questions.
_Avoid_: API, protocol, plugin interface

**Store**:
The folder where HomeStudio keeps what it makes itself: experiments, marks, compositions and renders. It sits outside every repo. Shots stay in their producer's folder, and HomeStudio reads them there; a website registered by its URL alone has no folder, so its recipes and shots live in the store.
_Avoid_: library, workspace, database

**Adapter**:
The code that makes one kind of producer answer the producer contract: the Unity adapter, and the browser adapter HomeStudio holds for every web producer. Beside the producer contract, an adapter may offer to follow a running film after HomeStudio restarts and to cancel one; HomeStudio works without them.
_Avoid_: driver, connector, bridge (HomeStudio as a whole is the bridge)

### Building on HomeStudio

**Producer module**:
Code a producer keeps in its own repo for HomeStudio to load beside the producer contract. It holds what the contract can't declare yet: how to read its data track, wording that depends on its values, its own cue kinds. A producer without one still works; HomeStudio reads only what its contract declares.
_Avoid_: plugin, extension, hints file

**Prep module**:
One way of learning one thing about a recording (a prep part): a folder holding `prep-module.json` and the code it runs, which reads the recording (or what another module made of it) and writes a sidecar beside it. It is read into the same step definition and listed on one list with the other steps (`prep:<capability>`, stage `read`). A prep, a workflow of prep steps, names what each step computes (words, peaks, people) and the engine picks the module that can run on this machine. The engine's own are probe, audio, peaks and words, in `packages/prep-modules/`; the owner's sit in the folders the config lists. A library folder says which prep its recordings get on arrival, `default` unless it names another.
_Avoid_: module alone in code (that is a producer module), plugin, analyser

**Step**:
One thing a workflow does, one definition in one file with its name, its stage, what it takes and makes, and what machine it needs.
_Avoid_: node (the code's word), block, action

**Workflow**:
Steps wired output to input, saved in the store or shipped; a prep recipe is one whose steps are prep parts.
_Avoid_: pipeline, recipe (a producer's), graph

**Prep**:
The workflow a library folder's recordings get on arrival (`default` unless it names another).
_Avoid_: analysis

**Shell**:
An app that depends on HomeStudio and adds only what it alone needs, without changing HomeStudio.
_Avoid_: fork, wrapper, host app

### Making videos

**Project**:
What a piece of work is for: a gig, a devlog series, a tutorial series, a game's trailer campaign. It is the top unit the owner finds his work by. It is a stored record in `projects.json` with `id`, `title`, footage (folders set in it, and picks), `brand`, the `workflow` (`{ id, preset }`) it runs, and when it was made; a project found the old way (from a library folder, a producer, or a composition's `meta:project`) gets a `title` from its name and is written only when edited, and renaming a project changes its `title`, never its `id`. It holds its footage: the library folders in it, whole, and the single recordings and producer shots picked for it from any folder or producer; the compositions made in it and their cuts; their exports; and the runs started in it. Nothing is copied or moved on disk to make one (ADR 0010, ADR 0014). A folder is in the project it is set in, else the one of its own name. A pick only points, a recording by its library name and a shot by its producer and id, and one recording or shot may be picked for several projects; the picks are kept in the store's `projects.json`, which also keeps a project made with New project before anything is in it. A composition is in one project: its own when it names one (Move to project), else the project of the library folder its footage comes from, else its first producer's, else it is Loose; picking footage never moves a composition, and one made from a project names it. A run is in the project Run was pressed in, else the project of its first input that has one (a recording's folder's, a composition's), else in none. Producers stay producers, sources of footage like library folders; they seed a composition's project but are not projects.
_Avoid_: folder (a library folder holds footage, it is not the work), bucket, workspace; "project" for a producer's own codebase (say the producer) or for a HyperFrames project (one HomeStudio builds per format of a composition)

**Loose**:
The compositions no project holds: no project of their own, no library footage and no producer. Move to project takes one out of it.
_Avoid_: unsorted, misc, inbox (the library folder a drop lands in)

**Composition**:
One video: shots, recordings and other compositions, placed on a timeline with their cues, titles and music, rendered in one or more formats. It has a role: `show`, `film` or `copy`. It says what it's for: its title, the answer to "what is this video for?" asked when it's made, the language its captions and cards are in, and free meta; and each scene says its clip's copy (its title and what it shows), its shot's unless it says its own. It uses the exact shots you picked, and knows the case each came from. The picker shows all of a case's shots side by side so you can choose the best, and a newer shot of the same case is offered but never swapped in. A shot that's gone is filmed again from its case. A shorter piece of it is a cut of it, not a format and not a composition, unless it is detached (Detach a copy). It belongs to the producers its footage comes from, under each one if several; one with no footage yet belongs to the producer it was made under. It is in one project (see Project).
_Avoid_: timeline, video project (a composition is one video; the project is the work it is part of), edit, HyperFrames project (HomeStudio builds one of those per format)

**Show**:
One recording, or one synced set, laid out whole. It is the only composition with cuts, one per recording per project.
_Avoid_: source, stack

**Film**:
An authored composition: a tutorial, a trailer, an explainer, a devlog.

**Copy**:
A cut made its own composition by Detach a copy. It remembers its show and cut.
_Avoid_: promoted cut, short

**Cut**:
A named stretch of one file inside a show, its ends pinned to lines; reviewed, edited by its text, exported on its own. Not a composition unless detached.
_Avoid_: range (the code's old word), short, promoted, unit, clip

**Line**:
One timed piece of text on a file (a heard word, a recorded action, a sound, a step), in the file's own seconds.
_Avoid_: event, moment (the Script's word for a line placed in a composition), cue

**Stage**:
One of Bring in, Read, Find, Review, Dress, Export; every step names one.
_Avoid_: phase, lane (the studio timeline's word)

**Preset**:
A named setting of the one Find clips workflow for a use case (Stand-up, Talk, Comedy show, Tutorial).
_Avoid_: template, mode

**Authored scene**:
A scene of HyperFrames HTML written for one composition, such as a one-off card, kept in that composition and edited in place. Every write is checked by HyperFrames' lint first and is one change Undo takes back. When it should be used again, "Make it a recipe" moves it into the store's scenes producer as a recipe whose shot is a scene, and the composition plays that by reference.
_Avoid_: template, set piece, generator; and hand-written files in a composition's folder that no change records

**Element editing**:
Picking an element on the picture and changing its position, size, style, text or keyframes with HyperFrames Studio's own inspector, inside HomeStudio's studio. Each pause in the edits is one change of the composition's, which Undo takes back.
_Avoid_: fiddle, opening it in HyperFrames Studio (no other app or page is involved)

**Comment**:
A note pinned to a span of a composition, and to a box on the picture or one of its elements if it says so: what needs changing there. The owner or Claude writes one; it stays open until it's resolved, and an edit made for it says which comment it answers.
_Avoid_: mark (pinned to a shot, applied by compositions), note (a mark's kind), annotation, flag (a shot's review flag)

**Mention**:
Something picked in the studio put into what's said to Claude: a scene, a cue, a run of words, an audio clip, a comment, a box drawn on the picture. Claude is given what it names, not only its words, so it can act on it directly.
_Avoid_: reference (a composition referring to its footage), tag, link

**Library**:
Everything brought into HomeStudio to cut with that no recipe made: recordings and sound files, kept once in the store, in folders, found by name or by what's said in them. A composition refers to what it uses where it's kept and never copies it, a shot of a producer or another composition too.
_Avoid_: bin, media pool, assets

**Devlog**:
A composition made of recordings alone: the owner's screen captures, camera clips and voiceovers cut together. It has no producer, so it sits under the Devlogs card on the producers home and its studio opens on the library, not on a producer's recipes.
_Avoid_: vlog; "project" for one devlog (a devlog series is a project, one devlog is a composition in it)

**Format**:
One picture shape a composition renders in: 16:9, 9:16 and so on. Every format plays the same cut; only the framing of each shot and the layout of its words differ. A format frames a shot by cropping its view, following the regions the data track records, or, where a crop loses the action, by giving the shot its own view, which films its case once more.
_Avoid_: variant (recipe variations own that word), rendition, aspect, copy

**Render**:
The underlying engine process and stored video file made from one format of a composition or cut at a known edit. It is an internal, API and filesystem term; on every screen and in user-facing copy, creating and listing output files is called Export.
_Avoid_: render on screen (say export), output, cut

**Export**:
A file made of a cut or a whole composition (`#/:exports`, `GET /api/exports`): `of { composition, cut? }`, `name` (the cut's name at export time), `shape`, `quality` (Draft or Final), `seconds` (length), `madeBy`, `file`, and for each authored scene the cases of footage it played, each with its recipe and the parameters its film was made with. It is the word for that list and for what a CRM or an upload reads; Export a cut is the screens' word for rendering it. The page of exports also lists, beside the renders, the films the producers' Editors take and the recordings their recorders play, running or ended, so what is being made and what was made are in one place.
_Avoid_: output, deliverable, render (on screen)

**Draft (quality)**:
The faster export quality for reviewing and judging cuts quickly. In the engine and API, this maps to the `draft` quality tier.
_Avoid_: preview, test render, low-res

**Final (quality)**:
The finished, full-fidelity export quality for delivery and publishing. In the engine and API, this maps to the `looks` and `delivery` quality tiers.
_Avoid_: Looks (on screen), Delivery (on screen), production render, master

**Run**:
One pass of a workflow with a preset over a project's footage, kept in the store's `workflow-runs/`. It owns nothing; each line, cut and export says which run made it (`madeBy.run`). It says the project it was started in: the one whose page Run was pressed on (or the graph was opened for), else the project of its first input that has one, else none, and it shows under Loose; a run made before this works it out from its inputs when it's read. What a run renders is an export like any other, whose made-by names the run.
_Avoid_: job (a queued piece of work a run's step may start), execution, pipeline

**Audio track**:
One of a composition's rows of sound, A1 to An, free on the timeline with gaps between its clips, unlike the scenes, which always butt end to end. Each clip on it is a sound file dropped into the composition, placed, trimmed, faded and given a gain. A track can be muted or soloed, and marked a voice; a music track can duck under the voices, which carves room for them out of it rather than just turning it down. Every format plays the same sound.
_Avoid_: channel, bus (HyperFrames' word for what carries a track), stem

**Agent job**:
A queued job in which Claude works from a brief: it edits a composition and enqueues the films and renders that composition needs.
_Avoid_: Sonnet job (the model is a setting), bot, assistant

### Where work runs

**Worker**:
A place a queued piece of work runs: the live Editor for films, or a renderer for renders. Each runs one job at a time, and a film and a render may run at once.
_Avoid_: node, runner, agent

**Live Editor**:
The Unity Editor the owner has open on the producer's real folder.
_Avoid_: main Editor, the Editor

**Clone Editor**:
A batch-mode Unity Editor running on a disposable copy of the producer's folder, used for parallel implementation work such as a game's tests. It is never a HomeStudio worker, and HomeStudio never films on one.
_Avoid_: headless Editor, worker Editor

**Hold**:
The owner's switch on a producer that stops HomeStudio from starting films on its live Editor while the owner works in it. Jobs wait without spending attempts. A halted Editor puts the producer on hold by itself until the owner clears it.
_Avoid_: pause, lock
