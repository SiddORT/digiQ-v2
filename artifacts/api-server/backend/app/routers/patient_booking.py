from dataclasses import dataclass
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import PatientAccount, PatientSession
from app.security import (
    ClientMetadata,
    constant_time_equals,
    extract_client_metadata,
    is_secure_request,
)
from app.services.patient_booking_service import (
    MAX_DYNAMIC_BOOKING_HORIZON_DAYS,
    PatientBookingError,
    cancel_patient_booking,
    create_slot_booking,
    get_doctor_booking_availability,
    get_patient_booking_summary,
    list_patient_bookings,
    revoke_patient_session,
    search_public_clinics,
    send_guest_booking_otp,
    send_patient_login_otp,
    serialize_patient,
    update_patient_profile,
    validate_patient_session_token,
    verify_guest_booking_otp,
    verify_patient_login_otp,
)

router = APIRouter(prefix="/patient", tags=["patient-booking"])
MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

from app.security import SlidingWindowRateLimiter
from app.routers.clinic_queue import ScanTokenInput
from app.services.arrival_scan_service import (
    resolve_kiosk,
    resolve_kiosk_reset_seconds,
    scan_arrival,
)
from app.services.clinic_queue_service import ClinicQueueError

kiosk_scan_limiter = SlidingWindowRateLimiter(max_requests=60, window_seconds=60)


@router.get("/public/{slug}/kiosk")
def kiosk_info(slug: str, branch: str | None = Query(default=None, max_length=64),
               db: Session = Depends(get_db)):
    try:
        clinic, scoped_branch = resolve_kiosk(db, slug, branch)
        success_reset_seconds, error_reset_seconds = resolve_kiosk_reset_seconds(
            clinic, scoped_branch
        )
        return {
            "clinicName": clinic.clinic_name,
            "branchName": scoped_branch.branch_name if scoped_branch else None,
            "successResetSeconds": success_reset_seconds,
            "errorResetSeconds": error_reset_seconds,
        }
    except ClinicQueueError as exc:
        return JSONResponse(status_code=exc.status_code, content={"error": exc.message, "code": exc.code})


@router.post("/public/{slug}/kiosk/scan")
def kiosk_scan(slug: str, payload: ScanTokenInput, request: Request,
               db: Session = Depends(get_db)):
    metadata = extract_client_metadata(request)
    allowed, retry = kiosk_scan_limiter.check_and_record(f"{metadata.ip_address}:{slug}")
    if not allowed:
        return JSONResponse(status_code=429, content={
            "error": f"Too many scans. Try again in {retry} seconds.", "code": "RATE_LIMITED",
        }, headers={"Retry-After": str(retry)})
    try:
        clinic, branch = resolve_kiosk(db, slug, payload.branchId)
        return scan_arrival(
            db,
            clinic=clinic,
            scoped_branch=branch,
            raw_code=payload.code,
            phone_last4=payload.phoneLast4,
            require_phone_for_token_code=True,
        )
    except ClinicQueueError as exc:
        return JSONResponse(status_code=exc.status_code, content={"error": exc.message, "code": exc.code})


@dataclass
class PatientAuthContext:
    patient: PatientAccount
    session: PatientSession
    metadata: ClientMetadata


class PatientOtpSendInput(BaseModel):
    phone: str = Field(..., min_length=10, max_length=24)


class PatientOtpVerifyInput(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)
    fullName: str | None = Field(default=None, max_length=160)
    email: str | None = Field(default=None, max_length=255)
    rememberMe: bool = True
    consentAccepted: bool = False


class GuestOtpSendInput(BaseModel):
    phone: str = Field(..., min_length=10, max_length=24)
    patientName: str | None = Field(default=None, max_length=160)


class GuestOtpVerifyInput(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)


class UpdatePatientProfileInput(BaseModel):
    fullName: str | None = Field(default=None)
    email: str | None = Field(default=None)
    age: int | None = Field(default=None)
    gender: str | None = Field(default=None)


class CreateSlotBookingInput(BaseModel):
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    patientName: str | None = Field(default=None, max_length=160)
    patientPhone: str | None = Field(default=None, max_length=24)
    patientEmail: str | None = Field(default=None, max_length=255)
    patientAge: int | None = Field(default=None, ge=0, le=120)
    patientGender: str | None = Field(default=None, max_length=24)
    notes: str | None = Field(default=None, max_length=500)
    guestVerificationToken: str | None = Field(default=None, max_length=256)
    bookingSource: Literal["qr_guest", "qr_patient", "portal_guest"] | None = None
    consentAccepted: bool = False


def _error_response(exc: PatientBookingError) -> JSONResponse:
    body: dict = {
        "error": exc.message,
        "code": exc.code,
    }
    if exc.retry_after_seconds is not None:
        body["retryAfterSeconds"] = exc.retry_after_seconds
    if exc.remaining_attempts is not None:
        body["remainingAttempts"] = exc.remaining_attempts
    headers = {}
    if exc.retry_after_seconds is not None:
        headers["Retry-After"] = str(exc.retry_after_seconds)
    return JSONResponse(status_code=exc.status_code, content=body, headers=headers)


def _set_patient_cookies(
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
        key=settings.patient_session_cookie_name,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=settings.patient_csrf_cookie_name,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_patient_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=settings.patient_session_cookie_name,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=settings.patient_csrf_cookie_name,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


def require_patient_session(
    request: Request,
    db: Session = Depends(get_db),
) -> PatientAuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(settings.patient_session_cookie_name)
    if not raw_token:
        raise HTTPException(
            status_code=401,
            detail={"error": "Patient sign-in required.", "code": "UNAUTHENTICATED"},
        )
    validated = validate_patient_session_token(db, raw_token)
    if validated is None:
        raise HTTPException(
            status_code=401,
            detail={"error": "Patient session is invalid or expired.", "code": "SESSION_INVALID"},
        )
    session, patient = validated
    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(settings.patient_csrf_cookie_name)
        if not constant_time_equals(csrf_header, session.csrf_token) or not constant_time_equals(
            csrf_cookie, session.csrf_token
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )
    return PatientAuthContext(patient=patient, session=session, metadata=metadata)


def optional_patient_session(
    request: Request,
    db: Session = Depends(get_db),
) -> PatientAuthContext | None:
    raw_token = request.cookies.get(settings.patient_session_cookie_name)
    if not raw_token:
        return None
    validated = validate_patient_session_token(db, raw_token)
    if validated is None:
        return None
    session, patient = validated
    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(settings.patient_csrf_cookie_name)
        if not constant_time_equals(csrf_header, session.csrf_token) or not constant_time_equals(
            csrf_cookie, session.csrf_token
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )
    return PatientAuthContext(patient=patient, session=session, metadata=extract_client_metadata(request))


# ---------------------------------------------------------------------------
# Patient Auth Endpoints
# ---------------------------------------------------------------------------


@router.post("/auth/otp/send")
def patient_send_otp(
    payload: PatientOtpSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_patient_login_otp(db, raw_phone=payload.phone, metadata=metadata)
    except PatientBookingError as exc:
        return _error_response(exc)


@router.post("/auth/otp/verify")
def patient_verify_otp(
    payload: PatientOtpVerifyInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        patient, session, raw_token = verify_patient_login_otp(
            db,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            full_name=payload.fullName,
            email=payload.email,
            remember_me=payload.rememberMe,
            consent_accepted=payload.consentAccepted,
            metadata=metadata,
        )
    except PatientBookingError as exc:
        return _error_response(exc)

    _set_patient_cookies(
        response,
        request=request,
        raw_token=raw_token,
        csrf_token=session.csrf_token,
        remember_me=payload.rememberMe,
    )
    return {
        "patient": serialize_patient(patient),
        "csrfToken": session.csrf_token,
        "sessionExpiresAt": session.expires_at.isoformat() if session.expires_at else None,
        "message": "Signed in successfully.",
    }


@router.get("/auth/me")
def patient_me(ctx: PatientAuthContext = Depends(require_patient_session)) -> dict:
    return {
        "authenticated": True,
        "patient": serialize_patient(ctx.patient),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": ctx.session.expires_at.isoformat() if ctx.session.expires_at else None,
    }


@router.post("/auth/logout")
def patient_logout(
    request: Request,
    response: Response,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    revoke_patient_session(db, ctx.session)
    _clear_patient_cookies(response, request)
    return {"message": "Signed out successfully."}


@router.patch("/profile")
def update_my_profile(
    payload: UpdatePatientProfileInput,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    fields = payload.model_fields_set
    try:
        patient = update_patient_profile(
            db,
            patient=ctx.patient,
            full_name=payload.fullName,
            update_full_name="fullName" in fields,
            email=payload.email,
            update_email="email" in fields,
            age=payload.age,
            update_age="age" in fields,
            gender=payload.gender,
            update_gender="gender" in fields,
        )
    except PatientBookingError as exc:
        return _error_response(exc)
    return {
        "patient": patient,
        "message": "Profile updated successfully.",
    }


@router.get("/bookings")
def get_my_bookings(
    scope: Literal["upcoming", "visited", "cancelled", "past", "all"] = Query(default="all"),
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    bookings = list_patient_bookings(db, patient=ctx.patient, scope=scope)
    summary = get_patient_booking_summary(db, patient=ctx.patient)
    return {
        "patient": serialize_patient(ctx.patient),
        "bookings": bookings,
        "totalCount": len(bookings),
        "summary": summary,
    }


@router.post("/bookings/{booking_id}/cancel")
def cancel_my_booking(
    booking_id: str,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        booking = cancel_patient_booking(db, patient=ctx.patient, booking_id=booking_id)
        return {"booking": booking, "message": "Booking cancelled."}
    except PatientBookingError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Guest OTP Endpoints
# ---------------------------------------------------------------------------


@router.post("/guest/otp/send")
def guest_send_otp(
    payload: GuestOtpSendInput,
    request: Request,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        return send_guest_booking_otp(
            db,
            raw_phone=payload.phone,
            patient_name=payload.patientName,
            metadata=metadata,
        )
    except PatientBookingError as exc:
        return _error_response(exc)


@router.post("/guest/otp/verify")
def guest_verify_otp(
    payload: GuestOtpVerifyInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result, _patient, session, raw_token = verify_guest_booking_otp(
            db,
            challenge_id=payload.challengeId,
            otp=payload.otp,
            metadata=metadata,
        )
    except PatientBookingError as exc:
        return _error_response(exc)

    if session is not None and raw_token is not None:
        _set_patient_cookies(
            response,
            request=request,
            raw_token=raw_token,
            csrf_token=session.csrf_token,
            remember_me=True,
        )
    return result


# ---------------------------------------------------------------------------
# Public Directory, 30-Day Availability & Atomic Slot Booking
# ---------------------------------------------------------------------------


@router.get("/public/clinics")
def list_public_clinics(
    search: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=25, ge=1, le=50),
    db: Session = Depends(get_db),
) -> dict:
    clinics = search_public_clinics(db, search=search, limit=limit)
    return {"clinics": clinics, "totalCount": len(clinics)}


@router.get("/public/{slug}/doctors/{doctor_id}/availability")
def public_doctor_booking_availability(
    slug: str,
    doctor_id: str,
    branch: str | None = Query(default=None, max_length=64),
    days: int | None = Query(default=None, ge=1, le=MAX_DYNAMIC_BOOKING_HORIZON_DAYS + 1),
    db: Session = Depends(get_db),
):
    try:
        return get_doctor_booking_availability(
            db,
            slug=slug,
            doctor_id=doctor_id,
            branch_id_raw=branch,
            days_count=days,
        )
    except PatientBookingError as exc:
        return _error_response(exc)


@router.post("/public/{slug}/doctors/{doctor_id}/book", status_code=201)
def public_create_slot_booking(
    slug: str,
    doctor_id: str,
    payload: CreateSlotBookingInput,
    request: Request,
    response: Response,
    patient_ctx: PatientAuthContext | None = Depends(optional_patient_session),
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        booking, provisioned_patient, created_session, raw_token, account_created = create_slot_booking(
            db,
            slug=slug,
            doctor_id=doctor_id,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            patient_name_raw=payload.patientName,
            patient_phone_raw=payload.patientPhone,
            patient_email_raw=payload.patientEmail,
            patient_age=payload.patientAge,
            patient_gender=payload.patientGender,
            notes=payload.notes,
            guest_verification_token=payload.guestVerificationToken,
            signed_in_patient=patient_ctx.patient if patient_ctx else None,
            booking_source_hint=payload.bookingSource,
            consent_accepted=payload.consentAccepted,
            metadata=metadata,
        )
    except PatientBookingError as exc:
        return _error_response(exc)

    if created_session is not None and raw_token is not None:
        _set_patient_cookies(
            response,
            request=request,
            raw_token=raw_token,
            csrf_token=created_session.csrf_token,
            remember_me=True,
        )

    body: dict = {
        "booking": booking,
        "message": f"Token {booking['tokenCode']} confirmed.",
    }
    if provisioned_patient is not None:
        body["patient"] = serialize_patient(provisioned_patient)
        body["signedIn"] = True
        body["accountCreated"] = account_created
        if created_session is not None:
            body["csrfToken"] = created_session.csrf_token
            body["sessionExpiresAt"] = (
                created_session.expires_at.isoformat() if created_session.expires_at else None
            )
    return body
