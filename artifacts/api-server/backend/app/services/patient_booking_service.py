import logging
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import case, func, or_, select, update
from sqlalchemy.orm import Session, joinedload, selectinload

from app.config import settings
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    PatientAccount,
    PatientOtpChallenge,
    PatientSession,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.routers.clinic_registration import normalize_email, normalize_phone
from app.security import (
    ClientMetadata,
    constant_time_equals,
    generate_csrf_token,
    generate_session_token,
    hash_session_token,
    patient_otp_send_rate_limiter,
    patient_otp_verify_rate_limiter,
)
from app.services.clinic_quota_service import compute_clinic_booking_lock
from app.services.clinic_trial_service import (
    TRIAL_EXPIRED_PUBLIC_BOOKING_MESSAGE,
    compute_clinic_trial_info,
    is_clinic_trial_expired,
)
from app.services.communication_log_service import record_communication_log
from app.services.messaging_service import check_template_sms_ready
from app.services.notification_jobs import (
    enqueue_direct_template_deliveries,
    enqueue_template_notifications,
)
from app.services.notification_service import (
    BOOKING_SOURCE_LABELS,
    build_portal_url,
    notify_clinic_appointment_booked,
    notify_clinic_appointment_cancelled,
)
from app.services.doctor_name_service import format_doctor
from app.services.token_code_service import allocate_next_token
from app.services.token_qr_service import qr_payload

logger = logging.getLogger("digiq.patient_booking")

VALID_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
DAY_INDEX = {day: idx for idx, day in enumerate(VALID_DAYS)}
IST = timezone(timedelta(hours=5, minutes=30))
DATE_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

OTP_EXPIRY_MINUTES = 10
OTP_MAX_ATTEMPTS = 5
OTP_RESEND_COOLDOWN_SECONDS = 30
GUEST_VERIFICATION_TTL_MINUTES = 20
BASE_BOOKING_HORIZON_DAYS = 30
BOOKING_HORIZON_EXTENSION_DAYS = 15
BOOKING_HORIZON_EXPANSION_THRESHOLD_PERCENT = 70
MAX_DYNAMIC_BOOKING_HORIZON_DAYS = 180
MAX_BOOKING_HORIZON_DAYS = BASE_BOOKING_HORIZON_DAYS
EARLY_ARRIVAL_MINUTES = 10

ACTIVE_CAPACITY_EXCLUDED_STATUSES = ("cancelled",)
WAITING_QUEUE_STATUSES = ("booked", "checked_in", "missed")
ACTIVE_QUEUE_AHEAD_STATUSES = ("booked", "checked_in", "in_consultation", "missed")
BOOKED_ACTIVE_STATUSES = ("booked", "checked_in", "in_consultation")
VISITED_STATUSES = ("completed",)
CANCELLED_OR_MISSED_STATUSES = ("cancelled", "missed", "no_show")
SCHEDULE_TOLERANCE_MINUTES = 4


class PatientBookingError(Exception):
    def __init__(
        self,
        message: str,
        *,
        code: str,
        status_code: int = 400,
        retry_after_seconds: int | None = None,
        remaining_attempts: int | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code
        self.retry_after_seconds = retry_after_seconds
        self.remaining_attempts = remaining_attempts


def _ensure_tz(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return _ensure_tz(dt).isoformat()


def today_ist() -> date:
    return datetime.now(IST).date()


def now_ist_hhmm() -> str:
    return datetime.now(IST).strftime("%H:%M")


def parse_hhmm_to_minutes(hhmm: str) -> int:
    parts = hhmm.strip().split(":")
    if len(parts) != 2:
        raise ValueError(f"Invalid HH:MM time: {hhmm}")
    hours, minutes = int(parts[0]), int(parts[1])
    if not (0 <= hours <= 23 and 0 <= minutes <= 59):
        raise ValueError(f"Invalid HH:MM range: {hhmm}")
    return hours * 60 + minutes


def format_minutes_to_hhmm(total_minutes: int) -> str:
    clamped = max(0, min(total_minutes, 23 * 60 + 59))
    hours, minutes = divmod(clamped, 60)
    return f"{hours:02d}:{minutes:02d}"


def format_hhmm_12h(hhmm: str) -> str:
    try:
        total = parse_hhmm_to_minutes(hhmm)
    except ValueError:
        return hhmm
    hours24, minutes = divmod(total, 60)
    suffix = "PM" if hours24 >= 12 else "AM"
    hours12 = 12 if hours24 % 12 == 0 else hours24 % 12
    return f"{hours12}:{minutes:02d} {suffix}"


def compute_slot_capacity(start_time: str, end_time: str, avg_consultation_minutes: int | None) -> int:
    avg_mins = avg_consultation_minutes if (avg_consultation_minutes and avg_consultation_minutes > 0) else 15
    duration = parse_hhmm_to_minutes(end_time) - parse_hhmm_to_minutes(start_time)
    if duration <= 0 or duration < avg_mins:
        return 0
    return duration // avg_mins


def resolve_slot_online_booking_state(
    slot: ClinicDoctorSlot | None,
    session: QueueSession | None,
) -> dict:
    """Resolve effective online booking state: per-date session override takes precedence over weekly slot default."""
    weekly_enabled = bool(slot.online_booking_enabled) if slot is not None else True
    override = (
        session.online_booking_enabled_override
        if session is not None
        else None
    )
    effective_enabled = weekly_enabled if override is None else bool(override)
    closed_reason = (
        session.online_booking_closed_reason
        if (session is not None and not effective_enabled)
        else None
    )
    updated_at = (
        _iso(session.online_booking_updated_at)
        if session is not None and session.online_booking_updated_at is not None
        else None
    )
    return {
        "onlineBookingEnabled": effective_enabled,
        "onlineBookingWeeklyDefault": weekly_enabled,
        "onlineBookingOverride": override,
        "onlineBookingClosedReason": closed_reason,
        "onlineBookingUpdatedAt": updated_at,
    }


def compute_tentative_and_arrival_times(
    slot_start_time: str,
    queue_position: int,
    avg_consultation_minutes: int | None,
    *,
    current_time_hhmm: str | None = None,
) -> tuple[str, str]:
    avg_mins = avg_consultation_minutes if (avg_consultation_minutes and avg_consultation_minutes > 0) else 15
    start_mins = parse_hhmm_to_minutes(slot_start_time)
    now_mins = parse_hhmm_to_minutes(current_time_hhmm) if current_time_hhmm is not None else None
    base_mins = max(start_mins, now_mins) if now_mins is not None else start_mins
    tentative_mins = base_mins + max(0, queue_position - 1) * avg_mins
    raw_arrival_mins = max(0, tentative_mins - EARLY_ARRIVAL_MINUTES)
    arrival_mins = max(now_mins, raw_arrival_mins) if now_mins is not None else raw_arrival_mins
    return format_minutes_to_hhmm(tentative_mins), format_minutes_to_hhmm(arrival_mins)


def _otp_hash(purpose: str, phone: str, otp: str) -> str:
    return hash_session_token(f"patient-otp:{purpose}:{phone}:{otp}")


def serialize_patient(patient: PatientAccount) -> dict:
    return {
        "id": str(patient.id),
        "phone": patient.phone,
        "fullName": patient.full_name,
        "email": patient.email,
        "gender": patient.gender,
        "age": patient.age,
        "status": patient.status,
        "lastLoginAt": _iso(patient.last_login_at),
        "createdAt": _iso(patient.created_at),
    }


def _send_otp_challenge(
    db: Session,
    *,
    purpose: str,
    raw_phone: str,
    metadata: ClientMetadata,
    owner_name_hint: str | None = None,
) -> dict:
    phone = normalize_phone(raw_phone)
    allowed_ip, retry_ip = patient_otp_send_rate_limiter.check_and_record(f"ip:{metadata.ip_address}:{purpose}")
    if not allowed_ip:
        raise PatientBookingError(
            f"Too many OTP requests. Please try again in {retry_ip} seconds.",
            code="RATE_LIMITED",
            status_code=429,
            retry_after_seconds=retry_ip,
        )
    allowed_phone, retry_phone = patient_otp_send_rate_limiter.check_and_record(f"phone:{phone}:{purpose}")
    if not allowed_phone:
        raise PatientBookingError(
            f"Too many OTP requests for this number. Please try again in {retry_phone} seconds.",
            code="RATE_LIMITED",
            status_code=429,
            retry_after_seconds=retry_phone,
        )

    now = utcnow()
    latest = db.scalar(
        select(PatientOtpChallenge)
        .where(
            PatientOtpChallenge.phone == phone,
            PatientOtpChallenge.purpose == purpose,
        )
        .order_by(PatientOtpChallenge.created_at.desc())
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise PatientBookingError(
                    f"Please wait {wait_seconds} seconds before requesting another OTP.",
                    code="OTP_COOLDOWN",
                    status_code=429,
                    retry_after_seconds=wait_seconds,
                )

    existing_patient = db.scalar(select(PatientAccount).where(PatientAccount.phone == phone))
    if purpose == "patient_login" and existing_patient and existing_patient.status != "active":
        raise PatientBookingError(
            "This patient account is currently suspended. Please contact support.",
            code="ACCOUNT_SUSPENDED",
            status_code=403,
        )

    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge = PatientOtpChallenge(
        purpose=purpose,
        phone=phone,
        otp_hash=_otp_hash(purpose, phone, otp),
        expires_at=now + timedelta(minutes=OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=OTP_MAX_ATTEMPTS,
        ip_address=metadata.ip_address,
    )
    db.add(challenge)
    db.flush()

    template_key = "patient_login_otp" if purpose == "patient_login" else "patient_guest_booking_otp"
    owner_name = (
        (existing_patient.full_name if existing_patient else None)
        or (owner_name_hint.strip() if owner_name_hint and owner_name_hint.strip() else None)
        or phone
    )
    preview_label = (
        f"Patient sign-in OTP requested for {phone}"
        if purpose == "patient_login"
        else f"Guest booking verification OTP requested for {phone}"
    )

    sms_readiness = check_template_sms_ready(db, template_key=template_key)
    sms_queued = False
    if sms_readiness.ready:
        sms_queued = enqueue_direct_template_deliveries(
            [
                {
                    "channel": "sms",
                    "template_key": template_key,
                    "recipient": phone,
                    "variables": {
                        "otp": otp,
                        "expiry_minutes": str(OTP_EXPIRY_MINUTES),
                    },
                    "log": {
                        "owner_name": owner_name,
                        "owner_type": "patient",
                        "message_preview": preview_label,
                        "provider": "KIT API",
                        "default_error": "SMS gateway not configured.",
                    },
                }
            ]
        )

    if not sms_queued:
        sms_reason = sms_readiness.reason if not sms_readiness.ready else "Notification queue is full."
        record_communication_log(
            db,
            channel="sms",
            recipient=phone,
            owner_name=owner_name,
            owner_type="patient",
            template_key=template_key,
            message_preview=preview_label,
            provider="KIT API",
            status="failed",
            error_message=sms_reason or "SMS gateway not configured.",
        )
    else:
        sms_reason = None
    db.commit()

    response: dict = {
        "challengeId": str(challenge.id),
        "phone": phone,
        "accountExists": existing_patient is not None,
        "expiresInSeconds": OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": OTP_RESEND_COOLDOWN_SECONDS,
        "smsSent": sms_queued,
        "smsReason": sms_reason,
        "message": (
            f"A 6-digit OTP has been sent to {phone}."
            if sms_queued
            else f"Verification OTP generated for {phone}."
        ),
    }
    if settings.environment != "production" and not sms_queued:
        logger.info("Dev %s OTP for %s: %s", purpose, phone, otp)
        response["devOtp"] = otp
    return response


def send_patient_login_otp(
    db: Session,
    *,
    raw_phone: str,
    metadata: ClientMetadata,
) -> dict:
    return _send_otp_challenge(
        db,
        purpose="patient_login",
        raw_phone=raw_phone,
        metadata=metadata,
    )


def send_guest_booking_otp(
    db: Session,
    *,
    raw_phone: str,
    patient_name: str | None,
    metadata: ClientMetadata,
) -> dict:
    return _send_otp_challenge(
        db,
        purpose="guest_booking",
        raw_phone=raw_phone,
        metadata=metadata,
        owner_name_hint=patient_name,
    )


def _validate_otp_challenge(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    purpose: str,
    metadata: ClientMetadata,
) -> PatientOtpChallenge:
    allowed_ip, retry_ip = patient_otp_verify_rate_limiter.check_and_record(f"ip:{metadata.ip_address}:{purpose}")
    if not allowed_ip:
        raise PatientBookingError(
            f"Too many verification attempts. Please try again in {retry_ip} seconds.",
            code="RATE_LIMITED",
            status_code=429,
            retry_after_seconds=retry_ip,
        )

    try:
        cid = uuid.UUID(challenge_id.strip())
    except ValueError:
        raise PatientBookingError(
            "Invalid verification challenge.",
            code="INVALID_CHALLENGE",
            status_code=400,
        )

    challenge = db.get(PatientOtpChallenge, cid)
    if challenge is None or challenge.purpose != purpose:
        raise PatientBookingError(
            "Verification challenge not found. Please request a new OTP.",
            code="CHALLENGE_NOT_FOUND",
            status_code=404,
        )

    now = utcnow()
    if challenge.consumed_at is not None:
        raise PatientBookingError(
            "This OTP has already been used. Please request a new OTP.",
            code="OTP_ALREADY_USED",
            status_code=400,
        )

    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is None or expires_at <= now:
        raise PatientBookingError(
            "This OTP has expired. Please request a new OTP.",
            code="OTP_EXPIRED",
            status_code=400,
        )

    if challenge.attempt_count >= challenge.max_attempts:
        raise PatientBookingError(
            "Maximum OTP attempts reached. Please request a new OTP.",
            code="OTP_MAX_ATTEMPTS",
            status_code=429,
        )

    clean_otp = re.sub(r"\D+", "", otp.strip())
    expected = _otp_hash(purpose, challenge.phone, clean_otp)
    if not constant_time_equals(expected, challenge.otp_hash):
        challenge.attempt_count += 1
        db.commit()
        remaining = max(0, challenge.max_attempts - challenge.attempt_count)
        raise PatientBookingError(
            f"Incorrect OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining."
            if remaining > 0
            else "Incorrect OTP. Maximum attempts reached — please request a new OTP.",
            code="OTP_INVALID",
            status_code=400,
            remaining_attempts=remaining,
        )

    return challenge


def _create_patient_session(
    db: Session,
    *,
    patient: PatientAccount,
    remember_me: bool,
    metadata: ClientMetadata,
    now: datetime | None = None,
) -> tuple[PatientSession, str]:
    ts = now or utcnow()
    raw_token = generate_session_token()
    csrf_token = generate_csrf_token()
    expires_at = (
        ts + timedelta(days=settings.session_remember_me_days)
        if remember_me
        else ts + timedelta(hours=settings.session_absolute_timeout_hours)
    )
    session = PatientSession(
        patient_id=patient.id,
        token_hash=hash_session_token(raw_token),
        csrf_token=csrf_token,
        remember_me=remember_me,
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
        device_name=metadata.device_name,
        browser=metadata.browser,
        operating_system=metadata.operating_system,
        expires_at=expires_at,
    )
    db.add(session)
    return session, raw_token


def _link_unlinked_phone_bookings(db: Session, *, patient: PatientAccount) -> None:
    db.execute(
        update(QueueBooking)
        .where(
            QueueBooking.patient_phone == patient.phone,
            QueueBooking.patient_id.is_(None),
        )
        .values(patient_id=patient.id)
    )


def verify_guest_booking_otp(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    metadata: ClientMetadata,
) -> tuple[dict, PatientAccount | None, PatientSession | None, str | None]:
    challenge = _validate_otp_challenge(
        db,
        challenge_id=challenge_id,
        otp=otp,
        purpose="guest_booking",
        metadata=metadata,
    )
    now = utcnow()
    verification_token = generate_session_token()
    challenge.verified_at = now
    challenge.verification_token_hash = hash_session_token(verification_token)
    challenge.verification_expires_at = now + timedelta(minutes=GUEST_VERIFICATION_TTL_MINUTES)

    existing_patient = db.scalar(
        select(PatientAccount).where(PatientAccount.phone == challenge.phone)
    )
    session: PatientSession | None = None
    raw_token: str | None = None
    recognized_patient: PatientAccount | None = None

    if existing_patient is not None and existing_patient.status == "active":
        recognized_patient = existing_patient
        existing_patient.last_login_at = now
        existing_patient.updated_at = now
        _link_unlinked_phone_bookings(db, patient=existing_patient)
        session, raw_token = _create_patient_session(
            db,
            patient=existing_patient,
            remember_me=True,
            metadata=metadata,
            now=now,
        )

    db.commit()
    if recognized_patient is not None:
        db.refresh(recognized_patient)
    if session is not None:
        db.refresh(session)

    payload: dict = {
        "verified": True,
        "phone": challenge.phone,
        "verificationToken": verification_token,
        "expiresInSeconds": GUEST_VERIFICATION_TTL_MINUTES * 60,
        "signedIn": recognized_patient is not None,
        "accountCreated": False,
        "patient": serialize_patient(recognized_patient) if recognized_patient is not None else None,
        "csrfToken": session.csrf_token if session is not None else None,
        "sessionExpiresAt": _iso(session.expires_at) if session is not None else None,
        "message": (
            f"Welcome back, {recognized_patient.full_name}! Mobile verified and signed in."
            if recognized_patient is not None
            else "Mobile number verified. Confirm your booking to finish setting up your DigiQ patient account."
        ),
    }
    return payload, recognized_patient, session, raw_token


def verify_patient_login_otp(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    full_name: str | None,
    email: str | None,
    remember_me: bool,
    consent_accepted: bool = False,
    metadata: ClientMetadata,
) -> tuple[PatientAccount, PatientSession, str]:
    challenge = _validate_otp_challenge(
        db,
        challenge_id=challenge_id,
        otp=otp,
        purpose="patient_login",
        metadata=metadata,
    )
    now = utcnow()
    patient = db.scalar(select(PatientAccount).where(PatientAccount.phone == challenge.phone))
    clean_name = (full_name or "").strip()
    clean_email = normalize_email(email)

    created_new_patient = False
    if patient is None:
        if len(clean_name) < 2:
            raise PatientBookingError(
                "Please enter your full name to create your DigiQ patient account.",
                code="FULL_NAME_REQUIRED",
                status_code=400,
            )
        if not consent_accepted:
            raise PatientBookingError(
                "Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) to create your DigiQ patient account.",
                code="CONSENT_REQUIRED",
                status_code=400,
            )
        patient = PatientAccount(
            phone=challenge.phone,
            full_name=clean_name[:160],
            email=clean_email,
            status="active",
            consent_accepted_at=now,
            last_login_at=now,
        )
        db.add(patient)
        db.flush()
        created_new_patient = True
    else:
        if patient.status != "active":
            raise PatientBookingError(
                "This patient account is currently suspended.",
                code="ACCOUNT_SUSPENDED",
                status_code=403,
            )
        if clean_name and len(clean_name) >= 2:
            patient.full_name = clean_name[:160]
        if clean_email:
            patient.email = clean_email
        patient.last_login_at = now
        patient.updated_at = now

    challenge.verified_at = now
    challenge.consumed_at = now

    _link_unlinked_phone_bookings(db, patient=patient)
    session, raw_token = _create_patient_session(
        db,
        patient=patient,
        remember_me=remember_me,
        metadata=metadata,
        now=now,
    )
    db.commit()
    db.refresh(patient)
    db.refresh(session)

    if created_new_patient:
        # Only primitive values cross the thread boundary; deliveries own their sessions.
        enqueue_template_notifications(
            [
                {
                    "template_key": "patient_registration_welcome",
                    "owner_type": "patient",
                    "owner_name": patient.full_name,
                    "to_email": patient.email,
                    "to_phone": patient.phone,
                    "variables": {
                        "patient_name": patient.full_name,
                        "portal_url": build_portal_url("/my-tokens"),
                    },
                }
            ]
        )
    return patient, session, raw_token


def validate_patient_session_token(
    db: Session,
    raw_token: str | None,
) -> tuple[PatientSession, PatientAccount] | None:
    if not raw_token:
        return None
    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(PatientSession)
        .options(joinedload(PatientSession.patient))
        .where(PatientSession.token_hash == token_hash)
    )
    if session is None or session.revoked_at is not None:
        return None
    now = utcnow()
    expires_at = _ensure_tz(session.expires_at)
    if expires_at is None or expires_at <= now:
        return None
    patient = session.patient
    if patient is None or patient.status != "active":
        return None
    session.last_seen_at = now
    db.commit()
    return session, patient


def revoke_patient_session(db: Session, session: PatientSession) -> None:
    session.revoked_at = utcnow()
    db.commit()


ALLOWED_PATIENT_GENDERS: dict[str, str] = {
    "female": "Female",
    "male": "Male",
    "other": "Other",
}


def update_patient_profile(
    db: Session,
    *,
    patient: PatientAccount,
    full_name: str | None = None,
    update_full_name: bool = False,
    email: str | None = None,
    update_email: bool = False,
    age: int | None = None,
    update_age: bool = False,
    gender: str | None = None,
    update_gender: bool = False,
) -> dict:
    changed = False

    if update_full_name:
        clean_name = (full_name or "").strip()
        if len(clean_name) < 2:
            raise PatientBookingError(
                "Please enter your full name (at least 2 characters).",
                code="FULL_NAME_INVALID",
                status_code=400,
            )
        if len(clean_name) > 160:
            raise PatientBookingError(
                "Full name must be 160 characters or fewer.",
                code="FULL_NAME_TOO_LONG",
                status_code=400,
            )
        if patient.full_name != clean_name:
            patient.full_name = clean_name
            changed = True

    if update_email:
        raw_email = (email or "").strip() if email is not None else ""
        if not raw_email:
            clean_email = None
        else:
            if len(raw_email) > 255:
                raise PatientBookingError(
                    "Email address must be 255 characters or fewer.",
                    code="INVALID_EMAIL",
                    status_code=400,
                )
            try:
                clean_email = normalize_email(raw_email)
            except HTTPException:
                raise PatientBookingError(
                    "Please enter a valid email address.",
                    code="INVALID_EMAIL",
                    status_code=400,
                )
        if patient.email != clean_email:
            patient.email = clean_email
            changed = True

    if update_age:
        if age is None:
            clean_age = None
        else:
            if isinstance(age, bool) or not isinstance(age, int) or age < 0 or age > 120:
                raise PatientBookingError(
                    "Age must be a whole number between 0 and 120.",
                    code="INVALID_AGE",
                    status_code=400,
                )
            clean_age = age
        if patient.age != clean_age:
            patient.age = clean_age
            changed = True

    if update_gender:
        raw_gender = (gender or "").strip() if gender is not None else ""
        if not raw_gender:
            clean_gender = None
        else:
            normalized = ALLOWED_PATIENT_GENDERS.get(raw_gender.lower())
            if normalized is None:
                raise PatientBookingError(
                    "Please select a valid gender option (Female, Male, or Other).",
                    code="INVALID_GENDER",
                    status_code=400,
                )
            clean_gender = normalized
        if patient.gender != clean_gender:
            patient.gender = clean_gender
            changed = True

    if changed:
        patient.updated_at = utcnow()
        db.commit()
        db.refresh(patient)

    return serialize_patient(patient)


# ---------------------------------------------------------------------------
# Public 30-Day Availability & Atomic Slot Booking
# ---------------------------------------------------------------------------


def _doctor_eager_options():
    return (
        selectinload(ClinicDoctor.slots).joinedload(ClinicDoctorSlot.room),
        selectinload(ClinicDoctor.unavailabilities),
        selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
        joinedload(ClinicDoctor.branch),
    )


def _serialize_branch_public(branch: ClinicBranch) -> dict:
    return {
        "id": str(branch.id),
        "branchName": branch.branch_name,
        "branchCode": branch.branch_code,
        "phone": branch.phone,
        "city": branch.city,
        "state": branch.state,
        "pincode": branch.pincode,
        "addressLine1": branch.address_line_1,
        "addressLine2": branch.address_line_2,
        "isPrimary": branch.is_primary,
    }


def _resolve_doctor_and_branch(
    db: Session,
    *,
    slug: str,
    doctor_id: str,
    branch_id_raw: str | None,
    lock_doctor: bool = False,
) -> tuple[ClinicRegistration, ClinicDoctor, ClinicBranch | None, list[ClinicBranch], uuid.UUID | None]:
    clinic = db.scalar(
        select(ClinicRegistration).where(
            ClinicRegistration.slug == slug.strip().lower(),
            ClinicRegistration.status == "active",
        )
    )
    if clinic is None:
        raise PatientBookingError("Clinic not found.", code="CLINIC_NOT_FOUND", status_code=404)

    try:
        d_uuid = uuid.UUID(doctor_id.strip())
    except ValueError:
        raise PatientBookingError("Invalid doctor ID.", code="INVALID_DOCTOR_ID", status_code=400)

    if lock_doctor:
        # Acquire a row-level lock on the doctor row to serialize concurrent slot bookings
        locked = db.scalar(
            select(ClinicDoctor.id)
            .where(
                ClinicDoctor.id == d_uuid,
                ClinicDoctor.clinic_id == clinic.id,
                ClinicDoctor.status == "active",
            )
            .with_for_update()
        )
        if locked is None:
            raise PatientBookingError(
                "Doctor not found at this clinic.",
                code="DOCTOR_NOT_FOUND",
                status_code=404,
            )

    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(
            ClinicDoctor.id == d_uuid,
            ClinicDoctor.clinic_id == clinic.id,
            ClinicDoctor.status == "active",
        )
    )
    if doctor is None:
        raise PatientBookingError(
            "Doctor not found at this clinic.",
            code="DOCTOR_NOT_FOUND",
            status_code=404,
        )

    active_mappings = [
        m
        for m in (doctor.branch_mappings or [])
        if m.status == "active" and m.branch is not None and m.branch.status == "active"
    ]
    mapped_branches = [m.branch for m in active_mappings if m.branch is not None]

    selected_mapping: ClinicDoctorBranchMapping | None = None
    if branch_id_raw:
        try:
            b_uuid = uuid.UUID(branch_id_raw.strip())
        except ValueError:
            raise PatientBookingError("Invalid clinic branch ID.", code="INVALID_BRANCH_ID", status_code=400)
        selected_mapping = next((m for m in active_mappings if m.branch_id == b_uuid), None)
        if selected_mapping is None and active_mappings:
            raise PatientBookingError(
                "Doctor is not mapped to the selected clinic branch.",
                code="BRANCH_NOT_MAPPED",
                status_code=404,
            )
    elif active_mappings:
        selected_mapping = next(
            (m for m in active_mappings if m.branch and m.branch.is_primary),
            active_mappings[0],
        )

    selected_branch = selected_mapping.branch if selected_mapping else doctor.branch
    scope_branch_id = selected_mapping.branch_id if selected_mapping else None
    return clinic, doctor, selected_branch, mapped_branches, scope_branch_id


def _compute_dynamic_booking_horizon(
    db: Session,
    *,
    doctor: ClinicDoctor,
    scope_branch_id: uuid.UUID | None,
    start_date: date,
    current_hhmm: str,
) -> dict:
    """
    Compute the effective booking horizon for a doctor (and branch scope).

    Starts at BASE_BOOKING_HORIZON_DAYS (today through today + 30 days) and
    repeatedly opens BOOKING_HORIZON_EXTENSION_DAYS (+15 days) whenever at least
    BOOKING_HORIZON_EXPANSION_THRESHOLD_PERCENT (70%) of active scheduled slot
    capacity in the currently shown window is booked, up to
    MAX_DYNAMIC_BOOKING_HORIZON_DAYS.
    """
    raw_slots = list(doctor.slots or [])
    if scope_branch_id is not None:
        raw_slots = [s for s in raw_slots if s.branch_id == scope_branch_id]
    else:
        raw_slots = [s for s in raw_slots if s.branch_id is None]
    sorted_slots = sorted(
        raw_slots,
        key=lambda s: (DAY_INDEX.get(s.day_of_week, 99), s.start_time, s.display_order),
    )

    slots_by_dow: dict[str, list[ClinicDoctorSlot]] = {}
    for s in sorted_slots:
        slots_by_dow.setdefault(s.day_of_week, []).append(s)

    raw_unavails = list(doctor.unavailabilities or [])
    if scope_branch_id is not None:
        raw_unavails = [u for u in raw_unavails if u.branch_id == scope_branch_id]
    else:
        raw_unavails = [u for u in raw_unavails if u.branch_id is None]

    avg_mins = (
        doctor.avg_consultation_minutes
        if (doctor.avg_consultation_minutes and doctor.avg_consultation_minutes > 0)
        else 15
    )

    booked_counts: dict[tuple[date, str, str], int] = {}
    active_ahead_counts: dict[tuple[date, str, str], int] = {}
    sessions_by_key: dict[tuple[date, str, str], QueueSession] = {}
    unavails_by_date: dict[date, list[ClinicDoctorUnavailability]] = {}

    def _load_range(range_start: date, range_end: date) -> None:
        for u in raw_unavails:
            if range_start <= u.unavailable_date <= range_end:
                unavails_by_date.setdefault(u.unavailable_date, []).append(u)

        booking_query = (
            select(
                QueueBooking.booking_date,
                QueueBooking.slot_start_time,
                QueueBooking.slot_end_time,
                func.count(QueueBooking.id),
                func.sum(
                    case(
                        (QueueBooking.status.in_(ACTIVE_QUEUE_AHEAD_STATUSES), 1),
                        else_=0,
                    )
                ),
            )
            .where(
                QueueBooking.doctor_id == doctor.id,
                QueueBooking.booking_date >= range_start,
                QueueBooking.booking_date <= range_end,
                QueueBooking.status.notin_(ACTIVE_CAPACITY_EXCLUDED_STATUSES),
            )
            .group_by(
                QueueBooking.booking_date,
                QueueBooking.slot_start_time,
                QueueBooking.slot_end_time,
            )
        )
        if scope_branch_id is not None:
            booking_query = booking_query.where(QueueBooking.branch_id == scope_branch_id)
        else:
            booking_query = booking_query.where(QueueBooking.branch_id.is_(None))

        for row in db.execute(booking_query).all():
            key = (row[0], row[1], row[2])
            booked_counts[key] = int(row[3])
            active_ahead_counts[key] = int(row[4] or 0)

        session_query = (
            select(QueueSession)
            .options(joinedload(QueueSession.room))
            .where(
                QueueSession.doctor_id == doctor.id,
                QueueSession.queue_date >= range_start,
                QueueSession.queue_date <= range_end,
            )
        )
        if scope_branch_id is not None:
            session_query = session_query.where(QueueSession.branch_id == scope_branch_id)
        else:
            session_query = session_query.where(QueueSession.branch_id.is_(None))

        for qs in db.scalars(session_query).all():
            sessions_by_key[(qs.queue_date, qs.slot_start_time, qs.slot_end_time)] = qs

    horizon_days = BASE_BOOKING_HORIZON_DAYS
    loaded_through_offset = -1
    total_active_capacity = 0
    total_active_booked = 0

    while True:
        chunk_start_offset = loaded_through_offset + 1
        chunk_end_offset = horizon_days
        if chunk_start_offset <= chunk_end_offset:
            _load_range(
                start_date + timedelta(days=chunk_start_offset),
                start_date + timedelta(days=chunk_end_offset),
            )
            for offset in range(chunk_start_offset, chunk_end_offset + 1):
                d = start_date + timedelta(days=offset)
                dow = VALID_DAYS[d.weekday()]
                day_slots = slots_by_dow.get(dow, [])
                if not day_slots:
                    continue
                day_unavails = unavails_by_date.get(d, [])
                full_day_entry = next((u for u in day_unavails if u.is_full_day), None)
                if full_day_entry is not None:
                    continue
                slot_unavail_ids = {
                    u.slot_id for u in day_unavails if not u.is_full_day and u.slot_id
                }
                for s in day_slots:
                    if s.id in slot_unavail_ids:
                        continue
                    if offset == 0 and s.end_time <= current_hhmm:
                        continue
                    qs = sessions_by_key.get((d, s.start_time, s.end_time))
                    if qs is not None and qs.status in ("stopped", "ended"):
                        continue
                    if not resolve_slot_online_booking_state(s, qs)["onlineBookingEnabled"]:
                        continue
                    total_spots = compute_slot_capacity(s.start_time, s.end_time, avg_mins)
                    if total_spots <= 0:
                        continue
                    booked_spots = booked_counts.get((d, s.start_time, s.end_time), 0)
                    total_active_capacity += total_spots
                    total_active_booked += min(booked_spots, total_spots)
            loaded_through_offset = chunk_end_offset

        if (
            total_active_capacity > 0
            and total_active_booked * 100
            >= total_active_capacity * BOOKING_HORIZON_EXPANSION_THRESHOLD_PERCENT
            and horizon_days < MAX_DYNAMIC_BOOKING_HORIZON_DAYS
        ):
            horizon_days = min(
                horizon_days + BOOKING_HORIZON_EXTENSION_DAYS,
                MAX_DYNAMIC_BOOKING_HORIZON_DAYS,
            )
            continue
        break

    occupancy_percent = (
        round((total_active_booked / total_active_capacity) * 100, 1)
        if total_active_capacity > 0
        else 0.0
    )
    extended_days = max(0, horizon_days - BASE_BOOKING_HORIZON_DAYS)
    return {
        "horizon_days": horizon_days,
        "base_horizon_days": BASE_BOOKING_HORIZON_DAYS,
        "extended_days": extended_days,
        "is_extended": extended_days > 0,
        "occupancy_percent": occupancy_percent,
        "active_booked": total_active_booked,
        "active_capacity": total_active_capacity,
        "sorted_slots": sorted_slots,
        "avg_mins": avg_mins,
        "booked_counts": booked_counts,
        "active_ahead_counts": active_ahead_counts,
        "sessions_by_key": sessions_by_key,
        "unavails_by_date": unavails_by_date,
    }


def get_doctor_booking_availability(
    db: Session,
    *,
    slug: str,
    doctor_id: str,
    branch_id_raw: str | None = None,
    days_count: int | None = None,
) -> dict:
    clinic, doctor, selected_branch, mapped_branches, scope_branch_id = _resolve_doctor_and_branch(
        db,
        slug=slug,
        doctor_id=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=False,
    )
    trial_info = compute_clinic_trial_info(clinic)
    booking_lock = compute_clinic_booking_lock(db, clinic)
    is_booking_locked = bool(booking_lock["bookingLocked"])

    start_date = today_ist()
    current_hhmm = now_ist_hhmm()
    horizon_state = _compute_dynamic_booking_horizon(
        db,
        doctor=doctor,
        scope_branch_id=scope_branch_id,
        start_date=start_date,
        current_hhmm=current_hhmm,
    )

    effective_horizon_days = horizon_state["horizon_days"]
    if days_count is None:
        resolved_days_count = effective_horizon_days + 1
    else:
        resolved_days_count = max(1, min(days_count, effective_horizon_days + 1))

    end_date = start_date + timedelta(days=resolved_days_count - 1)
    sorted_slots = horizon_state["sorted_slots"]
    avg_mins = horizon_state["avg_mins"]
    unavails_by_date = horizon_state["unavails_by_date"]
    booked_counts = horizon_state["booked_counts"]
    active_ahead_counts = horizon_state["active_ahead_counts"]
    sessions_by_key = horizon_state["sessions_by_key"]

    days_out: list[dict] = []
    for offset in range(resolved_days_count):
        d = start_date + timedelta(days=offset)
        dow = VALID_DAYS[d.weekday()]
        day_slots = [s for s in sorted_slots if s.day_of_week == dow]
        day_unavails = unavails_by_date.get(d, [])
        full_day_entry = next((u for u in day_unavails if u.is_full_day), None)
        slot_unavail_map = {
            u.slot_id: u for u in day_unavails if not u.is_full_day and u.slot_id
        }

        serialized_slots: list[dict] = []
        total_day_remaining = 0
        bookable_slot_count = 0

        for s in day_slots:
            slot_u = slot_unavail_map.get(s.id)
            is_unavail = bool(full_day_entry or slot_u)
            is_past = (offset == 0) and (s.end_time <= current_hhmm)
            qs = sessions_by_key.get((d, s.start_time, s.end_time))
            queue_status = qs.status if qs else "active"
            queue_status_reason = qs.status_reason if qs else None
            is_queue_blocked = queue_status in ("stopped", "ended")
            ob_state = resolve_slot_online_booking_state(s, qs)
            is_online_booking_closed = not ob_state["onlineBookingEnabled"]
            online_booking_closed_reason = ob_state["onlineBookingClosedReason"]
            total_spots = compute_slot_capacity(s.start_time, s.end_time, avg_mins)
            booked_spots = booked_counts.get((d, s.start_time, s.end_time), 0)
            remaining_spots = max(0, total_spots - booked_spots)
            is_full = total_spots <= 0 or remaining_spots <= 0
            is_bookable = (
                (not is_booking_locked)
                and (not is_unavail)
                and (not is_past)
                and (not is_full)
                and (not is_queue_blocked)
                and (not is_online_booking_closed)
            )
            if is_bookable:
                bookable_slot_count += 1
                total_day_remaining += remaining_spots

            slot_current_hhmm = current_hhmm if offset == 0 else None
            is_mid_slot_today = (
                slot_current_hhmm is not None
                and parse_hhmm_to_minutes(slot_current_hhmm) > parse_hhmm_to_minutes(s.start_time)
            )
            if is_mid_slot_today:
                active_ahead = active_ahead_counts.get((d, s.start_time, s.end_time), 0)
                next_pos = active_ahead + 1
            else:
                next_pos = booked_spots + 1
            next_tentative, next_arrival = compute_tentative_and_arrival_times(
                s.start_time,
                next_pos,
                avg_mins,
                current_time_hhmm=slot_current_hhmm,
            )
            effective_room = qs.room if qs is not None else s.room
            serialized_slots.append(
                {
                    "id": str(s.id),
                    "dayOfWeek": s.day_of_week,
                    "startTime": s.start_time,
                    "endTime": s.end_time,
                    "label": s.label,
                    "roomId": str(effective_room.id) if effective_room else None,
                    "roomName": effective_room.room_name if effective_room else None,
                    "roomCode": effective_room.room_code if effective_room else None,
                    "floorOrWing": effective_room.floor_or_wing if effective_room else None,
                    "totalSpots": total_spots,
                    "bookedSpots": booked_spots,
                    "remainingSpots": remaining_spots,
                    "isFull": is_full,
                    "isPast": is_past,
                    "isUnavailable": is_unavail or is_queue_blocked,
                    "unavailabilityReason": (
                        full_day_entry.reason
                        if full_day_entry
                        else (
                            slot_u.reason
                            if slot_u
                            else (
                                queue_status_reason or f"Queue {queue_status} by clinic"
                                if is_queue_blocked
                                else None
                            )
                        )
                    ),
                    "queueStatus": queue_status,
                    "queueStatusReason": queue_status_reason,
                    "onlineBookingEnabled": ob_state["onlineBookingEnabled"],
                    "isOnlineBookingClosed": is_online_booking_closed,
                    "onlineBookingClosedReason": online_booking_closed_reason,
                    "isBookable": is_bookable,
                    "nextTentativeTime": next_tentative if is_bookable else None,
                    "nextRecommendedArrivalTime": next_arrival if is_bookable else None,
                }
            )

        is_working = bool(day_slots)
        days_out.append(
            {
                "date": d.isoformat(),
                "dayOfWeek": dow,
                "isToday": offset == 0,
                "isWorkingDay": is_working,
                "isFullDayUnavailable": bool(full_day_entry),
                "unavailabilityReason": full_day_entry.reason if full_day_entry else None,
                "hasBookableSlots": bookable_slot_count > 0,
                "totalRemainingSpots": total_day_remaining,
                "slots": serialized_slots,
            }
        )

    return {
        "clinic": {
            "id": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "city": clinic.city,
            "state": clinic.state,
            "pincode": clinic.pincode,
            "addressLine1": clinic.address_line_1,
            "addressLine2": clinic.address_line_2,
            "trial": trial_info,
        },
        "trial": trial_info,
        "bookingLock": booking_lock,
        "bookingLocked": bool(booking_lock["bookingLocked"]),
        "bookingLockReason": booking_lock["reason"],
        "bookingLockTitle": booking_lock["title"],
        "bookingLockedMessage": booking_lock["publicMessage"] if booking_lock["bookingLocked"] else None,
        "branch": _serialize_branch_public(selected_branch) if selected_branch else None,
        "mappedBranches": [_serialize_branch_public(b) for b in mapped_branches],
        "doctor": {
            "id": str(doctor.id),
            "salutation": doctor.salutation,
            "fullName": doctor.full_name,
            "displayName": format_doctor(doctor),
            "specialization": doctor.specialization,
            "qualification": doctor.qualification,
            "consultationFee": doctor.consultation_fee,
            "avgConsultationMinutes": avg_mins,
        },
        "dateRange": {
            "startDate": start_date.isoformat(),
            "endDate": end_date.isoformat(),
            "maxHorizonDays": effective_horizon_days,
            "baseHorizonDays": horizon_state["base_horizon_days"],
            "extensionIncrementDays": BOOKING_HORIZON_EXTENSION_DAYS,
            "expansionThresholdPercent": BOOKING_HORIZON_EXPANSION_THRESHOLD_PERCENT,
            "extendedDays": horizon_state["extended_days"],
            "isExtended": horizon_state["is_extended"],
            "occupancyPercent": horizon_state["occupancy_percent"],
            "activeBookedSpots": horizon_state["active_booked"],
            "activeCapacitySpots": horizon_state["active_capacity"],
        },
        "days": days_out,
    }


def compute_live_queue_metrics(
    booking: QueueBooking,
    *,
    slot_peers: list[QueueBooking],
    queue_session: QueueSession | None = None,
    now_dt: datetime | None = None,
) -> dict:
    """Compute consistent waiting-ahead count, live ETA, updated arrival time, and schedule delay/early status."""
    now_ist = (now_dt.astimezone(IST) if now_dt is not None else datetime.now(IST))
    today = now_ist.date()

    session_started_at = _ensure_tz(getattr(queue_session, "started_at", None)) if queue_session else None
    queue_started_at_iso = _iso(session_started_at) if session_started_at is not None else None
    queue_started_at_display: str | None = None
    late_start_minutes: int | None = None
    if session_started_at is not None:
        started_ist = session_started_at.astimezone(IST)
        queue_started_at_display = format_hhmm_12h(f"{started_ist.hour:02d}:{started_ist.minute:02d}")
        try:
            s_mins = parse_hhmm_to_minutes(booking.slot_start_time)
            scheduled_dt = datetime(
                booking.booking_date.year,
                booking.booking_date.month,
                booking.booking_date.day,
                s_mins // 60,
                s_mins % 60,
                tzinfo=IST,
            )
            late_start_minutes = max(0, int((started_ist - scheduled_dt).total_seconds() // 60))
        except (ValueError, TypeError):
            late_start_minutes = None

    if booking.status not in ACTIVE_QUEUE_AHEAD_STATUSES or booking.booking_date < today:
        return {
            "patientsAhead": None,
            "currentlyServingToken": None,
            "liveEstimatedTime": None,
            "liveEstimatedTimeDisplay": None,
            "liveRecommendedArrivalTime": None,
            "liveRecommendedArrivalTimeDisplay": None,
            "estimatedWaitMinutes": None,
            "delayMinutes": None,
            "scheduleStatus": None,
            "scheduleStatusLabel": None,
            "queueStarted": bool(session_started_at is not None),
            "queueStartedAt": queue_started_at_iso,
            "queueStartedAtDisplay": queue_started_at_display,
            "lateStartMinutes": late_start_minutes,
        }

    waiting_peers = sorted(
        [p for p in slot_peers if p.status in WAITING_QUEUE_STATUSES],
        key=lambda p: (p.queue_position, p.token_number),
    )
    serving = next((p for p in slot_peers if p.status == "in_consultation"), None)
    currently_serving_token = serving.token_code if serving else None

    if booking.status == "in_consultation":
        patients_ahead = 0
    else:
        patients_ahead = sum(
            1
            for p in waiting_peers
            if (p.queue_position, p.token_number) < (booking.queue_position, booking.token_number)
        )

    avg_mins = (
        booking.avg_consultation_minutes
        if (booking.avg_consultation_minutes and booking.avg_consultation_minutes > 0)
        else 15
    )

    tentative_mins = parse_hhmm_to_minutes(booking.tentative_time)
    default_arrival_hhmm = getattr(booking, "recommended_arrival_time", None) or format_minutes_to_hhmm(
        max(0, tentative_mins - EARLY_ARRIVAL_MINUTES)
    )

    # Future date (not today): scheduled, not yet live
    if booking.booking_date > today:
        return {
            "patientsAhead": patients_ahead,
            "currentlyServingToken": currently_serving_token,
            "liveEstimatedTime": booking.tentative_time,
            "liveEstimatedTimeDisplay": format_hhmm_12h(booking.tentative_time),
            "liveRecommendedArrivalTime": default_arrival_hhmm,
            "liveRecommendedArrivalTimeDisplay": format_hhmm_12h(default_arrival_hhmm),
            "estimatedWaitMinutes": None,
            "delayMinutes": 0,
            "scheduleStatus": "not_started",
            "scheduleStatusLabel": "Scheduled",
            "queueStarted": False,
            "queueStartedAt": None,
            "queueStartedAtDisplay": None,
            "lateStartMinutes": None,
        }

    # Today's active appointment
    now_mins = now_ist.hour * 60 + now_ist.minute
    slot_start_mins = parse_hhmm_to_minutes(booking.slot_start_time)
    session_status = getattr(queue_session, "status", None) or "active"

    has_completed = any(p.status == "completed" for p in slot_peers)
    opd_started = (session_started_at is not None) or (serving is not None) or has_completed

    if booking.status == "in_consultation":
        started_at = _ensure_tz(booking.consultation_started_at or booking.called_at)
        if started_at is not None:
            started_ist = started_at.astimezone(IST)
            live_est_mins = started_ist.hour * 60 + started_ist.minute
        else:
            live_est_mins = now_mins
        delta = live_est_mins - tentative_mins
        live_hhmm = format_minutes_to_hhmm(live_est_mins)
        live_arrival_hhmm = format_minutes_to_hhmm(max(0, live_est_mins - EARLY_ARRIVAL_MINUTES))
        return {
            "patientsAhead": 0,
            "currentlyServingToken": booking.token_code,
            "liveEstimatedTime": live_hhmm,
            "liveEstimatedTimeDisplay": format_hhmm_12h(live_hhmm),
            "liveRecommendedArrivalTime": live_arrival_hhmm,
            "liveRecommendedArrivalTimeDisplay": format_hhmm_12h(live_arrival_hhmm),
            "estimatedWaitMinutes": 0,
            "delayMinutes": delta,
            "scheduleStatus": "in_consultation",
            "scheduleStatusLabel": "In Consultation",
            "queueStarted": True,
            "queueStartedAt": queue_started_at_iso,
            "queueStartedAtDisplay": queue_started_at_display,
            "lateStartMinutes": late_start_minutes,
        }

    if session_status == "ended":
        return {
            "patientsAhead": patients_ahead,
            "currentlyServingToken": currently_serving_token,
            "liveEstimatedTime": None,
            "liveEstimatedTimeDisplay": None,
            "liveRecommendedArrivalTime": None,
            "liveRecommendedArrivalTimeDisplay": None,
            "estimatedWaitMinutes": None,
            "delayMinutes": None,
            "scheduleStatus": "ended",
            "scheduleStatusLabel": "Queue Ended",
            "queueStarted": opd_started,
            "queueStartedAt": queue_started_at_iso,
            "queueStartedAtDisplay": queue_started_at_display,
            "lateStartMinutes": late_start_minutes,
        }

    if session_status == "stopped":
        return {
            "patientsAhead": patients_ahead,
            "currentlyServingToken": currently_serving_token,
            "liveEstimatedTime": None,
            "liveEstimatedTimeDisplay": None,
            "liveRecommendedArrivalTime": None,
            "liveRecommendedArrivalTimeDisplay": None,
            "estimatedWaitMinutes": None,
            "delayMinutes": None,
            "scheduleStatus": "stopped",
            "scheduleStatusLabel": "Queue Stopped",
            "queueStarted": opd_started,
            "queueStartedAt": queue_started_at_iso,
            "queueStartedAtDisplay": queue_started_at_display,
            "lateStartMinutes": late_start_minutes,
        }

    if session_status == "paused":
        remaining_current = 0
        if serving is not None:
            started_at = _ensure_tz(serving.consultation_started_at or serving.called_at)
            if started_at is not None:
                elapsed = max(0, int((now_ist - started_at.astimezone(IST)).total_seconds() // 60))
                remaining_current = max(min(2, avg_mins), avg_mins - elapsed)
            else:
                remaining_current = avg_mins
        wait_mins = remaining_current + patients_ahead * avg_mins
        live_est_mins = max(now_mins, slot_start_mins) + wait_mins
        delta = live_est_mins - tentative_mins
        live_hhmm = format_minutes_to_hhmm(live_est_mins)
        live_arrival_hhmm = format_minutes_to_hhmm(max(0, live_est_mins - EARLY_ARRIVAL_MINUTES))
        return {
            "patientsAhead": patients_ahead,
            "currentlyServingToken": currently_serving_token,
            "liveEstimatedTime": live_hhmm,
            "liveEstimatedTimeDisplay": format_hhmm_12h(live_hhmm),
            "liveRecommendedArrivalTime": live_arrival_hhmm,
            "liveRecommendedArrivalTimeDisplay": format_hhmm_12h(live_arrival_hhmm),
            "estimatedWaitMinutes": wait_mins,
            "delayMinutes": delta,
            "scheduleStatus": "paused",
            "scheduleStatusLabel": "Queue Paused",
            "queueStarted": opd_started,
            "queueStartedAt": queue_started_at_iso,
            "queueStartedAtDisplay": queue_started_at_display,
            "lateStartMinutes": late_start_minutes,
        }

    if not opd_started:
        if now_mins < slot_start_mins:
            live_hhmm = booking.tentative_time
            live_arrival_hhmm = format_minutes_to_hhmm(max(0, tentative_mins - EARLY_ARRIVAL_MINUTES))
            return {
                "patientsAhead": patients_ahead,
                "currentlyServingToken": currently_serving_token,
                "liveEstimatedTime": live_hhmm,
                "liveEstimatedTimeDisplay": format_hhmm_12h(live_hhmm),
                "liveRecommendedArrivalTime": live_arrival_hhmm,
                "liveRecommendedArrivalTimeDisplay": format_hhmm_12h(live_arrival_hhmm),
                "estimatedWaitMinutes": max(0, tentative_mins - now_mins),
                "delayMinutes": 0,
                "scheduleStatus": "not_started",
                "scheduleStatusLabel": "Not Started",
                "queueStarted": False,
                "queueStartedAt": None,
                "queueStartedAtDisplay": None,
                "lateStartMinutes": None,
            }
        # Scheduled slot start time has passed, but clinic has not started the queue yet
        wait_mins = patients_ahead * avg_mins
        live_est_mins = max(now_mins + wait_mins, tentative_mins)
        delta = live_est_mins - tentative_mins
        live_hhmm = format_minutes_to_hhmm(live_est_mins)
        live_arrival_hhmm = format_minutes_to_hhmm(max(0, live_est_mins - EARLY_ARRIVAL_MINUTES))
        label = (
            f"Not Started · Delayed ~{delta} min"
            if delta > SCHEDULE_TOLERANCE_MINUTES
            else "Not Started"
        )
        return {
            "patientsAhead": patients_ahead,
            "currentlyServingToken": currently_serving_token,
            "liveEstimatedTime": live_hhmm,
            "liveEstimatedTimeDisplay": format_hhmm_12h(live_hhmm),
            "liveRecommendedArrivalTime": live_arrival_hhmm,
            "liveRecommendedArrivalTimeDisplay": format_hhmm_12h(live_arrival_hhmm),
            "estimatedWaitMinutes": max(0, live_est_mins - now_mins),
            "delayMinutes": delta,
            "scheduleStatus": "not_started",
            "scheduleStatusLabel": label,
            "queueStarted": False,
            "queueStartedAt": None,
            "queueStartedAtDisplay": None,
            "lateStartMinutes": None,
        }

    # Live running slot (queue explicitly started or doctor already seeing patients)
    if serving is not None:
        started_at = _ensure_tz(serving.consultation_started_at or serving.called_at)
        if started_at is not None:
            elapsed = max(0, int((now_ist - started_at.astimezone(IST)).total_seconds() // 60))
            remaining_current = max(min(2, avg_mins), avg_mins - elapsed)
        else:
            remaining_current = avg_mins
    else:
        remaining_current = 0

    wait_mins = remaining_current + patients_ahead * avg_mins
    live_est_mins = now_mins + wait_mins
    delta = live_est_mins - tentative_mins
    live_hhmm = format_minutes_to_hhmm(live_est_mins)
    live_arrival_hhmm = format_minutes_to_hhmm(max(0, live_est_mins - EARLY_ARRIVAL_MINUTES))

    if delta > SCHEDULE_TOLERANCE_MINUTES:
        schedule_status = "delayed"
        schedule_status_label = f"Delayed by ~{delta} min"
    elif delta < -SCHEDULE_TOLERANCE_MINUTES:
        schedule_status = "early"
        schedule_status_label = f"Running ~{abs(delta)} min early"
    else:
        schedule_status = "on_time"
        schedule_status_label = "On Time"

    return {
        "patientsAhead": patients_ahead,
        "currentlyServingToken": currently_serving_token,
        "liveEstimatedTime": live_hhmm,
        "liveEstimatedTimeDisplay": format_hhmm_12h(live_hhmm),
        "liveRecommendedArrivalTime": live_arrival_hhmm,
        "liveRecommendedArrivalTimeDisplay": format_hhmm_12h(live_arrival_hhmm),
        "estimatedWaitMinutes": wait_mins,
        "delayMinutes": delta,
        "scheduleStatus": schedule_status,
        "scheduleStatusLabel": schedule_status_label,
        "queueStarted": True,
        "queueStartedAt": queue_started_at_iso,
        "queueStartedAtDisplay": queue_started_at_display,
        "lateStartMinutes": late_start_minutes,
    }


def serialize_booking(
    booking: QueueBooking,
    *,
    patients_ahead: int | None = None,
    currently_serving_token: str | None = None,
    remaining_spots_after_booking: int | None = None,
    queue_session: QueueSession | None = None,
    live_metrics: dict | None = None,
) -> dict:
    today = today_ist()
    clinic = booking.clinic
    branch = booking.branch
    doctor = booking.doctor
    tentative_12h = format_hhmm_12h(booking.tentative_time)
    arrival_12h = format_hhmm_12h(booking.recommended_arrival_time)

    slot_obj = getattr(booking, "slot", None)
    if queue_session is not None and booking.status in ("booked", "checked_in", "in_consultation", "missed"):
        room_obj = getattr(booking, "room", None) or getattr(queue_session, "room", None)
        resolved_room_name = booking.room_name or (room_obj.room_name if room_obj else None)
        resolved_room_id = str(booking.room_id) if booking.room_id else (str(room_obj.id) if room_obj else None)
    else:
        room_obj = getattr(booking, "room", None) or (getattr(slot_obj, "room", None) if slot_obj else None)
        resolved_room_name = booking.room_name or (room_obj.room_name if room_obj else None)
        resolved_room_id = str(booking.room_id) if booking.room_id else (str(room_obj.id) if room_obj else None)
    resolved_room_code = room_obj.room_code if room_obj else None
    resolved_floor_or_wing = room_obj.floor_or_wing if room_obj else None

    return {
        "id": str(booking.id),
        "tokenNumber": booking.token_number,
        "tokenCode": booking.token_code,
        "checkInQrPayload": qr_payload(booking.check_in_code),
        "queuePosition": booking.queue_position,
        "bookingDate": booking.booking_date.isoformat(),
        "slotId": str(booking.slot_id) if booking.slot_id else None,
        "slotStartTime": booking.slot_start_time,
        "slotEndTime": booking.slot_end_time,
        "slotLabel": booking.slot_label,
        "roomId": resolved_room_id,
        "roomName": resolved_room_name,
        "roomCode": resolved_room_code,
        "floorOrWing": resolved_floor_or_wing,
        "bookingSource": booking.booking_source,
        "patientName": booking.patient_name,
        "patientPhone": booking.patient_phone,
        "patientEmail": booking.patient_email,
        "patientAge": booking.patient_age,
        "patientGender": booking.patient_gender,
        "notes": booking.notes,
        "avgConsultationMinutes": booking.avg_consultation_minutes,
        "tentativeTime": booking.tentative_time,
        "tentativeTimeDisplay": tentative_12h,
        "recommendedArrivalTime": booking.recommended_arrival_time,
        "recommendedArrivalTimeDisplay": arrival_12h,
        "earlyArrivalMinutes": EARLY_ARRIVAL_MINUTES,
        "arrivalNotice": (
            f"Please arrive at the clinic by {arrival_12h} "
            f"({EARLY_ARRIVAL_MINUTES} minutes before your tentative consultation time of {tentative_12h})."
        ),
        "status": booking.status,
        "missCount": int(getattr(booking, "miss_count", 0) or 0),
        "isLate": bool(getattr(booking, "is_late", False)),
        "isOverbooked": bool(getattr(booking, "is_overbooked", False)),
        "isRescheduled": bool(
            getattr(booking, "rescheduled_at", None) is not None
            or int(getattr(booking, "reschedule_count", 0) or 0) > 0
        ),
        "rescheduledAt": _iso(getattr(booking, "rescheduled_at", None)),
        "rescheduleCount": int(getattr(booking, "reschedule_count", 0) or 0),
        "previousScheduleSummary": getattr(booking, "previous_schedule_summary", None),
        "rescheduleReason": getattr(booking, "reschedule_reason", None),
        "cancelReason": getattr(booking, "cancel_reason", None),
        "queueStatus": queue_session.status if queue_session else "active",
        "queueStatusReason": queue_session.status_reason if queue_session else None,
        "queueSessionUpdatedAt": _iso(queue_session.updated_at) if queue_session else None,
        "queueStarted": (
            bool(live_metrics["queueStarted"])
            if live_metrics is not None
            else bool(queue_session and getattr(queue_session, "started_at", None) is not None)
        ),
        "queueStartedAt": (
            live_metrics["queueStartedAt"]
            if live_metrics is not None
            else (_iso(queue_session.started_at) if queue_session and getattr(queue_session, "started_at", None) else None)
        ),
        "queueStartedAtDisplay": (
            live_metrics["queueStartedAtDisplay"]
            if live_metrics is not None
            else (
                format_hhmm_12h(_ensure_tz(queue_session.started_at).astimezone(IST).strftime("%H:%M"))
                if queue_session and getattr(queue_session, "started_at", None)
                else None
            )
        ),
        "lateStartMinutes": live_metrics["lateStartMinutes"] if live_metrics is not None else None,
        "isToday": booking.booking_date == today,
        "isUpcoming": booking.booking_date >= today and booking.status in BOOKED_ACTIVE_STATUSES,
        "patientsAhead": live_metrics["patientsAhead"] if live_metrics is not None else patients_ahead,
        "currentlyServingToken": (
            live_metrics["currentlyServingToken"]
            if live_metrics is not None
            else currently_serving_token
        ),
        "liveEstimatedTime": live_metrics["liveEstimatedTime"] if live_metrics is not None else None,
        "liveEstimatedTimeDisplay": (
            live_metrics["liveEstimatedTimeDisplay"] if live_metrics is not None else None
        ),
        "liveRecommendedArrivalTime": (
            live_metrics["liveRecommendedArrivalTime"] if live_metrics is not None else None
        ),
        "liveRecommendedArrivalTimeDisplay": (
            live_metrics["liveRecommendedArrivalTimeDisplay"] if live_metrics is not None else None
        ),
        "estimatedWaitMinutes": (
            live_metrics["estimatedWaitMinutes"] if live_metrics is not None else None
        ),
        "delayMinutes": live_metrics["delayMinutes"] if live_metrics is not None else None,
        "scheduleStatus": live_metrics["scheduleStatus"] if live_metrics is not None else None,
        "scheduleStatusLabel": (
            live_metrics["scheduleStatusLabel"] if live_metrics is not None else None
        ),
        "remainingSpotsAfterBooking": remaining_spots_after_booking,
        "clinic": {
            "id": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "city": clinic.city,
            "addressLine1": clinic.address_line_1,
        }
        if clinic
        else None,
        "branch": {
            "id": str(branch.id),
            "branchName": branch.branch_name,
            "city": branch.city,
            "phone": branch.phone,
            "addressLine1": branch.address_line_1,
        }
        if branch
        else None,
        "doctor": {
            "id": str(doctor.id),
            "salutation": doctor.salutation,
            "fullName": doctor.full_name,
            "displayName": format_doctor(doctor),
            "specialization": doctor.specialization,
            "qualification": doctor.qualification,
            "consultationFee": doctor.consultation_fee,
            "avgConsultationMinutes": doctor.avg_consultation_minutes or 15,
        }
        if doctor
        else None,
        "createdAt": _iso(booking.created_at),
        "cancelledAt": _iso(booking.cancelled_at),
    }


def create_slot_booking(
    db: Session,
    *,
    slug: str,
    doctor_id: str,
    branch_id_raw: str | None,
    booking_date_raw: str,
    slot_id_raw: str,
    patient_name_raw: str | None,
    patient_phone_raw: str | None,
    patient_email_raw: str | None = None,
    patient_age: int | None,
    patient_gender: str | None,
    notes: str | None,
    guest_verification_token: str | None,
    signed_in_patient: PatientAccount | None,
    booking_source_hint: str | None = None,
    consent_accepted: bool = False,
    metadata: ClientMetadata | None = None,
) -> tuple[dict, PatientAccount | None, PatientSession | None, str | None, bool]:
    raw_date = booking_date_raw.strip()
    if not DATE_ISO_RE.match(raw_date):
        raise PatientBookingError("Booking date must use YYYY-MM-DD format.", code="INVALID_DATE", status_code=400)
    try:
        target_date = date.fromisoformat(raw_date)
    except ValueError:
        raise PatientBookingError("Invalid booking calendar date.", code="INVALID_DATE", status_code=400)

    today = today_ist()
    if target_date < today:
        raise PatientBookingError(
            f"Bookings cannot be made for past dates before {today.isoformat()}.",
            code="DATE_OUT_OF_RANGE",
            status_code=400,
        )

    try:
        s_uuid = uuid.UUID(slot_id_raw.strip())
    except ValueError:
        raise PatientBookingError("Invalid time slot ID.", code="INVALID_SLOT_ID", status_code=400)

    # Verify authentication: either signed-in patient session OR verified guest OTP token
    guest_challenge: PatientOtpChallenge | None = None
    clean_email = normalize_email(patient_email_raw) if patient_email_raw and patient_email_raw.strip() else None
    clean_gender = patient_gender.strip()[:24] if patient_gender and patient_gender.strip() else None
    if signed_in_patient is not None:
        resolved_phone = signed_in_patient.phone
        resolved_name = (patient_name_raw or "").strip() or signed_in_patient.full_name
        resolved_patient_id = signed_in_patient.id
        resolved_source = "qr_patient"
    else:
        if not guest_verification_token or not guest_verification_token.strip():
            raise PatientBookingError(
                "Please verify your mobile number via OTP before confirming your booking.",
                code="GUEST_OTP_REQUIRED",
                status_code=401,
            )
        if not patient_phone_raw or not patient_phone_raw.strip():
            raise PatientBookingError(
                "Mobile number is required for guest booking.",
                code="PHONE_REQUIRED",
                status_code=400,
            )
        resolved_phone = normalize_phone(patient_phone_raw)
        resolved_name = (patient_name_raw or "").strip()
        if len(resolved_name) < 2:
            raise PatientBookingError(
                "Please enter the patient's full name (at least 2 characters).",
                code="PATIENT_NAME_REQUIRED",
                status_code=400,
            )

        token_hash = hash_session_token(guest_verification_token.strip())
        guest_challenge = db.scalar(
            select(PatientOtpChallenge)
            .where(
                PatientOtpChallenge.verification_token_hash == token_hash,
                PatientOtpChallenge.purpose == "guest_booking",
            )
            .with_for_update()
        )
        now = utcnow()
        if (
            guest_challenge is None
            or guest_challenge.verified_at is None
            or guest_challenge.consumed_at is not None
            or _ensure_tz(guest_challenge.verification_expires_at) is None
            or _ensure_tz(guest_challenge.verification_expires_at) <= now
        ):
            raise PatientBookingError(
                "Your mobile OTP verification has expired or was already used. Please verify again.",
                code="GUEST_OTP_EXPIRED",
                status_code=401,
            )
        if guest_challenge.phone != resolved_phone:
            raise PatientBookingError(
                "Verified mobile number does not match the booking mobile number.",
                code="PHONE_MISMATCH",
                status_code=400,
            )
        resolved_patient_id = None
        resolved_source = (
            "portal_guest" if booking_source_hint == "portal_guest" else "qr_guest"
        )

    # Lock doctor row to guarantee atomic capacity + sequential token assignment
    clinic, doctor, selected_branch, _mapped_branches, scope_branch_id = _resolve_doctor_and_branch(
        db,
        slug=slug,
        doctor_id=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=True,
    )
    booking_lock = compute_clinic_booking_lock(db, clinic)
    if booking_lock["bookingLocked"]:
        raise PatientBookingError(
            booking_lock["publicMessage"] or TRIAL_EXPIRED_PUBLIC_BOOKING_MESSAGE,
            code=booking_lock["code"] or "BOOKING_LOCKED",
            status_code=403,
        )

    horizon_state = _compute_dynamic_booking_horizon(
        db,
        doctor=doctor,
        scope_branch_id=scope_branch_id,
        start_date=today,
        current_hhmm=now_ist_hhmm(),
    )
    effective_horizon_days = horizon_state["horizon_days"]
    max_date = today + timedelta(days=effective_horizon_days)
    if target_date > max_date:
        raise PatientBookingError(
            f"Bookings can only be made between {today.isoformat()} and {max_date.isoformat()} (Today + {effective_horizon_days} days).",
            code="DATE_OUT_OF_RANGE",
            status_code=400,
        )

    # Validate slot belongs to this doctor & branch and matches day of week
    target_dow = VALID_DAYS[target_date.weekday()]
    slot = next(
        (
            s
            for s in (doctor.slots or [])
            if s.id == s_uuid
            and (s.branch_id == scope_branch_id if scope_branch_id is not None else s.branch_id is None)
        ),
        None,
    )
    if slot is None:
        raise PatientBookingError(
            "Selected time slot was not found for this doctor at this clinic.",
            code="SLOT_NOT_FOUND",
            status_code=404,
        )
    if slot.day_of_week != target_dow:
        raise PatientBookingError(
            f"Selected time slot is for {slot.day_of_week}, which does not match {target_date.isoformat()} ({target_dow}).",
            code="SLOT_DAY_MISMATCH",
            status_code=400,
        )

    current_hhmm = now_ist_hhmm() if target_date == today else None
    if current_hhmm is not None and slot.end_time <= current_hhmm:
        raise PatientBookingError(
            "This time slot has already ended for today. Please select an upcoming slot.",
            code="SLOT_PAST",
            status_code=400,
        )

    # Check doctor unavailability
    day_unavails = [
        u
        for u in (doctor.unavailabilities or [])
        if u.unavailable_date == target_date
        and (u.branch_id == scope_branch_id if scope_branch_id is not None else u.branch_id is None)
    ]
    full_day_u = next((u for u in day_unavails if u.is_full_day), None)
    if full_day_u is not None:
        raise PatientBookingError(
            f"{format_doctor(doctor)} is unavailable on {target_date.isoformat()}"
            + (f" ({full_day_u.reason})." if full_day_u.reason else "."),
            code="DOCTOR_UNAVAILABLE",
            status_code=409,
        )
    slot_u = next((u for u in day_unavails if not u.is_full_day and u.slot_id == slot.id), None)
    if slot_u is not None:
        raise PatientBookingError(
            "This time slot is currently marked unavailable by the clinic."
            + (f" Reason: {slot_u.reason}" if slot_u.reason else ""),
            code="SLOT_UNAVAILABLE",
            status_code=409,
        )

    # Check queue session state — block public bookings if stopped or ended
    qs_stmt = (
        select(QueueSession)
        .options(joinedload(QueueSession.room))
        .where(
            QueueSession.doctor_id == doctor.id,
            QueueSession.queue_date == target_date,
            QueueSession.slot_start_time == slot.start_time,
            QueueSession.slot_end_time == slot.end_time,
        )
    )
    if scope_branch_id is not None:
        qs_stmt = qs_stmt.where(QueueSession.branch_id == scope_branch_id)
    else:
        qs_stmt = qs_stmt.where(QueueSession.branch_id.is_(None))
    queue_session = db.scalar(qs_stmt)
    if queue_session is not None and queue_session.status in ("stopped", "ended"):
        reason_text = f" Reason: {queue_session.status_reason}" if queue_session.status_reason else ""
        raise PatientBookingError(
            f"New bookings are closed because the clinic has {queue_session.status} this slot's queue.{reason_text}",
            code=f"QUEUE_{queue_session.status.upper()}",
            status_code=409,
        )

    ob_state = resolve_slot_online_booking_state(slot, queue_session)
    if not ob_state["onlineBookingEnabled"]:
        reason_text = (
            f" Reason: {ob_state['onlineBookingClosedReason']}"
            if ob_state["onlineBookingClosedReason"]
            else ""
        )
        raise PatientBookingError(
            f"Online booking is closed for this time slot.{reason_text} Please contact the clinic reception for walk-in or phone booking.",
            code="ONLINE_BOOKING_CLOSED",
            status_code=409,
        )

    avg_mins = doctor.avg_consultation_minutes if (doctor.avg_consultation_minutes and doctor.avg_consultation_minutes > 0) else 15
    total_spots = compute_slot_capacity(slot.start_time, slot.end_time, avg_mins)
    if total_spots <= 0:
        raise PatientBookingError(
            "This time slot has no bookable capacity configured.",
            code="SLOT_NO_CAPACITY",
            status_code=409,
        )

    slot_bookings_stmt = select(QueueBooking).where(
        QueueBooking.doctor_id == doctor.id,
        QueueBooking.booking_date == target_date,
        QueueBooking.slot_start_time == slot.start_time,
        QueueBooking.slot_end_time == slot.end_time,
    )
    if scope_branch_id is not None:
        slot_bookings_stmt = slot_bookings_stmt.where(QueueBooking.branch_id == scope_branch_id)
    else:
        slot_bookings_stmt = slot_bookings_stmt.where(QueueBooking.branch_id.is_(None))

    existing_bookings = db.scalars(slot_bookings_stmt).all()
    active_bookings = [b for b in existing_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES]

    if len(active_bookings) >= total_spots:
        raise PatientBookingError(
            "This time slot is full. Please select another slot or upcoming date.",
            code="SLOT_FULL",
            status_code=409,
        )

    duplicate = next((b for b in active_bookings if b.patient_phone == resolved_phone), None)
    if duplicate is not None:
        raise PatientBookingError(
            f"A booking (Token {duplicate.token_code}) already exists for {resolved_phone} in this time slot.",
            code="DUPLICATE_BOOKING",
            status_code=409,
        )

    # Auto-provision or enrich patient account & persistent session for OTP-verified guests
    now = utcnow()
    provisioned_patient: PatientAccount | None = signed_in_patient
    created_session: PatientSession | None = None
    created_raw_token: str | None = None
    account_created = False

    if signed_in_patient is not None:
        profile_changed = False
        if clean_email and not signed_in_patient.email:
            signed_in_patient.email = clean_email
            profile_changed = True
        if patient_age is not None and signed_in_patient.age is None:
            signed_in_patient.age = patient_age
            profile_changed = True
        if clean_gender and not signed_in_patient.gender:
            signed_in_patient.gender = clean_gender
            profile_changed = True
        if profile_changed:
            signed_in_patient.updated_at = now
        _link_unlinked_phone_bookings(db, patient=signed_in_patient)
    else:
        existing_account = db.scalar(
            select(PatientAccount).where(PatientAccount.phone == resolved_phone)
        )
        if existing_account is None:
            if not consent_accepted:
                raise PatientBookingError(
                    "Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) before creating your patient account and confirming your booking.",
                    code="CONSENT_REQUIRED",
                    status_code=400,
                )
            provisioned_patient = PatientAccount(
                phone=resolved_phone,
                full_name=resolved_name[:160],
                email=clean_email,
                age=patient_age,
                gender=clean_gender,
                status="active",
                consent_accepted_at=now,
                last_login_at=now,
            )
            db.add(provisioned_patient)
            db.flush()
            account_created = True
        elif existing_account.status == "active":
            provisioned_patient = existing_account
            if clean_email and not existing_account.email:
                existing_account.email = clean_email
            if patient_age is not None and existing_account.age is None:
                existing_account.age = patient_age
            if clean_gender and not existing_account.gender:
                existing_account.gender = clean_gender
            existing_account.last_login_at = now
            existing_account.updated_at = now

        if provisioned_patient is not None and provisioned_patient.status == "active":
            resolved_patient_id = provisioned_patient.id
            _link_unlinked_phone_bookings(db, patient=provisioned_patient)
            session_meta = metadata or ClientMetadata(
                ip_address="unknown",
                user_agent="",
                device_name="Unknown Device",
                browser="Unknown Browser",
                operating_system="Unknown OS",
            )
            created_session, created_raw_token = _create_patient_session(
                db,
                patient=provisioned_patient,
                remember_me=True,
                metadata=session_meta,
                now=now,
            )

    effective_room = queue_session.room if queue_session is not None else slot.room
    next_token_number, token_code = allocate_next_token(
        db,
        clinic_id=clinic.id,
        branch_id=scope_branch_id,
        room=effective_room,
        booking_date=target_date,
    )
    queue_position = max((b.queue_position for b in active_bookings), default=0) + 1
    is_mid_slot_today = (
        current_hhmm is not None
        and parse_hhmm_to_minutes(current_hhmm) > parse_hhmm_to_minutes(slot.start_time)
    )
    if is_mid_slot_today:
        active_ahead = sum(1 for b in active_bookings if b.status in ACTIVE_QUEUE_AHEAD_STATUSES)
        estimate_position = active_ahead + 1
    else:
        estimate_position = queue_position
    tentative_time, recommended_arrival_time = compute_tentative_and_arrival_times(
        slot.start_time,
        estimate_position,
        avg_mins,
        current_time_hhmm=current_hhmm,
    )

    booking = QueueBooking(
        clinic_id=clinic.id,
        branch_id=scope_branch_id,
        doctor_id=doctor.id,
        slot_id=slot.id,
        room_id=effective_room.id if effective_room else None,
        room_name=effective_room.room_name if effective_room else None,
        patient_id=resolved_patient_id,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
        slot_label=slot.label,
        token_number=next_token_number,
        token_code=token_code,
        queue_position=queue_position,
        booking_source=resolved_source,
        patient_name=resolved_name[:160],
        patient_phone=resolved_phone,
        patient_email=clean_email or (
            provisioned_patient.email.strip().lower()
            if provisioned_patient is not None and provisioned_patient.email and provisioned_patient.email.strip()
            else None
        ),
        patient_age=patient_age,
        patient_gender=clean_gender,
        notes=(notes.strip()[:500] if notes and notes.strip() else None),
        avg_consultation_minutes=avg_mins,
        tentative_time=tentative_time,
        recommended_arrival_time=recommended_arrival_time,
        status="booked",
    )
    db.add(booking)
    db.flush()
    if guest_challenge is not None:
        guest_challenge.consumed_at = now

    notify_clinic_appointment_booked(
        db,
        booking,
        doctor_name=format_doctor(doctor),
        branch_name=selected_branch.branch_name if selected_branch else None,
    )
    db.commit()

    if provisioned_patient is not None:
        db.refresh(provisioned_patient)
    if created_session is not None:
        db.refresh(created_session)

    created = db.scalar(
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.clinic),
            joinedload(QueueBooking.branch),
            joinedload(QueueBooking.doctor),
        )
        .where(QueueBooking.id == booking.id)
    )
    remaining_after = max(0, total_spots - (len(active_bookings) + 1))
    patients_ahead = sum(1 for b in active_bookings if b.status in ACTIVE_QUEUE_AHEAD_STATUSES)
    serialized = serialize_booking(
        created or booking,
        patients_ahead=patients_ahead,
        remaining_spots_after_booking=remaining_after,
        queue_session=queue_session,
    )

    slot_time_display = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
    branch_label = selected_branch.branch_name if selected_branch else "Main Clinic"
    patient_email = booking.patient_email or (provisioned_patient.email if provisioned_patient else None)
    doctor_display = format_doctor(doctor)
    clinic_notify_email = (selected_branch.email if selected_branch and selected_branch.email else None) or clinic.email
    clinic_notify_phone = (selected_branch.phone if selected_branch and selected_branch.phone else None) or clinic.phone

    notifications: list[dict] = []
    if account_created and provisioned_patient is not None:
        notifications.append(
            {
                "template_key": "patient_registration_welcome",
                "owner_type": "patient",
                "owner_name": provisioned_patient.full_name,
                "to_email": provisioned_patient.email,
                "to_phone": provisioned_patient.phone,
                "variables": {
                    "patient_name": provisioned_patient.full_name,
                    "portal_url": build_portal_url("/my-tokens"),
                },
            }
        )

    notifications.append(
        {
            "template_key": "appointment_booked_patient",
            "owner_type": "patient",
            "owner_name": booking.patient_name,
            "to_email": patient_email,
            "to_phone": booking.patient_phone,
            "clinic_id": str(clinic.id),
            "email_variables": {"check_in_qr_payload": qr_payload(booking.check_in_code)},
            "variables": {
                "patient_name": booking.patient_name,
                "token_code": booking.token_code,
                "doctor_name": doctor_display,
                "clinic_name": clinic.clinic_name,
                "branch_name": branch_label,
                "booking_date": booking.booking_date.isoformat(),
                "slot_time": slot_time_display,
                "tentative_time": format_hhmm_12h(booking.tentative_time),
                "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                "portal_url": build_portal_url("/my-tokens"),
            },
        }
    )

    notifications.append(
        {
            "template_key": "appointment_booked_clinic",
            "owner_type": "clinic",
            "owner_name": clinic.clinic_name,
            "to_email": clinic_notify_email,
            "to_phone": clinic_notify_phone,
            "clinic_id": str(clinic.id),
            "variables": {
                "clinic_name": clinic.clinic_name,
                "branch_name": branch_label,
                "doctor_name": doctor_display,
                "patient_name": booking.patient_name,
                "patient_phone": booking.patient_phone,
                "token_code": booking.token_code,
                "booking_date": booking.booking_date.isoformat(),
                "slot_time": slot_time_display,
                "tentative_time": format_hhmm_12h(booking.tentative_time),
                "booking_source": BOOKING_SOURCE_LABELS.get(booking.booking_source, "Online Booking"),
                "portal_url": build_portal_url("/clinic-portal/queue"),
            },
        }
    )

    # Only primitive values cross the thread boundary; deliveries own their sessions.
    enqueue_template_notifications(notifications)

    return serialized, provisioned_patient, created_session, created_raw_token, account_created


def get_patient_booking_summary(db: Session, *, patient: PatientAccount) -> dict:
    rows = db.execute(
        select(QueueBooking.status, func.count(QueueBooking.id))
        .where(
            or_(
                QueueBooking.patient_id == patient.id,
                QueueBooking.patient_phone == patient.phone,
            )
        )
        .group_by(QueueBooking.status)
    ).all()

    booked = 0
    visited = 0
    cancelled_or_missed = 0
    total = 0
    for status, count in rows:
        c = int(count or 0)
        total += c
        if status in BOOKED_ACTIVE_STATUSES:
            booked += c
        elif status in VISITED_STATUSES:
            visited += c
        elif status in CANCELLED_OR_MISSED_STATUSES:
            cancelled_or_missed += c

    return {
        "total": total,
        "booked": booked,
        "visited": visited,
        "cancelledOrMissed": cancelled_or_missed,
    }


def list_patient_bookings(
    db: Session,
    *,
    patient: PatientAccount,
    scope: str = "all",
) -> list[dict]:
    today = today_ist()
    stmt = (
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.clinic),
            joinedload(QueueBooking.branch),
            joinedload(QueueBooking.doctor),
            joinedload(QueueBooking.room),
            joinedload(QueueBooking.slot).joinedload(ClinicDoctorSlot.room),
        )
        .where(
            or_(
                QueueBooking.patient_id == patient.id,
                QueueBooking.patient_phone == patient.phone,
            )
        )
    )
    if scope == "upcoming":
        stmt = stmt.where(
            QueueBooking.status.in_(BOOKED_ACTIVE_STATUSES),
        ).order_by(QueueBooking.booking_date.asc(), QueueBooking.slot_start_time.asc(), QueueBooking.token_number.asc())
    elif scope == "visited":
        stmt = stmt.where(
            QueueBooking.status.in_(VISITED_STATUSES),
        ).order_by(QueueBooking.booking_date.desc(), QueueBooking.slot_start_time.desc(), QueueBooking.created_at.desc())
    elif scope == "cancelled":
        stmt = stmt.where(
            QueueBooking.status.in_(CANCELLED_OR_MISSED_STATUSES),
        ).order_by(QueueBooking.booking_date.desc(), QueueBooking.slot_start_time.desc(), QueueBooking.created_at.desc())
    elif scope == "past":
        stmt = stmt.where(
            or_(
                QueueBooking.booking_date < today,
                QueueBooking.status.in_(VISITED_STATUSES + CANCELLED_OR_MISSED_STATUSES),
            )
        ).order_by(QueueBooking.booking_date.desc(), QueueBooking.slot_start_time.desc(), QueueBooking.created_at.desc())
    else:
        stmt = stmt.order_by(QueueBooking.booking_date.desc(), QueueBooking.slot_start_time.asc(), QueueBooking.created_at.desc())

    bookings = db.scalars(stmt).unique().all()
    if not bookings:
        return []

    # Batch-fetch queue sessions for all returned bookings' doctors/dates
    doctor_ids = list({b.doctor_id for b in bookings})
    booking_dates = list({b.booking_date for b in bookings})
    qs_rows = db.scalars(
        select(QueueSession)
        .options(joinedload(QueueSession.room))
        .where(
            QueueSession.doctor_id.in_(doctor_ids),
            QueueSession.queue_date.in_(booking_dates),
        )
    ).all()
    qs_lookup: dict[tuple[uuid.UUID, uuid.UUID | None, date, str, str], QueueSession] = {
        (qs.doctor_id, qs.branch_id, qs.queue_date, qs.slot_start_time, qs.slot_end_time): qs
        for qs in qs_rows
    }

    # Compute live queue ahead count, currently serving token, and delay status for active upcoming bookings
    now_ist = datetime.now(IST)
    results: list[dict] = []
    for b in bookings:
        qs = qs_lookup.get((b.doctor_id, b.branch_id, b.booking_date, b.slot_start_time, b.slot_end_time))
        live_metrics: dict | None = None
        if b.booking_date >= today and b.status in ACTIVE_QUEUE_AHEAD_STATUSES:
            slot_peer_stmt = select(QueueBooking).where(
                QueueBooking.doctor_id == b.doctor_id,
                QueueBooking.booking_date == b.booking_date,
                QueueBooking.slot_start_time == b.slot_start_time,
                QueueBooking.slot_end_time == b.slot_end_time,
                QueueBooking.status.notin_(("cancelled", "no_show")),
            )
            if b.branch_id is not None:
                slot_peer_stmt = slot_peer_stmt.where(QueueBooking.branch_id == b.branch_id)
            else:
                slot_peer_stmt = slot_peer_stmt.where(QueueBooking.branch_id.is_(None))
            peers = db.scalars(slot_peer_stmt).all()
            live_metrics = compute_live_queue_metrics(
                b,
                slot_peers=peers,
                queue_session=qs,
                now_dt=now_ist,
            )

        results.append(
            serialize_booking(
                b,
                queue_session=qs,
                live_metrics=live_metrics,
            )
        )
    return results


def cancel_patient_booking(
    db: Session,
    *,
    patient: PatientAccount,
    booking_id: str,
) -> dict:
    try:
        b_uuid = uuid.UUID(booking_id.strip())
    except ValueError:
        raise PatientBookingError("Invalid booking ID.", code="INVALID_BOOKING_ID", status_code=400)

    booking = db.scalar(
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.clinic),
            joinedload(QueueBooking.branch),
            joinedload(QueueBooking.doctor),
        )
        .where(
            QueueBooking.id == b_uuid,
            or_(
                QueueBooking.patient_id == patient.id,
                QueueBooking.patient_phone == patient.phone,
            ),
        )
    )
    if booking is None:
        raise PatientBookingError("Booking not found.", code="BOOKING_NOT_FOUND", status_code=404)

    if booking.status in ("completed", "in_consultation", "cancelled", "no_show"):
        raise PatientBookingError(
            f"Cannot cancel a token with status '{booking.status}'.",
            code="BOOKING_NOT_CANCELLABLE",
            status_code=400,
        )

    # Lock doctor row to serialize queue compaction with concurrent bookings
    db.scalar(
        select(ClinicDoctor)
        .where(ClinicDoctor.id == booking.doctor_id)
        .with_for_update()
    )

    now = utcnow()
    booking.status = "cancelled"
    booking.cancelled_at = now
    booking.updated_at = now
    db.flush()

    # Compact active queue positions and recompute tentative/arrival times for remaining active tokens in the same slot
    remaining_stmt = (
        select(QueueBooking)
        .where(
            QueueBooking.doctor_id == booking.doctor_id,
            QueueBooking.booking_date == booking.booking_date,
            QueueBooking.slot_start_time == booking.slot_start_time,
            QueueBooking.slot_end_time == booking.slot_end_time,
            QueueBooking.status.notin_(ACTIVE_CAPACITY_EXCLUDED_STATUSES),
        )
        .order_by(QueueBooking.queue_position.asc(), QueueBooking.token_number.asc())
    )
    if booking.branch_id is not None:
        remaining_stmt = remaining_stmt.where(QueueBooking.branch_id == booking.branch_id)
    else:
        remaining_stmt = remaining_stmt.where(QueueBooking.branch_id.is_(None))

    remaining_active = db.scalars(remaining_stmt).all()
    current_hhmm = now_ist_hhmm() if booking.booking_date == today_ist() else None
    active_ahead_seen = 0
    for idx, peer in enumerate(remaining_active, start=1):
        if peer.status in ACTIVE_QUEUE_AHEAD_STATUSES:
            active_ahead_seen += 1
        changed = False
        if peer.queue_position != idx:
            peer.queue_position = idx
            changed = True
        if peer.status in WAITING_QUEUE_STATUSES:
            is_mid_slot_today = (
                current_hhmm is not None
                and parse_hhmm_to_minutes(current_hhmm) > parse_hhmm_to_minutes(peer.slot_start_time)
            )
            estimate_position = active_ahead_seen if is_mid_slot_today else idx
            new_tentative, new_arrival = compute_tentative_and_arrival_times(
                peer.slot_start_time,
                estimate_position,
                peer.avg_consultation_minutes or 15,
                current_time_hhmm=current_hhmm,
            )
            if peer.tentative_time != new_tentative:
                peer.tentative_time = new_tentative
                changed = True
            if peer.recommended_arrival_time != new_arrival:
                peer.recommended_arrival_time = new_arrival
                changed = True
        if changed:
            peer.updated_at = now

    booking_doctor_display = format_doctor(booking.doctor)
    notify_clinic_appointment_cancelled(
        db,
        booking,
        doctor_name=booking_doctor_display,
        branch_name=booking.branch.branch_name if booking.branch else None,
        cancelled_by="patient",
        reason=booking.cancel_reason,
    )
    db.commit()
    db.refresh(booking)

    clinic_obj = booking.clinic
    branch_obj = booking.branch
    if clinic_obj is not None:
        clinic_email = (branch_obj.email if branch_obj and branch_obj.email else None) or clinic_obj.email
        clinic_phone = (branch_obj.phone if branch_obj and branch_obj.phone else None) or clinic_obj.phone
        slot_time_display = f"{format_hhmm_12h(booking.slot_start_time)} – {format_hhmm_12h(booking.slot_end_time)}"
        # Only primitive values cross the thread boundary; deliveries own their sessions.
        enqueue_template_notifications(
            [
                {
                    "template_key": "appointment_cancelled_by_patient",
                    "owner_type": "clinic",
                    "owner_name": clinic_obj.clinic_name,
                    "to_email": clinic_email,
                    "to_phone": clinic_phone,
                    "clinic_id": str(clinic_obj.id),
                    "variables": {
                        "clinic_name": clinic_obj.clinic_name,
                        "branch_name": branch_obj.branch_name if branch_obj else "Main Clinic",
                        "doctor_name": booking_doctor_display,
                        "patient_name": booking.patient_name,
                        "patient_phone": booking.patient_phone,
                        "token_code": booking.token_code,
                        "booking_date": booking.booking_date.isoformat(),
                        "slot_time": slot_time_display,
                        "tentative_time": format_hhmm_12h(booking.tentative_time),
                        "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                        "reason": booking.cancel_reason or "Cancelled by patient",
                        "portal_url": build_portal_url("/clinic-portal/queue"),
                    },
                }
            ]
        )
        from app.services.clinic_queue_service import dispatch_turn_milestone_alerts

        dispatch_turn_milestone_alerts(
            db,
            clinic=clinic_obj,
            doctor_id=booking.doctor_id,
            branch_id=booking.branch_id,
            booking_date=booking.booking_date,
            slot_start_time=booking.slot_start_time,
            slot_end_time=booking.slot_end_time,
        )
    return serialize_booking(booking)


def search_public_clinics(db: Session, *, search: str | None = None, limit: int = 25) -> list[dict]:
    stmt = (
        select(ClinicRegistration)
        .where(ClinicRegistration.status == "active")
        .order_by(ClinicRegistration.clinic_name.asc())
        .limit(max(1, min(limit, 50)))
    )
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                ClinicRegistration.clinic_name.ilike(pattern),
                ClinicRegistration.city.ilike(pattern),
                ClinicRegistration.slug.ilike(pattern),
            )
        )
    clinics = db.scalars(stmt).all()
    if not clinics:
        return []

    clinic_ids = [c.id for c in clinics]
    doc_counts = dict(
        db.execute(
            select(ClinicDoctor.clinic_id, func.count(ClinicDoctor.id))
            .where(ClinicDoctor.clinic_id.in_(clinic_ids), ClinicDoctor.status == "active")
            .group_by(ClinicDoctor.clinic_id)
        ).all()
    )
    branch_counts = dict(
        db.execute(
            select(ClinicBranch.clinic_id, func.count(ClinicBranch.id))
            .where(ClinicBranch.clinic_id.in_(clinic_ids), ClinicBranch.status == "active")
            .group_by(ClinicBranch.clinic_id)
        ).all()
    )

    return [
        {
            "id": str(c.id),
            "clinicName": c.clinic_name,
            "slug": c.slug,
            "clinicType": c.clinic_type,
            "phone": c.phone,
            "city": c.city,
            "state": c.state,
            "addressLine1": c.address_line_1,
            "activeDoctorCount": int(doc_counts.get(c.id, 0)),
            "activeBranchCount": int(branch_counts.get(c.id, 0)),
        }
        for c in clinics
    ]
