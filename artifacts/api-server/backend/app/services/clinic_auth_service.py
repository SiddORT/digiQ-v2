import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.models import ClinicRegistration, ClinicSession, utcnow
from app.security import (
    ClientMetadata,
    clinic_login_rate_limiter,
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    password_needs_rehash,
    verify_password,
)

# Pre-computed dummy Argon2id hash to equalize timing on unknown account lookups
_DUMMY_CLINIC_HASH = hash_password("DigiQ#ClinicTimingEqualizer!84729103")


class ClinicAuthError(Exception):
    def __init__(
        self,
        message: str,
        *,
        status_code: int = 401,
        code: str = "CLINIC_AUTH_ERROR",
        locked_until: str | None = None,
        retry_after_seconds: int | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.locked_until = locked_until
        self.retry_after_seconds = retry_after_seconds


@dataclass
class ClinicLoginResult:
    clinic: ClinicRegistration
    session: ClinicSession
    raw_token: str
    csrf_token: str


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def normalize_login_identifier(raw: str) -> tuple[str, str]:
    """Return (kind, normalized_value) where kind is 'email' or 'phone'."""
    trimmed = (raw or "").strip()
    if "@" in trimmed:
        return "email", trimmed.lower()

    cleaned = re.sub(r"[\s\-()]+", "", trimmed)
    if cleaned.startswith("+"):
        digits = cleaned[1:]
        if digits.isdigit() and 10 <= len(digits) <= 15:
            return "phone", f"+{digits}"
        return "phone", cleaned
    if cleaned.startswith("0") and len(cleaned) == 11 and cleaned[1:].isdigit():
        cleaned = cleaned[1:]
    if len(cleaned) == 10 and cleaned.isdigit() and cleaned[0] in "6789":
        return "phone", f"+91{cleaned}"
    if len(cleaned) == 12 and cleaned.startswith("91") and cleaned.isdigit():
        return "phone", f"+{cleaned}"
    return "phone", cleaned


def serialize_clinic(clinic: ClinicRegistration) -> dict:
    return {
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
        "status": clinic.status,
        "createdAt": _iso(clinic.created_at) or "",
        "updatedAt": _iso(clinic.updated_at) or "",
        "lastLoginAt": _iso(clinic.last_login_at),
    }


def _is_clinic_session_expired(session: ClinicSession, now: datetime) -> bool:
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at <= now:
        return True

    last_activity = session.last_activity_at
    if last_activity.tzinfo is None:
        last_activity = last_activity.replace(tzinfo=timezone.utc)
    idle_cutoff = last_activity + timedelta(minutes=settings.session_idle_timeout_minutes)
    return idle_cutoff <= now


def create_clinic_session(
    db: Session,
    *,
    clinic: ClinicRegistration,
    metadata: ClientMetadata,
    remember_me: bool = False,
) -> tuple[ClinicSession, str, str]:
    now = utcnow()
    raw_token = generate_session_token()
    token_hash = hash_session_token(raw_token)
    csrf_token = generate_csrf_token()

    if remember_me:
        expires_at = now + timedelta(days=settings.session_remember_me_days)
    else:
        expires_at = now + timedelta(hours=settings.session_absolute_timeout_hours)

    session = ClinicSession(
        clinic_id=clinic.id,
        session_token_hash=token_hash,
        csrf_token=csrf_token,
        device_name=metadata.device_name,
        browser=metadata.browser,
        operating_system=metadata.operating_system,
        ip_address=metadata.ip_address,
        created_at=now,
        last_activity_at=now,
        expires_at=expires_at,
        status="active",
    )
    db.add(session)
    db.flush()
    return session, raw_token, csrf_token


def validate_clinic_session_token(
    db: Session, raw_token: str
) -> tuple[ClinicSession, ClinicRegistration] | None:
    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(ClinicSession)
        .options(joinedload(ClinicSession.clinic))
        .where(ClinicSession.session_token_hash == token_hash)
    )
    if session is None:
        return None

    if session.status != "active" or session.revoked_at is not None:
        return None

    now = utcnow()
    if _is_clinic_session_expired(session, now):
        session.status = "expired"
        db.commit()
        return None

    clinic = session.clinic
    if clinic is None or clinic.status != "active":
        return None

    session.last_activity_at = now
    db.commit()
    return session, clinic


def revoke_clinic_session(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    session_id: uuid.UUID,
) -> ClinicSession | None:
    session = db.scalar(
        select(ClinicSession).where(
            ClinicSession.id == session_id,
            ClinicSession.clinic_id == clinic_id,
        )
    )
    if session is None:
        return None

    if session.status != "revoked":
        session.status = "revoked"
        session.revoked_at = utcnow()
        db.commit()

    return session


def authenticate_clinic(
    db: Session,
    *,
    identifier: str,
    password: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> ClinicLoginResult:
    kind, normalized_id = normalize_login_identifier(identifier)
    now = utcnow()

    # 1. Rate limiting (per IP and per identifier)
    ip_allowed, ip_retry = clinic_login_rate_limiter.check_and_record(f"ip:{metadata.ip_address}")
    id_allowed, id_retry = clinic_login_rate_limiter.check_and_record(f"{kind}:{normalized_id}")
    if not ip_allowed or not id_allowed:
        retry_after = max(ip_retry, id_retry)
        raise ClinicAuthError(
            f"Too many sign-in attempts. Please retry in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    # 2. Look up clinic by email or normalized mobile number
    if kind == "email":
        clinic = db.scalar(
            select(ClinicRegistration).where(
                func.lower(ClinicRegistration.email) == normalized_id
            )
        )
    else:
        clinic = db.scalar(
            select(ClinicRegistration).where(ClinicRegistration.phone == normalized_id)
        )

    if clinic is None:
        # Equalize response timing against user enumeration
        verify_password(_DUMMY_CLINIC_HASH, password)
        raise ClinicAuthError(
            "Invalid mobile number, email, or password.",
            status_code=401,
            code="INVALID_CREDENTIALS",
        )

    # 3. Check temporary lockout
    if clinic.locked_until is not None:
        locked_until = clinic.locked_until
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=timezone.utc)
        if locked_until > now:
            raise ClinicAuthError(
                "Clinic account is temporarily locked due to multiple failed sign-in attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(locked_until),
            )
        clinic.locked_until = None
        clinic.failed_login_count = 0

    # 4. Reject non-active clinics
    if clinic.status == "suspended":
        raise ClinicAuthError(
            "This clinic account is suspended. Please contact DigiQ support.",
            status_code=403,
            code="CLINIC_SUSPENDED",
        )
    if clinic.status != "active":
        raise ClinicAuthError(
            "This clinic account is not active yet. Please contact DigiQ support.",
            status_code=403,
            code="CLINIC_INACTIVE",
        )

    # 5. Verify Argon2id password hash
    if not verify_password(clinic.password_hash, password):
        clinic.failed_login_count = (clinic.failed_login_count or 0) + 1
        if clinic.failed_login_count >= settings.max_failed_attempts:
            lock_until = now + timedelta(minutes=settings.lockout_duration_minutes)
            clinic.locked_until = lock_until
            clinic.failed_login_count = 0
            db.commit()
            raise ClinicAuthError(
                f"Clinic account locked for {settings.lockout_duration_minutes} minutes after repeated failed sign-in attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(lock_until),
            )
        db.commit()
        raise ClinicAuthError(
            "Invalid mobile number, email, or password.",
            status_code=401,
            code="INVALID_CREDENTIALS",
        )

    # 6. Successful sign-in
    if password_needs_rehash(clinic.password_hash):
        clinic.password_hash = hash_password(password)

    clinic.failed_login_count = 0
    clinic.locked_until = None
    clinic.last_login_at = now
    clinic.updated_at = now

    session, raw_token, csrf_token = create_clinic_session(
        db,
        clinic=clinic,
        metadata=metadata,
        remember_me=remember_me,
    )
    db.commit()

    return ClinicLoginResult(
        clinic=clinic,
        session=session,
        raw_token=raw_token,
        csrf_token=csrf_token,
    )
