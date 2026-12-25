#!/bin/sh
# The module's setup: builds the Apple Vision person-segmentation tool once per version into $PREP_CACHE.
set -e
cd "$(dirname "$0")"
out="${PREP_CACHE:-.build}"
mkdir -p "$out"
swiftc -O -o "$out/cut-out-person-vision" main.swift
