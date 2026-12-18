"""Shared test helpers (used by the phase-2 matrix file)."""
from __future__ import annotations

import hashlib
import io
import uuid

from PIL import Image


def tiny_jpeg_bytes(color=(200, 120, 40)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), color).save(buf, format="JPEG")
    return buf.getvalue()


def headers(token: str) -> dict:
    return {"X-Upload-Token": token}


def create_report(client, token, payload) -> str:
    rid = str(uuid.uuid4())
    res = client.put(f"/api/v1/reports/{rid}", json=payload, headers=headers(token))
    assert res.status_code == 201, res.text
    return rid


def put_photo(client, rid, token, jpeg: bytes, kind="WIDE", photo_id=None, sha=None):
    photo_id = photo_id or str(uuid.uuid4())
    sha = sha or hashlib.sha256(jpeg).hexdigest()
    return client.put(
        f"/api/v1/reports/{rid}/photos/{photo_id}",
        files={"file": ("photo.jpg", jpeg, "image/jpeg")},
        data={"kind": kind, "client_sha256": sha, "capture_source": "CAMERA_BUTTON"},
        headers=headers(token),
    )


def submit(client, rid, token, photo_ids):
    return client.post(
        f"/api/v1/reports/{rid}/submit",
        json={"photo_ids": photo_ids},
        headers=headers(token),
    )


def patch_intimation(client, rid, token, intimated_at, docket="DKT-1"):
    return client.patch(
        f"/api/v1/reports/{rid}/intimation",
        json={"intimated_at": intimated_at, "docket_number": docket},
        headers=headers(token),
    )


# ------------------------------------------------- phase 5: trust + flood


def put_photo_meta(
    client,
    rid,
    token,
    jpeg: bytes,
    kind="WIDE",
    photo_id=None,
    captured_at=None,
    lat=None,
    lon=None,
    gps_accuracy_m=None,
):
    """PUT photo with the optional phase-5 form fields (EXIF time, GPS)."""
    photo_id = photo_id or str(uuid.uuid4())
    sha = hashlib.sha256(jpeg).hexdigest()
    data = {
        "kind": kind,
        "client_sha256": sha,
        "capture_source": "CAMERA_BUTTON",
    }
    if captured_at is not None:
        data["captured_at"] = captured_at
    if lat is not None:
        data["location_lat"] = str(lat)
    if lon is not None:
        data["location_lon"] = str(lon)
    if gps_accuracy_m is not None:
        data["gps_accuracy_m"] = str(gps_accuracy_m)
    return client.put(
        f"/api/v1/reports/{rid}/photos/{photo_id}",
        files={"file": ("photo.jpg", jpeg, "image/jpeg")},
        data=data,
        headers=headers(token),
    ), photo_id


def square_zone_geojson(lat: float, lon: float, half_deg: float = 0.01) -> str:
    """Closed square multipolygon centered at (lat, lon) - test fixture."""
    ring = [
        [lon - half_deg, lat - half_deg],
        [lon + half_deg, lat - half_deg],
        [lon + half_deg, lat + half_deg],
        [lon - half_deg, lat + half_deg],
        [lon - half_deg, lat - half_deg],
    ]
    import json as _json

    return _json.dumps({"type": "MultiPolygon", "coordinates": [[ring]]})


def insert_test_zone(
    db,
    event_id: str,
    lat: float,
    lon: float,
    name: str = "TEST ZONE",
    source: str = "SAMPLE_DATA",
    is_sample: bool = True,
    half_deg: float = 0.01,
) -> str:
    """Insert a square test zone via app.flood (dialect-branched) + commit."""
    from app.flood import insert_zone

    zid = insert_zone(
        db,
        event_id=event_id,
        name=name,
        geojson=square_zone_geojson(lat, lon, half_deg),
        source=source,
        is_sample=is_sample,
    )
    db.commit()
    return zid
