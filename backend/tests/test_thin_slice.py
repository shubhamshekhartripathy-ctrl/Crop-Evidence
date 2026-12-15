"""Phase-1 smoke tests: health, idempotent writes, photo rules, no-PII list."""
from __future__ import annotations

import io
import uuid

from PIL import Image


def _tiny_jpeg_bytes(color=(200, 120, 40)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), color).save(buf, format="JPEG")
    return buf.getvalue()


def _headers(token: str) -> dict:
    return {"X-Upload-Token": token}


# ------------------------------------------------------------------ health

def test_health_ok(client):
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["db"] == "ok"


def test_events_active_has_seed_and_flood_stub(client):
    res = client.get("/api/v1/events/active")
    assert res.status_code == 200
    body = res.json()
    assert len(body["events"]) == 1
    assert body["flood"]["type"] == "FeatureCollection"
    assert body["flood"]["features"] == []
    assert body["flood"]["source"]["is_synthetic"] is True


# --------------------------------------------------------- report idempotency

def test_report_create_retry_and_conflict(client, token, payload):
    rid = str(uuid.uuid4())
    res1 = client.put(f"/api/v1/reports/{rid}", json=payload, headers=_headers(token))
    assert res1.status_code == 201
    assert res1.json()["status"] == "created"

    # Byte-identical retry -> 200 unchanged (lost response recovery).
    res2 = client.put(f"/api/v1/reports/{rid}", json=payload, headers=_headers(token))
    assert res2.status_code == 200
    assert res2.json()["status"] == "unchanged"

    # Semantically identical payload written differently (Z vs +05:30 style)
    # must still hash the same.
    alt = dict(payload)
    alt["damage_observed_at"] = "2026-12-01T04:30:00Z"  # same instant as +05:30
    res3 = client.put(f"/api/v1/reports/{rid}", json=alt, headers=_headers(token))
    assert res3.status_code == 200

    # Edited payload after freeze -> 409.
    changed = dict(payload)
    changed["farmer_name"] = "Edited Name"
    res4 = client.put(f"/api/v1/reports/{rid}", json=changed, headers=_headers(token))
    assert res4.status_code == 409


def test_report_wrong_token_403(client, token, payload):
    rid = str(uuid.uuid4())
    client.put(f"/api/v1/reports/{rid}", json=payload, headers=_headers(token))
    res = client.put(
        f"/api/v1/reports/{rid}", json=payload, headers=_headers("x" * 64)
    )
    assert res.status_code == 403


def test_report_future_damage_time_rejected(client, token, payload):
    bad = dict(payload)
    bad["damage_observed_at"] = "2099-01-01T00:00:00Z"
    res = client.put(f"/api/v1/reports/{uuid.uuid4()}", json=bad, headers=_headers(token))
    assert res.status_code == 422


def test_report_unknown_event_rejected(client, token, payload):
    bad = dict(payload)
    bad["event_id"] = str(uuid.uuid4())
    res = client.put(f"/api/v1/reports/{uuid.uuid4()}", json=bad, headers=_headers(token))
    assert res.status_code == 422


# ------------------------------------------------------------------ photos

def _create_report(client, token, payload) -> str:
    rid = str(uuid.uuid4())
    assert client.put(f"/api/v1/reports/{rid}", json=payload, headers=_headers(token)).status_code == 201
    return rid


def _put_photo(client, rid, token, jpeg: bytes, kind="WIDE", photo_id=None, sha=None):
    import hashlib

    photo_id = photo_id or str(uuid.uuid4())
    sha = sha or hashlib.sha256(jpeg).hexdigest()
    return client.put(
        f"/api/v1/reports/{rid}/photos/{photo_id}",
        files={"file": ("photo.jpg", jpeg, "image/jpeg")},
        data={"kind": kind, "client_sha256": sha, "capture_source": "CAMERA_BUTTON"},
        headers=_headers(token),
    )


def test_photo_upload_and_idempotent_retry(client, token, payload):
    rid = _create_report(client, token, payload)
    jpeg = _tiny_jpeg_bytes()
    pid = str(uuid.uuid4())

    res1 = _put_photo(client, rid, token, jpeg, photo_id=pid)
    assert res1.status_code == 201

    # Same bytes, same id -> 200 (queue retry after lost response).
    res2 = _put_photo(client, rid, token, jpeg, photo_id=pid)
    assert res2.status_code == 200

    # Same id, different bytes -> 409.
    res3 = _put_photo(client, rid, token, _tiny_jpeg_bytes(color=(1, 2, 3)), photo_id=pid)
    assert res3.status_code == 409

    # Different id, same kind slot -> 409 (one photo per report+kind).
    res4 = _put_photo(client, rid, token, jpeg)
    assert res4.status_code == 409


def test_photo_sha_mismatch_422(client, token, payload):
    rid = _create_report(client, token, payload)
    res = _put_photo(client, rid, token, _tiny_jpeg_bytes(), sha="ab" * 32)
    assert res.status_code == 422


def test_photo_bad_coordinates_422(client, token, payload):
    rid = _create_report(client, token, payload)
    import hashlib

    jpeg = _tiny_jpeg_bytes()
    res = client.put(
        f"/api/v1/reports/{rid}/photos/{uuid.uuid4()}",
        files={"file": ("photo.jpg", jpeg, "image/jpeg")},
        data={
            "kind": "WIDE",
            "client_sha256": hashlib.sha256(jpeg).hexdigest(),
            "location_lat": "999",  # out of range -> 422, not a junk row
        },
        headers=_headers(token),
    )
    assert res.status_code == 422


def test_photo_not_an_image_422(client, token, payload):
    rid = _create_report(client, token, payload)
    res = _put_photo(client, rid, token, b"this is definitely not an image")
    assert res.status_code == 422


def test_photo_upload_size_limit_413(client, token, payload, monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "max_upload_bytes", 1024)
    rid = _create_report(client, token, payload)
    res = _put_photo(client, rid, token, _tiny_jpeg_bytes() + b"\0" * 4096)
    assert res.status_code == 413


# ------------------------------------------------------------------- summary

def test_summary_has_no_pii_fields(client, token, payload):
    # Phase 2 guardrail: summary only lists submitted reports.
    from tests.helpers import create_report, put_photo, submit
    import uuid as _uuid

    rid = create_report(client, token, payload)
    pid = str(_uuid.uuid4())
    put_photo(client, rid, token, _tiny_jpeg_bytes(), photo_id=pid)
    assert submit(client, rid, token, [pid]).status_code == 200

    res = client.get("/api/v1/reports/summary")
    assert res.status_code == 200
    rows = res.json()
    assert len(rows) == 1
    forbidden = {
        "farmer_name", "phone", "village", "survey_number",
        "insurance_application_no", "docket_number",
    }
    assert forbidden.isdisjoint(rows[0].keys())
    assert rows[0]["district"] == "PURI"
