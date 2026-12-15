"""Storage drivers.

Phase 1 ships LocalDiskStorage (development + thin-slice demo on Render).
The interface is intentionally tiny so the Supabase private-bucket driver
(phase 4) is a drop-in. See README flag "local disk vs 'development only'".
"""
from __future__ import annotations

from pathlib import Path, PurePosixPath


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

    def save(self, key: str, data: bytes) -> None:
        dest = self._resolve(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(dest)  # atomic on the same filesystem

    def delete(self, key: str) -> None:
        self._resolve(key).unlink(missing_ok=True)


def get_storage() -> LocalDiskStorage:
    """FastAPI dependency (overridden in tests with a tmp dir)."""
    from .config import settings

    storage = getattr(get_storage, "_instance", None)
    if storage is None or Path(storage.root) != Path(settings.storage_dir):
        storage = LocalDiskStorage(settings.storage_dir)
        get_storage._instance = storage
    return storage
