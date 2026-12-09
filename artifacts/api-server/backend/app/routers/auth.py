from datetime import timezone
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.dependencies import AuthContext, require_admin, require_permission
from app.schemas import (
    ActionMessageResponse,
    AdminClinicScopeSchema,
    AuthResponse,
    ChangePasswordInput,
    CurrentAdminResponse,
    ForgotPasswordInput,
    LoginInput,
)
from app.security import extract_client_metadata, is_secure_request
from app.services.auth_service import (
    AuthError,
    authenticate_superadmin,
    change_password,
    complete_admin_invite_password,
    complete_admin_password_reset,
    request_admin_password_reset_email,
    serialize_admin_user,
    validate_admin_email_token,
)
from app.services.rbac_service import resolve_role_clinic_scope
from app.services.session_service import revoke_all_sessions, revoke_session

router = APIRouter(prefix="/auth", tags=["auth"])


class AdminTokenPasswordInput(BaseModel):
    token: str = Field(..., min_length=16, max_length=256)
    password: str = Field(..., min_length=1, max_length=256)
    confirmPassword: str = Field(..., min_length=1, max_length=256)


def _normalize_origin(raw: str) -> str | None:
    parsed = urlparse((raw or "").strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    if parsed.path not in ("", "/") or parsed.params or parsed.query or parsed.fragment:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def build_admin_frontend_url(request: Request, path: str) -> str:
    allowed = {
        norm
        for o in settings.allowed_origins
        if (norm := _normalize_origin(o)) is not None
    }
    candidates: list[str] = []
    origin_hdr = (request.headers.get("origin") or "").strip()
    if origin_hdr:
        candidates.append(origin_hdr)
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip().lower()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
    if proto in ("http", "https") and host:
        candidates.append(f"{proto}://{host}")

    clean_path = path if path.startswith("/") else f"/{path}"
    for candidate in candidates:
        norm = _normalize_origin(candidate)
        if norm and norm in allowed:
            return f"{norm}{clean_path}"

    for o in settings.allowed_origins:
        norm = _normalize_origin(o)
        if norm and norm.startswith("https://"):
            return f"{norm}{clean_path}"

    return f"https://app.digi-q.in{clean_path}"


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


def _auth_error_json(exc: AuthError) -> JSONResponse:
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
        return _auth_error_json(exc)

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
def get_current_admin(
    ctx: AuthContext = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CurrentAdminResponse:
    expires_at = ctx.session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    scope_dict = (
        resolve_role_clinic_scope(db, ctx.user.role)
        if ctx.user.role
        else {"scopeType": "all", "values": [], "clinicIds": []}
    )
    return CurrentAdminResponse(
        user=serialize_admin_user(ctx.user),
        currentSessionId=str(ctx.session.id),
        csrfToken=ctx.session.csrf_token,
        sessionExpiresAt=expires_at.isoformat(),
        isSuperAdmin=ctx.is_superadmin,
        permissions=ctx.permissions,
        clinicScope=AdminClinicScopeSchema(**scope_dict),
    )


@router.post("/logout", response_model=ActionMessageResponse)
def logout_current_device(
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(require_admin),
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
    ctx: AuthContext = Depends(require_admin),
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
) -> ActionMessageResponse | JSONResponse:
    metadata = extract_client_metadata(request)
    reset_url_base = build_admin_frontend_url(request, "/admin/reset-password")
    try:
        res = request_admin_password_reset_email(
            db,
            email=str(payload.email),
            reset_url_base=reset_url_base,
            metadata=metadata,
        )
    except AuthError as exc:
        return _auth_error_json(exc)
    return ActionMessageResponse(message=res["message"])


@router.get("/token/validate")
def validate_email_token(
    token: str = Query(..., min_length=1, max_length=256),
    purpose: str | None = Query(default=None, pattern="^(invite|password_reset)$"),
    db: Session = Depends(get_db),
):
    try:
        return validate_admin_email_token(db, raw_token=token, expected_purpose=purpose)
    except AuthError as exc:
        return _auth_error_json(exc)


@router.post("/set-password", response_model=ActionMessageResponse)
def set_invited_admin_password(
    payload: AdminTokenPasswordInput,
    request: Request,
    db: Session = Depends(get_db),
) -> ActionMessageResponse | JSONResponse:
    metadata = extract_client_metadata(request)
    try:
        res = complete_admin_invite_password(
            db,
            raw_token=payload.token,
            password=payload.password,
            confirm_password=payload.confirmPassword,
            metadata=metadata,
        )
    except AuthError as exc:
        return _auth_error_json(exc)
    return ActionMessageResponse(message=res["message"])


@router.post("/reset-password", response_model=ActionMessageResponse)
def reset_admin_password(
    payload: AdminTokenPasswordInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> ActionMessageResponse | JSONResponse:
    metadata = extract_client_metadata(request)
    try:
        res = complete_admin_password_reset(
            db,
            raw_token=payload.token,
            password=payload.password,
            confirm_password=payload.confirmPassword,
            metadata=metadata,
        )
    except AuthError as exc:
        return _auth_error_json(exc)
    _clear_auth_cookies(response, request)
    return ActionMessageResponse(
        message=res["message"],
        revokedCount=res.get("revokedCount"),
    )


@router.post("/change-password", response_model=ActionMessageResponse)
def change_admin_password(
    payload: ChangePasswordInput,
    ctx: AuthContext = Depends(require_permission("settings", "edit")),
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
