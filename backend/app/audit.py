"""Hash-chained audit trail - zero PII in ``details`` (guardrail 5).

Chain rules (interview points)
------------------------------
* One chain per report. ``seq`` is 1, 2, 3, ... assigned while holding the
  parent report row lock, so concurrent writers serialise and cannot fork
  the chain; ``UniqueConstraint(report_id, seq)`` is the database backstop.
  Ordering NEVER looks at timestamps: same-millisecond writes with random
  UUIDv4 ids are safe because ``verify_audit_chain`` replays ``ORDER BY seq``.
* hash = SHA-256 over ``prev_hash | report_id | actor | action | seq |
  created_at (UTC iso) | canonical JSON details`` - ``seq`` is part of the
  hashed input so renumbering a row is detectable.
* First entry per report has ``prev_hash = "GENESIS"``.
* ``details`` must never carry PII or docket numbers - enforced by test.
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from .domain import to_utc
from .hashing import canonical_json_bytes, sha256_hex
from .models import AuditAction, AuditActor, AuditEvent, Report, utcnow

GENESIS = "GENESIS"


def _chain_hash(
    *,
    prev_hash: str,
    report_id: str,
    actor: str,
    action: str,
    seq: int,
    created_at,
    details: dict,
) -> str:
    payload = "|".join(
        [
            prev_hash,
            report_id,
            actor,
            action,
            str(seq),
            to_utc(created_at).isoformat(),
            canonical_json_bytes(details).decode("utf-8"),
        ]
    )
    return sha256_hex(payload.encode("utf-8"))


def latest_audit(db: Session, report_id: str) -> AuditEvent | None:
    return db.execute(
        select(AuditEvent)
        .where(AuditEvent.report_id == report_id)
        .order_by(AuditEvent.seq.desc())
        .limit(1)
    ).scalar_one_or_none()


def append_audit(
    db: Session,
    report: Report,
    actor: AuditActor,
    action: AuditAction,
    details: dict | None = None,
) -> AuditEvent:
    """Append one event to the report's chain.

    Caller MUST hold the parent report row lock (``SELECT ... FOR UPDATE``)
    on any path that can race with another writer - the lock makes
    read-latest-seq + insert atomic, which is what keeps the chain linear.
    """
    details = details or {}
    prev = latest_audit(db, report.id)
    seq = 1 if prev is None else prev.seq + 1
    prev_hash = GENESIS if prev is None else prev.hash
    created_at = utcnow()
    event = AuditEvent(
        report_id=report.id,
        actor=actor.value,
        action=action.value,
        details=details,
        seq=seq,
        prev_hash=prev_hash,
        created_at=created_at,
        hash=_chain_hash(
            prev_hash=prev_hash,
            report_id=report.id,
            actor=actor.value,
            action=action.value,
            seq=seq,
            created_at=created_at,
            details=details,
        ),
    )
    db.add(event)
    return event


def verify_audit_chain(db: Session, report_id: str) -> bool:
    """Replay the chain in seq order; True when every link checks out.

    Vacuously True for a report with no events (e.g. not yet submitted).
    """
    events = db.execute(
        select(AuditEvent)
        .where(AuditEvent.report_id == report_id)
        .order_by(AuditEvent.seq.asc())
    ).scalars().all()
    prev_hash, expected_seq = GENESIS, 1
    for ev in events:
        if ev.seq != expected_seq or ev.prev_hash != prev_hash:
            return False
        recomputed = _chain_hash(
            prev_hash=ev.prev_hash,
            report_id=ev.report_id,
            actor=ev.actor,
            action=ev.action,
            seq=ev.seq,
            # SQLite hands back naive datetimes (BUG-16 class): normalise to
            # UTC before hashing or the replay would not match the write.
            created_at=ev.created_at,
            details=ev.details,
        )
        if recomputed != ev.hash:
            return False
        prev_hash, expected_seq = ev.hash, ev.seq + 1
    return True
