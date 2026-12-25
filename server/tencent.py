"""Metadata-only resolver. Input is a single validated v.qq.com episode."""
import json
import re
import sys

from yt_dlp import YoutubeDL
from yt_dlp.extractor.tencent import VQQVideoIE


class Episode(VQQVideoIE):
    # Defer manifest I/O to the allowlisted same-origin proxy. It checks
    # the actual playlist before serving any unencrypted media to libmedia.
    def _extract_m3u8_formats_and_subtitles(self, url, *args, **kwargs):
        return [{"url": url, "protocol": "m3u8_native", "ext": "mp4"}], {}


def resolve(path):
    if not re.fullmatch(r"(?:page|cover/[a-zA-Z0-9]{15})/[a-zA-Z0-9]{11}", path):
        raise ValueError("invalid episode")
    options = dict(quiet=True, no_warnings=True, cachedir=False, simulate=True,
                   skip_download=True, socket_timeout=6, retries=0, extractor_retries=0)
    with YoutubeDL(options, auto_init=False) as ydl:
        info = Episode(ydl).extract("https://v.qq.com/x/" + path + ".html")
    return {"title": info.get("title"), "image": info.get("thumbnail"),
            "sources": [{"url": f["url"], "height": f.get("height"),
                         "hls": f.get("protocol") == "m3u8_native"}
                        for f in info["formats"] if not f.get("has_drm") and f.get("url")]}


if __name__ == "__main__":
    try:
        print(json.dumps(resolve(sys.argv[1])))
    except Exception:
        sys.exit(1)
