from datetime import timedelta, timezone
from fastapi import APIRouter, Depends
from sqlalchemy import desc, func, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.models import AdminAuditLog, AdminLoginAttempt, AdminSession, utcnow
from app.schemas import DashboardSummary, SecurityPolicy
from app.services.audit_service import serialize_audit_log, serialize_login_attempt
from app.services.session_service import sync_expired_sessions

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("/summary", response_model=DashboardSummary)
def get_dashboard_summary(
    ctx: AuthContext = Depends(require_permission("dashboard", "view")),
    db: Session = Depends(get_db),
) -> DashboardSummary:
    sync_expired_sessions(db, ctx.user.id)
    now = utcnow()
    start_of_day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    last_24h = now - timedelta(hours=24)

    active_sessions_count = (
        db.scalar(
            select(func.count(AdminSession.id)).where(
                AdminSession.admin_user_id == ctx.user.id,
                AdminSession.status == "active",
            )
        )
        or 0
    )

    total_logins_today = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.success.is_(True),
                AdminLoginAttempt.created_at >= start_of_day,
            )
        )
        or 0
    )

    failed_attempts_24h = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.success.is_(False),
                AdminLoginAttempt.created_at >= last_24h,
            )
        )
        or 0
    )

    suspicious_events_count = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.is_suspicious.is_(True)
            )
        )
        or 0
    )

    audit_events_total = db.scalar(select(func.count(AdminAuditLog.id))) or 0

    recent_logs = (
        db.scalars(
            select(AdminAuditLog)
            .options(joinedload(AdminAuditLog.admin_user))
            .order_by(desc(AdminAuditLog.created_at))
            .limit(8)
        )
        .unique()
        .all()
    )

    recent_attempts = db.scalars(
        select(AdminLoginAttempt)
        .order_by(desc(AdminLoginAttempt.created_at))
        .limit(8)
    ).all()

    last_login = ctx.user.last_login_at
    if last_login is not None and last_login.tzinfo is None:
        last_login = last_login.replace(tzinfo=timezone.utc)

    return DashboardSummary(
        activeSessionsCount=int(active_sessions_count),
        totalLoginsToday=int(total_logins_today),
        failedAttempts24h=int(failed_attempts_24h),
        suspiciousEventsCount=int(suspicious_events_count),
        auditEventsTotal=int(audit_events_total),
        accountStatus=ctx.user.status,
        roleName=ctx.user.role.role_name if ctx.user.role else "superadmin",
        roleId=ctx.user.role_id,
        lastLoginAt=last_login.isoformat() if last_login else None,
        securityPolicy=SecurityPolicy(
            maxFailedAttempts=settings.max_failed_attempts,
            lockoutDurationMinutes=settings.lockout_duration_minutes,
            sessionIdleTimeoutMinutes=settings.session_idle_timeout_minutes,
            sessionAbsoluteTimeoutHours=settings.session_absolute_timeout_hours,
            rateLimitPerMinute=settings.rate_limit_per_minute,
        ),
        recentAuditLogs=[serialize_audit_log(r) for r in recent_logs],
        recentLoginAttempts=[serialize_login_attempt(a) for a in recent_attempts],
    )
