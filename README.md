# HomeStudio

Turn a recorded stand-up set into captioned vertical clips ready for Reels, TikTok, and YouTube Shorts — running locally on your own computer.

Drop in a folder of raw show footage (single camera or multi-cam with a lapel mic). HomeStudio transcribes the words, detects laughs and speakers, helps you find your strongest bits, lets you trim and approve clips with word-by-word captions, and exports 9:16 MP4s ready to post. Your video files stay on your machine, and everything except the steps that use an AI agent (finding clips, translating, splitting a set into bits) runs offline.

![HomeStudio clip review and export screen](docs/screenshot.png)

## Download

Get the latest release zip from [GitHub Releases](https://github.com/DanAmador/Home-Studio/releases/latest):

- **Windows (64-bit):** `HomeStudio-<version>-win-x64.zip`
- **Mac (Apple Silicon):** `HomeStudio-<version>-mac-arm64.zip`

Node and ffmpeg are bundled inside the zip, so there is nothing else to install. Exports are drawn with the Google Chrome on your computer, or Microsoft Edge on Windows. If you have neither, your first export downloads a small Chrome (about 120 MB, once).

> **Optional AI agent:** Importing, transcribing, editing captions, and exporting all work offline without an AI account. The steps that use an AI agent (finding clips, translating, splitting a set into bits) send your transcript — plus cropped still images of the people on stage so it can check who is speaking — to an AI CLI you already have installed and signed in: [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex) (Antigravity is supported too). Your video files are never uploaded.

## Install

### Windows

1. Right-click the downloaded zip and choose **Extract All…** into a folder you want to keep (for example `C:\Users\you\Apps\HomeStudio`).
2. Open the extracted folder and double-click **`HomeStudio.cmd`**.
3. The zip is not code-signed yet, so Windows SmartScreen will show *Windows protected your PC*. Click **More info**, then **Run anyway**.
4. Leave the command window open while you work; closing it stops HomeStudio. Your browser opens HomeStudio automatically at `http://127.0.0.1:4710`.

### Mac (Apple Silicon)

1. Double-click the downloaded zip to unpack it, and move the folder where you want to keep it.
2. The zip is not notarized yet, so macOS quarantines downloaded files. Open **Terminal** and clear the quarantine flag on the unpacked folder (adjust the path if you moved it):

```bash
xattr -dr com.apple.quarantine ~/Downloads/HomeStudio-*-mac-arm64
```

3. Double-click **`HomeStudio.command`**. If macOS still asks for confirmation, open **System Settings → Privacy & Security** and click **Open Anyway**.
4. Leave the Terminal window open while you work; closing it stops HomeStudio. Your browser opens HomeStudio automatically at `http://127.0.0.1:4710`.

## First run & user's guide

On your first start, a **Setup** page checks the bundled tools and lets you pick an installed AI agent (optional). Click **Open HomeStudio** when ready. The studio then offers a one-time download of four local models (~800 MB, resumable): Parakeet for English speech, speaker separation, audience laugh detection, and people framing. An optional Whisper large-v3 (~3.1 GB) for German is in **Settings → Models**. Every HomeStudio on the computer shares them, so a newer release downloads nothing again.

Full step-by-step guides (also served inside the running app at `/guide/`):

- [Install on Windows and Mac](docs/guide/install.html)
- [First run: from raw footage to an exported clip](docs/guide/first-run.html)
- [Troubleshooting](docs/guide/troubleshooting.html)
- [Send a log](docs/guide/send-a-log.html)
- [Update HomeStudio](docs/guide/update.html)

Your projects, edits, exports, and logs live in `~/Documents/HomeStudio Comedian` (`C:\Users\you\Documents\HomeStudio Comedian` on Windows), and your settings live in your user config folder (`~/Library/Application Support/HomeStudio` on Mac, `%APPDATA%\HomeStudio` on Windows). Both stay outside the program folder, so replacing the program folder with a newer zip keeps all of your work and settings.

## Build from source

For developers who want to hack on HomeStudio or build the release zips themselves.

**Requirements:** Node.js 22.19+, pnpm 10 (`corepack enable`), `ffmpeg`, and `git`.

```bash
git clone https://github.com/DanAmador/Home-Studio.git
cd Home-Studio
pnpm i
pnpm start
```

`pnpm start` builds the UI and serves everything at `http://127.0.0.1:4710`. For live development (engine on `:4710`, Vite UI on `:4711`), run `pnpm dev`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for testing (`pnpm typecheck`, `pnpm test`, `pnpm test:e2e`), packaging (`pnpm package`, `pnpm smoke`), and repository layout, and [CONTEXT.md](CONTEXT.md) for domain terms and architecture.

## Community & security

- [Contributing guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

HomeStudio is MIT-licensed: see [LICENSE](LICENSE). Bundled and downloaded third-party components (ffmpeg with its written source offer, speech models, and GSAP) are credited with their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
