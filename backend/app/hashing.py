"""Canonical payload hash + upload-token hashing.

Interview talking points
-----------------------
* ``payload_hash`` proves which exact payload the client first sent. On a
  retry we recompute it from the *validated* Pydantic model and compare, so
  "identical" means semantically identical (e.g. "+05:30" and "Z" timestamps
  hash the same), not byte-identical JSON.
* Canonical JSON: sorted keys, fixed separators, ints normalised
  (1.0 == 1), NaN/Infinity forbidden. Deterministic across devices.
* Upload tokens are high-entropy client-generated secrets. We store only
  sha256(token) and compare with hmac.compare_digest (constant time).
  A hash of a 256-bit random token cannot be reversed, so the DB never
  holds a usable credential.
"""
from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _normalize(value: Any) -> Any:
    """Normalise numbers so 1.0 and 1 produce the same hash (spec: 'normalised numbers')."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return int(value) if value.is_integer() else value
    if isinstance(value, dict):
        return {k: _normalize(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalize(v) for v in value]
    raise TypeError(f"Cannot canonicalise value of type {type(value)!r}")


def canonical_json_bytes(data: dict) -> bytes:
    return json.dumps(
        _normalize(data),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")


def payload_hash_from_model(model) -> str:
    """Hash of the validated creation model (spec section 5).

    MUST be called on the validated model, never on raw request JSON.
    """
    return sha256_hex(canonical_json_bytes(model.model_dump(mode="json")))


def hash_upload_token(token: str) -> str:
    return sha256_hex(token.encode("utf-8"))


def tokens_equal(stored_hash: str, presented_token: str) -> bool:
    return hmac.compare_digest(stored_hash, hash_upload_token(presented_token))
