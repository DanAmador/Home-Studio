# Security Policy

## Supported versions

Security fixes are applied to the latest release of HomeStudio.

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately through GitHub Security Advisories:
[Report a vulnerability](https://github.com/DanAmador/Home-Studio/security/advisories/new)

Include:
- A description of the issue and potential impact
- Steps to reproduce or a minimal proof of concept
- Affected version and operating system

We will acknowledge your report as soon as possible and coordinate a fix before public disclosure.

## Security model

HomeStudio is designed to run locally on your own computer:

- **Local-only server:** The engine binds to `127.0.0.1` and validates `Host` and `Origin` headers on requests to prevent cross-site requests from external web pages.
- **No background uploads:** HomeStudio keeps your video files local and never posts to social accounts automatically. If you run a step that uses an AI agent (finding clips, translating, splitting a set into bits), it sends your transcript, and cropped still images of the people on stage when it checks who is speaking, to the AI CLI you chose (Claude Code, Codex, or Antigravity).
- **Downloaded tools and models:** Packaged releases verify SHA-256 checksums for bundled Node, ffmpeg, and Chrome binaries at build time, and Setup checks downloaded speech models before use.
- **Plugins:** Optional plugins in `plugins/` execute with the same local permissions as HomeStudio itself. Only install plugins from sources you trust.
