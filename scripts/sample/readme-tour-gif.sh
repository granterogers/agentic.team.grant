#!/usr/bin/env bash
# Turns the walkthrough that readme-shots.ts recorded into docs/readme/tour.gif.
#
#   scripts/sample/readme-tour-gif.sh <seconds to trim off the front>
#
# The front is the first load: everything until the home page has drawn its projects. readme-shots.ts prints when the
# first load settled; the recording starts a few seconds before that, at sign-in, so check a contact sheet first:
#   ffmpeg -i .out/readme-tour/<file>.webm -vf "fps=1,scale=320:-1,tile=8x8" -frames:v 1 sheet.png
set -euo pipefail
start="${1:?seconds to trim off the front}"
video="$(ls -t .out/readme-tour/*.webm | grep -v '/old-' | head -1)"
palette="$(mktemp --suffix=.png)"
trap 'rm -f "$palette"' EXIT
filters="fps=10,scale=900:-1:flags=lanczos"
ffmpeg -v error -y -ss "$start" -i "$video" -vf "$filters,palettegen=max_colors=128:stats_mode=diff" "$palette"
ffmpeg -v error -y -ss "$start" -i "$video" -i "$palette" \
  -lavfi "$filters [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" docs/readme/tour.gif
ls -la docs/readme/tour.gif
