#!/bin/sh
# Starts HomeStudio with the Node, ffmpeg and Chrome in this folder. Closing this window stops it.
cd "$(dirname "$0")" || exit 1
HOMESTUDIO_HOME=$(pwd)
PATH="$HOMESTUDIO_HOME/runtime:$HOMESTUDIO_HOME/vendor/ffmpeg/darwin-arm64:$PATH"
export HOMESTUDIO_HOME PATH
echo "HomeStudio runs in this window. Keep it open while you work; closing it stops HomeStudio."
exec "$HOMESTUDIO_HOME/runtime/node" main.mjs
