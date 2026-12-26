#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p dist
version=$(awk '/^version: / {print $2}' plugin.yaml)
python3 -m zipfile -c "dist/plugin-ego-lite-$version.zip" plugin.yaml main.py panel.js
