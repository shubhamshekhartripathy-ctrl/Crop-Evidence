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
