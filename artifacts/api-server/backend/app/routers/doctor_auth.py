from dataclasses import dataclass
from datetime import timezone
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import ClinicDoctor, DoctorAccount, DoctorSession
from app.security import (
    ClientMetadata,
    constant_time_equals,
    extract_client_metadata,
    is_secure_request,
)
from app.services.doctor_auth_service import (
    DoctorAuthError,
    authenticate_doctor,
    change_doctor_password,
    complete_doctor_invite_activation,
    complete_doctor_password_reset,
    revoke_doctor_session,
    send_doctor_invite_otp,
    send_doctor_login_otp,
    send_doctor_password_reset_otp,
    serialize_doctor_account,
    validate_doctor_invite_token,
    validate_doctor_session_token,
    verify_doctor_invite_otp,
    verify_doctor_login_otp,
    verify_doctor_password_reset_otp,
)

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

router = APIRouter(prefix="/doctor-auth", tags=["doctor-auth"])


class DoctorLoginInput(BaseModel):
    phone: str = Field(..., min_length=6, max_length=24)
    password: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = False


class DoctorLoginOtpSendInput(BaseModel):
    phone: str = Field(..., min_length=6, max_length=24)


class DoctorLoginOtpVerifyInput(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)
    rememberMe: bool = False


class DoctorInviteOtpSendInput(BaseModel):
    inviteToken: str = Field(..., min_length=8, max_length=256)


class DoctorInviteOtpVerifyInput(BaseModel):
    inviteToken: str = Field(..., min_length=8, max_length=256)
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)


class DoctorInviteCompleteInput(BaseModel):
    inviteToken: str = Field(..., min_length=8, max_length=256)
    setupToken: str = Field(..., min_length=8, max_length=256)
    password: str = Field(..., min_length=1, max_length=128)
    confirmPassword: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = True


class DoctorForgotPasswordSendInput(BaseModel):
    phone: str = Field(..., min_length=6, max_length=24)


class DoctorForgotPasswordVerifyInput(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)


class DoctorResetPasswordInput(BaseModel):
    resetToken: str = Field(..., min_length=8, max_length=256)
    password: str = Field(..., min_length=1, max_length=128)
    confirmPassword: str = Field(..., min_length=1, max_length=128)


class DoctorChangePasswordInput(BaseModel):
    currentPassword: str = Field(..., min_length=1, max_length=128)
    newPassword: str = Field(..., min_length=1, max_length=128)
    confirmPassword: str = Field(..., min_length=1, max_length=128)


@dataclass
class DoctorAuthContext:
    account: DoctorAccount
    session: DoctorSession
    metadata: ClientMetadata


def _normalize_origin(raw: str) -> str | None:
    parsed = urlparse((raw or "").strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    if parsed.path not in ("", "/") or parsed.params or parsed.query or parsed.fragment:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def resolve_doctor_portal_origin(request: Request) -> str:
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
            return norm

    for o in settings.allowed_origins:
        norm = _normalize_origin(o)
        if norm and norm.startswith("https://"):
            return norm

    return "https://app.digi-q.in"


def build_doctor_portal_urls(request: Request) -> tuple[str, str]:
    origin = resolve_doctor_portal_origin(request)
    return f"{origin}/doctor-activate", f"{origin}/doctor-login"


def require_doctor_session(
    request: Request, db: Session = Depends(get_db)
) -> DoctorAuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(settings.doctor_session_cookie_name)

    if not raw_token:
        raise HTTPException(
            status_code=401,
            detail={"error": "Doctor authentication required.", "code": "UNAUTHENTICATED"},
        )

    validated = validate_doctor_session_token(db, raw_token)
    if validated is None:
        raise HTTPException(
            status_code=401,
            detail={
                "error": "Doctor session is invalid, expired, or revoked.",
                "code": "SESSION_INVALID",
            },
        )

    session, account = validated

    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(settings.doctor_csrf_cookie_name)
        if (
            not constant_time_equals(csrf_header, session.csrf_token)
            or not constant_time_equals(csrf_cookie, session.csrf_token)
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )

    return DoctorAuthContext(account=account, session=session, metadata=metadata)


def _set_doctor_auth_cookies(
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
        key=settings.doctor_session_cookie_name,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=settings.doctor_csrf_cookie_name,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_doctor_auth_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=settings.doctor_session_cookie_name,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=settings.doctor_csrf_cookie_name,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


def _auth_error_response(exc: DoctorAuthError) -> JSONResponse:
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


@router.get("/invite/validate")
def doctor_validate_invite(
    token: str = Query(..., min_length=1, max_length=256),
    db: Session = Depends(get_db),
):
    try:
        return validate_doctor_invite_token(db, invite_token=token)
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/invite/otp/send")
def doctor_invite_otp_send(
    payload: DoctorInviteOtpSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_doctor_invite_otp(db, invite_token=payload.inviteToken, metadata=metadata)
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/invite/otp/verify")
def doctor_invite_otp_verify(
    payload: DoctorInviteOtpVerifyInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return verify_doctor_invite_otp(
            db,
            invite_token=payload.inviteToken,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            metadata=metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/invite/complete")
def doctor_invite_complete(
    payload: DoctorInviteCompleteInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = complete_doctor_invite_activation(
            db,
            invite_token=payload.inviteToken,
            setup_token=payload.setupToken,
            password=payload.password,
            confirm_password=payload.confirmPassword,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)

    _set_doctor_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )
    return {
        "doctor": serialize_doctor_account(result.account),
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Doctor Portal account activated and signed in.",
    }


@router.post("/login")
def doctor_login(
    payload: DoctorLoginInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = authenticate_doctor(
            db,
            phone=payload.phone,
            password=payload.password,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)

    _set_doctor_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )
    return {
        "doctor": serialize_doctor_account(result.account),
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Signed in to Doctor Portal.",
    }


@router.post("/otp/send")
def doctor_login_otp_send(
    payload: DoctorLoginOtpSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_doctor_login_otp(db, phone=payload.phone, metadata=metadata)
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/otp/verify")
def doctor_login_otp_verify(
    payload: DoctorLoginOtpVerifyInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = verify_doctor_login_otp(
            db,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)

    _set_doctor_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )
    return {
        "doctor": serialize_doctor_account(result.account),
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Signed in to Doctor Portal.",
    }


@router.post("/forgot-password/send")
def doctor_forgot_password_send(
    payload: DoctorForgotPasswordSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_doctor_password_reset_otp(db, phone=payload.phone, metadata=metadata)
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/forgot-password/verify")
def doctor_forgot_password_verify(
    payload: DoctorForgotPasswordVerifyInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return verify_doctor_password_reset_otp(
            db,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            metadata=metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/reset-password")
def doctor_reset_password(
    payload: DoctorResetPasswordInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = complete_doctor_password_reset(
            db,
            reset_token=payload.resetToken,
            password=payload.password,
            confirm_password=payload.confirmPassword,
            metadata=metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)

    _clear_doctor_auth_cookies(response, request)
    return result


@router.get("/me")
def get_current_doctor(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    expires_at = ctx.session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)

    accepted_count = (
        db.scalar(
            select(func.count(ClinicDoctor.id)).where(
                ClinicDoctor.doctor_account_id == ctx.account.id,
                ClinicDoctor.portal_link_status == "accepted",
            )
        )
        or 0
    )
    pending_count = (
        db.scalar(
            select(func.count(ClinicDoctor.id)).where(
                ClinicDoctor.doctor_account_id == ctx.account.id,
                ClinicDoctor.portal_link_status.in_(("pending_acceptance", "invite_sent")),
            )
        )
        or 0
    )

    return {
        "doctor": serialize_doctor_account(ctx.account),
        "acceptedClinicCount": int(accepted_count),
        "pendingInvitationCount": int(pending_count),
        "currentSessionId": str(ctx.session.id),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": expires_at.isoformat(),
    }


@router.post("/change-password")
def doctor_change_password(
    payload: DoctorChangePasswordInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    try:
        return change_doctor_password(
            db,
            account=ctx.account,
            current_session_id=ctx.session.id,
            current_password=payload.currentPassword,
            new_password=payload.newPassword,
            confirm_password=payload.confirmPassword,
            metadata=ctx.metadata,
        )
    except DoctorAuthError as exc:
        return _auth_error_response(exc)


@router.post("/logout")
def logout_doctor(
    request: Request,
    response: Response,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    revoke_doctor_session(
        db,
        doctor_account_id=ctx.account.id,
        session_id=ctx.session.id,
    )
    _clear_doctor_auth_cookies(response, request)
    return {
        "message": "Signed out of Doctor Portal.",
        "revokedSessionId": str(ctx.session.id),
    }
