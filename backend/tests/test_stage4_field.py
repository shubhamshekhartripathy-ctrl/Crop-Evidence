"""Stage 4 field-readiness: IP, skew, JPEG strip, sample-flood mask, lazy DB."""
from __future__ import annotations

import io
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from starlette.requests import Request

from app.client_ip import client_ip
from app.config import settings
from app.db import DatabaseUrlError, get_engine, reset_engine
from app.flood import ensure_sample_zones, evaluate_flood_signal, insert_zone
from app.jpeg_meta import MalformedJpeg, strip_jpeg_metadata
from app.models import Photo, Report
from app.ratelimit import limiter
from tests.helpers import create_report, headers, put_photo, put_photo_meta, submit, tiny_jpeg_bytes

_BACKEND = Path(__file__).resolve().parents[1]


def _request(header_pairs: list[tuple[str, str]], host: str = "172.16.0.1") -> Request:
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/",
        "raw_path": b"/",
        "query_string": b"",
        "headers": [(k.lower().encode(), v.encode()) for k, v in header_pairs],
        "client": (host, 1234),
        "server": ("test", 80),
    }
    return Request(scope)


def _inject(jpeg: bytes, marker: int, payload: bytes) -> bytes:
    seg = bytes([0xFF, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload
    return jpeg[:2] + seg + jpeg[2:]


def _dirty_jpeg() -> bytes:
    clean = tiny_jpeg_bytes()
    dirty = _inject(clean, 0xE1, b"Exif\x00\x00GPS-SECRET")
    dirty = _inject(dirty, 0xED, b"Photoshop 3.0\x00IPTC")
    return _inject(dirty, 0xFE, b"farm comment")


# ---------------------------------------------------------------- client IP


def test_client_ip_header_order_and_xff_public():
    assert client_ip(_request([("CF-Connecting-IP", " 103.0.0.8 ")])) == "103.0.0.8"
    # Invalid CF falls through to True-Client-IP, not the peer.
    assert (
        client_ip(
            _request(
                [
                    ("CF-Connecting-IP", "not-an-ip"),
                    ("True-Client-IP", "198.51.100.9"),
                ]
            )
        )
        == "198.51.100.9"
    )
    # XFF only when the two proxy headers are absent: right-most public hop.
    # 203.0.113.0/24 is is_private on Python 3.13, so the fixture uses 8.8.8.8.
    assert (
        client_ip(_request([("X-Forwarded-For", "10.1.1.1, 8.8.8.8, 192.168.0.4")]))
        == "8.8.8.8"
    )
    # All-private XFF falls back to the last valid address, not the peer.
    assert (
        client_ip(_request([("X-Forwarded-For", "10.0.0.8, 192.168.1.9")]))
        == "192.168.1.9"
    )
    # No usable header: the immediate peer.
    assert client_ip(_request([])) == "172.16.0.1"
    # A spoofed left-most hop must not win over a later public hop.
    assert (
        client_ip(_request([("X-Forwarded-For", "1.1.1.1, 10.0.0.1")]))
        == "1.1.1.1"
    )


def test_rate_limit_buckets_by_cf_connecting_ip(client, monkeypatch):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_auth_per_min", 1)
    limiter.reset()
    try:
        first = client.post(
            "/api/v1/auth/login",
            json={"username": "chief", "password": "nope"},
            headers={"CF-Connecting-IP": "103.0.0.8"},
        )
        second = client.post(
            "/api/v1/auth/login",
            json={"username": "chief", "password": "nope"},
            headers={"CF-Connecting-IP": "103.0.0.8"},
        )
        other = client.post(
            "/api/v1/auth/login",
            json={"username": "chief", "password": "nope"},
            headers={"CF-Connecting-IP": "103.0.0.9"},
        )
        assert first.status_code == 401
        assert second.status_code == 429
        assert other.status_code == 401
        assert "Retry-After" in second.headers
    finally:
        limiter.reset()
        monkeypatch.setattr(settings, "rate_limit_enabled", False)


# ---------------------------------------------------------------- clock skew


def test_clock_skew_bigint_and_not_in_payload_hash(client, token, payload, db_factory):
    two_years = datetime.now(timezone.utc) - timedelta(days=730)
    rid = str(__import__("uuid").uuid4())
    res = client.put(
        f"/api/v1/reports/{rid}",
        json=payload,
        headers={**headers(token), "X-Client-Time": two_years.isoformat()},
    )
    assert res.status_code == 201, res.text
    db = db_factory()
    row = db.get(Report, rid)
    assert row.clock_skew_ms is not None
    # 32-bit INTEGER overflows at ~24.8 days. Two years must store cleanly.
    assert row.clock_skew_ms > 2_147_483_647
    stored_hash = row.payload_hash
    db.close()

    later = datetime.now(timezone.utc) - timedelta(days=1)
    again = client.put(
        f"/api/v1/reports/{rid}",
        json=payload,
        headers={**headers(token), "X-Client-Time": later.isoformat()},
    )
    assert again.status_code == 200, again.text
    assert again.json()["status"] == "unchanged"
    db = db_factory()
    row = db.get(Report, rid)
    assert row.payload_hash == stored_hash
    assert row.clock_skew_ms < 2_147_483_647  # one day fits, and it was updated
    db.close()


def test_malformed_client_time_is_ignored(client, token, payload, db_factory):
    rid = create_report(
        client,
        token,
        payload,
    )
    # create_report does not send the header. A follow-up with garbage must 200.
    res = client.put(
        f"/api/v1/reports/{rid}",
        json=payload,
        headers={**headers(token), "X-Client-Time": "not-a-date"},
    )
    assert res.status_code == 200, res.text
    db = db_factory()
    assert db.get(Report, rid).clock_skew_ms is None
    db.close()


# ---------------------------------------------------------------- JPEG strip


def test_clean_jpeg_bytes_and_hash_unchanged(client, token, payload, storage, db_factory):
    jpeg = tiny_jpeg_bytes()
    rid = create_report(client, token, payload)
    res = put_photo(client, rid, token, jpeg)
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["server_sha256"] == __import__("hashlib").sha256(jpeg).hexdigest()
    stored = next(storage.root.rglob("*.jpg")).read_bytes()
    assert stored == jpeg
    db = db_factory()
    photo = db.query(Photo).filter_by(report_id=rid).one()
    assert photo.client_sha256 == photo.server_sha256
    assert not (photo.trust_flags or {}).get("metadata_stripped")
    db.close()


def test_dirty_jpeg_stripped_and_retry_is_unchanged(client, token, payload, storage, db_factory):
    import hashlib

    dirty = _dirty_jpeg()
    incoming = hashlib.sha256(dirty).hexdigest()
    rid = create_report(client, token, payload)
    res = put_photo(client, rid, token, dirty)
    assert res.status_code == 201, res.text
    stored_sha = res.json()["server_sha256"]
    assert stored_sha != incoming
    blob = next(storage.root.rglob("*.jpg")).read_bytes()
    assert b"\xff\xe1" not in blob
    assert b"GPS-SECRET" not in blob
    assert b"\xff\xd8" == blob[:2]
    db = db_factory()
    photo = db.query(Photo).filter_by(report_id=rid).one()
    assert photo.client_sha256 == incoming
    assert photo.server_sha256 == stored_sha
    assert photo.trust_flags.get("metadata_stripped") is True
    pid = photo.id
    db.close()

    again = put_photo(client, rid, token, dirty, photo_id=pid)
    assert again.status_code == 200, again.text
    assert again.json()["status"] == "unchanged"
    assert again.json()["server_sha256"] == stored_sha
    db = db_factory()
    assert db.query(Photo).filter_by(report_id=rid).count() == 1
    db.close()


def test_malformed_jpeg_is_400(client, token, payload):
    import hashlib

    bad = b"\xff\xd8\xff\xe1\x00\x02"
    sha = hashlib.sha256(bad).hexdigest()
    rid = create_report(client, token, payload)
    res = client.put(
        f"/api/v1/reports/{rid}/photos/{__import__('uuid').uuid4()}",
        files={"file": ("bad.jpg", bad, "image/jpeg")},
        data={"kind": "WIDE", "client_sha256": sha, "capture_source": "CAMERA_BUTTON"},
        headers=headers(token),
    )
    assert res.status_code == 400, res.text


def test_strip_walker_rejects_truncated():
    with pytest.raises(MalformedJpeg):
        strip_jpeg_metadata(b"\xff\xd8\xff\xe0\xff\xff")


def test_location_source_validated_and_null_island_dropped(client, token, payload, db_factory):
    import hashlib
    import uuid

    jpeg = tiny_jpeg_bytes()
    sha = hashlib.sha256(jpeg).hexdigest()
    rid = create_report(client, token, payload)
    bad = client.put(
        f"/api/v1/reports/{rid}/photos/{uuid.uuid4()}",
        files={"file": ("p.jpg", jpeg, "image/jpeg")},
        data={
            "kind": "WIDE",
            "client_sha256": sha,
            "capture_source": "CAMERA_BUTTON",
            "location_source": "gps",
            "location_lat": "20.1",
            "location_lon": "85.8",
        },
        headers=headers(token),
    )
    assert bad.status_code == 422, bad.text

    ok = client.put(
        f"/api/v1/reports/{rid}/photos/{uuid.uuid4()}",
        files={"file": ("p.jpg", jpeg, "image/jpeg")},
        data={
            "kind": "WIDE",
            "client_sha256": sha,
            "capture_source": "CAMERA_BUTTON",
            "location_source": "exif",
            "location_lat": "0",
            "location_lon": "0",
        },
        headers=headers(token),
    )
    assert ok.status_code == 201, ok.text
    db = db_factory()
    photo = db.query(Photo).filter_by(report_id=rid).one()
    assert photo.location_lat is None and photo.location_lon is None
    assert photo.location_source == "none"
    db.close()


# ---------------------------------------------------------------- flood mask


def test_demo_off_hides_sample_flood_everywhere(
    client, token, payload, db_factory, officer_headers, monkeypatch
):
    monkeypatch.setattr(settings, "demo_mode", False)
    db = db_factory()
    ensure_sample_zones(db, payload["event_id"])
    db.commit()
    before = db.execute(
        __import__("sqlalchemy").text("SELECT count(*) FROM flood_zones")
    ).scalar()
    db.close()

    res = client.get(
        f"/api/v1/events/{payload['event_id']}/flood-zones",
        headers=officer_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["features"] == []
    assert body["metadata"]["is_sample"] is False
    assert body["metadata"]["zone_count"] == 0

    db = db_factory()
    after = db.execute(
        __import__("sqlalchemy").text("SELECT count(*) FROM flood_zones")
    ).scalar()
    assert after == before  # did not insert another sample layer
    # A point inside the sample polygon must not score INSIDE when demo is off.
    signal = evaluate_flood_signal(db, payload["event_id"], [(20.45, 85.9)])
    assert signal == "NO_FLOOD_LAYER"
    db.close()

    jpeg = tiny_jpeg_bytes()
    rid = create_report(client, token, payload)
    photo, pid = put_photo_meta(client, rid, token, jpeg, lat=20.45, lon=85.9)
    assert photo.status_code == 201, photo.text
    sub = submit(client, rid, token, [pid])
    assert sub.status_code == 200, sub.text

    db = db_factory()
    row = db.get(Report, rid)
    assert row.flood_signal == "NO_FLOOD_LAYER"
    # Historical sample verdict must be masked, not rewritten.
    row.flood_signal = "INSIDE_FLOOD_ZONE"
    db.commit()
    db.close()

    detail = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["flood_signal"] is None
    listed = client.get("/api/v1/reports", headers=officer_headers).json()["items"]
    item = next(r for r in listed if r["id"] == rid)
    assert item["flood_signal"] is None
    csv_res = client.get("/api/v1/reports/export.csv", headers=officer_headers)
    assert csv_res.status_code == 200
    import csv

    rows = list(csv.reader(io.StringIO(csv_res.text)))
    assert rows[0][-1] == "flood_signal"
    data = next(r for r in rows[1:] if r[0] == rid)
    assert data[-1] == ""


def test_demo_off_keeps_real_zone_signal(
    client, token, payload, db_factory, officer_headers, monkeypatch
):
    monkeypatch.setattr(settings, "demo_mode", False)
    db = db_factory()
    insert_zone(
        db,
        event_id=payload["event_id"],
        name="Observed reach",
        geojson='{"type":"MultiPolygon","coordinates":[[[[85.0,20.0],[86.0,20.0],[86.0,21.0],[85.0,21.0],[85.0,20.0]]]]}',
        source="SENTINEL1",
        is_sample=False,
    )
    db.commit()
    db.close()
    jpeg = tiny_jpeg_bytes((20, 40, 60))
    rid = create_report(client, token, payload)
    photo, pid = put_photo_meta(client, rid, token, jpeg, lat=20.4, lon=85.4)
    assert photo.status_code == 201, photo.text
    sub = submit(client, rid, token, [pid])
    assert sub.status_code == 200, sub.text
    detail = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
    assert detail.json()["flood_signal"] == "INSIDE_FLOOD_ZONE"
    listed = client.get("/api/v1/reports", headers=officer_headers).json()["items"]
    assert next(r for r in listed if r["id"] == rid)["flood_signal"] == "INSIDE_FLOOD_ZONE"


def test_demo_on_still_serves_sample_zones(client, officer_headers, payload):
    res = client.get(
        f"/api/v1/events/{payload['event_id']}/flood-zones",
        headers=officer_headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["metadata"]["zone_count"] == 5
    assert res.json()["metadata"]["is_sample"] is True


# ---------------------------------------------------------------- lazy engine


def test_import_empty_database_url_does_not_connect():
    env = os.environ.copy()
    env["DATABASE_URL"] = ""
    env["PYTHONPATH"] = str(_BACKEND)
    res = subprocess.run(
        [sys.executable, "-c", "import app.db, app.purge; print('imported')"],
        cwd=_BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert res.returncode == 0, res.stderr
    assert "imported" in res.stdout


def test_purge_main_refuses_empty_database_url():
    env = os.environ.copy()
    env["DATABASE_URL"] = ""
    env["PYTHONPATH"] = str(_BACKEND)
    res = subprocess.run(
        [sys.executable, "-m", "app.purge"],
        cwd=_BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert res.returncode == 2, res.stderr
    assert "database_url_empty" in res.stdout


def test_get_engine_refuses_empty_url(monkeypatch):
    monkeypatch.setattr(settings, "database_url", "")
    reset_engine()
    try:
        with pytest.raises(DatabaseUrlError):
            get_engine()
    finally:
        reset_engine()
