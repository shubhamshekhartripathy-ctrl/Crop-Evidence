"""Phase 4A: officer auth, dashboard list/detail, review status, audit chain,
rate limiting, request ids, signed URLs, masking.

Runs on both dialects (SQLite default, real PostGIS via TEST_DATABASE_URL).
"""
from __future__ import annotations

import hashlib
import time
import uuid
from datetime import datetime, timezone, timedelta
from urllib.parse import parse_qs, urlparse

from app.audit import GENESIS, verify_audit_chain
from app.config import settings
from app.constants import SEED_EVENT_ID
from app.models import AuditEvent, Photo, Report
from app.routers.officer import mask_name, mask_phone
from app.storage import local_signature

from .helpers import create_report, headers, put_photo, submit, tiny_jpeg_bytes


def _submitted(client, token, payload, **overrides) -> str:
    """Full farmer flow: create -> one photo -> submit (photo_ids min_length=1)."""
    rid = create_report(client, token, {**payload, **overrides})
    photo_id = str(uuid.uuid4())
    res = put_photo(client, rid, token, tiny_jpeg_bytes(), photo_id=photo_id)
    assert res.status_code == 201, res.text
    res = submit(client, rid, token, [photo_id])
    assert res.status_code == 200, res.text
    return rid


def _insert_seed_report(db_factory) -> str:
    """Synthetic is_seed=True row (demo may show its full details)."""
    db = db_factory()
    rid = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    db.add(
        Report(
            id=rid,
            upload_token_hash="s" * 64,
            payload_hash="seed" * 16,
            is_seed=True,
            event_id=SEED_EVENT_ID,
            farmer_name="Synthetic Singh",
            phone="9000000001",
            district="PURI",
            village="Seed village",
            survey_number=None,
            tenure="OWNER",
            crop_type="PADDY",
            claim_type="UNINSURED_RELIEF",
            insurance_application_no=None,
            damage_observed_at=now,
            damaged_area_acres=1.0,
            estimated_loss_pct=40.0,
            filed_by_helper=False,
            submitted_locale="en",
            consent_at=now,
            consent_version="2026-12-16.2",
            submitted_at=now,
            received_at=now,
        )
    )
    db.commit()
    db.close()
    return rid


# --------------------------------------------------------------------- auth

class TestAuth:
    def test_login_success(self, client):
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "chief", "password": "correct-horse-battery"},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["role"] == "OFFICER"
        assert body["token_type"] == "bearer"
        assert body["expires_in"] == 3600
        assert len(body["access_token"]) > 20

    def test_login_wrong_password_401(self, client):
        res = client.post(
            "/api/v1/auth/login", json={"username": "chief", "password": "nope"}
        )
        assert res.status_code == 401

    def test_login_unknown_user_401(self, client):
        res = client.post(
            "/api/v1/auth/login",
            json={"username": "stranger", "password": "correct-horse-battery"},
        )
        assert res.status_code == 401

    def test_demo_login_ok_and_404_when_off(self, client, monkeypatch):
        res = client.post("/api/v1/auth/demo-login")
        assert res.status_code == 200, res.text
        assert res.json()["role"] == "DEMO_OFFICER"

        monkeypatch.setattr(settings, "demo_mode", False)
        assert client.post("/api/v1/auth/demo-login").status_code == 404

    def test_officer_endpoints_require_auth(self, client):
        assert client.get("/api/v1/reports").status_code == 401
        assert client.get(f"/api/v1/reports/{uuid.uuid4()}").status_code == 401
        # Garbage/expired bearer -> 401, not 403 (auth check comes first).
        res = client.get(
            "/api/v1/reports", headers={"Authorization": "Bearer not-a-jwt"}
        )
        assert res.status_code == 401


# --------------------------------------------------------------------- list

class TestList:
    def test_pagination_and_default_excludes_drafts(
        self, client, token, payload, officer_headers
    ):
        _submitted(client, token, payload)
        _submitted(client, token, payload, district="KHORDHA", crop_type="MAIZE")
        # Draft: PUT only, never submitted -> hidden by default.
        create_report(client, token, payload)

        res = client.get("/api/v1/reports", headers=officer_headers)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["total"] == 2
        assert len(body["items"]) == 2

        res = client.get(
            "/api/v1/reports?page=1&page_size=1", headers=officer_headers
        )
        page1 = res.json()
        assert page1["total"] == 2
        assert len(page1["items"]) == 1
        assert page1["page"] == 1
        res = client.get(
            "/api/v1/reports?page=2&page_size=1", headers=officer_headers
        )
        assert len(res.json()["items"]) == 1

    def test_include_incomplete_toggle(
        self, client, token, payload, officer_headers
    ):
        create_report(client, token, payload)  # draft only

        default = client.get("/api/v1/reports", headers=officer_headers).json()
        assert default["total"] == 0
        toggled = client.get(
            "/api/v1/reports?include_incomplete=true", headers=officer_headers
        ).json()
        assert toggled["total"] == 1
        assert toggled["items"][0]["submitted_at"] is None

    def test_filters_district_crop_claim(
        self, client, token, payload, officer_headers
    ):
        _submitted(client, token, payload)  # PURI / PADDY / INSURED_PMFBY
        _submitted(client, token, payload, district="KHORDHA", crop_type="MAIZE")

        res = client.get(
            "/api/v1/reports?district=KHORDHA", headers=officer_headers
        ).json()
        assert res["total"] == 1
        assert res["items"][0]["district"] == "KHORDHA"

        res = client.get(
            "/api/v1/reports?crop_type=PADDY", headers=officer_headers
        ).json()
        assert res["total"] == 1

        res = client.get(
            "/api/v1/reports?claim_type=UNINSURED_RELIEF", headers=officer_headers
        ).json()
        assert res["total"] == 0

        res = client.get(
            "/api/v1/reports?district=KHORDHA&crop_type=PADDY",
            headers=officer_headers,
        ).json()
        assert res["total"] == 0  # AND semantics

    def test_review_status_filter(self, client, token, payload, officer_headers):
        rid = _submitted(client, token, payload)
        res = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "REVIEWED"},
            headers=officer_headers,
        )
        assert res.status_code == 200, res.text

        assert client.get(
            "/api/v1/reports?review_status=REVIEWED", headers=officer_headers
        ).json()["total"] == 1
        assert client.get(
            "/api/v1/reports?review_status=PENDING", headers=officer_headers
        ).json()["total"] == 0
        # Invalid enum value -> 422, not silent empty.
        assert client.get(
            "/api/v1/reports?review_status=NOPE", headers=officer_headers
        ).status_code == 422

    def test_map_coords_from_photo_gps(
        self, client, token, payload, officer_headers
    ):
        # Submitted report whose photo has NO GPS -> null coords.
        rid = _submitted(client, token, payload)

        # Draft with a GPS-tagged photo (visible via include_incomplete).
        rid2 = create_report(client, token, payload)
        jpeg2 = tiny_jpeg_bytes(color=(10, 200, 60))
        sha2 = hashlib.sha256(jpeg2).hexdigest()
        res = client.put(
            f"/api/v1/reports/{rid2}/photos/{uuid.uuid4()}",
            files={"file": ("p.jpg", jpeg2, "image/jpeg")},
            data={
                "kind": "WIDE",
                "client_sha256": sha2,
                "capture_source": "CAMERA_BUTTON",
                "location_lat": "19.83",
                "location_lon": "85.89",
            },
            headers=headers(token),
        )
        assert res.status_code == 201, res.text

        items = {
            i["id"]: i
            for i in client.get(
                "/api/v1/reports?include_incomplete=true", headers=officer_headers
            ).json()["items"]
        }
        assert items[rid2]["map_lat"] == 19.83
        assert items[rid2]["map_lon"] == 85.89
        # GPS-less report: nulls (client falls back to district centroid).
        assert items[rid]["map_lat"] is None
        assert items[rid]["map_lon"] is None


# ----------------------------------------------------------------- masking

class TestMasking:
    def test_list_masks_phone_for_officer_and_name_for_demo(
        self, client, token, payload, officer_headers, demo_headers
    ):
        _submitted(client, token, payload)  # farmer_name "Test Farmer", phone ...3210

        row = client.get("/api/v1/reports", headers=officer_headers).json()["items"][0]
        assert row["phone"].endswith("3210") and row["phone"] != payload["phone"]
        assert row["farmer_name"] == payload["farmer_name"]  # OFFICER sees names

        row = client.get("/api/v1/reports", headers=demo_headers).json()["items"][0]
        assert row["phone"] != payload["phone"]
        assert row["farmer_name"] != payload["farmer_name"]
        assert row["farmer_name"].startswith("T")  # first char kept

    def test_seed_rows_unmasked_for_demo(self, client, db_factory, demo_headers):
        rid = _insert_seed_report(db_factory)
        row = client.get("/api/v1/reports", headers=demo_headers).json()["items"][0]
        assert row["id"] == rid
        assert row["farmer_name"] == "Synthetic Singh"
        assert row["phone"] == "9000000001"

    def test_detail_masking_rules(
        self, client, token, payload, officer_headers, demo_headers
    ):
        rid = _submitted(client, token, payload)
        from .helpers import patch_intimation

        patch_intimation(
            client, rid, token, "2026-12-01T12:00:00+00:00", docket="DKT-SECRET"
        )

        # Full officer: everything visible.
        detail = client.get(
            f"/api/v1/reports/{rid}", headers=officer_headers
        ).json()
        assert detail["farmer_name"] == "Test Farmer"
        assert detail["phone"] == payload["phone"]
        assert detail["docket_number"] == "DKT-SECRET"
        assert detail["insurance_application_no"] == "APP-1"
        assert detail["village"] == payload["village"]

        # Demo on a non-seed report: name, phone, docket AND insurance masked.
        detail = client.get(f"/api/v1/reports/{rid}", headers=demo_headers).json()
        assert detail["farmer_name"] != "Test Farmer"
        assert detail["phone"] != payload["phone"]
        assert detail["docket_number"] == "••••••"
        assert detail["insurance_application_no"] == "••••••"
        # Non-listed fields stay visible (spec masks only the four above).
        assert detail["village"] == payload["village"]

    def test_mask_helpers(self):
        assert mask_phone("9876543210") == "••••••3210"
        assert mask_name("Ramesh Kumar") == "R•••"
        assert mask_name("") == "•••"

    def test_detail_seed_full_for_demo(self, client, db_factory, demo_headers):
        rid = _insert_seed_report(db_factory)
        detail = client.get(f"/api/v1/reports/{rid}", headers=demo_headers).json()
        assert detail["farmer_name"] == "Synthetic Singh"
        assert detail["phone"] == "9000000001"

    def test_detail_404_unknown(self, client, officer_headers):
        res = client.get(f"/api/v1/reports/{uuid.uuid4()}", headers=officer_headers)
        assert res.status_code == 404


# -------------------------------------------------------------- signed URLs

class TestSignedUrls:
    def test_detail_photo_url_shape_and_fetch(
        self, client, token, payload, officer_headers, db_factory
    ):
        rid = create_report(client, token, payload)
        jpeg = tiny_jpeg_bytes()
        photo_id = str(uuid.uuid4())
        assert put_photo(client, rid, token, jpeg, photo_id=photo_id).status_code == 201

        detail = client.get(f"/api/v1/reports/{rid}", headers=officer_headers).json()
        assert len(detail["photos"]) == 1
        url = detail["photos"][0]["url"]
        assert url.startswith("/api/v1/storage/local/reports/")
        parsed = urlparse(url)
        q = parse_qs(parsed.query)
        assert {"exp", "sig"} <= set(q)

        # Valid URL serves the actual bytes.
        res = client.get(url)
        assert res.status_code == 200
        assert res.headers["content-type"].startswith("image/")
        assert res.content == jpeg

        # Tampered signature -> 403.
        bad = url.replace("sig=", "sig=deadbeef")
        assert client.get(bad).status_code == 403

        # Expired exp with a *correct* signature -> still 403.
        db = db_factory()
        key = db.query(Photo).filter(Photo.id == photo_id).one().storage_key
        db.close()
        past = int(time.time()) - 10
        expired = f"/api/v1/storage/local/{key}?exp={past}&sig={local_signature(key, past)}"
        assert client.get(expired).status_code == 403


# ------------------------------------------------------------ review status

class TestStatusPatch:
    def test_update_and_audit(self, client, token, payload, officer_headers, db_factory):
        rid = _submitted(client, token, payload)
        res = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "NEEDS_FOLLOWUP"},
            headers=officer_headers,
        )
        assert res.status_code == 200, res.text
        assert res.json() == {"id": rid, "review_status": "NEEDS_FOLLOWUP"}

        db = db_factory()
        events = (
            db.query(AuditEvent)
            .filter(AuditEvent.report_id == rid, AuditEvent.action == "STATUS_UPDATED")
            .all()
        )
        assert len(events) == 1
        assert events[0].details["review_status"] == "NEEDS_FOLLOWUP"
        assert events[0].details["previous_status"] == "PENDING"
        assert events[0].actor == "OFFICER"
        # Verify on the SAME session, then close it: a leaked idle-in-
        # transaction session would block the next test's TRUNCATE on PG.
        assert verify_audit_chain(db, rid) is True
        db.close()

    def test_demo_can_update_status(self, client, token, payload, demo_headers):
        rid = _submitted(client, token, payload)
        res = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "REVIEWED"},
            headers=demo_headers,
        )
        assert res.status_code == 200, res.text

    def test_validation_and_404(self, client, token, payload, officer_headers):
        rid = _submitted(client, token, payload)
        res = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "BANANA"},
            headers=officer_headers,
        )
        assert res.status_code == 422
        res = client.patch(
            f"/api/v1/reports/{uuid.uuid4()}/status",
            json={"review_status": "REVIEWED"},
            headers=officer_headers,
        )
        assert res.status_code == 404
        # Extra fields rejected (extra=forbid).
        res = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "REVIEWED", "note": "x"},
            headers=officer_headers,
        )
        assert res.status_code == 422


# ------------------------------------------------------------ audit chain

class TestAuditChain:
    def test_full_flow_chain_and_zero_pii(
        self, client, token, payload, officer_headers, db_factory
    ):
        from .helpers import patch_intimation

        rid = create_report(client, token, payload)
        jpeg = tiny_jpeg_bytes()
        photo_id = str(uuid.uuid4())
        assert put_photo(client, rid, token, jpeg, photo_id=photo_id).status_code == 201
        assert submit(client, rid, token, [photo_id]).status_code == 200
        assert (
            patch_intimation(
                client, rid, token, "2026-12-01T12:00:00+00:00", docket="DKT-9"
            ).status_code
            == 200
        )

        db = db_factory()
        events = (
            db.query(AuditEvent)
            .filter(AuditEvent.report_id == rid)
            .order_by(AuditEvent.seq)
            .all()
        )
        assert [e.action for e in events] == [
            "REPORT_CREATED",
            "REPORT_SUBMITTED",
            "INTIMATION_RECORDED",
        ]
        assert [e.seq for e in events] == [1, 2, 3]
        assert events[0].prev_hash == GENESIS
        assert all(len(e.hash) == 64 for e in events)
        # Each link's prev_hash is the previous link's hash.
        assert events[1].prev_hash == events[0].hash
        assert events[2].prev_hash == events[1].hash
        assert verify_audit_chain(db, rid) is True

        # Zero PII in details: grep the serialised details for every secret.
        import json

        blob = json.dumps([e.details for e in events])
        for secret in (
            payload["farmer_name"],
            payload["phone"],
            payload["village"],
            payload["survey_number"],
            payload["insurance_application_no"],
            "DKT-9",
        ):
            assert secret not in blob, f"PII leaked into audit details: {secret}"
        # Only allowed content: the photo count.
        assert events[1].details == {"photo_count": 1}

        # Tamper detection: edit details -> chain fails verification.
        events[2].details = {"photo_count": 999}
        db.commit()
        assert verify_audit_chain(db, rid) is False
        db.close()

    def test_tampered_hash_detected(self, client, token, payload, db_factory):
        rid = create_report(client, token, payload)
        db = db_factory()
        ev = (
            db.query(AuditEvent).filter(AuditEvent.report_id == rid).one()
        )
        ev.hash = "0" * 64
        db.commit()
        assert verify_audit_chain(db, rid) is False
        db.close()

    def test_no_events_is_vacuously_valid(self, db_factory):
        db = db_factory()
        assert verify_audit_chain(db, str(uuid.uuid4())) is True
        db.close()


# ----------------------------------------------------- rate limit + req id

class TestRateLimitAndRequestId:
    def test_auth_rate_limit_429(self, client, monkeypatch):
        monkeypatch.setattr(settings, "rate_limit_enabled", True)
        monkeypatch.setattr(settings, "rate_limit_auth_per_min", 3)
        body = {"username": "chief", "password": "wrong"}
        codes = [
            client.post("/api/v1/auth/login", json=body).status_code
            for _ in range(4)
        ]
        assert codes == [401, 401, 401, 429]
        # limiter stays off for the rest of the suite
        monkeypatch.setattr(settings, "rate_limit_enabled", False)
        assert client.post("/api/v1/auth/login", json=body).status_code == 401

    def test_write_rate_limit_429(
        self, client, token, payload, officer_headers, monkeypatch
    ):
        rid = _submitted(client, token, payload)
        monkeypatch.setattr(settings, "rate_limit_enabled", True)
        monkeypatch.setattr(settings, "rate_limit_write_per_min", 1)
        first = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "REVIEWED"},
            headers=officer_headers,
        )
        second = client.patch(
            f"/api/v1/reports/{rid}/status",
            json={"review_status": "PENDING"},
            headers=officer_headers,
        )
        assert first.status_code == 200
        assert second.status_code == 429
        assert "Retry-After" in second.headers
        monkeypatch.setattr(settings, "rate_limit_enabled", False)

    def test_request_id_echoed_and_generated(self, client):
        res = client.get("/api/v1/health", headers={"X-Request-ID": "abc-123.456"})
        assert res.headers.get("X-Request-ID") == "abc-123.456"

        res = client.get("/api/v1/health")
        generated = res.headers.get("X-Request-ID")
        assert generated and len(generated) == 32  # uuid4 hex

        # Unsafe client id is replaced, not echoed.
        res = client.get("/api/v1/health", headers={"X-Request-ID": "bad id!"})
        assert res.headers.get("X-Request-ID") != "bad id!"


# ------------------------------------------------- 72h reference-time check

class TestWindow72hReferenceTime:
    def test_old_unintimated_report_shows_passed(
        self, client, db_factory, officer_headers
    ):
        """`now` is CURRENT server UTC, not `received_at`.

        A report damaged 100h ago and never intimated has a deadline 28h in
        the past. If the list had used `received_at` (99h ago) as `now`, the
        state would still be STILL_OPEN; with utcnow() it must be PASSED -
        proving the window transitions over time on both list and detail.
        """
        db = db_factory()
        rid = str(uuid.uuid4())
        now = datetime.now(timezone.utc)
        old = now - timedelta(hours=100)
        db.add(
            Report(
                id=rid,
                upload_token_hash="t" * 64,
                payload_hash="w" * 64,
                event_id=SEED_EVENT_ID,
                is_seed=False,
                farmer_name="Late Oda",
                phone="9000000099",
                district="PURI",
                village="Old village",
                survey_number=None,
                tenure="OWNER",
                crop_type="PADDY",
                claim_type="INSURED_PMFBY",
                insurance_application_no=None,
                damage_observed_at=old,
                damaged_area_acres=1.0,
                estimated_loss_pct=40.0,
                filed_by_helper=False,
                submitted_locale="en",
                consent_at=old,
                consent_version="2026-12-16.2",
                submitted_at=old + timedelta(hours=1),
                received_at=old + timedelta(hours=1),  # would read STILL_OPEN if used as `now`
                intimated_at=None,
            )
        )
        db.commit()
        db.close()

        res = client.get("/api/v1/reports", headers=officer_headers)
        assert res.status_code == 200
        item = next(x for x in res.json()["items"] if x["id"] == rid)
        assert item["window_72h_status"] == "PASSED"

        det = client.get(f"/api/v1/reports/{rid}", headers=officer_headers)
        assert det.status_code == 200
        assert det.json()["window_72h_status"] == "PASSED"
