# Skills

`homestudio-runs`: how to run and follow a workflow run cheaply, with `scripts/homestudio` (a small command over the engine's HTTP API: `runs watch`, `run start`, `step show`, `run again`).

- **Your Claude Code** finds it in this repo as `.claude/skills/homestudio-runs` (a link to this folder).
- **The engine's own sessions** load it as a plugin: this repo's root is the plugin (`.claude-plugin/plugin.json`, `skills/`). Name the repo's folder in the config: `"agent": { "plugins": ["/path/to/HomeStudio"] }`. A session can only call the command if its allowed tools include `Bash(*homestudio*)`; the engine's default list is MCP tools and reads only, so that is a change to make on purpose.
- The command talks to `http://127.0.0.1:4710`; `HOMESTUDIO_URL` or `HOMESTUDIO_PORT` change that.
