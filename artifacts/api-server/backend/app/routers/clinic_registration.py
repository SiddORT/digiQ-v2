import logging
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import ClinicRegistration, ClinicRegistrationOtpChallenge, utcnow
from app.security import (
    SlidingWindowRateLimiter,
    constant_time_equals,
    extract_client_metadata,
    hash_password,
    hash_session_token,
    validate_password_strength,
)
from app.services.messaging_service import (
    check_template_email_ready,
    check_template_sms_ready,
)
from app.services.clinic_trial_service import (
    compute_clinic_trial_info,
    format_trial_end_date_ist,
    start_clinic_free_trial,
)
from app.services.notification_jobs import (
    enqueue_direct_template_deliveries,
    enqueue_template_notifications,
)
from app.services.notification_service import (
    notify_super_admin_clinic_registered,
)

logger = logging.getLogger("digiq.clinic_registration")

router = APIRouter(prefix="/clinic-registration", tags=["clinic-registration"])

OTP_EXPIRY_MINUTES = 10
OTP_RESEND_COOLDOWN_SECONDS = 30
OTP_MAX_ATTEMPTS = 5
VERIFICATION_TOKEN_EXPIRY_MINUTES = 30

INDIA_POST_PINCODE_URL = "https://api.postalpincode.in/pincode/{pincode}"

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PINCODE_RE = re.compile(r"^[1-9][0-9]{5}$")

otp_send_rate_limiter = SlidingWindowRateLimiter(max_requests=10, window_seconds=60)
otp_verify_rate_limiter = SlidingWindowRateLimiter(max_requests=20, window_seconds=60)


class SendOtpPayload(BaseModel):
    phone: str = Field(..., min_length=10, max_length=24)
    email: str | None = Field(default=None, max_length=255)


class VerifyOtpPayload(BaseModel):
    challengeId: str = Field(..., min_length=1, max_length=64)
    otp: str = Field(..., min_length=4, max_length=10)


class CompleteRegistrationPayload(BaseModel):
    verificationToken: str = Field(..., min_length=16, max_length=256)
    clinicName: str = Field(..., min_length=2, max_length=180)
    slug: str | None = Field(default=None, max_length=160)
    clinicType: Literal["individual", "group"]
    password: str = Field(..., min_length=1, max_length=128)
    confirmPassword: str = Field(..., min_length=1, max_length=128)
    pincode: str | None = Field(default=None, max_length=12)
    country: str | None = Field(default=None, max_length=80)
    state: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=120)
    addressLine1: str | None = Field(default=None, max_length=255)
    addressLine2: str | None = Field(default=None, max_length=255)
    consentAccepted: bool = Field(default=False)


def normalize_phone(raw: str) -> str:
    cleaned = re.sub(r"[\s\-()]+", "", (raw or "").strip())
    if cleaned.startswith("+"):
        digits = cleaned[1:]
        if not digits.isdigit() or not (10 <= len(digits) <= 15):
            raise HTTPException(
                status_code=400,
                detail={"error": "Please enter a valid mobile number.", "code": "INVALID_PHONE"},
            )
        return f"+{digits}"
    if cleaned.startswith("0") and len(cleaned) == 11 and cleaned[1:].isdigit():
        cleaned = cleaned[1:]
    if len(cleaned) == 10 and cleaned.isdigit() and cleaned[0] in "6789":
        return f"+91{cleaned}"
    if len(cleaned) == 12 and cleaned.startswith("91") and cleaned.isdigit():
        return f"+{cleaned}"
    raise HTTPException(
        status_code=400,
        detail={
            "error": "Please enter a valid 10-digit Indian mobile number or include a country code (e.g. +91 9876543210).",
            "code": "INVALID_PHONE",
        },
    )


def normalize_email(raw: str | None) -> str | None:
    if raw is None:
        return None
    val = raw.strip().lower()
    if not val:
        return None
    if not EMAIL_RE.match(val):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid email address.", "code": "INVALID_EMAIL"},
        )
    return val


def slugify_name(name: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", (name or "").strip().lower()).strip("-")
    base = re.sub(r"-{2,}", "-", base)[:120].strip("-")
    return base or "clinic"


def resolve_unique_slug(db: Session, raw_value: str) -> tuple[str, str]:
    base_slug = slugify_name(raw_value)
    candidate = base_slug
    suffix = 2
    while db.query(ClinicRegistration.id).filter(ClinicRegistration.slug == candidate).first() is not None:
        candidate = f"{base_slug}-{suffix}"
        suffix += 1
    return candidate, base_slug


def _otp_hash(phone: str, otp: str) -> str:
    return hash_session_token(f"clinic-reg-otp:{phone}:{otp}")


def _ensure_tz(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _build_login_url(request: Request) -> str:
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    if origin:
        return f"{origin}/clinic-login"
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "app.digi-q.in"
    return f"{proto}://{host}/clinic-login"


def fetch_indian_pincode(pincode: str) -> dict:
    url = INDIA_POST_PINCODE_URL.format(pincode=pincode)
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(url)
        resp.raise_for_status()
        data = resp.json()

    if not isinstance(data, list) or not data:
        raise HTTPException(
            status_code=404,
            detail={"error": "No Indian address found for this pincode.", "code": "PINCODE_NOT_FOUND"},
        )

    entry = data[0]
    post_offices = entry.get("PostOffice") if isinstance(entry, dict) else None
    if not isinstance(entry, dict) or entry.get("Status") != "Success" or not post_offices:
        raise HTTPException(
            status_code=404,
            detail={"error": "No Indian address found for this pincode.", "code": "PINCODE_NOT_FOUND"},
        )

    countries: list[str] = []
    states: list[str] = []
    cities: list[str] = []

    for po in post_offices:
        if not isinstance(po, dict):
            continue
        country = (po.get("Country") or "India").strip()
        state = (po.get("State") or "").strip()
        district = (po.get("District") or "").strip()
        block = (po.get("Block") or "").strip()
        name = (po.get("Name") or "").strip()

        if country and country not in countries:
            countries.append(country)
        if state and state not in states:
            states.append(state)
        for city_candidate in (district, block, name):
            if city_candidate and city_candidate.lower() != "na" and city_candidate not in cities:
                cities.append(city_candidate)

    if not countries:
        countries = ["India"]

    return {
        "pincode": pincode,
        "country": countries[0],
        "state": states[0] if states else "",
        "city": cities[0] if cities else "",
        "countries": countries,
        "states": states,
        "cities": cities,
    }


@router.post("/otp/send")
def send_registration_otp(
    payload: SendOtpPayload,
    request: Request,
    db: Session = Depends(get_db),
) -> dict:
    meta = extract_client_metadata(request)
    phone = normalize_phone(payload.phone)
    email = normalize_email(payload.email)

    allowed_ip, retry_ip = otp_send_rate_limiter.check_and_record(f"ip:{meta.ip_address}")
    if not allowed_ip:
        raise HTTPException(
            status_code=429,
            detail={
                "error": f"Too many OTP requests. Please try again in {retry_ip} seconds.",
                "code": "RATE_LIMITED",
                "retryAfterSeconds": retry_ip,
            },
        )

    existing_phone = db.query(ClinicRegistration.id).filter(ClinicRegistration.phone == phone).first()
    if existing_phone:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "A clinic is already registered with this mobile number.",
                "code": "PHONE_ALREADY_REGISTERED",
            },
        )

    if email:
        existing_email = db.query(ClinicRegistration.id).filter(ClinicRegistration.email == email).first()
        if existing_email:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": "A clinic is already registered with this email address.",
                    "code": "EMAIL_ALREADY_REGISTERED",
                },
            )

    now = utcnow()
    latest = (
        db.query(ClinicRegistrationOtpChallenge)
        .filter(ClinicRegistrationOtpChallenge.phone == phone)
        .order_by(ClinicRegistrationOtpChallenge.created_at.desc())
        .first()
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise HTTPException(
                    status_code=429,
                    detail={
                        "error": f"Please wait {wait_seconds} seconds before requesting another OTP.",
                        "code": "OTP_COOLDOWN",
                        "retryAfterSeconds": wait_seconds,
                    },
                )

    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge = ClinicRegistrationOtpChallenge(
        phone=phone,
        email=email,
        otp_hash=_otp_hash(phone, otp),
        expires_at=now + timedelta(minutes=OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=OTP_MAX_ATTEMPTS,
        ip_address=meta.ip_address,
    )
    db.add(challenge)
    db.commit()
    db.refresh(challenge)

    template_vars = {
        "clinic_name": "Clinic Partner",
        "otp": otp,
        "expiry_minutes": str(OTP_EXPIRY_MINUTES),
    }

    deliveries: list[dict] = []
    sms_readiness = check_template_sms_ready(db, template_key="clinic_registration_otp")
    if sms_readiness.ready:
        deliveries.append(
            {
                "channel": "sms",
                "template_key": "clinic_registration_otp",
                "recipient": phone,
                "variables": template_vars,
                "log": {
                    "owner_name": "Clinic Partner",
                    "owner_type": "clinic",
                    "message_preview": f"Clinic registration OTP sent to {phone}",
                    "provider": "KIT API",
                },
            }
        )
        sms_attempted, sms_sent, sms_reason = True, True, None
    else:
        sms_attempted, sms_sent, sms_reason = False, False, sms_readiness.reason

    if email:
        email_readiness = check_template_email_ready(db, template_key="clinic_registration_otp")
        if email_readiness.ready:
            deliveries.append(
                {
                    "channel": "email",
                    "template_key": "clinic_registration_otp",
                    "recipient": email,
                    "variables": template_vars,
                    "log": {
                        "owner_name": "Clinic Partner",
                        "owner_type": "clinic",
                        "subject": "Your DigiQ Clinic Registration OTP",
                        "message_preview": f"Clinic registration OTP sent to {email}",
                        "provider": "smtp",
                    },
                }
            )
            email_attempted, email_sent, email_reason = True, True, None
        else:
            email_attempted, email_sent, email_reason = False, False, email_readiness.reason
    else:
        email_attempted, email_sent, email_reason = False, False, "No email provided."

    if deliveries:
        queued = enqueue_direct_template_deliveries(deliveries)
        if not queued:
            if sms_sent:
                sms_attempted, sms_sent, sms_reason = False, False, "Notification queue is full."
            if email_sent:
                email_attempted, email_sent, email_reason = False, False, "Notification queue is full."

    delivered_targets: list[str] = []
    if sms_sent:
        delivered_targets.append(phone)
    if email and email_sent:
        delivered_targets.append(email)

    if delivered_targets:
        message = f"A 6-digit verification OTP has been sent to {' and '.join(delivered_targets)}."
    else:
        target_desc = f"{phone} and {email}" if email else phone
        message = f"Verification OTP generated for {target_desc}."

    response: dict = {
        "challengeId": str(challenge.id),
        "phone": phone,
        "email": email,
        "expiresInSeconds": OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": OTP_RESEND_COOLDOWN_SECONDS,
        "channels": {
            "sms": {
                "attempted": sms_attempted,
                "sent": sms_sent,
                "reason": sms_reason,
            },
            "email": {
                "attempted": email_attempted,
                "sent": email_sent,
                "reason": email_reason,
            },
        },
        "message": message,
    }

    if settings.environment != "production" and not delivered_targets:
        logger.info("Dev clinic registration OTP for %s: %s", phone, otp)
        response["devOtp"] = otp

    return response


@router.post("/otp/verify")
def verify_registration_otp(
    payload: VerifyOtpPayload,
    request: Request,
    db: Session = Depends(get_db),
) -> dict:
    meta = extract_client_metadata(request)
    allowed_ip, retry_ip = otp_verify_rate_limiter.check_and_record(f"ip:{meta.ip_address}")
    if not allowed_ip:
        raise HTTPException(
            status_code=429,
            detail={
                "error": f"Too many verification attempts. Please try again in {retry_ip} seconds.",
                "code": "RATE_LIMITED",
                "retryAfterSeconds": retry_ip,
            },
        )

    try:
        cid = uuid.UUID(payload.challengeId)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid verification session. Please request a new OTP.", "code": "INVALID_CHALLENGE"},
        )

    challenge = db.get(ClinicRegistrationOtpChallenge, cid)
    if not challenge:
        raise HTTPException(
            status_code=400,
            detail={"error": "Verification session not found. Please request a new OTP.", "code": "INVALID_CHALLENGE"},
        )

    if challenge.consumed_at is not None:
        raise HTTPException(
            status_code=400,
            detail={"error": "This verification code has already been used.", "code": "OTP_ALREADY_USED"},
        )

    now = utcnow()
    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise HTTPException(
            status_code=400,
            detail={"error": "OTP has expired. Please request a new code.", "code": "OTP_EXPIRED"},
        )

    if challenge.attempt_count >= challenge.max_attempts:
        raise HTTPException(
            status_code=429,
            detail={"error": "Maximum OTP attempts reached. Please request a new code.", "code": "OTP_MAX_ATTEMPTS"},
        )

    otp_clean = payload.otp.strip()
    expected_hash = _otp_hash(challenge.phone, otp_clean)
    if not constant_time_equals(challenge.otp_hash, expected_hash):
        challenge.attempt_count += 1
        db.commit()
        remaining = max(0, challenge.max_attempts - challenge.attempt_count)
        if remaining == 0:
            raise HTTPException(
                status_code=429,
                detail={
                    "error": "Maximum OTP attempts reached. Please request a new code.",
                    "code": "OTP_MAX_ATTEMPTS",
                    "remainingAttempts": 0,
                },
            )
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Invalid OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
                "code": "INVALID_OTP",
                "remainingAttempts": remaining,
            },
        )

    verification_token = secrets.token_urlsafe(32)
    challenge.verified_at = now
    challenge.verification_token_hash = hash_session_token(verification_token)
    challenge.verification_expires_at = now + timedelta(minutes=VERIFICATION_TOKEN_EXPIRY_MINUTES)
    db.commit()

    return {
        "verified": True,
        "verificationToken": verification_token,
        "phone": challenge.phone,
        "email": challenge.email,
        "expiresInSeconds": VERIFICATION_TOKEN_EXPIRY_MINUTES * 60,
    }


@router.get("/slug-preview")
def preview_clinic_slug(
    name: str = Query(..., min_length=1, max_length=180),
    db: Session = Depends(get_db),
) -> dict:
    slug, base_slug = resolve_unique_slug(db, name)
    return {
        "slug": slug,
        "baseSlug": base_slug,
        "available": slug == base_slug,
    }


@router.get("/pincode/{pincode}")
def lookup_indian_pincode(pincode: str) -> dict:
    cleaned = (pincode or "").strip()
    if not PINCODE_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid 6-digit Indian pincode.", "code": "INVALID_PINCODE"},
        )
    try:
        return fetch_indian_pincode(cleaned)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("India Post pincode lookup failed for %s: %s", cleaned, exc)
        raise HTTPException(
            status_code=502,
            detail={"error": "Could not reach India Post pincode service. Please try again.", "code": "PINCODE_LOOKUP_FAILED"},
        )


@router.post("/complete", status_code=201)
def complete_clinic_registration(
    payload: CompleteRegistrationPayload,
    request: Request,
    db: Session = Depends(get_db),
) -> dict:
    token_hash = hash_session_token(payload.verificationToken.strip())
    challenge = (
        db.query(ClinicRegistrationOtpChallenge)
        .filter(ClinicRegistrationOtpChallenge.verification_token_hash == token_hash)
        .first()
    )
    if not challenge or challenge.verified_at is None:
        raise HTTPException(
            status_code=400,
            detail={"error": "Phone verification is required before completing registration.", "code": "INVALID_VERIFICATION_TOKEN"},
        )
    if challenge.consumed_at is not None:
        raise HTTPException(
            status_code=400,
            detail={"error": "This verification session has already been completed.", "code": "VERIFICATION_CONSUMED"},
        )

    now = utcnow()
    ver_exp = _ensure_tz(challenge.verification_expires_at)
    if ver_exp is not None and ver_exp <= now:
        raise HTTPException(
            status_code=400,
            detail={"error": "Your verification session expired. Please verify your mobile number again.", "code": "VERIFICATION_EXPIRED"},
        )

    clinic_name = payload.clinicName.strip()
    if len(clinic_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Clinic name must be at least 2 characters long.", "code": "VALIDATION_ERROR"},
        )

    if payload.password != payload.confirmPassword:
        raise HTTPException(
            status_code=400,
            detail={"error": "Password and Confirm Password do not match.", "code": "PASSWORD_MISMATCH"},
        )

    pw_errors = validate_password_strength(payload.password)
    if pw_errors:
        raise HTTPException(
            status_code=400,
            detail={"error": pw_errors[0], "errors": pw_errors, "code": "WEAK_PASSWORD"},
        )

    if not payload.consentAccepted:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) to complete clinic registration.",
                "code": "CONSENT_REQUIRED",
            },
        )

    pincode: str | None = None
    country: str | None = None
    state: str | None = None
    city: str | None = None
    address_line_1: str | None = None
    address_line_2: str | None = None

    if payload.clinicType == "individual":
        pincode = (payload.pincode or "").strip()
        country = (payload.country or "").strip()
        state = (payload.state or "").strip()
        city = (payload.city or "").strip()
        address_line_1 = (payload.addressLine1 or "").strip()
        address_line_2 = (payload.addressLine2 or "").strip() or None

        if not PINCODE_RE.match(pincode):
            raise HTTPException(
                status_code=400,
                detail={"error": "A valid 6-digit Indian pincode is required for an Individual clinic.", "code": "VALIDATION_ERROR"},
            )
        if not country or not state or not city:
            raise HTTPException(
                status_code=400,
                detail={"error": "Country, State, and City are required for an Individual clinic.", "code": "VALIDATION_ERROR"},
            )
        if not address_line_1:
            raise HTTPException(
                status_code=400,
                detail={"error": "Address Line 1 is required for an Individual clinic.", "code": "VALIDATION_ERROR"},
            )

    if db.query(ClinicRegistration.id).filter(ClinicRegistration.phone == challenge.phone).first():
        raise HTTPException(
            status_code=409,
            detail={"error": "A clinic is already registered with this mobile number.", "code": "PHONE_ALREADY_REGISTERED"},
        )
    if challenge.email and db.query(ClinicRegistration.id).filter(ClinicRegistration.email == challenge.email).first():
        raise HTTPException(
            status_code=409,
            detail={"error": "A clinic is already registered with this email address.", "code": "EMAIL_ALREADY_REGISTERED"},
        )

    slug, _ = resolve_unique_slug(db, (payload.slug or "").strip() or clinic_name)

    clinic = ClinicRegistration(
        phone=challenge.phone,
        email=challenge.email,
        clinic_name=clinic_name,
        slug=slug,
        clinic_type=payload.clinicType,
        password_hash=hash_password(payload.password),
        pincode=pincode,
        country=country,
        state=state,
        city=city,
        address_line_1=address_line_1,
        address_line_2=address_line_2,
        status="active",
        phone_verified_at=challenge.verified_at,
        email_verified_at=challenge.verified_at if challenge.email else None,
        consent_accepted_at=now,
    )
    start_clinic_free_trial(clinic, started_at=now)
    challenge.consumed_at = now
    db.add(clinic)
    db.flush()
    notify_super_admin_clinic_registered(db, clinic)
    db.commit()
    db.refresh(clinic)

    trial_info = compute_clinic_trial_info(clinic, now=now)
    trial_end_date_display = format_trial_end_date_ist(clinic.trial_ends_at)
    login_url = _build_login_url(request)
    welcome_email_sent = False
    welcome_email_note: str | None = None
    if clinic.email:
        email_readiness = check_template_email_ready(db, template_key="clinic_registration_welcome")
        if email_readiness.ready:
            queued = enqueue_direct_template_deliveries(
                [
                    {
                        "channel": "email",
                        "template_key": "clinic_registration_welcome",
                        "recipient": clinic.email,
                        "variables": {
                            "clinic_name": clinic.clinic_name,
                            "clinic_slug": clinic.slug,
                            "login_url": login_url,
                            "trial_end_date": trial_end_date_display,
                        },
                        "log": {
                            "owner_name": clinic.clinic_name,
                            "owner_type": "clinic",
                            "subject": f"Welcome to DigiQ, {clinic.clinic_name}! Your 30-Day Free Trial Is Active",
                            "message_preview": f"Welcome email with 30-day free trial details sent to {clinic.clinic_name} ({clinic.slug}).",
                            "provider": "smtp",
                        },
                    }
                ]
            )
            welcome_email_sent = queued
            if not queued:
                welcome_email_note = "Notification queue is full."
        else:
            welcome_email_note = email_readiness.reason

    enqueue_template_notifications(
        [
            {
                "template_key": "clinic_registration_welcome",
                "owner_type": "clinic",
                "owner_name": clinic.clinic_name,
                "to_phone": clinic.phone,
                "send_email": False,
                "variables": {
                    "clinic_name": clinic.clinic_name,
                    "clinic_slug": clinic.slug,
                    "login_url": login_url,
                },
            }
        ]
    )

    return {
        "clinic": {
            "id": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "email": clinic.email,
            "pincode": clinic.pincode,
            "country": clinic.country,
            "state": clinic.state,
            "city": clinic.city,
            "addressLine1": clinic.address_line_1,
            "addressLine2": clinic.address_line_2,
            "trial": trial_info,
        },
        "trial": trial_info,
        "welcomeEmailSent": welcome_email_sent,
        "welcomeEmailNote": welcome_email_note,
        "loginPath": "/clinic-login",
    }
