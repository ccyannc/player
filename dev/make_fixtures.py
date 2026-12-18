"""build dev/fixtures/*.m4a + expected.json for the readTags tests.

run with the downloader's venv (needs mutagen + pillow) and ffmpeg on PATH:
    ~/offline-player/.venv/bin/python dev/make_fixtures.py
"""

import hashlib
import io
import json
import struct
import subprocess
import sys
from pathlib import Path

from mutagen.mp4 import MP4, MP4Cover
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
OUT = HERE / "fixtures"
sys.path.insert(0, str(Path.home() / "offline-player" / "downloader"))
import download  # noqa: E402  the real downloader, so tests catch drift

ID = "abcDEF12_-3"


def tone(path, faststart=True):
    """2-second aac tone, no tags."""
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=2",
            "-c:a", "aac", "-b:a", "64k", "-map_metadata", "-1"]
    if faststart:
        args += ["-movflags", "+faststart"]
    subprocess.run(args + [str(path)], check=True)


def image(fmt, color):
    img = Image.new("RGB", (64, 64), color)
    ImageDraw.Draw(img).rectangle((16, 16, 48, 48), fill="white")
    out = io.BytesIO()
    img.save(out, fmt)
    return out.getvalue()


def tag(path, **tags):
    audio = MP4(path)
    for key, value in tags.items():
        audio[key] = value
    audio.save()


def boxes(buf, start, end):
    """[(type, start, size)] of boxes in buf[start:end] (32-bit sizes only)."""
    out, i = [], start
    while i + 8 <= end:
        size, kind = struct.unpack(">I4s", buf[i:i + 8])
        out.append((kind, i, size))
        i += size
    return out


def find(buf, start, end, kind):
    return next(b for b in boxes(buf, start, end) if b[0] == kind)


def set_size(buf, at, size):
    buf[at:at + 4] = struct.pack(">I", size)


def make_quicktime_meta(path):
    """strip meta's 4 version/flags bytes (quicktime style). moov must be at the end so no offsets move."""
    buf = bytearray(path.read_bytes())
    _, m, msize = find(buf, 0, len(buf), b"moov")
    _, u, usize = find(buf, m + 8, m + msize, b"udta")
    _, t, tsize = find(buf, u + 8, u + usize, b"meta")
    del buf[t + 8:t + 12]
    set_size(buf, t, tsize - 4)
    set_size(buf, u, usize - 4)
    set_size(buf, m, msize - 4)
    path.write_bytes(buf)


def make_size64_mdat(path):
    """rewrite mdat's header in the 64-bit form (size field = 1). moov must be at the end."""
    buf = bytearray(path.read_bytes())
    _, d, dsize = find(buf, 0, len(buf), b"mdat")
    buf[d:d + 8] = struct.pack(">I4sQ", 1, b"mdat", dsize + 8)
    path.write_bytes(buf)


def sha(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None


def main():
    OUT.mkdir(exist_ok=True)
    jpg, png = image("JPEG", (200, 40, 60)), image("PNG", (40, 90, 200))
    expected = {}

    # plays: true = checkPlays must pass (~2 s), false = must fail, null = just report what happens
    def add(name, why, title=None, artist=None, cover=None, cover_type=None, id=None, plays=True):
        expected[name] = {"why": why, "title": title, "artist": artist, "id": id,
                          "cover_sha256": sha(cover), "cover_type": cover_type, "plays": plays}

    # 1. exactly what the downloader writes
    p = OUT / "downloader.m4a"
    tone(p)
    download.write_tags(p, "Test Title", "Test Artist", jpg, ID)
    add(p.name, "written by the real downloader write_tags()", "Test Title", "Test Artist", jpg, "image/jpeg", ID)

    p = OUT / "unicode.m4a"
    tone(p)
    tag(p, **{"©nam": ["祝福"], "©ART": ["YOASOBI · Ado"], "©cmt": [ID],
              "covr": [MP4Cover(jpg, imageformat=MP4Cover.FORMAT_JPEG)]})
    add(p.name, "japanese + symbols decode correctly", "祝福", "YOASOBI · Ado", jpg, "image/jpeg", ID)

    p = OUT / "png-cover.m4a"
    tone(p)
    tag(p, **{"©nam": ["Png"], "©ART": ["A"], "©cmt": [ID], "covr": [MP4Cover(png, imageformat=MP4Cover.FORMAT_PNG)]})
    add(p.name, "png cover comes back as image/png", "Png", "A", png, "image/png", ID)

    p = OUT / "link-comment.m4a"
    tone(p)
    tag(p, **{"©nam": ["Old"], "©ART": ["A"], "©cmt": [f"https://www.youtube.com/watch?v={ID}"]})
    add(p.name, "old-style full link is not an id", "Old", "A")

    p = OUT / "bad-id.m4a"
    tone(p)
    tag(p, **{"©nam": ["Bad"], "©ART": ["A"], "©cmt": ["abc123"]})
    add(p.name, "too-short comment is not an id", "Bad", "A")

    p = OUT / "spaces.m4a"
    tone(p)
    tag(p, **{"©nam": ["  Padded  "], "©ART": [" A "], "©cmt": [f" {ID} "]})
    add(p.name, "text and id are trimmed", "Padded", "A", id=ID)

    p = OUT / "no-cover.m4a"
    tone(p)
    tag(p, **{"©nam": ["No cover"], "©ART": ["A"], "©cmt": [ID]})
    add(p.name, "missing cover is null", "No cover", "A", id=ID)

    p = OUT / "no-tags.m4a"
    tone(p)
    add(p.name, "file with no tags: all null")

    p = OUT / "moov-at-end.m4a"
    tone(p, faststart=False)
    download.write_tags(p, "End", "A", jpg, ID)
    add(p.name, "index after the audio (not faststart)", "End", "A", jpg, "image/jpeg", ID)

    p = OUT / "quicktime-meta.m4a"
    tone(p, faststart=False)
    tag(p, **{"©nam": ["QT"], "©ART": ["A"], "©cmt": [ID]})
    make_quicktime_meta(p)
    add(p.name, "quicktime-style meta (no version bytes)", "QT", "A", id=ID)

    p = OUT / "size64-mdat.m4a"
    tone(p, faststart=False)
    tag(p, **{"©nam": ["Big"], "©ART": ["A"], "©cmt": [ID]})
    make_size64_mdat(p)
    # rewriting the header shifts the audio 8 bytes, so the index points slightly off
    add(p.name, "audio box with a 64-bit size header", "Big", "A", id=ID, plays=None)

    p = OUT / "not-mp4.m4a"
    p.write_text("this is not an mp4 file at all, just text with an .m4a name\n" * 20)
    add(p.name, "not an mp4: all null, no crash", plays=False)

    p = OUT / "truncated.m4a"
    p.write_bytes((OUT / "downloader.m4a").read_bytes()[:300])
    add(p.name, "cut off inside the index: no crash", plays=False)

    p = OUT / "zeroed-audio.m4a"
    buf = bytearray((OUT / "downloader.m4a").read_bytes())
    _, d, dsize = find(buf, 0, len(buf), b"mdat")
    buf[d + 8:d + dsize] = bytes(dsize - 8)
    p.write_bytes(buf)
    add(p.name, "perfect tags and index, audio replaced with zeros", "Test Title", "Test Artist", jpg, "image/jpeg", ID, plays=None)

    (OUT / "expected.json").write_text(json.dumps(expected, indent=1, ensure_ascii=False))
    print(f"wrote {len(expected)} fixtures to {OUT}")


if __name__ == "__main__":
    main()
