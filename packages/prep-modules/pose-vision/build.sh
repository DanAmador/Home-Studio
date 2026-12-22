#!/bin/sh
# Builds the pose reader once into $1, else $POSE_VISION_DIR, else ./.build.
set -e
cd "$(dirname "$0")"
out="${1:-${POSE_VISION_DIR:-.build}}"
mkdir -p "$out"
swiftc -O -o "$out/pose-vision" main.swift
