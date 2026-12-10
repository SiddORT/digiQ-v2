from dataclasses import dataclass
from datetime import timezone
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import ClinicBranch, ClinicRegistration, ClinicSession
from app.security import (
    ClientMetadata,
    constant_time_equals,
    extract_client_metadata,
    is_secure_request,
)
from app.services.clinic_auth_service import (
    ClinicAuthError,
    authenticate_clinic,
    change_clinic_password,
    complete_clinic_password_reset,
    request_clinic_password_reset_email,
    revoke_clinic_session,
    send_clinic_login_otp,
    send_clinic_password_reset_otp,
    serialize_branch_summary,
    serialize_clinic,
    validate_clinic_reset_token,
    validate_clinic_session_token,
    verify_clinic_login_otp,
    verify_clinic_password_reset_otp,
)

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

router = APIRouter(prefix="/clinic-auth", tags=["clinic-auth"])


class ClinicLoginInput(BaseModel):
    identifier: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = False


class ClinicOtpSendInput(BaseModel):
    phone: str = Field(..., min_length=10, max_length=24)


class ClinicLoginOtpSendInput(BaseModel):
    identifier: str | None = Field(default=None, min_length=3, max_length=255)
    phone: str | None = Field(default=None, min_length=3, max_length=255)

    @model_validator(mode="after")
    def require_identifier_or_phone(self) -> "ClinicLoginOtpSendInput":
        value = (self.identifier or self.phone or "").strip()
        if not value:
            raise ValueError("Mobile number or registered email is required.")
        return self

    @property
    def resolved_identifier(self) -> str:
        return (self.identifier or self.phone or "").strip()


class ClinicOtpVerifyInput(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)
    rememberMe: bool = False


class ClinicForgotPasswordEmailInput(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)


class ClinicForgotPasswordMobileVerifyInput(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)


class ClinicResetPasswordInput(BaseModel):
    resetToken: str = Field(..., min_length=16, max_length=256)
    password: str = Field(..., min_length=1, max_length=128)
    confirmPassword: str = Field(..., min_length=1, max_length=128)


class ClinicChangePasswordInput(BaseModel):
    currentPassword: str = Field(..., min_length=1, max_length=128)
    newPassword: str = Field(..., min_length=1, max_length=128)
    confirmPassword: str = Field(..., min_length=1, max_length=128)


@dataclass
class ClinicAuthContext:
    clinic: ClinicRegistration
    session: ClinicSession
    metadata: ClientMetadata
    branch: ClinicBranch | None = None


def require_clinic_session(
    request: Request, db: Session = Depends(get_db)
) -> ClinicAuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(settings.clinic_session_cookie_name)

    if not raw_token:
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic authentication required.", "code": "UNAUTHENTICATED"},
        )

    validated = validate_clinic_session_token(db, raw_token)
    if validated is None:
        raise HTTPException(
            status_code=401,
            detail={
                "error": "Clinic session is invalid, expired, or revoked.",
                "code": "SESSION_INVALID",
            },
        )

    session, clinic = validated

    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(settings.clinic_csrf_cookie_name)
        if (
            not constant_time_equals(csrf_header, session.csrf_token)
            or not constant_time_equals(csrf_cookie, session.csrf_token)
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )

    return ClinicAuthContext(clinic=clinic, session=session, metadata=metadata, branch=session.branch)


def _set_clinic_auth_cookies(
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
        key=settings.clinic_session_cookie_name,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=settings.clinic_csrf_cookie_name,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_clinic_auth_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=settings.clinic_session_cookie_name,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=settings.clinic_csrf_cookie_name,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


def _auth_error_response(exc: ClinicAuthError) -> JSONResponse:
    body: dict = {
        "error": exc.message,
        "code": exc.code,
        "lockedUntil": exc.locked_until,
        "retryAfterSeconds": exc.retry_after_seconds,
    }
    if exc.remaining_attempts is not None:
        body["remainingAttempts"] = exc.remaining_attempts
    if exc.details:
        body["details"] = exc.details
    headers = {}
    if exc.retry_after_seconds:
        headers["Retry-After"] = str(exc.retry_after_seconds)
    return JSONResponse(status_code=exc.status_code, content=body, headers=headers)


def _normalize_origin(raw: str) -> str | None:
    parsed = urlparse((raw or "").strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    if parsed.path not in ("", "/") or parsed.params or parsed.query or parsed.fragment:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def _build_reset_password_url_base(request: Request) -> str:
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

    for candidate in candidates:
        norm = _normalize_origin(candidate)
        if norm and norm in allowed:
            return f"{norm}/clinic-reset-password"

    for o in settings.allowed_origins:
        norm = _normalize_origin(o)
        if norm and norm.startswith("https://"):
            return f"{norm}/clinic-reset-password"

    return "https://app.digi-q.in/clinic-reset-password"


@router.post("/login")
def login_clinic(
    payload: ClinicLoginInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = authenticate_clinic(
            db,
            identifier=payload.identifier,
            password=payload.password,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)

    _set_clinic_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )

    return {
        "clinic": serialize_clinic(result.clinic),
        "sessionScope": "branch" if result.branch is not None else "clinic",
        "branch": serialize_branch_summary(result.branch) if result.branch is not None else None,
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Signed in to Clinic Portal.",
    }


@router.post("/otp/send")
def clinic_login_otp_send(
    payload: ClinicLoginOtpSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_clinic_login_otp(
            db,
            identifier=payload.resolved_identifier,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)


@router.post("/otp/verify")
def clinic_login_otp_verify(
    payload: ClinicOtpVerifyInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = verify_clinic_login_otp(
            db,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)

    _set_clinic_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )

    return {
        "clinic": serialize_clinic(result.clinic),
        "sessionScope": "branch" if result.branch is not None else "clinic",
        "branch": serialize_branch_summary(result.branch) if result.branch is not None else None,
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Signed in to Clinic Portal.",
    }


@router.post("/forgot-password/email")
def clinic_forgot_password_email(
    payload: ClinicForgotPasswordEmailInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    reset_url_base = _build_reset_password_url_base(request)
    try:
        return request_clinic_password_reset_email(
            db,
            email=payload.email,
            reset_url_base=reset_url_base,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)


@router.post("/forgot-password/mobile/send")
def clinic_forgot_password_mobile_send(
    payload: ClinicOtpSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_clinic_password_reset_otp(db, phone=payload.phone, metadata=metadata)
    except ClinicAuthError as exc:
        return _auth_error_response(exc)


@router.post("/forgot-password/mobile/verify")
def clinic_forgot_password_mobile_verify(
    payload: ClinicForgotPasswordMobileVerifyInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return verify_clinic_password_reset_otp(
            db,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)


@router.get("/reset-password/validate")
def clinic_validate_reset_token(
    token: str = Query(..., min_length=1, max_length=256),
    db: Session = Depends(get_db),
):
    try:
        return validate_clinic_reset_token(db, reset_token=token)
    except ClinicAuthError as exc:
        return _auth_error_response(exc)


@router.post("/reset-password")
def clinic_reset_password(
    payload: ClinicResetPasswordInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = complete_clinic_password_reset(
            db,
            reset_token=payload.resetToken,
            password=payload.password,
            confirm_password=payload.confirmPassword,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)

    _clear_clinic_auth_cookies(response, request)
    return result


@router.get("/me")
def get_current_clinic(ctx: ClinicAuthContext = Depends(require_clinic_session)):
    expires_at = ctx.session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return {
        "clinic": serialize_clinic(ctx.clinic),
        "sessionScope": "branch" if ctx.branch is not None else "clinic",
        "branch": serialize_branch_summary(ctx.branch) if ctx.branch is not None else None,
        "currentSessionId": str(ctx.session.id),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": expires_at.isoformat(),
    }


@router.post("/change-password")
def clinic_change_password(
    payload: ClinicChangePasswordInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return change_clinic_password(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            current_session_id=ctx.session.id,
            current_password=payload.currentPassword,
            new_password=payload.newPassword,
            confirm_password=payload.confirmPassword,
            metadata=ctx.metadata,
        )
    except ClinicAuthError as exc:
        return _auth_error_response(exc)


@router.post("/logout")
def logout_clinic(
    request: Request,
    response: Response,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    revoke_clinic_session(
        db,
        clinic_id=ctx.clinic.id,
        session_id=ctx.session.id,
    )
    _clear_clinic_auth_cookies(response, request)
    return {
        "message": "Signed out of Clinic Portal.",
        "revokedSessionId": str(ctx.session.id),
    }
