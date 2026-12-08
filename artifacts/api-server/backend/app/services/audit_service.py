import uuid
from datetime import datetime, timezone
from sqlalchemy import Select, desc, func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.models import AdminAuditLog, AdminLoginAttempt, AdminUser
from app.schemas import AuditLogItem, AuditLogListResponse, LoginAttemptItem, LoginAttemptListResponse

SENSITIVE_KEYWORDS = ("password_hash", "session_token_hash", "$argon2", "digiq_session=")


def _sanitize_description(text: str) -> str:
    lowered = text.lower()
    for kw in SENSITIVE_KEYWORDS:
        if kw in lowered:
            return "[REDACTED SENSITIVE EVENT DESCRIPTION]"
    return text


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def record_audit_log(
    db: Session,
    *,
    action: str,
    description: str,
    status: str = "success",
    admin_user_id: uuid.UUID | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> AdminAuditLog:
    """Append-only audit log writer. Never stores credentials or raw tokens."""
    entry = AdminAuditLog(
        admin_user_id=admin_user_id,
        action=action,
        status=status if status in ("success", "failure", "warning") else "success",
        description=_sanitize_description(description),
        ip_address=ip_address,
        user_agent=user_agent[:512] if user_agent else None,
    )
    db.add(entry)
    return entry


def serialize_audit_log(log: AdminAuditLog) -> AuditLogItem:
    return AuditLogItem(
        id=str(log.id),
        adminUserId=str(log.admin_user_id) if log.admin_user_id else None,
        adminEmail=log.admin_user.email if log.admin_user else None,
        adminName=log.admin_user.name if log.admin_user else None,
        action=log.action,
        status=log.status,  # type: ignore[arg-type]
        description=log.description,
        ipAddress=log.ip_address,
        userAgent=log.user_agent,
        createdAt=_iso(log.created_at) or "",
    )


def serialize_login_attempt(attempt: AdminLoginAttempt) -> LoginAttemptItem:
    return LoginAttemptItem(
        id=str(attempt.id),
        adminUserId=str(attempt.admin_user_id) if attempt.admin_user_id else None,
        email=attempt.email,
        ipAddress=attempt.ip_address,
        browser=attempt.browser,
        operatingSystem=attempt.operating_system,
        success=attempt.success,
        failureReason=attempt.failure_reason,
        isSuspicious=attempt.is_suspicious,
        createdAt=_iso(attempt.created_at) or "",
    )


def _parse_date_bound(raw: str | None, end_of_day: bool = False) -> datetime | None:
    if not raw or not raw.strip():
        return None
    cleaned = raw.strip()
    try:
        if len(cleaned) == 10:
            dt = datetime.strptime(cleaned, "%Y-%m-%d").replace(tzinfo=timezone.utc)
            if end_of_day:
                dt = dt.replace(hour=23, minute=59, second=59, microsecond=999999)
            return dt
        parsed = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed
    except ValueError:
        return None


def query_audit_logs(
    db: Session,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    admin_user: str | None = None,
    action: str | None = None,
    ip_address: str | None = None,
    status: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> AuditLogListResponse:
    limit = max(1, min(limit, 200))
    offset = max(0, offset)

    base_stmt: Select[tuple[AdminAuditLog]] = (
        select(AdminAuditLog)
        .outerjoin(AdminUser, AdminAuditLog.admin_user_id == AdminUser.id)
        .options(joinedload(AdminAuditLog.admin_user))
    )

    filters = []
    dt_from = _parse_date_bound(date_from, end_of_day=False)
    if dt_from:
        filters.append(AdminAuditLog.created_at >= dt_from)

    dt_to = _parse_date_bound(date_to, end_of_day=True)
    if dt_to:
        filters.append(AdminAuditLog.created_at <= dt_to)

    if admin_user and admin_user.strip():
        term = f"%{admin_user.strip().lower()}%"
        filters.append(
            or_(
                func.lower(AdminUser.email).like(term),
                func.lower(AdminUser.name).like(term),
            )
        )

    if action and action.strip() and action.strip().lower() != "all":
        filters.append(AdminAuditLog.action == action.strip())

    if ip_address and ip_address.strip():
        filters.append(AdminAuditLog.ip_address.ilike(f"%{ip_address.strip()}%"))

    if status and status.strip() and status.strip().lower() != "all":
        filters.append(AdminAuditLog.status == status.strip().lower())

    if filters:
        base_stmt = base_stmt.where(*filters)

    count_stmt = select(func.count()).select_from(base_stmt.subquery())
    total = db.scalar(count_stmt) or 0

    rows = (
        db.scalars(
            base_stmt.order_by(desc(AdminAuditLog.created_at)).limit(limit).offset(offset)
        )
        .unique()
        .all()
    )

    actions = list(
        db.scalars(select(AdminAuditLog.action).distinct().order_by(AdminAuditLog.action)).all()
    )

    return AuditLogListResponse(
        items=[serialize_audit_log(r) for r in rows],
        total=int(total),
        availableActions=actions,
    )


def query_login_attempts(
    db: Session,
    *,
    email: str | None = None,
    ip_address: str | None = None,
    success: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> LoginAttemptListResponse:
    limit = max(1, min(limit, 200))
    offset = max(0, offset)

    stmt = select(AdminLoginAttempt)
    filters = []

    if email and email.strip():
        filters.append(AdminLoginAttempt.email.ilike(f"%{email.strip()}%"))

    if ip_address and ip_address.strip():
        filters.append(AdminLoginAttempt.ip_address.ilike(f"%{ip_address.strip()}%"))

    if success == "true":
        filters.append(AdminLoginAttempt.success.is_(True))
    elif success == "false":
        filters.append(AdminLoginAttempt.success.is_(False))

    if filters:
        stmt = stmt.where(*filters)

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    failed_count = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(AdminLoginAttempt.success.is_(False))
        )
        or 0
    )
    suspicious_count = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(AdminLoginAttempt.is_suspicious.is_(True))
        )
        or 0
    )

    rows = db.scalars(
        stmt.order_by(desc(AdminLoginAttempt.created_at)).limit(limit).offset(offset)
    ).all()

    return LoginAttemptListResponse(
        items=[serialize_login_attempt(r) for r in rows],
        total=int(total),
        failedCount=int(failed_count),
        suspiciousCount=int(suspicious_count),
    )
