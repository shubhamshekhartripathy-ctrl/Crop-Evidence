"""Non-punitive trust signals (phase 5).

Advisory facts for HUMAN review only:
* never auto-reject a report,
* never compute an opaque fraud/risk score,
* every flag ships with a legitimate reason it may fire (rendered by the
  officer UI, see officer strings).

Contents
--------
* ``dhash_from_bytes`` / ``hamming_hex`` - 64-bit dHash (16 hex chars),
  pure Pillow (P5-2: no imagehash/numpy/scipy/PyWavelets).
* ``is_low_entropy_hash`` - flat-frame guard (phase 6): near-flat hashes
  never cross-flag reports as duplicates; the photo gets the non-countable
  ``low_entropy`` informational flag instead.
* ``time_flag`` - EXIF capture time vs damage_observed_at with a small
  skew tolerance; EXIF missing is INFORMATIONAL only (budget Androids and
  WhatsApp legitimately strip EXIF).
* ``district_flag`` - >100 km from the claimed district centroid, or
  outside the Odisha bbox.
* ``haversine_km`` - shared by the cross-photo >2 km check and duplicate
  match distances.
* ``DISTRICT_CENTROIDS`` - backend copy of the officer map's table
  (frontend: src/data/districtCentroids.ts - keep in sync).
"""
from __future__ import annotations

import io
import math
from datetime import datetime, timedelta, timezone

from PIL import Image

# Small skew tolerance for "captured before damage" (spec): clock drift and
# boundary rounding must not flag an otherwise ordinary photo.
CLOCK_SKEW_GRACE = timedelta(minutes=15)
# "Unusually long after": capture more than 72h after the observed damage.
LATE_THRESHOLD = timedelta(hours=72)

# Rough Odisha bbox (min_lat, min_lon, max_lat, max_lon) - a photo whose GPS
# lands outside this box cannot plausibly be the claimed Odisha field.
ODISHA_BBOX = (17.5, 81.0, 22.5, 87.5)

# Approximate district centroids (2 dp) - mirrors frontend districtCentroids.
DISTRICT_CENTROIDS: dict[str, tuple[float, float]] = {
    "ANGUL": (20.85, 84.99),
    "BALANGIR": (20.7, 82.65),
    "BALASORE": (21.49, 86.93),
    "BARGARH": (21.33, 83.6),
    "BHADRAK": (21.05, 86.9),
    "BOUDH": (20.83, 84.33),
    "CUTTACK": (20.46, 85.88),
    "DEOGARH": (21.52, 84.98),
    "DHENKANAL": (20.66, 85.6),
    "GAJAPATI": (19.1, 84.05),
    "GANJAM": (19.35, 84.95),
    "JAGATSINGHPUR": (20.17, 86.17),
    "JAJPUR": (20.85, 86.33),
    "JHARSUGUDA": (21.85, 84.03),
    "KALAHANDI": (19.9, 82.65),
    "KANDHAMAL": (20.48, 84.23),
    "KENDRAPARA": (20.5, 86.42),
    "KENDUJHAR": (22.1, 85.2),
    "KHORDHA": (20.18, 85.62),
    "KORAPUT": (18.81, 82.71),
    "MALKANGIRI": (18.33, 81.83),
    "MAYURBHANJ": (22.1, 86.7),
    "NABARANGPUR": (19.23, 82.55),
    "NAYAGARH": (20.13, 85.1),
    "NUAPADA": (20.1, 82.45),
    "PURI": (19.81, 85.83),
    "RAYAGADA": (19.2, 83.42),
    "SAMBALPUR": (21.51, 83.97),
    "SUBARNAPUR": (21.53, 83.98),
    "SUNDARGARH": (22.12, 84.03),
}

# Trust flag values (stored in photo.trust_flags, surfaced by the detail API).
TIME_BEFORE = "CAPTURED_BEFORE_DAMAGE"
TIME_LATE = "CAPTURED_MUCH_LATER"
TIME_MISSING = "EXIF_MISSING"  # informational - never counted as a concern


# --------------------------------------------------------------------- dHash


def dhash_from_bytes(data: bytes) -> str | None:
    """64-bit difference hash as 16 lowercase hex chars, or None if the
    bytes cannot be decoded as an image.

    Pure Pillow (P5-2): grayscale -> 9x8 LANCZOS resize -> 64 adjacent-pixel
    comparisons (row-major, left > right => 1). Deterministic for identical
    bytes; perceptually small changes stay within a few bits.
    """
    try:
        img = Image.open(io.BytesIO(data))
        gray = img.convert("L").resize((9, 8), Image.LANCZOS)
        px = gray.tobytes()  # mode "L": one byte per pixel, row-major
        value = 0
        for row in range(8):
            base = row * 9
            for col in range(8):
                value = (value << 1) | (1 if px[base + col] > px[base + col + 1] else 0)
        return f"{value:016x}"
    except Exception:  # noqa: BLE001 - any decode failure => no hash, never 500
        return None


def hamming_hex(a: str, b: str) -> int:
    """Hamming distance between two 16-hex-char hashes (0..64)."""
    return bin(int(a, 16) ^ int(b, 16)).count("1")


# Low-entropy (flat-frame) guard (phase 6, carry-forward #1): a dHash with
# almost no set/unset bits comes from a pitch-black, thumb-covered or blank
# overexposed frame. Such hashes collide across unrelated farmers BY
# CONSTRUCTION, so duplicate matching must ignore them; the photo instead
# carries the non-countable informational flag below.
LOW_ENTROPY_FLAG = "low_entropy"
LOW_ENTROPY_MIN_BITS = 2  # popcount <= 2  -> effectively flat
LOW_ENTROPY_MAX_BITS = 62  # popcount >= 62 -> effectively inverted-flat


def is_low_entropy_hash(h: str | None) -> bool:
    """True for near-flat 64-bit dHashes (<= 2 or >= 62 set bits).

    Non-countable informational signal: the photo gets ``low_entropy`` in
    its stored trust flags (never an officer badge increment) and is
    skipped on BOTH sides of duplicate matching, so two blank frames from
    different reports can never cross-flag each other.
    """
    if not h or len(h) != 16:
        return False
    try:
        bits = bin(int(h, 16)).count("1")
    except ValueError:
        return False
    return bits <= LOW_ENTROPY_MIN_BITS or bits >= LOW_ENTROPY_MAX_BITS


# ---------------------------------------------------------------- time flags


def _parse_dt(value: object) -> datetime | None:
    """Accept datetime | ISO string; return timezone-aware UTC or None."""
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str):
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def time_flag(captured_at: object, damage_observed_at: object) -> str | None:
    """EXIF capture time vs observed damage time.

    * captured BEFORE damage by more than CLOCK_SKEW_GRACE -> TIME_BEFORE
    * captured more than LATE_THRESHOLD after damage           -> TIME_LATE
    * EXIF missing                                             -> TIME_MISSING
      (informational: budget Androids / WhatsApp strip EXIF routinely)
    * otherwise                                               -> None

    Both sides are timezone-aware instants (damage_observed_at is a
    tz-aware datetime column; captured_at arrives as ISO UTC from the
    client after the EXIF offset/device-tz interpretation).
    """
    cap = _parse_dt(captured_at)
    dmg = _parse_dt(damage_observed_at)
    if cap is None:
        return TIME_MISSING
    if dmg is None:
        return None
    if cap < dmg - CLOCK_SKEW_GRACE:
        return TIME_BEFORE
    if cap > dmg + LATE_THRESHOLD:
        return TIME_LATE
    return None


# ------------------------------------------------------------- district flag


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in kilometres."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def district_flag(
    lat: float | None, lon: float | None, district: str
) -> dict[str, object]:
    """Location sanity vs the claimed district.

    Returns {} when nothing is worth flagging (no GPS => nothing to check;
    missing centroid => cannot judge, say nothing). Otherwise the dict may
    carry::

        {"district_km": 132.4, "district_far": True}          # >100 km
        {"outside_odisha": True, "district_km": 812.0}        # outside bbox

    Every field is an advisory fact, never a verdict.
    """
    if lat is None or lon is None:
        return {}
    flags: dict[str, object] = {}
    min_lat, min_lon, max_lat, max_lon = ODISHA_BBOX
    outside = not (min_lat <= lat <= max_lat and min_lon <= lon <= max_lon)
    centroid = DISTRICT_CENTROIDS.get(district.upper())
    km: float | None = None
    if centroid is not None:
        km = round(haversine_km(lat, lon, centroid[0], centroid[1]), 1)
        if km > 100.0:
            flags["district_far"] = True
            flags["district_km"] = km
    if outside:
        flags["outside_odisha"] = True
        if km is not None:
            flags["district_km"] = km
    return flags


def is_countable_flag(trust_flags: dict | None) -> bool:
    """True when a photo's stored flags should count toward the officer
    list badge. EXIF_MISSING and low_entropy are informational (never
    counted); time/district concerns are counted.
    """
    if not trust_flags:
        return False
    if trust_flags.get("time") in (TIME_BEFORE, TIME_LATE):
        return True
    return bool(trust_flags.get("district_far") or trust_flags.get("outside_odisha"))
