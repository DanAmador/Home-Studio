# Third-party notices

HomeStudio itself is MIT-licensed (see [LICENSE](LICENSE)). It uses the parts below. Each keeps its own authors and licence; none of them is relicensed by HomeStudio's. This file names what the Mac and Windows downloads ship or fetch, the model each step downloads, and the libraries the engine installs.

## ffmpeg

HomeStudio runs ffmpeg and ffprobe as separate programs (it never links them). The Mac and Windows downloads carry them in `vendor/ffmpeg/<platform>-<arch>/`; a run from the source tree uses the one on the PATH (or the one named by `HOMESTUDIO_FFMPEG`).

- Authors: the FFmpeg developers, <https://ffmpeg.org>.
- Licence of the two builds below: GPL-3.0-or-later (both are configured with `--enable-gpl --enable-version3`, for x264 and x265 among others). Its text is `LICENSE.txt` beside the programs. Another ffmpeg you put in their place has its own: `ffmpeg -L` prints it.
- The exact builds, unchanged from their makers and pinned by checksum in `scripts/pins.json`:

| Download | Build | Made by | Source |
|---|---|---|---|
| Mac (`darwin-arm64`) | FFmpeg 8.1.2, build `1783011502_8.1.2` | Martin Riedl, <https://ffmpeg.martin-riedl.de> | FFmpeg tag `n8.1.2`; the build script links from the maker's page |
| Windows (`win32-x64`) | FFmpeg `n8.1.2-50-g1a748fe2cd`, `win64-gpl-shared`, release `autobuild-2026-08-31-13-27` | BtbN, <https://github.com/BtbN/FFmpeg-Builds> | FFmpeg commit `1a748fe2cd` (branch `release/8.1`); the build scripts are the same repository at that release |

- **Written offer of source.** For three years from the day you received this build, and for as long as we offer it, we will give anyone who asks the complete corresponding source code of the ffmpeg and ffprobe in this build, for a charge no more than the cost of sending it. Ask by opening an issue at <https://github.com/DanAmador/Home-Studio/issues>. The upstream source for every release is at <https://ffmpeg.org/download.html#get-sources> and <https://git.ffmpeg.org/ffmpeg.git>; the table above names the version of each build, and `ffmpeg -version` prints its configuration.
- Replacing it: any ffmpeg/ffprobe pair can stand in. Delete the bundled folder or set `HOMESTUDIO_FFMPEG`.

## Node.js and Chrome

The Mac and Windows downloads carry Node.js, unchanged from its makers and pinned by checksum in `scripts/pins.json`. They carry no browser. HomeStudio starts both as separate programs.

- **Node.js** 22.24.0, in `runtime/`: the OpenJS Foundation and Node.js contributors, MIT, <https://nodejs.org>. Its licence and those of the libraries inside it are in `runtime/LICENSE.txt`.
- **Chrome**: exports are drawn with the Google Chrome, or on Windows the Microsoft Edge, already on the computer. When there is none that starts, HyperFrames downloads **Chrome Headless Shell** into `~/.cache/hyperframes/chrome`: Google and the Chromium authors, from [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/). Chromium is under a BSD 3-clause licence; its licence and those of the libraries inside it are in `LICENSE.headless_shell` beside the program.

## Models

None is stored in this repository. Each is downloaded on first use, or from the studio's Settings, into the one `models` folder in HomeStudio's cache, and only the step that needs it fetches it.

| Model | Used for | Authors | Licence | From |
|---|---|---|---|---|
| Parakeet TDT 0.6B v3, int8 (sherpa-onnx conversion) | Speech to words | NVIDIA (model); k2-fsa / csukuangfj (ONNX conversion) | CC-BY-4.0 | <https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8> (pinned revision) |
| Whisper large-v3 (ggml build) | German speech to words, and an optional second hearing of words | OpenAI (model); Georgi Gerganov and whisper.cpp contributors (ggml format) | MIT | <https://huggingface.co/ggerganov/whisper.cpp> |
| pyannote segmentation 3.0 (ONNX) | Who speaks when | Hervé Bredin and the pyannote.audio authors | MIT | <https://github.com/k2-fsa/sherpa-onnx/releases> (`speaker-segmentation-models`) |
| NeMo TitaNet small (English) | Telling speakers apart | NVIDIA | CC-BY-4.0 | <https://github.com/k2-fsa/sherpa-onnx/releases> (`speaker-recongition-models`) |
| DPDFNet 2 (48 kHz) | Cleaning the sound | the DPDFNet authors (Ceva) | Apache-2.0 | <https://github.com/k2-fsa/sherpa-onnx/releases> (`speech-enhancement-models`) |
| CED-mini | Laughs, applause and other sounds | Xiaomi / MiSpeech (CED authors) | Apache-2.0 | <https://huggingface.co/mispeech/ced-mini> |
| RF-DETR nano (ONNX port) | Finding people in the picture | Roboflow (model); the onnx-community port | Apache-2.0 | <https://huggingface.co/onnx-community/rfdetr_nano-ONNX> |

Attribution required by CC-BY-4.0: Parakeet TDT 0.6B v3 and NeMo TitaNet are © NVIDIA Corporation, licensed under [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/); the files are used as converted to ONNX (and int8, for Parakeet) with no other change.

Not shipped or fetched: Light-ASD (Liao et al., CVPR 2023, MIT) is only read from a checkout the user supplies. Apple's Vision framework (Mac) is part of the operating system.

## Animation library

- **GSAP** (GreenSock Animation Platform) by GreenSock, Inc. draws every cue and camera move, in the composition runtime and the render. It is under GSAP's [Standard "no charge" licence](https://gsap.com/standard-license): free to use, including commercially, but it is not open source, may not be modified and redistributed as a different library, and may not be used to build a tool that lets people make visual animation builders that compete with GreenSock's own products. HomeStudio uses it as an unmodified dependency installed from npm (`gsap`). Anyone who redistributes a build should read the licence themselves.

## 3D library

- **three.js** (`three`) by the three.js authors (<https://threejs.org>), MIT, © 2010-2026. HomeStudio builds its WebGPU version into one script (`packages/runtime/src/three.ts`) and copies it into a composition that has a 3D scene; the notice goes with every copy, at its head.

## Libraries the engine installs

Installed from npm by `pnpm install` (the downloads carry them in `node_modules` or the built `ui/` bundle), each with its own licence file in `node_modules`:

- **HyperFrames** (`hyperframes`, `@hyperframes/core`, `@hyperframes/lint`, `@hyperframes/parsers`, `@hyperframes/player`, `@hyperframes/sdk`, `@hyperframes/shader-transitions`, `@hyperframes/studio`, `@hyperframes/studio-server`): HeyGen (<https://github.com/heygen-com/hyperframes>), Apache-2.0. `hyperframes` declares `Apache-2.0` in `package.json`; the eight `@hyperframes/*` packages omit the `license` field in `package.json` (so `pnpm licenses list` reports them as `Unknown`), but each ships an Apache License, Version 2.0 `LICENSE` file in its package folder.
- **mediabunny** (`mediabunny`): Vanilagy (<https://mediabunny.dev/>), MPL-2.0 (file-level copyleft; installed unmodified via `@hyperframes/studio` and bundled into the UI).
- **sharp and libvips** (`sharp`, `@img/sharp-*`, `@img/sharp-libvips-*`): `sharp` by Lovell Fuller (<https://sharp.pixelplumbing.com>), Apache-2.0; its prebuilt **libvips** native shared libraries (`@img/sharp-libvips-darwin-arm64` on Mac, and the `libvips` DLL bundled in `@img/sharp-win32-x64` on Windows) are under LGPL-3.0-or-later and dynamically linked, unmodified from npm.
- **Fontsource fonts** (`@fontsource/anton`, `archivo-black`, `bebas-neue`, `dm-sans`, `instrument-serif`, `inter`, `lato`, `montserrat`, `open-sans`, `oswald`, `playfair-display`, `poppins`, `roboto`, `space-grotesk`, `@fontsource-variable/hanken-grotesk`, `@fontsource-variable/martian-mono`): the fonts' own authors, SIL Open Font License 1.1 (Apache-2.0 for Roboto and Open Sans where Fontsource says so); the packaging is MIT.
- **sherpa-onnx-node**: k2-fsa, Apache-2.0. **onnxruntime-node**: Microsoft, MIT.
- Every other package in `pnpm-lock.yaml` (MIT, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, Apache-2.0, BlueOak-1.0.0, Python-2.0, CC-BY-4.0, CC0-1.0) keeps its licence in its own package folder. `pnpm licenses list --prod` prints them all.
