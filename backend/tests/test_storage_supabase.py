"""SupabaseStorage driver unit tests - httpx fully mocked, no network.

Pins: private-bucket sign endpoint (POST .../object/sign/...) with the
Supabase camelCase `expiresIn` body, absolute URL assembly, auth headers,
and that create_signed_url NEVER yields a public object URL.
"""
from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from app.storage import StorageError, SupabaseStorage

BASE = "https://example.supabase.co"
BUCKET = "crop-evidence-photos"
KEY = "reports/r1/p1/abcd1234.jpg"


def _resp(payload: dict | None = None):
    m = MagicMock()
    m.raise_for_status.return_value = None
    m.json.return_value = payload or {}
    return m


@pytest.fixture()
def supa() -> SupabaseStorage:
    return SupabaseStorage(BASE, "service-role-key", BUCKET)


class TestSupabaseStorage:
    def test_save_puts_to_object_url_with_auth_header(self, supa):
        with patch("app.storage.httpx.put", return_value=_resp()) as put:
            supa.save_photo_bytes(KEY, b"JPEGDATA")
        args, kwargs = put.call_args
        assert args[0] == f"{BASE}/storage/v1/object/{BUCKET}/{KEY}"
        assert kwargs["headers"]["Authorization"] == "Bearer service-role-key"
        assert kwargs["content"] == b"JPEGDATA"
        assert kwargs["timeout"] == 30.0

    def test_delete_calls_same_object_url(self, supa):
        with patch("app.storage.httpx.delete", return_value=_resp()) as delete:
            supa.delete_photo_bytes(KEY)
        args, kwargs = delete.call_args
        assert args[0] == f"{BASE}/storage/v1/object/{BUCKET}/{KEY}"
        assert kwargs["headers"]["Authorization"] == "Bearer service-role-key"

    def test_sign_posts_expires_in_camel_case_and_returns_absolute_url(self, supa):
        rel = f"/object/sign/{BUCKET}/{KEY}?token=xyz"
        with patch(
            "app.storage.httpx.post", return_value=_resp({"signedURL": rel})
        ) as post:
            url = supa.create_signed_url(KEY, expires_in=120)
        args, kwargs = post.call_args
        # private sign endpoint, NOT /object/ (public) and not download
        assert args[0] == f"{BASE}/storage/v1/object/sign/{BUCKET}/{KEY}"
        assert kwargs["json"] == {"expiresIn": 120}  # Supabase camelCase
        assert kwargs["headers"]["Authorization"] == "Bearer service-role-key"
        # relative signedURL -> full absolute URL
        assert url == f"{BASE}/storage/v1{rel}"
        assert url.startswith("https://")

    def test_sign_absolute_url_passthrough(self, supa):
        absu = "https://other.example/sign/x?token=1"
        with patch(
            "app.storage.httpx.post", return_value=_resp({"signedURL": absu})
        ):
            assert supa.create_signed_url(KEY) == absu

    def test_sign_already_prefixed_path_not_doubled(self, supa):
        rel = f"/storage/v1/object/sign/{BUCKET}/{KEY}?token=abc"
        with patch(
            "app.storage.httpx.post", return_value=_resp({"signedURL": rel})
        ):
            assert supa.create_signed_url(KEY) == f"{BASE}{rel}"

    def test_missing_signed_url_raises_never_public(self, supa):
        """An empty sign response is an error - no public-URL fallback."""
        with patch("app.storage.httpx.post", return_value=_resp({})):
            with pytest.raises(StorageError):
                supa.create_signed_url(KEY)

    def test_http_error_wrapped_as_storage_error(self, supa):
        """httpx 4xx/5xx from the sign endpoint becomes StorageError (502)."""
        import httpx

        req = httpx.Request("POST", f"{BASE}/storage/v1/object/sign/{BUCKET}/{KEY}")
        upstream = httpx.Response(503, request=req)
        m = MagicMock()
        m.raise_for_status.side_effect = httpx.HTTPStatusError(
            "503 upstream", request=req, response=upstream
        )
        with patch("app.storage.httpx.post", return_value=m):
            with pytest.raises(StorageError, match="sign failed"):
                supa.create_signed_url(KEY)
