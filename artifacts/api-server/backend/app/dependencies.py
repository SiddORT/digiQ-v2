from dataclasses import dataclass
from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import AdminSession, AdminUser
from app.security import ClientMetadata, constant_time_equals, extract_client_metadata
from app.services.audit_service import record_audit_log
from app.services.session_service import validate_session_token

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


@dataclass
class AuthContext:
    user: AdminUser
    session: AdminSession
    metadata: ClientMetadata


def require_superadmin(request: Request, db: Session = Depends(get_db)) -> AuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(settings.session_cookie_name)

    if not raw_token:
        if not request.url.path.endswith("/auth/me"):
            record_audit_log(
                db,
                action="UNAUTHORIZED_ACCESS",
                status="failure",
                description=f"Unauthenticated access attempt to {request.method} {request.url.path}.",
                ip_address=metadata.ip_address,
                user_agent=metadata.user_agent,
            )
            db.commit()
        raise HTTPException(
            status_code=401,
            detail={"error": "Authentication required.", "code": "UNAUTHENTICATED"},
        )

    validated = validate_session_token(db, raw_token)
    if validated is None:
        if not request.url.path.endswith("/auth/me"):
            record_audit_log(
                db,
                action="AUTH_FAILURE",
                status="failure",
                description=f"Rejected expired, invalid, or revoked session on {request.method} {request.url.path}.",
                ip_address=metadata.ip_address,
                user_agent=metadata.user_agent,
            )
            db.commit()
        raise HTTPException(
            status_code=401,
            detail={"error": "Session is invalid, expired, or revoked.", "code": "SESSION_INVALID"},
        )

    session, user = validated

    # Strict Super Admin role_id = 1 check
    if user.role_id != 1 or not user.role or user.role.role_name != "superadmin":
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=user.id,
            description=f"Blocked non-superadmin user {user.email} (role_id={user.role_id}) on {request.url.path}.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=403,
            detail={"error": "Super Admin authorization required.", "code": "FORBIDDEN"},
        )

    # CSRF protection on state-changing requests
    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(settings.csrf_cookie_name)
        if (
            not constant_time_equals(csrf_header, session.csrf_token)
            or not constant_time_equals(csrf_cookie, session.csrf_token)
        ):
            record_audit_log(
                db,
                action="UNAUTHORIZED_ACCESS",
                status="warning",
                admin_user_id=user.id,
                description=f"CSRF validation failed on {request.method} {request.url.path}.",
                ip_address=metadata.ip_address,
                user_agent=metadata.user_agent,
            )
            db.commit()
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )

    return AuthContext(user=user, session=session, metadata=metadata)
