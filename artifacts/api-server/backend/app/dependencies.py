from dataclasses import dataclass, field
from typing import Callable

from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import AdminSession, AdminUser
from app.security import ClientMetadata, constant_time_equals, extract_client_metadata
from app.services.audit_service import record_audit_log
from app.services.rbac_service import (
    has_permission,
    is_superadmin,
    resolve_user_permissions,
)
from app.services.session_service import validate_session_token

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


@dataclass
class AuthContext:
    user: AdminUser
    session: AdminSession
    metadata: ClientMetadata
    is_superadmin: bool = False
    permissions: dict[str, dict[str, bool]] = field(default_factory=dict)

    def can(self, module_key: str, action: str) -> bool:
        if self.is_superadmin:
            return True
        return has_permission(self.permissions, module_key, action)


def require_admin(request: Request, db: Session = Depends(get_db)) -> AuthContext:
    """Authenticate any active admin user with an active role and enforce CSRF on mutating requests."""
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

    if not user.role or user.role.status != "active":
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=user.id,
            description=f"Blocked user {user.email} with inactive role on {request.url.path}.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=403,
            detail={"error": "Your assigned role is inactive.", "code": "ROLE_INACTIVE"},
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

    superadmin = is_superadmin(user)
    permissions = resolve_user_permissions(db, user)
    return AuthContext(
        user=user,
        session=session,
        metadata=metadata,
        is_superadmin=superadmin,
        permissions=permissions,
    )


def require_superadmin(
    request: Request,
    ctx: AuthContext = Depends(require_admin),
    db: Session = Depends(get_db),
) -> AuthContext:
    """Strictly require Super Admin (Role ID 1)."""
    if not ctx.is_superadmin:
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=ctx.user.id,
            description=(
                f"Blocked non-superadmin user {ctx.user.email} (role_id={ctx.user.role_id}) "
                f"on {request.url.path}."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=403,
            detail={"error": "Super Admin authorization required.", "code": "FORBIDDEN"},
        )
    return ctx


def require_permission(module_key: str, action: str) -> Callable[..., AuthContext]:
    """Dependency factory enforcing that the signed-in admin has (module_key, action) permission."""
    def _dep(
        request: Request,
        ctx: AuthContext = Depends(require_admin),
        db: Session = Depends(get_db),
    ) -> AuthContext:
        if ctx.can(module_key, action):
            return ctx
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=ctx.user.id,
            description=(
                f"Permission denied for {ctx.user.email} (role_id={ctx.user.role_id}): "
                f"missing {module_key}:{action} on {request.method} {request.url.path}."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=403,
            detail={
                "error": f"You do not have permission to {action} {module_key.replace('_', ' ')}.",
                "code": "PERMISSION_DENIED",
            },
        )

    return _dep


def require_any_permission(*pairs: tuple[str, str]) -> Callable[..., AuthContext]:
    """Dependency factory enforcing that the signed-in admin has at least one of the listed permissions."""
    def _dep(
        request: Request,
        ctx: AuthContext = Depends(require_admin),
        db: Session = Depends(get_db),
    ) -> AuthContext:
        if any(ctx.can(mod, act) for mod, act in pairs):
            return ctx
        needed = ", ".join(f"{m}:{a}" for m, a in pairs)
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=ctx.user.id,
            description=(
                f"Permission denied for {ctx.user.email} (role_id={ctx.user.role_id}): "
                f"missing any of [{needed}] on {request.method} {request.url.path}."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=403,
            detail={
                "error": "You do not have permission to access this resource.",
                "code": "PERMISSION_DENIED",
            },
        )

    return _dep
