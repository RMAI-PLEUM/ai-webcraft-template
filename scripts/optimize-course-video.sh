#!/bin/zsh
set -euo pipefail

if (( $# != 2 )); then
  print -u2 "Usage: pnpm media:optimize -- <master-input> <delivery-output.mp4>"
  exit 64
fi

input_path="$1"
output_path="$2"
encoder_preset="${LMS_VIDEO_ENCODER_PRESET:-slow}"

case "$encoder_preset" in
  fast|medium|slow) ;;
  *)
    print -u2 "LMS_VIDEO_ENCODER_PRESET must be fast, medium, or slow"
    exit 64
    ;;
esac

if [[ ! -f "$input_path" ]]; then
  print -u2 "Master input does not exist: $input_path"
  exit 66
fi

if [[ "${output_path:l}" != *.mp4 ]]; then
  print -u2 "Delivery output must end in .mp4"
  exit 64
fi

for command_name in ffmpeg ffprobe; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    print -u2 "$command_name is required"
    exit 69
  fi
done

mkdir -p "${output_path:h}"

# V1 owner/local preset for talking-head, slide, and course material.
# Gate B must finalize bitrate/quality; this deliberately caps resolution at 1080p,
# retains aspect ratio, emits H.264/AAC, and moves moov ahead of media data.
ffmpeg -hide_banner -y \
  -i "$input_path" \
  -map 0:v:0 -map '0:a:0?' \
  -vf "scale='min(1920,iw)':-2:force_original_aspect_ratio=decrease" \
  -c:v libx264 -preset "$encoder_preset" -crf 21 -profile:v high -pix_fmt yuv420p \
  -c:a aac -b:a 128k -ac 2 \
  -movflags +faststart \
  "$output_path"

ffprobe -v error \
  -show_entries format=duration,size,format_name:stream=index,codec_name,codec_type,width,height,r_frame_rate \
  -of json \
  "$output_path"
