"""Lossless JPEG metadata strip.

Pillow re-encodes, which changes bytes and the client SHA-256. This walker
does not. It drops APP1 (EXIF/XMP), APP13 (IPTC) and COM segments, and copies
everything from SOS (``0xFFDA``) through EOF verbatim so the entropy-coded
scan is untouched.

A file with none of those segments is returned unchanged, so the stored
SHA-256 stays equal to the client hash. Truncated or ill-formed structure
raises ``MalformedJpeg``; the route turns that into HTTP 400.
"""
from __future__ import annotations

# APP1 EXIF/XMP, APP13 IPTC, COM comment.
_STRIP = frozenset({0xE1, 0xED, 0xFE})


class MalformedJpeg(Exception):
    """The buffer is not a complete, well-formed JPEG."""


def _segments(data: bytes):
    """Yield (marker, start, end) for each segment before SOS.

    ``start`` is the index of the marker's 0xFF. ``end`` is the index just
    past the segment (or the SOS marker index, which is not consumed).
    Raises ``MalformedJpeg`` on truncated lengths or unexpected bytes.
    """
    if len(data) < 4 or data[0] != 0xFF or data[1] != 0xD8:
        raise MalformedJpeg("missing SOI")
    i = 2
    n = len(data)
    while i < n:
        if data[i] != 0xFF:
            raise MalformedJpeg("expected marker")
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            raise MalformedJpeg("truncated marker")
        marker = data[i]
        marker_at = i - 1  # the 0xFF that introduces this marker
        i += 1
        if marker == 0x00:
            raise MalformedJpeg("stuffed byte outside entropy")
        if marker in (0xD8, 0xD9):
            raise MalformedJpeg("SOI/EOI before SOS")
        # Standalone markers (TEM, RST0-RST7) have no length.
        if marker == 0x01 or 0xD0 <= marker <= 0xD7:
            yield marker, marker_at, i
            continue
        if i + 2 > n:
            raise MalformedJpeg("truncated segment length")
        length = int.from_bytes(data[i : i + 2], "big")
        if length < 2 or i + length > n:
            raise MalformedJpeg("segment length out of range")
        end = i + length
        if marker == 0xDA:
            # Caller copies from this 0xFFDA through EOF. Do not walk entropy.
            yield marker, marker_at, end
            return
        yield marker, marker_at, end
        i = end
    raise MalformedJpeg("missing SOS")


def strip_jpeg_metadata(data: bytes) -> tuple[bytes, bool]:
    """Return ``(bytes_to_store, stripped)``.

    ``stripped`` is True only when at least one APP1, APP13 or COM segment
    was removed. Otherwise the original buffer is returned, identity intact.
    """
    saw_strip = False
    sos_at: int | None = None
    for marker, start, end in _segments(data):
        if marker == 0xDA:
            sos_at = start
            break
        if marker in _STRIP:
            saw_strip = True
    if sos_at is None:
        raise MalformedJpeg("missing SOS")
    if not saw_strip:
        return data, False

    out = bytearray(b"\xff\xd8")
    for marker, start, end in _segments(data):
        if marker == 0xDA:
            out += data[start:]
            break
        if marker in _STRIP:
            continue
        out += data[start:end]
    return bytes(out), True
