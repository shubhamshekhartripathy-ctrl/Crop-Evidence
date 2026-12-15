"""Shared constants. Importable from the app AND from Alembic migrations.

Keeping the seed event id here means the migration and the tests can never
disagree about which event a report belongs to.
"""
from __future__ import annotations

# Deterministic seed UUID (valid v4 shape). Stable across machines so the
# client-side bundled fallback event can reference the same id.
SEED_EVENT_ID = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b"
SEED_EVENT_NAME = "SAMPLE DATA - Odisha Flood, Kharif 2026 (synthetic)"
SEED_EVENT_REGION = "Odisha"
SEED_EVENT_STARTS_AT = "2026-09-01T00:00:00+00:00"

# Odisha's 30 districts as UPPERCASE codes (never free text).
ODISHA_DISTRICTS = (
    "ANGUL", "BALANGIR", "BALASORE", "BARGARH", "BHADRAK", "BOUDH",
    "CUTTACK", "DEOGARH", "DHENKANAL", "GAJAPATI", "GANJAM",
    "JAGATSINGHPUR", "JAJPUR", "JHARSUGUDA", "KALAHANDI", "KANDHAMAL",
    "KENDRAPARA", "KENDUJHAR", "KHORDHA", "KORAPUT", "MALKANGIRI",
    "MAYURBHANJ", "NABARANGPUR", "NAYAGARH", "NUAPADA", "PURI",
    "RAYAGADA", "SAMBALPUR", "SUBARNAPUR", "SUNDARGARH",
)

CROP_TYPES = (
    "PADDY", "MAIZE", "GROUNDNUT", "MUSTARD", "BLACKGRAM", "GREENGRAM",
    "SESAMUM", "COTTON", "JUTE", "SUGARCANE", "VEGETABLES", "POTATO",
    "MANGO", "CASHEW", "OTHER",
)

SUPPORTED_LOCALES = ("en", "hi", "or")
