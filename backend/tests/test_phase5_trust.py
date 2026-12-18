"""Phase 5: trust signals - dHash duplicates + advisory flags (both dialects).

Non-punitive by construction: flags are advisory facts for human review,
never an auto-reject, never an opaque score (asserted below by scanning
every response key).
"""
from __future__ import annotations

import uuid
from pathlib import Path

from app.constants import SEED_EVENT_ID
from app.models import Photo, Report
from app.trust import (
    TIME_BEFORE,
    TIME_LATE,
    TIME_MISSING,
    district_flag,
    dhash_from_bytes,
    hamming_hex,
    haversine_km,
    is_countable_flag,
    time_flag,
)

from .helpers import (
    create_report,
    put_photo,
    put_photo_meta,
    submit,
    tiny_jpeg_bytes,
)

# payload fixture (conftest): district=PURI, damage 2026-12-01T10:00+05:30
# = 2026-12-01T04:30Z.


# --------------------------------------------------------------------- units


def _ramp_jpeg(reverse: bool = False) -> bytes:
    """Structured test image: horizontal grayscale ramp (solid colours would
    hash to all-zero by dHash design - there is no gradient to compare)."""
    import io

    from PIL import Image

    img = Image.new("L", (64, 64))
    px = img.load()
    for y in range(64):
        for x in range(64):
            v = (255 - x * 4) if reverse else (x * 4)
            px[x, y] = v
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=95)
    return buf.getvalue()


def _structured_jpeg(offset: int = 0) -> bytes:
    """Mid-entropy fixture (phase 6): triangle-wave stripes -> dHash
    popcount ~32, i.e. NOT low-entropy. Solid colours hash to 0000... and
    are now (correctly) excluded from duplicate matching, so cross-report
    duplicate tests must use a structured image like this one."""
    import io

    from PIL import Image

    img = Image.new("L", (64, 64))
    px = img.load()
    for y in range(64):
        for x in range(64):
            t = (x + offset) % 64
            px[x, y] = t * 4 if t < 32 else (63 - t) * 4
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=95)
    return buf.getvalue()


def test_dhash_shape_and_determinism():
    a = _ramp_jpeg()
    b = _ramp_jpeg()
    c = _ramp_jpeg(reverse=True)
    ha, hb, hc = dhash_from_bytes(a), dhash_from_bytes(b), dhash_from_bytes(c)
    assert ha is not None and len(ha) == 16 and all(ch in "0123456789abcdef" for ch in ha)
    assert ha == hb  # identical structure -> identical hash
    assert hc != ha  # reversed gradient -> different hash
    assert hamming_hex(ha, hc) > 6  # far apart, not a duplicate
    assert dhash_from_bytes(b"not an image") is None  # undecodable -> None


def test_hamming_hex_known_pairs():
    assert hamming_hex("0000000000000000", "0000000000000000") == 0
    assert hamming_hex("0000000000000001", "0000000000000000") == 1
    assert hamming_hex("ffffffffffffffff", "0000000000000000") == 64
    # one bit flipped in the middle nibble
    assert hamming_hex("0000000000000010", "0000000000000000") == 1


def test_time_flag_unit():
    dmg = "2026-12-01T04:30:00+00:00"
    assert time_flag("2026-11-30T10:00:00+00:00", dmg) == TIME_BEFORE
    assert time_flag("2026-12-01T04:25:00+00:00", dmg) is None  # 5-min skew: OK
    assert time_flag("2026-12-10T00:00:00+00:00", dmg) == TIME_LATE  # >72h after
    assert time_flag(None, dmg) == TIME_MISSING  # EXIF stripped -> informational
    assert is_countable_flag({"time": TIME_MISSING}) is False  # never counted
    assert is_countable_flag({"time": TIME_BEFORE}) is True
    assert is_countable_flag({}) is False
    assert is_countable_flag(None) is False


def test_district_flag_unit():
    # within ~3 km of the PURI centroid -> nothing to flag
    assert district_flag(19.83, 85.85, "PURI") == {}
    far = district_flag(21.49, 86.93, "PURI")  # Balasore centroid vs PURI claim
    assert far.get("district_far") is True and far["district_km"] > 100
    out = district_flag(28.61, 77.20, "PURI")  # Delhi - outside Odisha
    assert out.get("outside_odisha") is True
    assert district_flag(None, None, "PURI") == {}  # no GPS -> nothing to check
    assert is_countable_flag(far) and is_countable_flag(out)


def test_haversine_unit():
    # 1 degree of latitude ~ 111.2 km
    assert abs(haversine_km(19.0, 85.0, 20.0, 85.0) - 111.2) < 1.0


# -------------------------------------------------------- upload-time flags


def test_upload_stores_dhash_and_before_flag(client, token, payload, db_factory):
    rid = create_report(client, token, payload)
    res, pid = put_photo_meta(
        client,
        rid,
        token,
        tiny_jpeg_bytes(),
        kind="WIDE",
        captured_at="2026-11-30T10:00:00Z",  # a day before damage
    )
    assert res.status_code == 201, res.text
    db = db_factory()
    photo = db.get(Photo, pid)
    assert photo.dhash is not None and len(photo.dhash) == 16
    assert photo.trust_flags.get("time") == TIME_BEFORE
    db.close()


def test_upload_within_grace_has_no_time_flag(client, token, payload, db_factory):
    rid = create_report(client, token, payload)
    res, pid = put_photo_meta(
        client,
        rid,
        token,
        tiny_jpeg_bytes(),
        kind="WIDE",
        captured_at="2026-12-01T04:25:00Z",  # 5 min before the damage instant
    )
    assert res.status_code == 201, res.text
    db = db_factory()
    assert "time" not in (db.get(Photo, pid).trust_flags or {})
    db.close()


def test_upload_late_capture_flagged(client, token, payload, db_factory):
    rid = create_report(client, token, payload)
    res, pid = put_photo_meta(
        client,
        rid,
        token,
        tiny_jpeg_bytes(),
        kind="WIDE",
        captured_at="2026-12-10T00:00:00Z",  # 8+ days after damage
    )
    assert res.status_code == 201, res.text
    db = db_factory()
    assert db.get(Photo, pid).trust_flags.get("time") == TIME_LATE
    db.close()


def test_upload_missing_exif_is_informational(client, token, payload, db_factory):
    rid = create_report(client, token, payload)
    res, pid = put_photo_meta(client, rid, token, tiny_jpeg_bytes(), kind="WIDE")
    assert res.status_code == 201, res.text
    db = db_factory()
    flags = db.get(Photo, pid).trust_flags or {}
    assert flags.get("time") == TIME_MISSING
    assert is_countable_flag(flags) is False  # never counts toward the badge
    db.close()


def test_upload_district_flags(client, token, payload, db_factory):
    rid = create_report(client, token, payload)
    far_id = str(uuid.uuid4())
    res, _ = put_photo_meta(
        client,
        rid,
        token,
        tiny_jpeg_bytes((1, 2, 3)),
        kind="WIDE",
        lat=21.49,
        lon=86.93,  # Balasore centroid, claim says PURI -> >100 km
    )
    assert res.status_code == 201, res.text
    res, _ = put_photo_meta(
        client,
        rid,
        token,
        tiny_jpeg_bytes((4, 5, 6)),
        kind="CLOSEUP",
        lat=28.61,
        lon=77.20,  # Delhi -> outside Odisha
    )
    assert res.status_code == 201, res.text
    res, _ = put_photo_meta(
        client,
        rid,
        token,
        tiny_jpeg_bytes((7, 8, 9)),
        kind="LANDMARK",
        lat=19.83,
        lon=85.85,  # inside PURI -> clean
    )
    assert res.status_code == 201, res.text
    db = db_factory()
    rows = {
        p.kind: p.trust_flags or {}
        for p in db.query(Photo).filter(Photo.report_id == rid).all()
    }
    assert rows["WIDE"].get("district_far") is True and rows["WIDE"]["district_km"] > 100
    assert rows["CLOSEUP"].get("outside_odisha") is True
    assert "district_far" not in rows["LANDMARK"]
    assert "outside_odisha" not in rows["LANDMARK"]
    db.close()


# ---------------------------------------------------------- detail: signals


def _detail(client, headers_dict, rid):
    res = client.get(f"/api/v1/reports/{rid}", headers=headers_dict)
    assert res.status_code == 200, res.text
    return res.json()


def test_cross_photo_distance_flag(client, token, payload, officer_headers, db_factory):
    rid = create_report(client, token, payload)
    res, _ = put_photo_meta(
        client, rid, token, tiny_jpeg_bytes((10, 10, 10)), kind="WIDE",
        lat=19.81, lon=85.83,
    )
    assert res.status_code == 201
    res, _ = put_photo_meta(
        client, rid, token, tiny_jpeg_bytes((20, 20, 20)), kind="CLOSEUP",
        lat=20.10, lon=86.10,  # ~45 km away
    )
    assert res.status_code == 201
    body = _detail(client, officer_headers, rid)
    trust = body["trust"]
    assert trust["cross_photo_flag"] is True
    assert trust["cross_photo_distance_km"] > 2.0

    # A report whose photos sit together stays clean.
    rid2 = create_report(client, token, payload)
    res, _ = put_photo_meta(
        client, rid2, token, tiny_jpeg_bytes((30, 30, 30)), kind="WIDE",
        lat=19.81, lon=85.83,
    )
    assert res.status_code == 201
    res, _ = put_photo_meta(
        client, rid2, token, tiny_jpeg_bytes((40, 40, 40)), kind="CLOSEUP",
        lat=19.811, lon=85.831,  # ~150 m
    )
    assert res.status_code == 201
    body2 = _detail(client, officer_headers, rid2)
    assert body2["trust"]["cross_photo_flag"] is False
    assert body2["trust"]["cross_photo_distance_km"] < 2.0


def _two_reports_same_photo(client, token, payload):
    """Report A + report B both carry the identical JPEG bytes."""
    img = _structured_jpeg()  # mid-entropy: genuine duplicate, not a flat frame
    rid_a = create_report(client, token, payload)
    res, _ = put_photo_meta(client, rid_a, token, img, kind="WIDE")
    assert res.status_code == 201
    rid_b = create_report(client, token, {**payload, "phone": "9876500001"})
    res, _ = put_photo_meta(client, rid_b, token, img, kind="WIDE")
    assert res.status_code == 201
    return rid_a, rid_b


def test_duplicates_officer_sees_match(client, token, payload, officer_headers):
    rid_a, rid_b = _two_reports_same_photo(client, token, payload)
    body = _detail(client, officer_headers, rid_a)
    dups = body["trust"]["duplicates"]
    assert len(dups) == 1
    assert dups[0]["report_id"] == rid_b  # OFFICER sees the full reference
    assert dups[0]["masked"] is False
    assert dups[0]["hamming"] <= 6
    assert dups[0]["thumb_url"]  # signed URL for the side-by-side card
    # the OTHER report also points back (symmetric evidence)
    body_b = _detail(client, officer_headers, rid_b)
    assert body_b["trust"]["duplicates"][0]["report_id"] == rid_a


def test_duplicates_ignore_same_report_and_different_photos(
    client, token, payload, officer_headers
):
    # Same image on BOTH kinds of ONE report: not a cross-report duplicate.
    # (Structured mid-entropy image: solid colours are excluded as
    # low-entropy since phase 6, so they cannot prove same-report logic.)
    rid = create_report(client, token, payload)
    img = _structured_jpeg()
    res, _ = put_photo_meta(client, rid, token, img, kind="WIDE")
    assert res.status_code == 201
    res, _ = put_photo_meta(client, rid, token, img, kind="CLOSEUP")
    assert res.status_code == 201
    body = _detail(client, officer_headers, rid)
    assert body["trust"]["duplicates"] == []

    # A genuinely different photo (phase-shifted pattern, Hamming >> 6) never matches.
    rid2 = create_report(client, token, {**payload, "phone": "9876500002"})
    res, _ = put_photo_meta(client, rid2, token, _structured_jpeg(offset=24), kind="WIDE")
    assert res.status_code == 201
    body = _detail(client, officer_headers, rid2)
    assert body["trust"]["duplicates"] == []


def test_duplicates_exclude_tombstoned_reports(
    client, token, payload, officer_headers
):
    rid_a, rid_b = _two_reports_same_photo(client, token, payload)
    assert _detail(client, officer_headers, rid_a)["trust"]["duplicates"]
    res = client.delete(f"/api/v1/reports/{rid_b}", headers=officer_headers)
    assert res.status_code == 200, res.text
    body = _detail(client, officer_headers, rid_a)
    assert body["trust"]["duplicates"] == []


def test_duplicates_demo_masked(client, token, payload, demo_headers):
    rid_a, rid_b = _two_reports_same_photo(client, token, payload)
    body = _detail(client, demo_headers, rid_a)
    dups = body["trust"]["duplicates"]
    assert len(dups) == 1
    assert dups[0]["report_id"] is None  # P5-6: no foreign report reference
    assert dups[0]["masked"] is True
    assert dups[0]["thumb_url"]  # still inspectable side-by-side
    assert dups[0]["hamming"] <= 6


# -------------------------------------------------------------- list badge


def test_list_trust_flag_count(
    client, token, payload, officer_headers, db_factory
):
    # One countable concern (BEFORE) + one informational (EXIF missing).
    rid = create_report(client, token, payload)
    res, _ = put_photo_meta(
        client, rid, token, tiny_jpeg_bytes((11, 12, 13)), kind="WIDE",
        captured_at="2026-11-30T10:00:00Z",
    )
    assert res.status_code == 201
    res, pid2 = put_photo_meta(client, rid, token, tiny_jpeg_bytes((14, 15, 16)), kind="CLOSEUP")
    assert res.status_code == 201
    db = db_factory()
    photo_ids = [p.id for p in db.query(Photo).filter_by(report_id=rid).all()]
    db.close()
    assert submit(client, rid, token, photo_ids).status_code == 200
    res = client.get("/api/v1/reports", headers=officer_headers)
    assert res.status_code == 200
    row = next(r for r in res.json()["items"] if r["id"] == rid)
    assert row["trust_flag_count"] == 1  # EXIF_MISSING never counts


# --------------------------------------------------- no opaque fraud score


def _all_keys(obj, out):
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.add(k.lower())
            _all_keys(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _all_keys(v, out)


def test_no_opaque_score_keys_anywhere(
    client, token, payload, officer_headers
):
    """No field name may suggest an automatic fraud verdict."""
    rid = create_report(client, token, payload)
    put_photo(client, rid, token, tiny_jpeg_bytes(), kind="WIDE")
    keys: set[str] = set()
    _all_keys(_detail(client, officer_headers, rid), keys)
    _all_keys(client.get("/api/v1/reports", headers=officer_headers).json(), keys)
    banned = [k for k in keys if "fraud" in k or "score" in k or "risk" == k]
    assert banned == []
