"""Phase 6: low-entropy dHash guard (carry-forward #1) - both dialects.

Flat frames (pitch-black, thumb-covered, blank overexposed) hash to ~0000…
or ~ffff… by construction; without the guard two such photos on DIFFERENT
reports cross-flag each other as duplicates. The guard skips such hashes on
both sides of matching and surfaces a non-countable informational flag
instead - the officer badge must not move.
"""
from __future__ import annotations

from app.models import Photo
from app.trust import (
    LOW_ENTROPY_FLAG,
    TIME_BEFORE,
    dhash_from_bytes,
    hamming_hex,
    is_countable_flag,
    is_low_entropy_hash,
)

from .helpers import (
    create_report,
    put_photo_meta,
    submit,
    tiny_jpeg_bytes,
)
from .test_phase5_trust import _detail, _structured_jpeg


# --------------------------------------------------------------------- units


def test_is_low_entropy_hash_unit():
    # flat / inverted-flat frames
    assert is_low_entropy_hash("0000000000000000") is True  # popcount 0
    assert is_low_entropy_hash("ffffffffffffffff") is True  # popcount 64
    assert is_low_entropy_hash("0000000000000003") is True  # popcount 2
    assert is_low_entropy_hash("fffffffffffffffd") is True  # popcount 63
    # just inside the healthy band
    assert is_low_entropy_hash("0000000000000007") is False  # popcount 3
    assert is_low_entropy_hash("001fffffffffffff") is False  # popcount 61
    # real structured image hash (triangle wave, popcount ~32)
    h = dhash_from_bytes(_structured_jpeg())
    assert h is not None and not is_low_entropy_hash(h)
    # degenerate inputs are never treated as low entropy
    assert is_low_entropy_hash(None) is False
    assert is_low_entropy_hash("") is False
    assert is_low_entropy_hash("zzzzzzzzzzzzzzzz") is False
    assert is_low_entropy_hash("00ff") is False


def test_low_entropy_flag_is_not_countable():
    assert is_countable_flag({LOW_ENTROPY_FLAG: True}) is False
    assert is_countable_flag({LOW_ENTROPY_FLAG: True, "time": TIME_BEFORE}) is True
    # a countable time concern still counts with the informational flag set
    assert is_countable_flag({LOW_ENTROPY_FLAG: True, "district_far": True}) is True


# ------------------------------------------------------- cross-report guard


def test_solid_photos_never_cross_flag(
    client, token, payload, officer_headers, db_factory
):
    """Two pitch-black JPEGs on different reports: zero duplicate matches,
    informational flag stored, officer badge stays 0."""
    black = tiny_jpeg_bytes((0, 0, 0))
    assert dhash_from_bytes(black) == "0000000000000000"  # the flat frame

    rid_a = create_report(client, token, payload)
    res, _ = put_photo_meta(client, rid_a, token, black, kind="WIDE")
    assert res.status_code == 201
    rid_b = create_report(client, token, {**payload, "phone": "9876500901"})
    res, _ = put_photo_meta(client, rid_b, token, black, kind="WIDE")
    assert res.status_code == 201

    # neither side may surface the other as a duplicate
    assert _detail(client, officer_headers, rid_a)["trust"]["duplicates"] == []
    assert _detail(client, officer_headers, rid_b)["trust"]["duplicates"] == []

    # informational flag present on both photos
    db = db_factory()
    photos = db.query(Photo).filter(Photo.report_id.in_([rid_a, rid_b])).all()
    db.close()
    assert len(photos) == 2
    for p in photos:
        assert p.trust_flags.get(LOW_ENTROPY_FLAG) is True
        assert is_countable_flag(p.trust_flags) is False  # badge must not move

    # submit + list: trust_flag_count is 0 for both reports
    for rid in (rid_a, rid_b):
        db = db_factory()
        photo_ids = [p.id for p in db.query(Photo).filter_by(report_id=rid).all()]
        db.close()
        assert submit(client, rid, token, photo_ids).status_code == 200
    res = client.get("/api/v1/reports", headers=officer_headers)
    assert res.status_code == 200
    counts = {
        r["id"]: r["trust_flag_count"] for r in res.json()["items"]
        if r["id"] in (rid_a, rid_b)
    }
    assert counts == {rid_a: 0, rid_b: 0}


def test_mixed_pair_guard_skips_both_sides(
    client, token, payload, officer_headers, db_factory
):
    """Own-side and candidate-side guards, proven independently:

    * report A holds a flat frame (hash 0000…) - its own skip must fire;
    * report B holds a healthy hash crafted to sit Hamming 4 from 0000…
      (would match without the candidate-side skip).
    Whichever side is queried, the pair must never surface.
    """
    rid_a = create_report(client, token, payload)
    res, _ = put_photo_meta(client, rid_a, token, tiny_jpeg_bytes((0, 0, 0)), kind="WIDE")
    assert res.status_code == 201
    rid_b = create_report(client, token, {**payload, "phone": "9876500902"})
    res, pid_b = put_photo_meta(client, rid_b, token, _structured_jpeg(), kind="WIDE")
    assert res.status_code == 201

    # Craft B's stored hash: popcount 4 (healthy band), Hamming(0000…, this) = 4 <= 6.
    crafted = "000000000000000f"
    assert not is_low_entropy_hash(crafted)
    db = db_factory()
    photo_b = db.get(Photo, pid_b)
    photo_b.dhash = crafted
    db.commit()
    db.close()

    # candidate-side skip: B's healthy hash must not pull in A's flat frame
    assert _detail(client, officer_headers, rid_b)["trust"]["duplicates"] == []
    # own-side skip: A's flat frame must not match anything either
    assert _detail(client, officer_headers, rid_a)["trust"]["duplicates"] == []


def test_genuine_near_duplicates_still_match(
    client, token, payload, officer_headers
):
    """Regression: structured mid-entropy near-duplicates (Hamming <= 6)
    still surface on both reports - the guard must not over-block."""
    img = _structured_jpeg()
    rid_a = create_report(client, token, payload)
    res, _ = put_photo_meta(client, rid_a, token, img, kind="WIDE")
    assert res.status_code == 201
    rid_b = create_report(client, token, {**payload, "phone": "9876500903"})
    res, _ = put_photo_meta(client, rid_b, token, img, kind="WIDE")
    assert res.status_code == 201

    h = dhash_from_bytes(img)
    assert h is not None and not is_low_entropy_hash(h)
    assert hamming_hex(h, h) == 0

    dups = _detail(client, officer_headers, rid_a)["trust"]["duplicates"]
    assert len(dups) == 1
    assert dups[0]["report_id"] == rid_b
    assert dups[0]["hamming"] <= 6
