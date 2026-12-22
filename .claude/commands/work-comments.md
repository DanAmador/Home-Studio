---
description: Work the open HomeStudio comments in one pass, each group of them by an agent held to its own scenes
argument-hint: "[composition]"
---

Work the open comments that need work (the owner spoke last) in one pass: on the composition `$ARGUMENTS`, or on every composition when it's empty. Each comment is changed only where it lies; the engine holds every agent to its scenes.

Tools: HomeStudio's MCP server (`homestudio`, `http://127.0.0.1:4710/mcp/compose`). `/mcp/compose?scope=<composition>:<slot>[,<slot>][@<start>-<end>]` is the same server held to a clip: reads stay open, and any edit outside it is refused as `out_of_scope` (another scene or composition, a comment not on it, the whole cut's order, sound or formats, an undo of a change it didn't make).

1. **What needs work.** Call `threads` once (with `composition` when one was given). Nothing listed: say so and stop.
2. **Each comment's brief.** Call `comment_brief` (`name`, `id`) for each. It gives the scenes its span covers (`slot`, `kind`, `file`, the part inside each, the timeline `lines` and `elements` there), what each plays, the Script's moments and `fix.likely`. Read only these, not the scenes' files.
3. **Producer fixes are implemented, not planned.** When the change lives in the producer (new footage, an object, item or asset in the game, a recipe parameter that doesn't exist yet), never answer with a plan and never patch it over with HTML. Do it, one producer fix at a time: change the producer's repo (its AGENTS.md first, and run its tests the way that says, never in the owner's live Editor; Conventional Commits with an explicit pathspec, never the owner's own modified files, never push), `film` the new take through HomeStudio (if the Editor is in Play mode, wait; never stop it), then change the scene to play it through `edit_scene_html` with `answers: "<id>"`, and `answer_comment` with what changed. It isn't grouped below.
4. **Group the rest.** In each composition, comments whose brief scenes overlap go in one group, joined until no two groups share a scene. A group's scope is `<composition>:<every slot of its comments>`.
5. **One agent per group, held to its scope.** Start a headless Claude Code for each group, all in the background, so the groups run at once. They can't share a composition's scenes, so they can't collide. For each group:
   - write `{"mcpServers":{"homestudio-clip":{"type":"http","url":"http://127.0.0.1:4710/mcp/compose?scope=<scope>"}}}` to a scratch file;
   - run `"${CLAUDE_BIN:-$HOME/.local/bin/claude}" -p --strict-mcp-config --mcp-config <that file> --allowedTools mcp__homestudio-clip Read --max-turns 60 "<the group's prompt>"` (keep this session's `CLAUDE_CONFIG_DIR`; `claude` may be a shell alias, so call the binary). For a brought-in composition also allow `Edit` and `Bash(git -C:*)` and the script's own runner (`Bash(python3:*)`).
   - The group's prompt has its scope; each comment's id, words and the owner's latest reply; and its brief. Then:
     - *Made in HomeStudio* (`composition`'s `source` is null): change it only through the tools (`edit_scene_html` with the brief's `lines`/`elements` as find strings, `edit_cue_element`, `set_cue`…), each edit with `answers: "<id>"`. Never the files and never a build script under `score/`: it would write over the scenes edited since.
     - *Brought in* (`source` says from where): each scene's HTML is written by the build script in the composition's folder under `score/`. Note `git -C "<folder>" status --short -- .`, edit only the function that writes each `compositions/<slot>.html` of the group, and rebuild as the script's header says. `git -C "<folder>" diff --stat -- .` must show nothing new beyond those files; put anything else back.
     - `snapshot` at seconds inside the comment's span and Read the pictures; one comment at a time.
     - `answer_comment` with what changed, in a sentence or two. A part the scope refused, or that needs the producer: say what it needs in the answer, don't work round it.
     - Never `resolve_comment`: the owner resolves. Don't commit.
6. **Check each group** as it ends. `comments` (state open): each of its comments has its answer, and its `answeredBy` entries name only the group's slots. For a brought-in composition, check the `git diff --stat` again. Anything outside a scope: report it, don't undo it yourself.
7. **Report:** per comment, its id, the scenes, what changed or the plan given, and what's left for the owner or a producer session.

Without a shell to run `claude -p` from, work the groups one after another in this session, each through a `homestudio-clip` server scoped as above, the same way.
