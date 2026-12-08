#!/bin/zsh
set -euo pipefail

if (( $# != 2 )); then
  print -u2 "Usage: zsh scripts/create-course-renditions.sh <source.mp4> <output-directory>"
  exit 64
fi
source_path="$1"
output_directory="$2"
[[ -f "$source_path" ]] || { print -u2 'Source video not found'; exit 66; }
for command_name in ffmpeg ffprobe; do
  command -v "$command_name" >/dev/null 2>&1 || { print -u2 "$command_name is required"; exit 69; }
done

source_height="$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$source_path")"
[[ "$source_height" == <-> ]] || { print -u2 'Source video height is invalid'; exit 65; }
source_height=$((source_height / 2 * 2))
(( source_height >= 240 )) || { print -u2 'Source video is too small'; exit 65; }
primary_height=$((source_height < 1080 ? source_height : 1080))
heights=($primary_height)
for target in 720 480; do
  if (( target < primary_height )); then heights+=($target); fi
done
mkdir -p "$output_directory"

for target in "${heights[@]}"; do
  destination="$output_directory/${target}p.mp4"
  [[ ! -e "$destination" ]] || { print -u2 "Output exists, refusing overwrite: $destination"; exit 73; }
  ffmpeg -hide_banner -n -i "$source_path" -map 0:v:0 -map '0:a:0?' \
    -vf "scale=-2:${target}" \
    -c:v libx264 -preset slow -crf 21 -profile:v high -pix_fmt yuv420p \
    -c:a aac -b:a 128k -ac 2 -movflags +faststart "$destination"
  actual_height="$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$destination")"
  [[ "$actual_height" == "$target" ]] || {
    print -u2 "Unexpected output height for $destination: $actual_height"
    exit 65
  }
  print "${target}p: $destination"
done
