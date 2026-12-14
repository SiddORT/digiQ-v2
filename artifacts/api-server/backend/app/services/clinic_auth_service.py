import logging
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.orm import Session, joinedload, object_session

from app.config import settings
from app.models import ClinicAuthChallenge, ClinicBranch, ClinicRegistration, ClinicSession, utcnow
from app.security import (
    ClientMetadata,
    clinic_login_rate_limiter,
    clinic_otp_send_rate_limiter,
    clinic_otp_verify_rate_limiter,
    clinic_password_change_rate_limiter,
    clinic_password_reset_rate_limiter,
    constant_time_equals,
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    password_needs_rehash,
    validate_password_strength,
    verify_password,
)
from app.services.clinic_quota_service import (
    compute_clinic_booking_lock,
    compute_clinic_plan_expiry_info,
)
from app.services.clinic_trial_service import compute_clinic_trial_info
from app.services.messaging_service import (
    check_template_email_ready,
    check_template_sms_ready,
)
from app.services.notification_jobs import (
    enqueue_direct_template_deliveries,
    enqueue_template_notifications,
)
from app.services.notification_service import (
    build_portal_url,
    format_ist_timestamp,
)

logger = logging.getLogger("digiq.clinic_auth")

CLINIC_OTP_EXPIRY_MINUTES = 10
CLINIC_OTP_RESEND_COOLDOWN_SECONDS = 30
CLINIC_OTP_MAX_ATTEMPTS = 5
PASSWORD_RESET_LINK_EXPIRY_MINUTES = 30
PASSWORD_RESET_TOKEN_EXPIRY_MINUTES = 15
PASSWORD_RESET_EMAIL_COOLDOWN_SECONDS = 30

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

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
        remaining_attempts: int | None = None,
        details: list[str] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.locked_until = locked_until
        self.retry_after_seconds = retry_after_seconds
        self.remaining_attempts = remaining_attempts
        self.details = details


@dataclass
class ClinicLoginResult:
    clinic: ClinicRegistration
    session: ClinicSession
    raw_token: str
    csrf_token: str
    branch: ClinicBranch | None = None


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _mask_email(email: str) -> str:
    trimmed = (email or "").strip()
    if "@" not in trimmed:
        return trimmed
    local, domain = trimmed.split("@", 1)
    if len(local) <= 2:
        masked_local = f"{local[:1]}•••"
    else:
        masked_local = f"{local[:2]}•••{local[-1:]}"
    return f"{masked_local}@{domain}"


def normalize_login_identifier(raw: str) -> tuple[str, str]:
    """Return (kind, normalized_value) where kind is 'email', 'phone', or 'clinic_id'."""
    trimmed = (raw or "").strip()
    if "@" in trimmed:
        return "email", trimmed.lower()

    cleaned = re.sub(r"[\s\-()]+", "", trimmed)
    if cleaned.startswith("+"):
        digits = cleaned[1:]
        if digits.isdigit() and 10 <= len(digits) <= 15:
            return "phone", f"+{digits}"
    if cleaned.startswith("0") and len(cleaned) == 11 and cleaned[1:].isdigit():
        cleaned = cleaned[1:]
    if len(cleaned) == 10 and cleaned.isdigit() and cleaned[0] in "6789":
        return "phone", f"+91{cleaned}"
    if len(cleaned) == 12 and cleaned.startswith("91") and cleaned.isdigit():
        return "phone", f"+{cleaned}"

    # Otherwise treat as a Clinic ID (case-insensitive uppercase)
    return "clinic_id", trimmed.upper()


def serialize_branch_summary(branch: ClinicBranch) -> dict:
    return {
        "id": str(branch.id),
        "clinicId": str(branch.clinic_id),
        "branchName": branch.branch_name,
        "branchCode": branch.branch_code,
        "loginId": branch.login_id,
        "loginEnabled": branch.login_enabled,
        "hasPassword": bool(branch.password_hash),
        "phone": branch.phone,
        "email": branch.email,
        "pincode": branch.pincode,
        "country": branch.country,
        "state": branch.state,
        "city": branch.city,
        "addressLine1": branch.address_line_1,
        "addressLine2": branch.address_line_2,
        "isPrimary": branch.is_primary,
        "status": branch.status,
        "dailySummaryEnabled": bool(branch.daily_summary_enabled),
        "dailySummaryHourIst": branch.daily_summary_hour_ist,
        "effectiveDailySummaryHourIst": (
            branch.daily_summary_hour_ist
            if branch.daily_summary_hour_ist is not None
            else settings.daily_summary_hour_ist
        ),
        "defaultDailySummaryHourIst": settings.daily_summary_hour_ist,
        "lastLoginAt": _iso(branch.last_login_at),
        "credentialsSentAt": _iso(branch.credentials_sent_at),
    }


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
        "dailySummaryEnabled": bool(clinic.daily_summary_enabled),
        "dailySummaryHourIst": clinic.daily_summary_hour_ist,
        "effectiveDailySummaryHourIst": (
            clinic.daily_summary_hour_ist
            if clinic.daily_summary_hour_ist is not None
            else settings.daily_summary_hour_ist
        ),
        "defaultDailySummaryHourIst": settings.daily_summary_hour_ist,
        "createdAt": _iso(clinic.created_at) or "",
        "updatedAt": _iso(clinic.updated_at) or "",
        "lastLoginAt": _iso(clinic.last_login_at),
        "subscriptionPlanId": str(clinic.subscription_plan_id) if clinic.subscription_plan_id else None,
        "planStartedAt": _iso(clinic.plan_started_at),
        "planExpiresAt": _iso(clinic.plan_expires_at),
        "planExpiry": compute_clinic_plan_expiry_info(
            clinic, clinic.subscription_plan if clinic.subscription_plan_id else None
        ),
        "bookingLock": compute_clinic_booking_lock(object_session(clinic), clinic),
        "trial": compute_clinic_trial_info(clinic),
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
    branch: ClinicBranch | None = None,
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
        branch_id=branch.id if branch is not None else None,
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
        .options(joinedload(ClinicSession.clinic), joinedload(ClinicSession.branch))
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

    if session.branch_id is not None:
        branch = session.branch
        if branch is None or branch.status != "active" or not branch.login_enabled:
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

    # 2. Look up clinic by email or normalized mobile number, or individual branch by Clinic ID
    clinic: ClinicRegistration | None = None
    branch: ClinicBranch | None = None

    if kind == "email":
        clinic = db.scalar(
            select(ClinicRegistration).where(
                func.lower(ClinicRegistration.email) == normalized_id
            )
        )
        if clinic is None:
            branch = db.scalar(
                select(ClinicBranch)
                .options(joinedload(ClinicBranch.clinic))
                .where(
                    func.lower(ClinicBranch.email) == normalized_id,
                    ClinicBranch.login_enabled.is_(True),
                )
            )
    elif kind == "phone":
        clinic = db.scalar(
            select(ClinicRegistration).where(ClinicRegistration.phone == normalized_id)
        )
        if clinic is None:
            branch = db.scalar(
                select(ClinicBranch)
                .options(joinedload(ClinicBranch.clinic))
                .where(
                    or_(
                        func.upper(ClinicBranch.login_id) == (identifier or "").strip().upper(),
                        and_(
                            ClinicBranch.phone == normalized_id,
                            ClinicBranch.login_enabled.is_(True),
                        ),
                    )
                )
            )
    else:
        branch = db.scalar(
            select(ClinicBranch)
            .options(joinedload(ClinicBranch.clinic))
            .where(func.upper(ClinicBranch.login_id) == normalized_id)
        )

    # 2b. Individual branch login path (Clinic ID + predefined password)
    if branch is not None:
        parent_clinic = branch.clinic
        if branch.locked_until is not None:
            locked_until = branch.locked_until
            if locked_until.tzinfo is None:
                locked_until = locked_until.replace(tzinfo=timezone.utc)
            if locked_until > now:
                raise ClinicAuthError(
                    "This clinic login is temporarily locked due to multiple failed sign-in attempts.",
                    status_code=423,
                    code="ACCOUNT_LOCKED",
                    locked_until=_iso(locked_until),
                )
            branch.locked_until = None
            branch.failed_login_count = 0

        if parent_clinic is None or parent_clinic.status == "suspended":
            raise ClinicAuthError(
                "This clinic group account is suspended. Please contact DigiQ support.",
                status_code=403,
                code="CLINIC_SUSPENDED",
            )
        if parent_clinic.status != "active":
            raise ClinicAuthError(
                "This clinic group account is not active yet. Please contact DigiQ support.",
                status_code=403,
                code="CLINIC_INACTIVE",
            )
        if branch.status != "active":
            raise ClinicAuthError(
                "This clinic branch is inactive. Please contact your Group Clinic administrator.",
                status_code=403,
                code="CLINIC_INACTIVE",
            )
        if not branch.login_enabled or not branch.password_hash:
            raise ClinicAuthError(
                "Individual login is disabled for this clinic. Please contact your Group Clinic administrator.",
                status_code=403,
                code="BRANCH_LOGIN_DISABLED",
            )

        if not verify_password(branch.password_hash, password):
            branch.failed_login_count = (branch.failed_login_count or 0) + 1
            if branch.failed_login_count >= settings.max_failed_attempts:
                lock_until = now + timedelta(minutes=settings.lockout_duration_minutes)
                branch.locked_until = lock_until
                branch.failed_login_count = 0
                db.commit()
                raise ClinicAuthError(
                    f"Clinic login locked for {settings.lockout_duration_minutes} minutes after repeated failed sign-in attempts.",
                    status_code=423,
                    code="ACCOUNT_LOCKED",
                    locked_until=_iso(lock_until),
                )
            db.commit()
            raise ClinicAuthError(
                "Invalid mobile number, email, Clinic ID, or password.",
                status_code=401,
                code="INVALID_CREDENTIALS",
            )

        if password_needs_rehash(branch.password_hash):
            branch.password_hash = hash_password(password)

        branch.failed_login_count = 0
        branch.locked_until = None
        branch.last_login_at = now
        branch.updated_at = now

        session, raw_token, csrf_token = create_clinic_session(
            db,
            clinic=parent_clinic,
            branch=branch,
            metadata=metadata,
            remember_me=remember_me,
        )
        db.commit()

        return ClinicLoginResult(
            clinic=parent_clinic,
            branch=branch,
            session=session,
            raw_token=raw_token,
            csrf_token=csrf_token,
        )

    if clinic is None:
        # Equalize response timing against user enumeration
        verify_password(_DUMMY_CLINIC_HASH, password)
        raise ClinicAuthError(
            "Invalid mobile number, email, Clinic ID, or password.",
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


def _ensure_tz(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def normalize_clinic_phone(raw: str) -> str:
    cleaned = re.sub(r"[\s\-()]+", "", (raw or "").strip())
    if cleaned.startswith("+"):
        digits = cleaned[1:]
        if not digits.isdigit() or not (10 <= len(digits) <= 15):
            raise ClinicAuthError(
                "Please enter a valid mobile number.",
                status_code=400,
                code="INVALID_PHONE",
            )
        return f"+{digits}"
    if cleaned.startswith("0") and len(cleaned) == 11 and cleaned[1:].isdigit():
        cleaned = cleaned[1:]
    if len(cleaned) == 10 and cleaned.isdigit() and cleaned[0] in "6789":
        return f"+91{cleaned}"
    if len(cleaned) == 12 and cleaned.startswith("91") and cleaned.isdigit():
        return f"+{cleaned}"
    raise ClinicAuthError(
        "Please enter a valid 10-digit Indian mobile number or include a country code (e.g. +91 9876543210).",
        status_code=400,
        code="INVALID_PHONE",
    )


def normalize_clinic_email(raw: str) -> str:
    val = (raw or "").strip().lower()
    if not val or not EMAIL_RE.match(val):
        raise ClinicAuthError(
            "Please enter a valid email address.",
            status_code=400,
            code="INVALID_EMAIL",
        )
    return val


def _challenge_otp_hash(purpose: str, destination: str, otp: str) -> str:
    return hash_session_token(f"clinic-auth-otp:{purpose}:{destination}:{otp}")


def _reset_token_hash(raw_token: str) -> str:
    return hash_session_token(f"clinic-reset-token:{raw_token}")


def _check_clinic_active(clinic: ClinicRegistration, *, check_lockout: bool, now: datetime) -> None:
    if check_lockout and clinic.locked_until is not None:
        locked_until = _ensure_tz(clinic.locked_until)
        if locked_until is not None and locked_until > now:
            raise ClinicAuthError(
                "Clinic account is temporarily locked due to multiple failed sign-in attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(locked_until),
            )
        clinic.locked_until = None
        clinic.failed_login_count = 0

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


def revoke_all_clinic_sessions(db: Session, *, clinic_id: uuid.UUID, now: datetime | None = None) -> int:
    ts = now or utcnow()
    result = db.execute(
        update(ClinicSession)
        .where(
            ClinicSession.clinic_id == clinic_id,
            ClinicSession.status == "active",
        )
        .values(status="revoked", revoked_at=ts)
    )
    return result.rowcount or 0


def revoke_other_clinic_sessions(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    keep_session_id: uuid.UUID,
    now: datetime | None = None,
) -> int:
    ts = now or utcnow()
    scope_filter = (
        ClinicSession.branch_id == branch_id
        if branch_id is not None
        else ClinicSession.branch_id.is_(None)
    )
    result = db.execute(
        update(ClinicSession)
        .where(
            ClinicSession.clinic_id == clinic_id,
            scope_filter,
            ClinicSession.id != keep_session_id,
            ClinicSession.status == "active",
        )
        .values(status="revoked", revoked_at=ts)
    )
    return result.rowcount or 0


def change_clinic_password(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    current_session_id: uuid.UUID,
    current_password: str,
    new_password: str,
    confirm_password: str,
    metadata: ClientMetadata,
) -> dict:
    account_key = f"branch:{branch.id}" if branch is not None else f"clinic:{clinic.id}"
    ip_allowed, ip_retry = clinic_password_change_rate_limiter.check_and_record(
        f"ip:{metadata.ip_address}"
    )
    account_allowed, account_retry = clinic_password_change_rate_limiter.check_and_record(
        account_key
    )
    if not ip_allowed or not account_allowed:
        retry_after = max(ip_retry, account_retry)
        raise ClinicAuthError(
            f"Too many password change attempts. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    target_hash = branch.password_hash if branch is not None else clinic.password_hash
    if not target_hash or not verify_password(target_hash, current_password):
        raise ClinicAuthError(
            "Current password is incorrect.",
            status_code=401,
            code="INVALID_PASSWORD",
        )

    if new_password != confirm_password:
        raise ClinicAuthError(
            "New password and confirmation password do not match.",
            status_code=400,
            code="PASSWORD_MISMATCH",
        )

    strength_errors = validate_password_strength(new_password)
    if strength_errors:
        raise ClinicAuthError(
            strength_errors[0],
            status_code=400,
            code="WEAK_PASSWORD",
            details=strength_errors,
        )

    if verify_password(target_hash, new_password):
        raise ClinicAuthError(
            "New password must be different from your current password.",
            status_code=400,
            code="PASSWORD_REUSE",
        )

    now = utcnow()
    new_hash = hash_password(new_password)

    if branch is not None:
        branch.password_hash = new_hash
        branch.failed_login_count = 0
        branch.locked_until = None
        branch.updated_at = now
        owner_name = f"{clinic.clinic_name} - {branch.branch_name}"
        display_name = f"{clinic.clinic_name} ({branch.branch_name})"
        to_email = branch.email or clinic.email
        to_phone = branch.phone or clinic.phone
    else:
        clinic.password_hash = new_hash
        clinic.failed_login_count = 0
        clinic.locked_until = None
        clinic.updated_at = now
        owner_name = clinic.clinic_name
        display_name = clinic.clinic_name
        to_email = clinic.email
        to_phone = clinic.phone

    revoked_count = revoke_other_clinic_sessions(
        db,
        clinic_id=clinic.id,
        branch_id=branch.id if branch is not None else None,
        keep_session_id=current_session_id,
        now=now,
    )
    db.commit()

    enqueue_template_notifications(
        [
            {
                "template_key": "clinic_password_changed",
                "owner_type": "clinic",
                "owner_name": owner_name,
                "to_email": to_email,
                "to_phone": to_phone,
                "variables": {
                    "clinic_name": display_name,
                    "changed_at": format_ist_timestamp(now),
                    "login_url": build_portal_url("/clinic-login"),
                },
            }
        ]
    )

    message = (
        "Password updated successfully. Other active sessions have been signed out."
        if revoked_count > 0
        else "Password updated successfully."
    )
    return {
        "message": message,
        "revokedSessionCount": revoked_count,
    }


def send_clinic_login_otp(
    db: Session,
    *,
    identifier: str | None = None,
    phone: str | None = None,
    metadata: ClientMetadata,
) -> dict:
    raw_identifier = (identifier if identifier is not None else phone or "").strip()
    if not raw_identifier:
        raise ClinicAuthError(
            "Please enter a valid mobile number or registered email address.",
            status_code=400,
            code="INVALID_IDENTIFIER",
        )

    if "@" in raw_identifier:
        lookup_kind = "email"
        lookup_value = normalize_clinic_email(raw_identifier)
    else:
        lookup_kind = "phone"
        lookup_value = normalize_clinic_phone(raw_identifier)

    now = utcnow()

    ip_allowed, ip_retry = clinic_otp_send_rate_limiter.check_and_record(f"login-otp:ip:{metadata.ip_address}")
    id_allowed, id_retry = clinic_otp_send_rate_limiter.check_and_record(f"login-otp:{lookup_kind}:{lookup_value}")
    if not ip_allowed or not id_allowed:
        retry_after = max(ip_retry, id_retry)
        raise ClinicAuthError(
            f"Too many OTP requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    if lookup_kind == "email":
        clinic = db.scalar(
            select(ClinicRegistration).where(func.lower(ClinicRegistration.email) == lookup_value)
        )
        if clinic is None:
            raise ClinicAuthError(
                "No registered clinic account was found for this email address.",
                status_code=404,
                code="CLINIC_NOT_FOUND",
            )
    else:
        clinic = db.scalar(
            select(ClinicRegistration).where(ClinicRegistration.phone == lookup_value)
        )
        if clinic is None:
            raise ClinicAuthError(
                "No registered clinic account was found for this mobile number.",
                status_code=404,
                code="CLINIC_NOT_FOUND",
            )

    _check_clinic_active(clinic, check_lockout=True, now=now)

    latest = db.scalar(
        select(ClinicAuthChallenge)
        .where(
            ClinicAuthChallenge.clinic_id == clinic.id,
            ClinicAuthChallenge.purpose == "login_otp",
        )
        .order_by(ClinicAuthChallenge.created_at.desc())
        .limit(1)
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < CLINIC_OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(CLINIC_OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise ClinicAuthError(
                    f"Please wait {wait_seconds} seconds before requesting another OTP.",
                    status_code=429,
                    code="OTP_COOLDOWN",
                    retry_after_seconds=wait_seconds,
                )

    # Invalidate any prior unconsumed login OTPs for this clinic so only the latest code is valid
    db.execute(
        update(ClinicAuthChallenge)
        .where(
            ClinicAuthChallenge.clinic_id == clinic.id,
            ClinicAuthChallenge.purpose == "login_otp",
            ClinicAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    clinic_phone = (clinic.phone or "").strip()
    clinic_email = (clinic.email or "").strip() or None
    masked_email = _mask_email(clinic_email) if clinic_email else None
    challenge_destination = clinic_phone or clinic_email or lookup_value

    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge = ClinicAuthChallenge(
        clinic_id=clinic.id,
        purpose="login_otp",
        channel="sms" if clinic_phone else "email",
        destination=challenge_destination,
        code_hash=_challenge_otp_hash("login_otp", challenge_destination, otp),
        expires_at=now + timedelta(minutes=CLINIC_OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=CLINIC_OTP_MAX_ATTEMPTS,
        ip_address=metadata.ip_address,
    )
    db.add(challenge)
    db.commit()
    db.refresh(challenge)

    otp_variables = {
        "clinic_name": clinic.clinic_name,
        "otp": otp,
        "expiry_minutes": str(CLINIC_OTP_EXPIRY_MINUTES),
    }

    deliveries: list[dict] = []

    if clinic_phone:
        sms_readiness = check_template_sms_ready(db, template_key="clinic_login_otp")
        if sms_readiness.ready:
            deliveries.append(
                {
                    "channel": "sms",
                    "template_key": "clinic_login_otp",
                    "recipient": clinic_phone,
                    "variables": otp_variables,
                    "log": {
                        "owner_name": clinic.clinic_name,
                        "owner_type": "clinic",
                        "message_preview": f"Clinic login OTP sent to {clinic_phone}",
                        "provider": "KIT API",
                    },
                }
            )
            sms_attempted, sms_sent, sms_reason = True, True, None
        else:
            sms_attempted, sms_sent, sms_reason = False, False, sms_readiness.reason
    else:
        sms_attempted, sms_sent, sms_reason = False, False, "No mobile number on file."

    if clinic_email:
        email_readiness = check_template_email_ready(db, template_key="clinic_login_otp")
        if email_readiness.ready:
            deliveries.append(
                {
                    "channel": "email",
                    "template_key": "clinic_login_otp",
                    "recipient": clinic_email,
                    "variables": otp_variables,
                    "log": {
                        "owner_name": clinic.clinic_name,
                        "owner_type": "clinic",
                        "subject": "Your DigiQ Clinic Portal Login OTP",
                        "message_preview": f"Clinic login OTP sent to {masked_email}",
                        "provider": "smtp",
                    },
                }
            )
            email_attempted, email_sent, email_reason = True, True, None
        else:
            email_attempted, email_sent, email_reason = False, False, email_readiness.reason
    else:
        email_attempted, email_sent, email_reason = False, False, "No email address on file."

    if deliveries:
        queued = enqueue_direct_template_deliveries(deliveries)
        if not queued:
            if sms_sent:
                sms_attempted, sms_sent, sms_reason = False, False, "Notification queue is full."
            if email_sent:
                email_attempted, email_sent, email_reason = False, False, "Notification queue is full."

    if sms_sent and email_sent:
        message = (
            f"A 6-digit login OTP has been sent via SMS to {clinic_phone} "
            f"and email to {masked_email}."
        )
    elif sms_sent:
        message = f"A 6-digit login OTP has been sent via SMS to {clinic_phone}."
    elif email_sent:
        message = f"A 6-digit login OTP has been sent via email to {masked_email}."
    else:
        message = f"Login OTP generated for {clinic_phone}."

    response: dict = {
        "challengeId": str(challenge.id),
        "phone": clinic_phone,
        "maskedEmail": masked_email,
        "expiresInSeconds": CLINIC_OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": CLINIC_OTP_RESEND_COOLDOWN_SECONDS,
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
    if settings.environment != "production" and not (sms_sent or email_sent):
        logger.info("Dev clinic login OTP for %s: %s", clinic_phone, otp)
        response["devOtp"] = otp
    return response


def verify_clinic_login_otp(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> ClinicLoginResult:
    ip_allowed, ip_retry = clinic_otp_verify_rate_limiter.check_and_record(f"login-otp-verify:ip:{metadata.ip_address}")
    if not ip_allowed:
        raise ClinicAuthError(
            f"Too many verification attempts. Please try again in {ip_retry} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=ip_retry,
        )

    try:
        cid = uuid.UUID(challenge_id)
    except ValueError:
        raise ClinicAuthError(
            "Invalid verification session. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    challenge = db.scalar(
        select(ClinicAuthChallenge)
        .options(joinedload(ClinicAuthChallenge.clinic))
        .where(
            ClinicAuthChallenge.id == cid,
            ClinicAuthChallenge.purpose == "login_otp",
        )
    )
    if challenge is None or challenge.clinic is None:
        raise ClinicAuthError(
            "Verification session not found. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    if challenge.consumed_at is not None:
        raise ClinicAuthError(
            "This OTP has already been used. Please request a new code.",
            status_code=400,
            code="OTP_ALREADY_USED",
        )

    now = utcnow()
    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise ClinicAuthError(
            "OTP has expired. Please request a new code.",
            status_code=400,
            code="OTP_EXPIRED",
        )

    if challenge.attempt_count >= challenge.max_attempts:
        raise ClinicAuthError(
            "Maximum OTP attempts reached. Please request a new code.",
            status_code=429,
            code="OTP_MAX_ATTEMPTS",
            remaining_attempts=0,
        )

    clinic = challenge.clinic
    _check_clinic_active(clinic, check_lockout=True, now=now)

    expected_hash = _challenge_otp_hash("login_otp", challenge.destination, (otp or "").strip())
    if not constant_time_equals(challenge.code_hash, expected_hash):
        challenge.attempt_count += 1
        db.commit()
        remaining = max(0, challenge.max_attempts - challenge.attempt_count)
        if remaining == 0:
            raise ClinicAuthError(
                "Maximum OTP attempts reached. Please request a new code.",
                status_code=429,
                code="OTP_MAX_ATTEMPTS",
                remaining_attempts=0,
            )
        raise ClinicAuthError(
            f"Invalid OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
            status_code=400,
            code="INVALID_OTP",
            remaining_attempts=remaining,
        )

    challenge.verified_at = now
    challenge.consumed_at = now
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


def request_clinic_password_reset_email(
    db: Session,
    *,
    email: str,
    reset_url_base: str,
    metadata: ClientMetadata,
) -> dict:
    normalized_email = normalize_clinic_email(email)
    now = utcnow()

    ip_allowed, ip_retry = clinic_password_reset_rate_limiter.check_and_record(
        f"reset-email:ip:{metadata.ip_address}"
    )
    email_allowed, email_retry = clinic_password_reset_rate_limiter.check_and_record(
        f"reset-email:addr:{normalized_email}"
    )
    if not ip_allowed or not email_allowed:
        retry_after = max(ip_retry, email_retry)
        raise ClinicAuthError(
            f"Too many password reset requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    generic_response: dict = {
        "message": "If a clinic account is registered with this email address, a password reset link has been sent.",
        "expiresInSeconds": PASSWORD_RESET_LINK_EXPIRY_MINUTES * 60,
    }

    clinic = db.scalar(
        select(ClinicRegistration).where(func.lower(ClinicRegistration.email) == normalized_email)
    )
    if clinic is None or clinic.status != "active":
        return generic_response

    latest = db.scalar(
        select(ClinicAuthChallenge)
        .where(
            ClinicAuthChallenge.clinic_id == clinic.id,
            ClinicAuthChallenge.purpose == "password_reset_link",
        )
        .order_by(ClinicAuthChallenge.created_at.desc())
        .limit(1)
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None and (now - created_at).total_seconds() < PASSWORD_RESET_EMAIL_COOLDOWN_SECONDS:
            return generic_response

    raw_token = secrets.token_urlsafe(32)
    expires_at = now + timedelta(minutes=PASSWORD_RESET_LINK_EXPIRY_MINUTES)
    challenge = ClinicAuthChallenge(
        clinic_id=clinic.id,
        purpose="password_reset_link",
        channel="email",
        destination=normalized_email,
        token_hash=_reset_token_hash(raw_token),
        expires_at=expires_at,
        token_expires_at=expires_at,
        attempt_count=0,
        max_attempts=1,
        ip_address=metadata.ip_address,
    )
    db.add(challenge)
    db.commit()

    reset_url = f"{reset_url_base}?token={raw_token}"
    email_readiness = check_template_email_ready(db, template_key="clinic_password_reset_link")
    email_queued = False
    if email_readiness.ready:
        email_queued = enqueue_direct_template_deliveries(
            [
                {
                    "channel": "email",
                    "template_key": "clinic_password_reset_link",
                    "recipient": normalized_email,
                    "variables": {
                        "clinic_name": clinic.clinic_name,
                        "reset_url": reset_url,
                        "expiry_minutes": str(PASSWORD_RESET_LINK_EXPIRY_MINUTES),
                    },
                    "log": {
                        "owner_name": clinic.clinic_name,
                        "owner_type": "clinic",
                        "subject": "Reset Your DigiQ Clinic Password",
                        "message_preview": f"Clinic password reset link requested for {_mask_email(normalized_email)}",
                        "provider": "smtp",
                    },
                }
            ]
        )

    if settings.environment != "production" and not email_queued:
        logger.info("Dev clinic password reset link for %s: %s", normalized_email, reset_url)
        generic_response["devResetUrl"] = reset_url
        generic_response["devResetToken"] = raw_token

    return generic_response


def send_clinic_password_reset_otp(
    db: Session,
    *,
    phone: str,
    metadata: ClientMetadata,
) -> dict:
    normalized_phone = normalize_clinic_phone(phone)
    now = utcnow()

    ip_allowed, ip_retry = clinic_otp_send_rate_limiter.check_and_record(
        f"reset-otp:ip:{metadata.ip_address}"
    )
    phone_allowed, phone_retry = clinic_otp_send_rate_limiter.check_and_record(
        f"reset-otp:phone:{normalized_phone}"
    )
    if not ip_allowed or not phone_allowed:
        retry_after = max(ip_retry, phone_retry)
        raise ClinicAuthError(
            f"Too many OTP requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    clinic = db.scalar(
        select(ClinicRegistration).where(ClinicRegistration.phone == normalized_phone)
    )
    if clinic is None:
        raise ClinicAuthError(
            "No registered clinic account was found for this mobile number.",
            status_code=404,
            code="CLINIC_NOT_FOUND",
        )

    _check_clinic_active(clinic, check_lockout=False, now=now)

    latest = db.scalar(
        select(ClinicAuthChallenge)
        .where(
            ClinicAuthChallenge.clinic_id == clinic.id,
            ClinicAuthChallenge.purpose == "password_reset_otp",
        )
        .order_by(ClinicAuthChallenge.created_at.desc())
        .limit(1)
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < CLINIC_OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(CLINIC_OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise ClinicAuthError(
                    f"Please wait {wait_seconds} seconds before requesting another OTP.",
                    status_code=429,
                    code="OTP_COOLDOWN",
                    retry_after_seconds=wait_seconds,
                )

    # Invalidate any prior unconsumed password-reset OTPs for this clinic so only the latest code is valid
    db.execute(
        update(ClinicAuthChallenge)
        .where(
            ClinicAuthChallenge.clinic_id == clinic.id,
            ClinicAuthChallenge.purpose == "password_reset_otp",
            ClinicAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge = ClinicAuthChallenge(
        clinic_id=clinic.id,
        purpose="password_reset_otp",
        channel="sms",
        destination=normalized_phone,
        code_hash=_challenge_otp_hash("password_reset_otp", normalized_phone, otp),
        expires_at=now + timedelta(minutes=CLINIC_OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=CLINIC_OTP_MAX_ATTEMPTS,
        ip_address=metadata.ip_address,
    )
    db.add(challenge)
    db.commit()
    db.refresh(challenge)

    sms_readiness = check_template_sms_ready(db, template_key="clinic_password_reset_otp")
    sms_queued = False
    if sms_readiness.ready:
        sms_queued = enqueue_direct_template_deliveries(
            [
                {
                    "channel": "sms",
                    "template_key": "clinic_password_reset_otp",
                    "recipient": normalized_phone,
                    "variables": {
                        "clinic_name": clinic.clinic_name,
                        "otp": otp,
                        "expiry_minutes": str(CLINIC_OTP_EXPIRY_MINUTES),
                    },
                    "log": {
                        "owner_name": clinic.clinic_name,
                        "owner_type": "clinic",
                        "message_preview": f"Clinic password reset OTP sent to {normalized_phone}",
                        "provider": "KIT API",
                    },
                }
            ]
        )
    sms_reason = None if sms_queued else (sms_readiness.reason if not sms_readiness.ready else "Notification queue is full.")

    message = (
        f"A 6-digit password reset OTP has been sent to {normalized_phone}."
        if sms_queued
        else f"Password reset OTP generated for {normalized_phone}."
    )
    response: dict = {
        "challengeId": str(challenge.id),
        "phone": normalized_phone,
        "expiresInSeconds": CLINIC_OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": CLINIC_OTP_RESEND_COOLDOWN_SECONDS,
        "channels": {
            "sms": {
                "attempted": sms_queued,
                "sent": sms_queued,
                "reason": sms_reason,
            }
        },
        "message": message,
    }
    if settings.environment != "production" and not sms_queued:
        logger.info("Dev clinic password reset OTP for %s: %s", normalized_phone, otp)
        response["devOtp"] = otp
    return response


def verify_clinic_password_reset_otp(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    metadata: ClientMetadata,
) -> dict:
    ip_allowed, ip_retry = clinic_otp_verify_rate_limiter.check_and_record(
        f"reset-otp-verify:ip:{metadata.ip_address}"
    )
    if not ip_allowed:
        raise ClinicAuthError(
            f"Too many verification attempts. Please try again in {ip_retry} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=ip_retry,
        )

    try:
        cid = uuid.UUID(challenge_id)
    except ValueError:
        raise ClinicAuthError(
            "Invalid verification session. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    challenge = db.scalar(
        select(ClinicAuthChallenge)
        .options(joinedload(ClinicAuthChallenge.clinic))
        .where(
            ClinicAuthChallenge.id == cid,
            ClinicAuthChallenge.purpose == "password_reset_otp",
        )
    )
    if challenge is None or challenge.clinic is None:
        raise ClinicAuthError(
            "Verification session not found. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    if challenge.consumed_at is not None or challenge.verified_at is not None:
        raise ClinicAuthError(
            "This verification code has already been used.",
            status_code=400,
            code="OTP_ALREADY_USED",
        )

    now = utcnow()
    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise ClinicAuthError(
            "OTP has expired. Please request a new code.",
            status_code=400,
            code="OTP_EXPIRED",
        )

    if challenge.attempt_count >= challenge.max_attempts:
        raise ClinicAuthError(
            "Maximum OTP attempts reached. Please request a new code.",
            status_code=429,
            code="OTP_MAX_ATTEMPTS",
            remaining_attempts=0,
        )

    clinic = challenge.clinic
    _check_clinic_active(clinic, check_lockout=False, now=now)

    expected_hash = _challenge_otp_hash("password_reset_otp", challenge.destination, (otp or "").strip())
    if not constant_time_equals(challenge.code_hash, expected_hash):
        challenge.attempt_count += 1
        db.commit()
        remaining = max(0, challenge.max_attempts - challenge.attempt_count)
        if remaining == 0:
            raise ClinicAuthError(
                "Maximum OTP attempts reached. Please request a new code.",
                status_code=429,
                code="OTP_MAX_ATTEMPTS",
                remaining_attempts=0,
            )
        raise ClinicAuthError(
            f"Invalid OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
            status_code=400,
            code="INVALID_OTP",
            remaining_attempts=remaining,
        )

    reset_token = secrets.token_urlsafe(32)
    challenge.verified_at = now
    challenge.token_hash = _reset_token_hash(reset_token)
    challenge.token_expires_at = now + timedelta(minutes=PASSWORD_RESET_TOKEN_EXPIRY_MINUTES)
    db.commit()

    return {
        "verified": True,
        "resetToken": reset_token,
        "phone": challenge.destination,
        "clinicName": clinic.clinic_name,
        "expiresInSeconds": PASSWORD_RESET_TOKEN_EXPIRY_MINUTES * 60,
    }


def _load_valid_reset_challenge(db: Session, raw_token: str, now: datetime) -> ClinicAuthChallenge:
    cleaned = (raw_token or "").strip()
    if len(cleaned) < 16:
        raise ClinicAuthError(
            "Invalid or malformed password reset link.",
            status_code=400,
            code="INVALID_RESET_TOKEN",
        )

    challenge = db.scalar(
        select(ClinicAuthChallenge)
        .options(joinedload(ClinicAuthChallenge.clinic))
        .where(
            ClinicAuthChallenge.token_hash == _reset_token_hash(cleaned),
            ClinicAuthChallenge.purpose.in_(("password_reset_link", "password_reset_otp")),
        )
    )
    if challenge is None or challenge.clinic is None:
        raise ClinicAuthError(
            "This password reset link or token is invalid.",
            status_code=400,
            code="INVALID_RESET_TOKEN",
        )

    if challenge.purpose == "password_reset_otp" and challenge.verified_at is None:
        raise ClinicAuthError(
            "Mobile OTP verification is required before resetting your password.",
            status_code=400,
            code="INVALID_RESET_TOKEN",
        )

    if challenge.consumed_at is not None:
        raise ClinicAuthError(
            "This password reset link or token has already been used. Please request a new one.",
            status_code=400,
            code="RESET_TOKEN_USED",
        )

    token_exp = _ensure_tz(challenge.token_expires_at or challenge.expires_at)
    if token_exp is not None and token_exp <= now:
        raise ClinicAuthError(
            "This password reset link or token has expired. Please request a new one.",
            status_code=400,
            code="RESET_TOKEN_EXPIRED",
        )

    _check_clinic_active(challenge.clinic, check_lockout=False, now=now)
    return challenge


def validate_clinic_reset_token(db: Session, *, reset_token: str) -> dict:
    now = utcnow()
    challenge = _load_valid_reset_challenge(db, reset_token, now)
    return {
        "valid": True,
        "clinicName": challenge.clinic.clinic_name,
        "channel": challenge.channel,
    }


def complete_clinic_password_reset(
    db: Session,
    *,
    reset_token: str,
    password: str,
    confirm_password: str,
    metadata: ClientMetadata,
) -> dict:
    ip_allowed, ip_retry = clinic_password_reset_rate_limiter.check_and_record(
        f"reset-complete:ip:{metadata.ip_address}"
    )
    if not ip_allowed:
        raise ClinicAuthError(
            f"Too many password reset attempts. Please try again in {ip_retry} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=ip_retry,
        )

    if password != confirm_password:
        raise ClinicAuthError(
            "Password and confirmation password do not match.",
            status_code=400,
            code="PASSWORD_MISMATCH",
        )

    strength_errors = validate_password_strength(password)
    if strength_errors:
        raise ClinicAuthError(
            strength_errors[0],
            status_code=400,
            code="WEAK_PASSWORD",
            details=strength_errors,
        )

    now = utcnow()
    challenge = _load_valid_reset_challenge(db, reset_token, now)
    clinic = challenge.clinic

    clinic.password_hash = hash_password(password)
    clinic.failed_login_count = 0
    clinic.locked_until = None
    clinic.updated_at = now

    if challenge.verified_at is None:
        challenge.verified_at = now
    challenge.consumed_at = now

    # Invalidate any other unconsumed password reset challenges for this clinic
    db.execute(
        update(ClinicAuthChallenge)
        .where(
            ClinicAuthChallenge.clinic_id == clinic.id,
            ClinicAuthChallenge.purpose.in_(("password_reset_link", "password_reset_otp")),
            ClinicAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    # Revoke all active clinic sessions on password reset
    revoke_all_clinic_sessions(db, clinic_id=clinic.id, now=now)
    db.commit()

    enqueue_template_notifications(
        [
            {
                "template_key": "clinic_password_changed",
                "owner_type": "clinic",
                "owner_name": clinic.clinic_name,
                "to_email": clinic.email,
                "to_phone": clinic.phone,
                "variables": {
                    "clinic_name": clinic.clinic_name,
                    "changed_at": format_ist_timestamp(now),
                    "login_url": build_portal_url("/clinic-login"),
                },
            }
        ]
    )

    return {
        "message": "Your clinic password has been reset. You can now sign in with your new password.",
    }
