"""Storage drivers (guardrail 7): local disk + Supabase private bucket.

Both expose the same tiny interface, so routes never branch on backend::

    save_photo_bytes(key, data)
    delete_photo_bytes(key)
    create_signed_url(key, expires_in=300) -> short-lived read URL

The local driver's signed URL deliberately mirrors the Supabase shape
(``?exp=...&sig=...``) so the frontend has one code path in front of either
backend - local testing matches production contract exactly.
"""
from __future__ import annotations

import hashlib
import hmac
import time
from pathlib import Path, PurePosixPath
from urllib.parse import quote

import httpx

from .config import settings


class StorageError(Exception):
    """Upstream storage backend failed (Supabase 4xx/5xx, missing signedURL).

    Mapped to 502 in main.py so a storage outage is never a public URL leak
    and never a misleading 500.
    """


def local_signing_secret() -> bytes:
    return (settings.storage_signing_secret or settings.jwt_secret).encode("utf-8")


def local_signature(key: str, exp: int) -> str:
    """HMAC-SHA256 over f"{key}:{exp}" - binds URL to one key + one expiry."""
    return hmac.new(
        local_signing_secret(), f"{key}:{exp}".encode("utf-8"), hashlib.sha256
    ).hexdigest()


class LocalDiskStorage:
    def __init__(self, root: Path):
        self.root = Path(root)

    def _resolve(self, key: str) -> Path:
        # Storage keys come from server-built paths, but validate anyway:
        # never trust a key enough to escape the storage root.
        pure = PurePosixPath(key)
        if pure.is_absolute() or ".." in pure.parts:
            raise ValueError(f"unsafe storage key: {key!r}")
        return self.root.joinpath(*pure.parts)

    def path_for(self, key: str) -> Path:
        return self._resolve(key)

    def save_photo_bytes(self, key: str, data: bytes) -> None:
        dest = self._resolve(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(dest)  # atomic on the same filesystem

    def delete_photo_bytes(self, key: str) -> None:
        self._resolve(key).unlink(missing_ok=True)

    def create_signed_url(self, key: str, expires_in: int = 300) -> str:
        exp = int(time.time()) + expires_in
        sig = local_signature(key, exp)
        return f"/api/v1/storage/local/{quote(key, safe='/')}?exp={exp}&sig={sig}"


class SupabaseStorage:
    """Private-bucket driver over the Supabase Storage REST API.

    Uses the service-role key server-side only (never shipped to a browser).
    """

    def __init__(self, base_url: str, service_role_key: str, bucket: str):
        self.base_url = base_url.rstrip("/")
        self.service_role_key = service_role_key
        self.bucket = bucket

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.service_role_key}"}

    def _object_url(self, key: str) -> str:
        return f"{self.base_url}/storage/v1/object/{self.bucket}/{quote(key, safe='/')}"

    def save_photo_bytes(self, key: str, data: bytes) -> None:
        try:
            resp = httpx.put(
                self._object_url(key), headers=self._headers(), content=data, timeout=30.0
            )
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise StorageError(f"Supabase PUT failed: {exc}") from exc

    def delete_photo_bytes(self, key: str) -> None:
        try:
            resp = httpx.delete(
                self._object_url(key), headers=self._headers(), timeout=30.0
            )
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise StorageError(f"Supabase DELETE failed: {exc}") from exc

    def create_signed_url(self, key: str, expires_in: int = 300) -> str:
        try:
            resp = httpx.post(
                f"{self.base_url}/storage/v1/object/sign/{self.bucket}/{quote(key, safe='/')}",
                headers=self._headers(),
                json={"expiresIn": expires_in},
                timeout=30.0,
            )
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            raise StorageError(f"Supabase sign failed: {exc}") from exc
        signed = str(resp.json().get("signedURL", ""))
        if not signed:
            # Never fall back to a public object URL - a sign response
            # without signedURL is an error, not a public link.
            raise StorageError("Supabase sign response missing signedURL")
        if signed.startswith("http"):
            return signed
        if signed.startswith("/storage/v1"):
            return f"{self.base_url}{signed}"
        return f"{self.base_url}/storage/v1{signed}"


def get_storage():
    """FastAPI dependency (overridden in tests with a tmp dir)."""
    backend = settings.storage_backend
    storage = getattr(get_storage, "_instance", None)

    if backend == "supabase":
        if getattr(storage, "_backend", None) != "supabase":
            storage = SupabaseStorage(
                settings.supabase_url,
                settings.supabase_service_role_key,
                settings.storage_bucket,
            )
            storage._backend = "supabase"
            get_storage._instance = storage
        return storage

    if (
        storage is None
        or getattr(storage, "_backend", None) != "local"
        or Path(getattr(storage, "root", "")) != Path(settings.storage_dir)
    ):
        storage = LocalDiskStorage(settings.storage_dir)
        storage._backend = "local"
        get_storage._instance = storage
    return storage
