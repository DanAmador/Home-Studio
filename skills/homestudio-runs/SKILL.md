---
name: homestudio-runs
description: Run and follow HomeStudio workflow runs cheaply. Use when asked to run, start, watch, check on, debug or re-run a HomeStudio workflow (a "run"), or when a run failed or is waiting on the owner. Teaches plan, start, watch, open only the failed step, run again from it, with a command that prints one line per change instead of JSON.
---

# HomeStudio runs

A run is a saved workflow going through its steps, one item per step (more where a list fans out). It can take minutes, and the whole run can be 160 KB of JSON. Never read it whole: this skill's command prints one line per change.

The command is `scripts/homestudio` in this skill's folder; call it by its full path (`<this folder>/scripts/homestudio <command>`), from any directory. `scripts/homestudio help` lists the commands. It talks to the engine at `http://127.0.0.1:4710`; set `HOMESTUDIO_URL` or `HOMESTUDIO_PORT` if the engine is elsewhere.

## The loop

1. **Plan** (optional, free): `scripts/homestudio run plan <workflow> --input '<json>'` says what the run would do and how many Claude calls it would make against the cap. Do this before a run that is large or uses Claude calls.
2. **Start**: the input is an object by the workflow's input names, each a `{kind, id}`: `--input '{"composition":{"kind":"composition","id":"short"}}'`.
    `scripts/homestudio run start <workflow> --input '<json>'` prints the run's id and returns at once; the run goes on without you. Options: `--overrides '{"step":{"param":1}}'` (this run only), `--preset <id>`, `--from <step>` (start at a step; `--input` is then that step's inputs), `--project <name>`.
3. **Watch**: `scripts/homestudio runs watch <run>` prints a line for the run, then one line per item that changes (`item running 40% phase`, `item failed: error`, …), and leaves when the run ends or parks. Call it once and wait for it; do not poll anything else. Exit code: 0 done, 1 failed or cancelled, 3 parked.
4. **Parked** (exit 3): a Review is waiting on the owner. Tell the owner which items wait and stop. Approving is theirs; nothing here does it. When they have, `runs watch` again.
5. **Failed** (exit 1): open only the failed step: `scripts/homestudio step show <run> <item>` (state, error, jobs, a few lines). Add `--full` only if the error is not enough (inputs, outputs, Claude turns; cut at 8000 characters).
6. **Run again from it**: fix what the error says first, then `scripts/homestudio run again <run> --item <id>` (or `--step <step>` for every failed item of a step). Steps above it are not redone, so their work and Claude calls are kept. Then `runs watch <run>` again.

Other: `scripts/homestudio runs list [--state running|parked|done|failed|cancelled] [--workflow <id>]` finds a run you lost the id of.

## Rules

- One `runs watch` per wait. Its answers are lines; do not call `run_status` or read the run's file on top of it.
- Report to the owner in a sentence: the run's end state, and for a failure the item and its error in plain words.
- If the command says the engine isn't answering, say so; do not start another engine.
- Cancelling and approving a Review are not in this command; ask the owner.
- Worked JSON payloads for MCP tools (`save_workflow`, `run_workflow`, `cut_bits`, `track_query`) are in `references/tool-examples.md`.
