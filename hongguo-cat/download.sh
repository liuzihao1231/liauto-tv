#!/bin/sh
set -eu
cd "$(dirname "$0")"
temp=$(mktemp ./ShortDramaCat.XXXXXX)
trap 'rm -f "$temp"' EXIT
curl -fLSs --max-time 180 https://github.com/kiroswu/hongguo-shortdramabox/releases/download/v0.9.11/ShortDramaCat-v0.9.11-x86_64-linux -o "$temp"
if command -v sha256sum >/dev/null 2>&1; then
  verify() { sha256sum -c -; }
else
  verify() { shasum -a 256 -c -; }
fi
echo "f642e9d1c5c487f8796b6508d8f340d7cca7d121cd5471ec22ba3221cbbdbc5d  $temp" | verify
mv "$temp" ShortDramaCat
