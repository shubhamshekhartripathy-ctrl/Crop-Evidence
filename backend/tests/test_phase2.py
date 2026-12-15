"""Phase-2 test matrix (spec: must pass on BOTH SQLite and real Postgres).

Run:
    pytest -q                                        # SQLite
    TEST_DATABASE_URL=postgresql+psycopg://... pytest -q   # Postgres
"""
from __future__ import annotations

import threading
import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.main import app
from tests.helpers import (
    create_report,
    headers,
    patch_intimation,
    put_photo,
    submit,
    tiny_jpeg_bytes,
)


def _count_storage_files(storage) -> int:
    return sum(1 for p in storage.root.rglob("*") if p.is_file())


# ------------------------------------------------------------------ matrix 1

def test_matrix01_report_duplicate_and_timezone(client, token, payload):
    rid = str(uuid.uuid4())
    r1 = client.put(f"/api/v1/reports/{rid}", json=payload, headers=headers(token))
    assert r1.status_code == 201
    r2 = client.put(f"/api/v1/reports/{rid}", json=payload, headers=headers(token))
    assert r2.status_code == 200
    alt = dict(payload)
    alt["damage_observed_at"] = "2026-12-01T04:30:00Z"  # same instant as +05:30
    r3 = client.put(f"/api/v1/reports/{rid}", json=alt, headers=headers(token))
    assert r3.status_code == 200
    changed = dict(payload)
    changed["farmer_name"] = "Edited"
    r4 = client.put(f"/api/v1/reports/{rid}", json=changed, headers=headers(token))
    assert r4.status_code == 409


# ------------------------------------------------------------------ matrix 2

def test_matrix02_conflict_precedence_deleted(client, db_factory, token, payload):
    """404 (unknown) -> 403 (bad token) -> 410 (deleted) on every write."""
    rid = create_report(client, token, payload)
    assert put_photo(client, rid, token, tiny_jpeg_bytes()).status_code == 201

    # Unknown report id: 404 on write-path operations (PUT report is the
    # idempotent CREATE endpoint - a ghost id there is a normal 201).
    ghost = str(uuid.uuid4())
    assert submit(client, ghost, token, [str(uuid.uuid4())]).status_code == 404
    assert patch_intimation(client, ghost, token, "2026-12-02T00:00:00Z").status_code == 404

    # Tombstone the report (phase 4 does this via API; fixture does it directly).
    db = db_factory()
    from app.models import Report

    row = db.get(Report, rid)
    row.deleted_at = datetime.now(timezone.utc)
    db.commit()
    db.close()

    bad = headers("x" * 64)
    good = headers(token)
    jpeg = tiny_jpeg_bytes()

    # Wrong token always beats the deleted check -> 403 (no state leak).
    assert client.put(f"/api/v1/reports/{rid}", json=payload, headers=bad).status_code == 403
    assert client.put(
        f"/api/v1/reports/{rid}/photos/{uuid.uuid4()}",
        files={"file": ("p.jpg", jpeg, "image/jpeg")},
        data={"kind": "WIDE", "client_sha256": "ab" * 32},
        headers=bad,
    ).status_code == 403
    assert submit(client, rid, bad["X-Upload-Token"], [str(uuid.uuid4())]).status_code == 403
    assert patch_intimation(client, rid, bad["X-Upload-Token"], "2026-12-02T00:00:00Z").status_code == 403

    # Valid token on a deleted report -> 410 everywhere.
    assert client.put(f"/api/v1/reports/{rid}", json=payload, headers=good).status_code == 410
    assert put_photo(client, rid, token, jpeg).status_code == 410
    assert submit(client, rid, token, [str(uuid.uuid4())]).status_code == 410
    assert patch_intimation(client, rid, token, "2026-12-02T00:00:00Z").status_code == 410


# ------------------------------------------------------------------ matrix 3

def test_matrix03_concurrent_report_create(client, db_factory, token, payload):
    rid = str(uuid.uuid4())
    results: list[int] = []
    lock = threading.Lock()
    barrier = threading.Barrier(2)

    def worker():
        c = TestClient(app)
        barrier.wait()
        res = c.put(f"/api/v1/reports/{rid}", json=payload, headers=headers(token))
        with lock:
            results.append(res.status_code)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert set(results) <= {200, 201}, results   # both succeed cleanly
    db = db_factory()
    from app.models import Report
    from sqlalchemy import func, select

    count = db.execute(select(func.count()).select_from(Report).where(Report.id == rid)).scalar()
    db.close()
    assert count == 1


def test_matrix03b_concurrent_photo_same_kind_no_orphans(
    client, db_factory, storage, token, payload
):
    rid = create_report(client, token, payload)
    results: list[int] = []
    lock = threading.Lock()
    barrier = threading.Barrier(2)

    def worker(photo_id: str, color):
        c = TestClient(app)
        barrier.wait()
        res = put_photo(c, rid, token, tiny_jpeg_bytes(color), photo_id=photo_id)
        with lock:
            results.append(res.status_code)

    p1, p2 = str(uuid.uuid4()), str(uuid.uuid4())
    threads = [
        threading.Thread(target=worker, args=(p1, (200, 120, 40))),
        threading.Thread(target=worker, args=(p2, (10, 200, 30))),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert set(results) == {201, 409}, results  # exactly one winner
    db = db_factory()
    from app.models import Photo
    from sqlalchemy import func, select

    rows = db.execute(select(func.count()).select_from(Photo).where(Photo.report_id == rid)).scalar()
    db.close()
    assert rows == 1
    assert _count_storage_files(storage) == 1  # loser's file rolled back (D2)


# ------------------------------------------------------------------ matrix 4

def test_matrix04_submit_flow_and_receipt(client, token, payload):
    rid = create_report(client, token, payload)
    p1, p2 = str(uuid.uuid4()), str(uuid.uuid4())
    assert put_photo(client, rid, token, tiny_jpeg_bytes(), kind="WIDE", photo_id=p1).status_code == 201

    # Submit before all photos arrive -> exact missing ids.
    res = submit(client, rid, token, [p1, p2])
    assert res.status_code == 409
    body = res.json()
    assert body["code"] == "MISSING_PHOTOS"
    assert body["missing_photo_ids"] == [p2]

    # Upload the remaining photo -> submit succeeds with a receipt.
    assert put_photo(client, rid, token, tiny_jpeg_bytes((1, 2, 3)), kind="CLOSEUP", photo_id=p2).status_code == 201
    res = submit(client, rid, token, [p1, p2])
    assert res.status_code == 200
    receipt = res.json()
    assert set(receipt) == {"report_id", "submitted_at", "received_at", "photo_count", "window_72h_status"}
    assert receipt["photo_count"] == 2
    assert receipt["window_72h_status"] in {"REPORTED_IN_TIME", "REPORTED_LATE", "STILL_OPEN", "PASSED"}

    # Lost-response repeat -> byte-identical receipt (submitted_at untouched).
    res2 = submit(client, rid, token, [p1, p2])
    assert res2.status_code == 200
    assert res2.json() == receipt

    # Different photo set on a submitted report -> 409.
    res3 = submit(client, rid, token, [p1])
    assert res3.status_code == 409
    assert res3.json()["code"] == "SUBMIT_CONFLICT"

    # New photo after submit -> 409; retry of an uploaded photo -> 200.
    res4 = put_photo(client, rid, token, tiny_jpeg_bytes((9, 9, 9)), kind="LANDMARK")
    assert res4.status_code == 409
    assert res4.json()["code"] == "REPORT_ALREADY_SUBMITTED"
    res5 = put_photo(client, rid, token, tiny_jpeg_bytes(), kind="WIDE", photo_id=p1)
    assert res5.status_code == 200


def test_matrix04b_submit_extra_photos_409(client, token, payload):
    rid = create_report(client, token, payload)
    p1, p2 = str(uuid.uuid4()), str(uuid.uuid4())
    put_photo(client, rid, token, tiny_jpeg_bytes(), kind="WIDE", photo_id=p1)
    put_photo(client, rid, token, tiny_jpeg_bytes((1, 2, 3)), kind="CLOSEUP", photo_id=p2)
    res = submit(client, rid, token, [p1])
    assert res.status_code == 409
    body = res.json()
    assert body["code"] == "PHOTO_SET_MISMATCH"
    assert body["extra_photo_ids"] == [p2]


def test_matrix04c_submit_request_validation(client, token, payload):
    rid = create_report(client, token, payload)
    assert submit(client, rid, token, []).status_code == 422           # min length 1
    pid = str(uuid.uuid4())
    res = submit(client, rid, token, [pid, pid])                      # duplicates
    assert res.status_code == 422


# ------------------------------------------------------------------ matrix 5

def test_matrix05_sha_mismatch_structured_code(client, token, payload):
    rid = create_report(client, token, payload)
    res = put_photo(client, rid, token, tiny_jpeg_bytes(), sha="ab" * 32)
    assert res.status_code == 422
    assert res.json()["code"] == "SHA256_MISMATCH"


# ------------------------------------------------------------------ matrix 6

def test_matrix06_intimation_validation(client, token, payload):
    rid = create_report(client, token, payload)
    # damage_observed_at = 2026-12-01T04:30:00Z (= 10:00+05:30)
    assert patch_intimation(client, rid, token, "2026-11-30T00:00:00Z").status_code == 422
    future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    assert patch_intimation(client, rid, token, future).status_code == 422


def test_matrix06b_intimation_window_statuses(client, token, payload):
    # In time: before damage + 72h (= 2026-12-04T04:30Z).
    rid = create_report(client, token, payload)
    res = patch_intimation(client, rid, token, "2026-12-02T00:00:00Z", "DKT-77")
    assert res.status_code == 200
    body = res.json()
    assert body["window_72h_status"] == "REPORTED_IN_TIME"
    assert body["docket_number"] == "DKT-77"

    # Late: after the deadline.
    rid2 = create_report(client, token, payload)
    res2 = patch_intimation(client, rid2, token, "2026-12-05T00:00:00Z")
    assert res2.json()["window_72h_status"] == "REPORTED_LATE"

    # Uninsured relief -> NOT_APPLICABLE (intimation time still validated).
    uninsured = dict(payload)
    uninsured["claim_type"] = "UNINSURED_RELIEF"
    rid3 = create_report(client, token, uninsured)
    res3 = patch_intimation(client, rid3, token, "2026-12-02T00:00:00Z")
    assert res3.json()["window_72h_status"] == "NOT_APPLICABLE"

    # Intimation must not break the frozen payload (idempotent retry).
    retry = client.put(f"/api/v1/reports/{rid}", json=payload, headers=headers(token))
    assert retry.status_code == 200


# ------------------------------------------------------------------ matrix 7

def test_matrix07_summary_guardrails(client, db_factory, token, payload):
    # Draft (never submitted) must NOT appear.
    draft_rid = create_report(client, token, payload)
    put_photo(client, draft_rid, token, tiny_jpeg_bytes())

    # Deleted report must NOT appear.
    gone_rid = create_report(client, token, payload)
    db = db_factory()
    from app.models import Report

    row = db.get(Report, gone_rid)
    row.deleted_at = datetime.now(timezone.utc)
    db.commit()
    db.close()

    # Submitted report DOES appear with photo_count + computed status.
    ok_rid = create_report(client, token, payload)
    p1 = str(uuid.uuid4())
    put_photo(client, ok_rid, token, tiny_jpeg_bytes(), kind="WIDE", photo_id=p1)
    assert submit(client, ok_rid, token, [p1]).status_code == 200

    res = client.get("/api/v1/reports/summary")
    assert res.status_code == 200
    rows = res.json()
    ids = [r["id"] for r in rows]
    assert ok_rid in ids
    assert draft_rid not in ids
    assert gone_rid not in ids

    row_ok = next(r for r in rows if r["id"] == ok_rid)
    assert row_ok["photo_count"] == 1
    assert row_ok["window_72h_status"] in {
        "REPORTED_IN_TIME", "REPORTED_LATE", "STILL_OPEN", "PASSED", "NOT_APPLICABLE",
    }
    forbidden = {
        "farmer_name", "phone", "village", "survey_number",
        "insurance_application_no", "docket_number",
    }
    assert forbidden.isdisjoint(row_ok.keys())
