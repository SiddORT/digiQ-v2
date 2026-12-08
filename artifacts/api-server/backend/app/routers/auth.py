from datetime import timezone
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.models import AdminUser
from app.schemas import (
    ActionMessageResponse,
    AuthResponse,
    ChangePasswordInput,
    CurrentAdminResponse,
    ForgotPasswordInput,
    LoginInput,
)
from app.security import extract_client_metadata, is_secure_request
from app.services.audit_service import record_audit_log
from app.services.auth_service import (
    AuthError,
    authenticate_superadmin,
    change_password,
    serialize_admin_user,
)
from app.services.session_service import revoke_all_sessions, revoke_session

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_auth_cookies(
    response: Response,
    *,
    request: Request,
    raw_token: str,
    csrf_token: str,
    remember_me: bool,
) -> None:
    secure = is_secure_request(request)
    max_age = (
        settings.session_remember_me_days * 86400
        if remember_me
        else settings.session_absolute_timeout_hours * 3600
    )
    response.set_cookie(
        key=settings.session_cookie_name,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=settings.csrf_cookie_name,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_auth_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=settings.csrf_cookie_name,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


@router.post("/login", response_model=AuthResponse)
def login_admin(
    payload: LoginInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse | JSONResponse:
    metadata = extract_client_metadata(request)
    try:
        result = authenticate_superadmin(
            db,
            email=str(payload.email),
            password=payload.password,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except AuthError as exc:
        body = {
            "error": exc.message,
            "code": exc.code,
            "lockedUntil": exc.locked_until,
            "retryAfterSeconds": exc.retry_after_seconds,
        }
        headers = {}
        if exc.retry_after_seconds:
            headers["Retry-After"] = str(exc.retry_after_seconds)
        return JSONResponse(status_code=exc.status_code, content=body, headers=headers)

    _set_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )

    return AuthResponse(
        user=serialize_admin_user(result.user),
        sessionId=str(result.session.id),
        csrfToken=result.csrf_token,
        message="Authentication successful.",
    )


@router.get("/me", response_model=CurrentAdminResponse)
def get_current_admin(ctx: AuthContext = Depends(require_superadmin)) -> CurrentAdminResponse:
    expires_at = ctx.session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return CurrentAdminResponse(
        user=serialize_admin_user(ctx.user),
        currentSessionId=str(ctx.session.id),
        csrfToken=ctx.session.csrf_token,
        sessionExpiresAt=expires_at.isoformat(),
    )


@router.post("/logout", response_model=ActionMessageResponse)
def logout_current_device(
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> ActionMessageResponse:
    revoke_session(
        db,
        user_id=ctx.user.id,
        session_id=ctx.session.id,
        metadata=ctx.metadata,
        audit_action="LOGOUT",
    )
    _clear_auth_cookies(response, request)
    return ActionMessageResponse(
        message="Logged out from current device.",
        revokedCount=1,
        revokedSessionId=str(ctx.session.id),
    )


@router.post("/logout-all", response_model=ActionMessageResponse)
def logout_all_devices(
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> ActionMessageResponse:
    revoked_count = revoke_all_sessions(db, user_id=ctx.user.id, metadata=ctx.metadata)
    _clear_auth_cookies(response, request)
    return ActionMessageResponse(
        message=f"Logged out from all devices ({revoked_count} session(s) revoked).",
        revokedCount=revoked_count,
    )


@router.post("/forgot-password", response_model=ActionMessageResponse)
def request_password_reset(
    payload: ForgotPasswordInput,
    request: Request,
    db: Session = Depends(get_db),
) -> ActionMessageResponse:
    metadata = extract_client_metadata(request)
    normalized_email = str(payload.email).strip().lower()
    user = db.scalar(select(AdminUser).where(func.lower(AdminUser.email) == normalized_email))

    # Never reveal whether an email exists; log securely when an admin account matches
    record_audit_log(
        db,
        action="PASSWORD_RESET_REQUESTED",
        status="warning" if user else "failure",
        admin_user_id=user.id if user else None,
        description=(
            f"Password reset requested for Super Admin account {user.email}. "
            "Super Admin credentials must be rotated via secure backend CLI provisioning."
            if user
            else f"Password reset requested for unrecognized email {normalized_email}."
        ),
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()

    return ActionMessageResponse(
        message=(
            "If an authorized Super Admin account matches that email, the security event has been "
            "logged. Complete password rotation using the backend provisioning CLI."
        )
    )


@router.post("/change-password", response_model=ActionMessageResponse)
def change_admin_password(
    payload: ChangePasswordInput,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> ActionMessageResponse | JSONResponse:
    try:
        change_password(
            db,
            user=ctx.user,
            current_password=payload.currentPassword,
            new_password=payload.newPassword,
            metadata=ctx.metadata,
        )
    except AuthError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": exc.message, "code": exc.code},
        )
    return ActionMessageResponse(message="Password updated successfully.")
