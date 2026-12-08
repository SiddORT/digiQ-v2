from dataclasses import dataclass
from datetime import timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import ClinicRegistration, ClinicSession
from app.security import (
    ClientMetadata,
    constant_time_equals,
    extract_client_metadata,
    is_secure_request,
)
from app.services.clinic_auth_service import (
    ClinicAuthError,
    authenticate_clinic,
    revoke_clinic_session,
    serialize_clinic,
    validate_clinic_session_token,
)

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

router = APIRouter(prefix="/clinic-auth", tags=["clinic-auth"])


class ClinicLoginInput(BaseModel):
    identifier: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = False


@dataclass
class ClinicAuthContext:
    clinic: ClinicRegistration
    session: ClinicSession
    metadata: ClientMetadata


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

    return ClinicAuthContext(clinic=clinic, session=session, metadata=metadata)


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

    _set_clinic_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )

    return {
        "clinic": serialize_clinic(result.clinic),
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Signed in to Clinic Portal.",
    }


@router.get("/me")
def get_current_clinic(ctx: ClinicAuthContext = Depends(require_clinic_session)):
    expires_at = ctx.session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    return {
        "clinic": serialize_clinic(ctx.clinic),
        "currentSessionId": str(ctx.session.id),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": expires_at.isoformat(),
    }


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
