import uuid
from datetime import datetime, timedelta, timezone
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.models import AdminSession, AdminUser, utcnow
from app.schemas import AdminSessionItem, SessionListResponse
from app.security import (
    ClientMetadata,
    generate_csrf_token,
    generate_session_token,
    hash_session_token,
)
from app.services.audit_service import record_audit_log


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _is_session_expired(session: AdminSession, now: datetime) -> bool:
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at <= now:
        return True

    last_activity = session.last_activity_at
    if last_activity.tzinfo is None:
        last_activity = last_activity.replace(tzinfo=timezone.utc)
    idle_cutoff = last_activity + timedelta(minutes=settings.session_idle_timeout_minutes)
    return idle_cutoff <= now


def create_session(
    db: Session,
    *,
    user: AdminUser,
    metadata: ClientMetadata,
    remember_me: bool = False,
) -> tuple[AdminSession, str, str]:
    now = utcnow()
    raw_token = generate_session_token()
    token_hash = hash_session_token(raw_token)
    csrf_token = generate_csrf_token()

    if remember_me:
        expires_at = now + timedelta(days=settings.session_remember_me_days)
    else:
        expires_at = now + timedelta(hours=settings.session_absolute_timeout_hours)

    session = AdminSession(
        admin_user_id=user.id,
        session_token_hash=token_hash,
        csrf_token=csrf_token,
        device_name=metadata.device_name,
        browser=metadata.browser,
        operating_system=metadata.operating_system,
        ip_address=metadata.ip_address,
        created_at=now,
        last_activity_at=now,
        expires_at=expires_at,
        status="active",
    )
    db.add(session)
    db.flush()

    record_audit_log(
        db,
        action="SESSION_CREATED",
        status="success",
        admin_user_id=user.id,
        description=(
            f"Created session {session.id} on {metadata.device_name} "
            f"({metadata.browser} / {metadata.operating_system})"
        ),
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )

    return session, raw_token, csrf_token


def validate_session_token(db: Session, raw_token: str) -> tuple[AdminSession, AdminUser] | None:
    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(AdminSession)
        .options(joinedload(AdminSession.admin_user).joinedload(AdminUser.role))
        .where(AdminSession.session_token_hash == token_hash)
    )
    if session is None:
        return None

    if session.status != "active" or session.revoked_at is not None:
        return None

    now = utcnow()
    if _is_session_expired(session, now):
        session.status = "expired"
        db.commit()
        return None

    user = session.admin_user
    if (
        user is None
        or user.status != "active"
        or user.role is None
        or user.role.status != "active"
    ):
        return None

    session.last_activity_at = now
    db.commit()
    return session, user


def sync_expired_sessions(db: Session, user_id: uuid.UUID) -> None:
    now = utcnow()
    active_sessions = db.scalars(
        select(AdminSession).where(
            AdminSession.admin_user_id == user_id,
            AdminSession.status == "active",
        )
    ).all()
    changed = False
    for s in active_sessions:
        if _is_session_expired(s, now):
            s.status = "expired"
            changed = True
    if changed:
        db.commit()


def list_user_sessions(
    db: Session,
    *,
    user_id: uuid.UUID,
    current_session_id: uuid.UUID,
    status_filter: str | None = None,
) -> SessionListResponse:
    sync_expired_sessions(db, user_id)

    all_sessions = db.scalars(
        select(AdminSession)
        .where(AdminSession.admin_user_id == user_id)
        .order_by(desc(AdminSession.last_activity_at))
    ).all()

    active_count = sum(1 for s in all_sessions if s.status == "active")
    total_count = len(all_sessions)

    filtered = all_sessions
    if status_filter and status_filter in ("active", "revoked", "expired"):
        filtered = [s for s in all_sessions if s.status == status_filter]

    items = [
        AdminSessionItem(
            id=str(s.id),
            deviceName=s.device_name,
            browser=s.browser,
            operatingSystem=s.operating_system,
            ipAddress=s.ip_address,
            createdAt=_iso(s.created_at) or "",
            lastActivityAt=_iso(s.last_activity_at) or "",
            expiresAt=_iso(s.expires_at) or "",
            revokedAt=_iso(s.revoked_at),
            status=s.status,  # type: ignore[arg-type]
            isCurrent=(s.id == current_session_id),
        )
        for s in filtered
    ]

    return SessionListResponse(
        sessions=items,
        activeCount=active_count,
        totalCount=total_count,
    )


def revoke_session(
    db: Session,
    *,
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    metadata: ClientMetadata,
    audit_action: str = "SESSION_REVOKED",
) -> AdminSession | None:
    session = db.scalar(
        select(AdminSession).where(
            AdminSession.id == session_id,
            AdminSession.admin_user_id == user_id,
        )
    )
    if session is None:
        return None

    now = utcnow()
    if session.status != "revoked":
        session.status = "revoked"
        session.revoked_at = now
        record_audit_log(
            db,
            action=audit_action,
            status="success",
            admin_user_id=user_id,
            description=(
                f"Revoked session {session.id} ({session.device_name}, "
                f"{session.browser} on {session.operating_system}, IP {session.ip_address})"
            ),
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()

    return session


def revoke_all_sessions(
    db: Session,
    *,
    user_id: uuid.UUID,
    metadata: ClientMetadata,
) -> int:
    now = utcnow()
    active_sessions = db.scalars(
        select(AdminSession).where(
            AdminSession.admin_user_id == user_id,
            AdminSession.status == "active",
        )
    ).all()

    count = len(active_sessions)
    for session in active_sessions:
        session.status = "revoked"
        session.revoked_at = now

    record_audit_log(
        db,
        action="LOGOUT_ALL_DEVICES",
        status="success",
        admin_user_id=user_id,
        description=f"Revoked all {count} active session(s) across every device.",
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()
    return count
