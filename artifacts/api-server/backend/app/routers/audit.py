from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.schemas import AuditLogListResponse, LoginAttemptListResponse
from app.services.audit_service import query_audit_logs, query_login_attempts

router = APIRouter(tags=["audit"])


@router.get("/audit-logs", response_model=AuditLogListResponse)
def list_audit_logs(
    dateFrom: str | None = Query(default=None),
    dateTo: str | None = Query(default=None),
    adminUser: str | None = Query(default=None),
    action: str | None = Query(default=None),
    ipAddress: str | None = Query(default=None),
    status: str | None = Query(default=None, pattern="^(all|success|failure|warning)$"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _ctx: AuthContext = Depends(require_permission("audit_logs", "view")),
    db: Session = Depends(get_db),
) -> AuditLogListResponse:
    return query_audit_logs(
        db,
        date_from=dateFrom,
        date_to=dateTo,
        admin_user=adminUser,
        action=action,
        ip_address=ipAddress,
        status=status,
        limit=limit,
        offset=offset,
    )


@router.get("/login-attempts", response_model=LoginAttemptListResponse)
def list_login_attempts(
    email: str | None = Query(default=None),
    ipAddress: str | None = Query(default=None),
    success: str | None = Query(default=None, pattern="^(all|true|false)$"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _ctx: AuthContext = Depends(require_permission("audit_logs", "view")),
    db: Session = Depends(get_db),
) -> LoginAttemptListResponse:
    return query_login_attempts(
        db,
        email=email,
        ip_address=ipAddress,
        success=success,
        limit=limit,
        offset=offset,
    )
