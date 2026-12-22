#!/bin/sh
# The module's setup: builds the analyzer once per version into the module's cache ($PREP_CACHE, set by the runner).
set -e
cd "$(dirname "$0")"
out="${PREP_CACHE:-.build}"
mkdir -p "$out"
swiftc -O -o "$out/audio-events" main.swift
