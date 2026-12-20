#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <input-video> <output-folder> [display-name]" >&2
  exit 1
fi

input="$1"
output_root="$2"
display_name="${3:-$(basename "${input%.*}")}"
output_dir="$output_root/$display_name"

mkdir -p "$output_dir"

ffmpeg \
  -hide_banner \
  -y \
  -i "$input" \
  -map 0:v:0 \
  -map 0:a:0? \
  -sn \
  -c:v h264_videotoolbox \
  -b:v "${VIDEO_BITRATE:-6000k}" \
  -maxrate "${VIDEO_MAXRATE:-8000k}" \
  -bufsize "${VIDEO_BUFSIZE:-12000k}" \
  -pix_fmt yuv420p \
  -c:a aac \
  -b:a "${AUDIO_BITRATE:-160k}" \
  -ac 2 \
  -f hls \
  -hls_time "${HLS_TIME:-6}" \
  -hls_playlist_type vod \
  -hls_flags independent_segments \
  -hls_segment_filename "$output_dir/seg_%05d.ts" \
  "$output_dir/index.m3u8"

echo "Wrote HLS folder: $output_dir"
