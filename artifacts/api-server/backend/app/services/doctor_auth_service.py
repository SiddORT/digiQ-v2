import logging
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.models import (
    ClinicDoctor,
    ClinicRegistration,
    DoctorAccount,
    DoctorAuthChallenge,
    DoctorSession,
    utcnow,
)
from app.security import (
    ClientMetadata,
    constant_time_equals,
    doctor_login_rate_limiter,
    doctor_otp_send_rate_limiter,
    doctor_otp_verify_rate_limiter,
    doctor_password_change_rate_limiter,
    doctor_password_reset_rate_limiter,
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    password_needs_rehash,
    validate_password_strength,
    verify_password,
)
from app.services.communication_log_service import record_communication_log
from app.services.doctor_name_service import format_doctor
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

logger = logging.getLogger("digiq.doctor_auth")

DOCTOR_INVITE_EXPIRY_DAYS = 7
DOCTOR_OTP_EXPIRY_MINUTES = 10
DOCTOR_OTP_RESEND_COOLDOWN_SECONDS = 30
DOCTOR_OTP_MAX_ATTEMPTS = 5
DOCTOR_SETUP_TOKEN_EXPIRY_MINUTES = 15
DOCTOR_RESET_TOKEN_EXPIRY_MINUTES = 15

# Pre-computed dummy Argon2id hash to equalize timing on unknown account lookups
_DUMMY_DOCTOR_HASH = hash_password("DigiQ#DoctorTimingEqualizer!92847105")


class DoctorAuthError(Exception):
    def __init__(
        self,
        message: str,
        *,
        status_code: int = 401,
        code: str = "DOCTOR_AUTH_ERROR",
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
class DoctorLoginResult:
    account: DoctorAccount
    session: DoctorSession
    raw_token: str
    csrf_token: str


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _ensure_tz(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def normalize_doctor_phone(raw: str | None, country_code: str | None = None) -> str:
    """Normalize a doctor's mobile number to E.164 (defaulting 10-digit Indian numbers to +91)."""
    trimmed = (raw or "").strip()
    if not trimmed:
        raise DoctorAuthError(
            "A valid mobile number is required.",
            status_code=400,
            code="PHONE_REQUIRED",
        )
    cleaned = re.sub(r"[\s\-()]+", "", trimmed)
    if cleaned.startswith("+"):
        digits = cleaned[1:]
        if not digits.isdigit() or not (10 <= len(digits) <= 15):
            raise DoctorAuthError(
                "Please enter a valid mobile number.",
                status_code=400,
                code="INVALID_PHONE",
            )
        return f"+{digits}"

    cc_clean = re.sub(r"[^\d+]", "", (country_code or "").strip())
    if cc_clean and not cc_clean.startswith("+"):
        cc_clean = f"+{cc_clean}"

    if cleaned.startswith("0") and len(cleaned) == 11 and cleaned[1:].isdigit():
        cleaned = cleaned[1:]

    if len(cleaned) == 10 and cleaned.isdigit():
        prefix = cc_clean if (cc_clean and len(cc_clean) >= 2) else "+91"
        return f"{prefix}{cleaned}"

    if len(cleaned) == 12 and cleaned.startswith("91") and cleaned.isdigit():
        return f"+{cleaned}"

    if cc_clean and cleaned.isdigit() and 6 <= len(cleaned) <= 15:
        combined = f"{cc_clean}{cleaned}"
        if 10 <= len(combined) - 1 <= 15:
            return combined

    raise DoctorAuthError(
        "Please enter a valid 10-digit mobile number or include a country code (e.g. +91 9876543210).",
        status_code=400,
        code="INVALID_PHONE",
    )


def try_normalize_doctor_phone(raw: str | None, country_code: str | None = None) -> str | None:
    if not raw or not raw.strip():
        return None
    try:
        return normalize_doctor_phone(raw, country_code=country_code)
    except DoctorAuthError:
        return None


def mask_phone(phone: str) -> str:
    if len(phone) <= 6:
        return phone
    return f"{phone[:4]}••••{phone[-4:]}"


def mask_email(email: str) -> str:
    trimmed = (email or "").strip()
    if "@" not in trimmed:
        return trimmed
    local, domain = trimmed.split("@", 1)
    if len(local) <= 2:
        masked_local = f"{local[:1]}•••"
    else:
        masked_local = f"{local[:2]}•••{local[-1:]}"
    return f"{masked_local}@{domain}"


def _resolve_doctor_email(db: Session, account: DoctorAccount) -> str | None:
    direct = (account.email or "").strip()
    if direct:
        return direct
    linked_emails = db.scalars(
        select(ClinicDoctor.email)
        .where(
            ClinicDoctor.doctor_account_id == account.id,
            ClinicDoctor.email.is_not(None),
        )
        .order_by(ClinicDoctor.updated_at.desc(), ClinicDoctor.created_at.desc())
    ).all()
    for candidate in linked_emails:
        cleaned = (candidate or "").strip()
        if cleaned:
            return cleaned
    return None


def _invite_token_hash(raw_token: str) -> str:
    return hash_session_token(f"doctor-invite-token:{raw_token}")


def _setup_token_hash(raw_token: str) -> str:
    return hash_session_token(f"doctor-setup-token:{raw_token}")


def _reset_token_hash(raw_token: str) -> str:
    return hash_session_token(f"doctor-reset-token:{raw_token}")


def _otp_hash(purpose: str, destination: str, otp: str) -> str:
    return hash_session_token(f"doctor-auth-otp:{purpose}:{destination}:{otp}")


def serialize_doctor_account(account: DoctorAccount) -> dict:
    return {
        "id": str(account.id),
        "phone": account.phone,
        "salutation": account.salutation,
        "fullName": account.full_name,
        "displayName": format_doctor(account),
        "email": account.email,
        "status": account.status,
        "dailySummaryEnabled": bool(account.daily_summary_enabled),
        "dailySummaryHourIst": account.daily_summary_hour_ist,
        "effectiveDailySummaryHourIst": (
            account.daily_summary_hour_ist
            if account.daily_summary_hour_ist is not None
            else settings.daily_summary_hour_ist
        ),
        "defaultDailySummaryHourIst": settings.daily_summary_hour_ist,
        "phoneVerifiedAt": _iso(account.phone_verified_at),
        "activatedAt": _iso(account.activated_at),
        "lastLoginAt": _iso(account.last_login_at),
        "createdAt": _iso(account.created_at),
        "updatedAt": _iso(account.updated_at),
    }


def _is_doctor_session_expired(session: DoctorSession, now: datetime) -> bool:
    expires_at = _ensure_tz(session.expires_at)
    if expires_at is not None and expires_at <= now:
        return True
    last_activity = _ensure_tz(session.last_activity_at)
    if last_activity is not None:
        idle_cutoff = last_activity + timedelta(minutes=settings.session_idle_timeout_minutes)
        if idle_cutoff <= now:
            return True
    return False


def create_doctor_session(
    db: Session,
    *,
    account: DoctorAccount,
    metadata: ClientMetadata,
    remember_me: bool = False,
) -> tuple[DoctorSession, str, str]:
    now = utcnow()
    raw_token = generate_session_token()
    token_hash = hash_session_token(raw_token)
    csrf_token = generate_csrf_token()

    if remember_me:
        expires_at = now + timedelta(days=settings.session_remember_me_days)
    else:
        expires_at = now + timedelta(hours=settings.session_absolute_timeout_hours)

    session = DoctorSession(
        doctor_account_id=account.id,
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


def validate_doctor_session_token(
    db: Session, raw_token: str
) -> tuple[DoctorSession, DoctorAccount] | None:
    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(DoctorSession)
        .options(joinedload(DoctorSession.doctor_account))
        .where(DoctorSession.session_token_hash == token_hash)
    )
    if session is None:
        return None
    if session.status != "active" or session.revoked_at is not None:
        return None

    now = utcnow()
    if _is_doctor_session_expired(session, now):
        session.status = "expired"
        db.commit()
        return None

    account = session.doctor_account
    if account is None or account.status != "active":
        return None

    session.last_activity_at = now
    db.commit()
    return session, account


def revoke_doctor_session(
    db: Session,
    *,
    doctor_account_id: uuid.UUID,
    session_id: uuid.UUID,
) -> DoctorSession | None:
    session = db.scalar(
        select(DoctorSession).where(
            DoctorSession.id == session_id,
            DoctorSession.doctor_account_id == doctor_account_id,
        )
    )
    if session is None:
        return None
    if session.status != "revoked":
        session.status = "revoked"
        session.revoked_at = utcnow()
        db.commit()
    return session


def revoke_all_doctor_sessions(
    db: Session, *, doctor_account_id: uuid.UUID, now: datetime | None = None
) -> int:
    ts = now or utcnow()
    result = db.execute(
        update(DoctorSession)
        .where(
            DoctorSession.doctor_account_id == doctor_account_id,
            DoctorSession.status == "active",
        )
        .values(status="revoked", revoked_at=ts)
    )
    return result.rowcount or 0


def revoke_other_doctor_sessions(
    db: Session,
    *,
    doctor_account_id: uuid.UUID,
    keep_session_id: uuid.UUID,
    now: datetime | None = None,
) -> int:
    ts = now or utcnow()
    result = db.execute(
        update(DoctorSession)
        .where(
            DoctorSession.doctor_account_id == doctor_account_id,
            DoctorSession.id != keep_session_id,
            DoctorSession.status == "active",
        )
        .values(status="revoked", revoked_at=ts)
    )
    return result.rowcount or 0


def change_doctor_password(
    db: Session,
    *,
    account: DoctorAccount,
    current_session_id: uuid.UUID,
    current_password: str,
    new_password: str,
    confirm_password: str,
    metadata: ClientMetadata,
) -> dict:
    ip_allowed, ip_retry = doctor_password_change_rate_limiter.check_and_record(
        f"ip:{metadata.ip_address}"
    )
    account_allowed, account_retry = doctor_password_change_rate_limiter.check_and_record(
        f"doctor:{account.id}"
    )
    if not ip_allowed or not account_allowed:
        retry_after = max(ip_retry, account_retry)
        raise DoctorAuthError(
            f"Too many password change attempts. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    if not account.password_hash or not verify_password(account.password_hash, current_password):
        raise DoctorAuthError(
            "Current password is incorrect.",
            status_code=401,
            code="INVALID_PASSWORD",
        )

    if new_password != confirm_password:
        raise DoctorAuthError(
            "New password and confirmation password do not match.",
            status_code=400,
            code="PASSWORD_MISMATCH",
        )

    pw_errors = validate_password_strength(new_password)
    if pw_errors:
        raise DoctorAuthError(
            pw_errors[0],
            status_code=400,
            code="WEAK_PASSWORD",
            details=pw_errors,
        )

    if verify_password(account.password_hash, new_password):
        raise DoctorAuthError(
            "New password must be different from your current password.",
            status_code=400,
            code="PASSWORD_REUSE",
        )

    now = utcnow()
    account.password_hash = hash_password(new_password)
    account.failed_login_count = 0
    account.locked_until = None
    account.updated_at = now

    revoked_count = revoke_other_doctor_sessions(
        db,
        doctor_account_id=account.id,
        keep_session_id=current_session_id,
        now=now,
    )
    db.commit()

    doctor_display = format_doctor(account)
    enqueue_template_notifications(
        [
            {
                "template_key": "doctor_password_changed",
                "owner_type": "doctor",
                "owner_name": doctor_display,
                "to_email": _resolve_doctor_email(db, account),
                "to_phone": account.phone,
                "variables": {
                    "doctor_name": doctor_display,
                    "changed_at": format_ist_timestamp(now),
                    "login_url": build_portal_url("/doctor-login"),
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


def auto_link_doctor_if_active_account(db: Session, *, clinic_doctor: ClinicDoctor) -> bool:
    """If a clinic doctor's normalized phone matches an active DoctorAccount, link as pending_acceptance.

    Returns True if newly linked to an existing active doctor account.
    """
    norm_phone = try_normalize_doctor_phone(
        clinic_doctor.phone, country_code=clinic_doctor.phone_country_code
    )
    if not norm_phone:
        return False

    account = db.scalar(
        select(DoctorAccount).where(DoctorAccount.phone == norm_phone)
    )
    if account is None or account.status != "active":
        return False

    if clinic_doctor.doctor_account_id == account.id and clinic_doctor.portal_link_status == "accepted":
        return False

    now = utcnow()
    clinic_doctor.doctor_account_id = account.id
    if clinic_doctor.portal_link_status in ("not_invited", "invite_sent"):
        clinic_doctor.portal_link_status = "pending_acceptance"
        clinic_doctor.invited_at = clinic_doctor.invited_at or now
        clinic_doctor.invite_responded_at = None
    return True


def invite_doctor_to_portal(
    db: Session,
    *,
    clinic_doctor: ClinicDoctor,
    setup_url_base: str,
    login_url_base: str,
    inviter_name: str,
) -> dict:
    """Invite (or re-invite) a ClinicDoctor to the Doctor Portal.

    - If an active DoctorAccount already exists for the doctor's mobile number,
      links the clinic doctor in `pending_acceptance` status and sends a notification.
    - Otherwise creates or reuses a pending DoctorAccount, issues a 7-day setup token,
      sets `portal_link_status = 'invite_sent'`, and sends SMS/email notifications.
    """
    norm_phone = normalize_doctor_phone(
        clinic_doctor.phone, country_code=clinic_doctor.phone_country_code
    )
    now = utcnow()
    clinic_name = (
        clinic_doctor.clinic.clinic_name
        if clinic_doctor.clinic is not None
        else inviter_name
    )

    account = db.scalar(select(DoctorAccount).where(DoctorAccount.phone == norm_phone))

    if account is not None and account.status == "suspended":
        raise DoctorAuthError(
            "This doctor's portal account is currently suspended. Contact DigiQ support.",
            status_code=403,
            code="DOCTOR_ACCOUNT_SUSPENDED",
        )

    if account is not None and account.status == "active":
        clinic_doctor.doctor_account_id = account.id
        already_accepted = clinic_doctor.portal_link_status == "accepted"
        if not already_accepted:
            clinic_doctor.portal_link_status = "pending_acceptance"
            clinic_doctor.invited_at = now
            clinic_doctor.invite_responded_at = None
        clinic_doctor.updated_at = now
        db.flush()

        doctor_display = format_doctor(clinic_doctor)
        link_vars = {
            "doctor_name": doctor_display,
            "clinic_name": clinic_name,
            "login_url": login_url_base,
        }
        deliveries: list[dict] = []

        sms_readiness = check_template_sms_ready(db, template_key="doctor_clinic_linked_invite")
        if sms_readiness.ready:
            deliveries.append(
                {
                    "channel": "sms",
                    "template_key": "doctor_clinic_linked_invite",
                    "recipient": norm_phone,
                    "variables": link_vars,
                    "log": {
                        "owner_name": doctor_display,
                        "owner_type": "doctor",
                        "message_preview": f"Clinic invitation from {clinic_name} — sign in at {login_url_base}",
                        "provider": "kit_sms",
                        "unattempted_provider": "system",
                        "unattempted_status": "queued",
                    },
                }
            )
            sms_status = {"attempted": True, "sent": True, "reason": None}
        else:
            record_communication_log(
                db,
                channel="sms",
                recipient=norm_phone,
                owner_name=doctor_display,
                owner_type="doctor",
                template_key="doctor_clinic_linked_invite",
                message_preview=f"Clinic invitation from {clinic_name} — sign in at {login_url_base}",
                provider="system",
                status="queued",
                error_message=sms_readiness.reason,
            )
            sms_status = {"attempted": False, "sent": False, "reason": sms_readiness.reason}

        email_result_dict = {"attempted": False, "sent": False, "reason": None}
        target_email = (clinic_doctor.email or account.email or "").strip()
        if target_email:
            email_readiness = check_template_email_ready(db, template_key="doctor_clinic_linked_invite")
            if email_readiness.ready:
                deliveries.append(
                    {
                        "channel": "email",
                        "template_key": "doctor_clinic_linked_invite",
                        "recipient": target_email,
                        "variables": link_vars,
                        "log": {
                            "owner_name": doctor_display,
                            "owner_type": "doctor",
                            "subject": f"{clinic_name} invited you to join on DigiQ",
                            "message_preview": f"Clinic invitation email from {clinic_name}",
                            "provider": "smtp",
                            "log_only_if_attempted": True,
                        },
                    }
                )
                email_result_dict = {"attempted": True, "sent": True, "reason": None}
            else:
                email_result_dict = {
                    "attempted": False,
                    "sent": False,
                    "reason": email_readiness.reason,
                }

        db.commit()
        if deliveries:
            enqueue_direct_template_deliveries(deliveries)

        return {
            "portalLinkStatus": clinic_doctor.portal_link_status,
            "accountExists": True,
            "alreadyAccepted": already_accepted,
            "phone": norm_phone,
            "setupUrl": None,
            "loginUrl": login_url_base,
            "expiresAt": None,
            "delivery": {
                "sms": sms_status,
                "email": email_result_dict,
            },
            "message": (
                f"{doctor_display} is already linked and active at {clinic_name}."
                if already_accepted
                else f"{doctor_display} already has an active Doctor Portal account. An invitation to join {clinic_name} is now pending their acceptance."
            ),
        }

    # Pending or new DoctorAccount -> issue setup link
    if account is None:
        account = DoctorAccount(
            phone=norm_phone,
            salutation=clinic_doctor.salutation,
            full_name=clinic_doctor.full_name,
            email=clinic_doctor.email,
            status="pending",
        )
        db.add(account)
        db.flush()
    else:
        account.salutation = account.salutation or clinic_doctor.salutation
        account.full_name = account.full_name or clinic_doctor.full_name
        if not account.email and clinic_doctor.email:
            account.email = clinic_doctor.email
        account.updated_at = now

    clinic_doctor.doctor_account_id = account.id
    clinic_doctor.portal_link_status = "invite_sent"
    clinic_doctor.invited_at = now
    clinic_doctor.invite_responded_at = None
    clinic_doctor.updated_at = now

    # Invalidate prior unconsumed setup links for this clinic_doctor
    db.execute(
        update(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.clinic_doctor_id == clinic_doctor.id,
            DoctorAuthChallenge.purpose == "invite_setup",
            DoctorAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    raw_invite_token = generate_session_token()
    expires_at = now + timedelta(days=DOCTOR_INVITE_EXPIRY_DAYS)
    challenge = DoctorAuthChallenge(
        doctor_account_id=account.id,
        clinic_doctor_id=clinic_doctor.id,
        purpose="invite_setup",
        channel="link",
        destination=norm_phone,
        token_hash=_invite_token_hash(raw_invite_token),
        expires_at=expires_at,
        token_expires_at=expires_at,
        attempt_count=0,
        max_attempts=5,
    )
    db.add(challenge)
    db.flush()

    setup_url = f"{setup_url_base}?token={raw_invite_token}"
    doctor_display = format_doctor(clinic_doctor)
    invite_vars = {
        "doctor_name": doctor_display,
        "clinic_name": clinic_name,
        "setup_url": setup_url,
    }
    deliveries = []

    sms_readiness = check_template_sms_ready(db, template_key="doctor_portal_invite")
    if sms_readiness.ready:
        deliveries.append(
            {
                "channel": "sms",
                "template_key": "doctor_portal_invite",
                "recipient": norm_phone,
                "variables": invite_vars,
                "log": {
                    "owner_name": doctor_display,
                    "owner_type": "doctor",
                    "message_preview": f"Doctor Portal activation invite from {clinic_name}",
                    "provider": "kit_sms",
                    "unattempted_provider": "system",
                    "unattempted_status": "queued",
                },
            }
        )
        sms_status = {"attempted": True, "sent": True, "reason": None}
    else:
        record_communication_log(
            db,
            channel="sms",
            recipient=norm_phone,
            owner_name=doctor_display,
            owner_type="doctor",
            template_key="doctor_portal_invite",
            message_preview=f"Doctor Portal activation invite from {clinic_name}",
            provider="system",
            status="queued",
            error_message=sms_readiness.reason,
        )
        sms_status = {"attempted": False, "sent": False, "reason": sms_readiness.reason}

    email_result_dict = {"attempted": False, "sent": False, "reason": None}
    if clinic_doctor.email:
        email_readiness = check_template_email_ready(db, template_key="doctor_portal_invite")
        if email_readiness.ready:
            deliveries.append(
                {
                    "channel": "email",
                    "template_key": "doctor_portal_invite",
                    "recipient": clinic_doctor.email,
                    "variables": invite_vars,
                    "log": {
                        "owner_name": doctor_display,
                        "owner_type": "doctor",
                        "subject": f"{clinic_name} invited you to DigiQ Doctor Portal",
                        "message_preview": f"Doctor Portal activation invite from {clinic_name}",
                        "provider": "smtp",
                        "unattempted_provider": "system",
                        "unattempted_status": "queued",
                    },
                }
            )
            email_result_dict = {"attempted": True, "sent": True, "reason": None}
        else:
            record_communication_log(
                db,
                channel="email",
                recipient=clinic_doctor.email,
                owner_name=doctor_display,
                owner_type="doctor",
                template_key="doctor_portal_invite",
                subject=f"{clinic_name} invited you to DigiQ Doctor Portal",
                message_preview=f"Doctor Portal activation invite from {clinic_name}",
                provider="system",
                status="queued",
                error_message=email_readiness.reason,
            )
            email_result_dict = {
                "attempted": False,
                "sent": False,
                "reason": email_readiness.reason,
            }

    db.commit()
    if deliveries:
        enqueue_direct_template_deliveries(deliveries)

    return {
        "portalLinkStatus": clinic_doctor.portal_link_status,
        "accountExists": False,
        "alreadyAccepted": False,
        "phone": norm_phone,
        "setupUrl": setup_url,
        "inviteToken": raw_invite_token,
        "loginUrl": login_url_base,
        "expiresAt": _iso(expires_at),
        "delivery": {
            "sms": sms_status,
            "email": email_result_dict,
        },
        "message": f"Activation invite created for {doctor_display}. Share the setup link or wait for them to verify via mobile OTP.",
    }


def _load_valid_invite_challenge(db: Session, invite_token: str) -> DoctorAuthChallenge:
    raw = (invite_token or "").strip()
    if not raw:
        raise DoctorAuthError(
            "Invalid or missing activation link.",
            status_code=400,
            code="INVALID_INVITE_TOKEN",
        )
    token_hash = _invite_token_hash(raw)
    challenge = db.scalar(
        select(DoctorAuthChallenge)
        .options(
            joinedload(DoctorAuthChallenge.doctor_account),
            joinedload(DoctorAuthChallenge.clinic_doctor).joinedload(ClinicDoctor.clinic),
        )
        .where(
            DoctorAuthChallenge.token_hash == token_hash,
            DoctorAuthChallenge.purpose == "invite_setup",
        )
    )
    if challenge is None or challenge.doctor_account is None:
        raise DoctorAuthError(
            "This activation link is invalid or has been replaced by a newer invite.",
            status_code=400,
            code="INVALID_INVITE_TOKEN",
        )
    if challenge.consumed_at is not None:
        raise DoctorAuthError(
            "This activation link has already been used. Please sign in to the Doctor Portal.",
            status_code=400,
            code="INVITE_ALREADY_USED",
        )
    now = utcnow()
    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise DoctorAuthError(
            "This activation link has expired. Ask your clinic to resend the invite.",
            status_code=400,
            code="INVITE_EXPIRED",
        )
    if challenge.doctor_account.status == "suspended":
        raise DoctorAuthError(
            "This doctor account is suspended. Please contact DigiQ support.",
            status_code=403,
            code="DOCTOR_ACCOUNT_SUSPENDED",
        )
    return challenge


def validate_doctor_invite_token(db: Session, *, invite_token: str) -> dict:
    challenge = _load_valid_invite_challenge(db, invite_token)
    account = challenge.doctor_account
    cd = challenge.clinic_doctor
    clinic_name = cd.clinic.clinic_name if (cd and cd.clinic) else "DigiQ Clinic"
    return {
        "valid": True,
        "doctorName": format_doctor(cd) if cd else format_doctor(account),
        "specialization": cd.specialization if cd else None,
        "clinicName": clinic_name,
        "phone": account.phone,
        "maskedPhone": mask_phone(account.phone),
        "alreadyActivated": account.status == "active" and bool(account.password_hash),
        "expiresAt": _iso(challenge.expires_at),
    }


def send_doctor_invite_otp(
    db: Session,
    *,
    invite_token: str,
    metadata: ClientMetadata,
) -> dict:
    challenge = _load_valid_invite_challenge(db, invite_token)
    account = challenge.doctor_account
    now = utcnow()

    ip_allowed, ip_retry = doctor_otp_send_rate_limiter.check_and_record(
        f"invite-otp:ip:{metadata.ip_address}"
    )
    phone_allowed, phone_retry = doctor_otp_send_rate_limiter.check_and_record(
        f"invite-otp:phone:{account.phone}"
    )
    if not ip_allowed or not phone_allowed:
        retry_after = max(ip_retry, phone_retry)
        raise DoctorAuthError(
            f"Too many OTP requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    latest = db.scalar(
        select(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.purpose == "invite_otp",
        )
        .order_by(DoctorAuthChallenge.created_at.desc())
        .limit(1)
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < DOCTOR_OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(DOCTOR_OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise DoctorAuthError(
                    f"Please wait {wait_seconds} seconds before requesting another OTP.",
                    status_code=429,
                    code="OTP_COOLDOWN",
                    retry_after_seconds=wait_seconds,
                )

    db.execute(
        update(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.purpose == "invite_otp",
            DoctorAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    otp = f"{secrets.randbelow(1_000_000):06d}"
    otp_challenge = DoctorAuthChallenge(
        doctor_account_id=account.id,
        clinic_doctor_id=challenge.clinic_doctor_id,
        purpose="invite_otp",
        channel="sms",
        destination=account.phone,
        code_hash=_otp_hash("invite_otp", account.phone, otp),
        expires_at=now + timedelta(minutes=DOCTOR_OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=DOCTOR_OTP_MAX_ATTEMPTS,
        ip_address=metadata.ip_address,
    )
    db.add(otp_challenge)
    db.flush()

    used_template_key = "doctor_activation_otp"
    doctor_display = format_doctor(account)
    otp_variables = {
        "doctor_name": doctor_display,
        "otp": otp,
        "expiry_minutes": str(DOCTOR_OTP_EXPIRY_MINUTES),
    }
    sms_readiness = check_template_sms_ready(db, template_key=used_template_key)
    if not sms_readiness.ready and sms_readiness.reason == "SMS template is not active.":
        fallback_readiness = check_template_sms_ready(db, template_key="doctor_login_otp")
        if fallback_readiness.ready:
            sms_readiness = fallback_readiness
            used_template_key = "doctor_login_otp"

    sms_queued = False
    if sms_readiness.ready:
        sms_queued = enqueue_direct_template_deliveries(
            [
                {
                    "channel": "sms",
                    "template_key": used_template_key,
                    "recipient": account.phone,
                    "variables": otp_variables,
                    "log": {
                        "owner_name": doctor_display,
                        "owner_type": "doctor",
                        "message_preview": f"Doctor activation OTP sent to {mask_phone(account.phone)}",
                        "provider": "kit_sms",
                        "unattempted_provider": "system",
                        "unattempted_status": "queued",
                    },
                }
            ]
        )

    if not sms_queued:
        reason = sms_readiness.reason if not sms_readiness.ready else "Notification queue is full."
        record_communication_log(
            db,
            channel="sms",
            recipient=account.phone,
            owner_name=doctor_display,
            owner_type="doctor",
            template_key=used_template_key,
            message_preview=f"Doctor activation OTP sent to {mask_phone(account.phone)}",
            provider="system",
            status="queued",
            error_message=reason,
        )
    else:
        reason = None

    db.commit()
    db.refresh(otp_challenge)

    resp: dict = {
        "challengeId": str(otp_challenge.id),
        "phone": account.phone,
        "maskedPhone": mask_phone(account.phone),
        "expiresInSeconds": DOCTOR_OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": DOCTOR_OTP_RESEND_COOLDOWN_SECONDS,
        "channels": {
            "sms": {
                "attempted": sms_queued,
                "sent": sms_queued,
                "reason": reason,
            }
        },
        "message": (
            f"A 6-digit verification OTP has been sent to {mask_phone(account.phone)}."
            if sms_queued
            else f"Verification OTP generated for {mask_phone(account.phone)}."
        ),
    }
    if settings.environment != "production" and not sms_queued:
        logger.info("Dev doctor activation OTP for %s: %s", account.phone, otp)
        resp["devOtp"] = otp
    return resp


def verify_doctor_invite_otp(
    db: Session,
    *,
    invite_token: str,
    challenge_id: str,
    otp: str,
    metadata: ClientMetadata,
) -> dict:
    ip_allowed, ip_retry = doctor_otp_verify_rate_limiter.check_and_record(
        f"invite-otp-verify:ip:{metadata.ip_address}"
    )
    if not ip_allowed:
        raise DoctorAuthError(
            f"Too many verification attempts. Please try again in {ip_retry} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=ip_retry,
        )

    invite_challenge = _load_valid_invite_challenge(db, invite_token)
    try:
        cid = uuid.UUID(challenge_id)
    except ValueError:
        raise DoctorAuthError(
            "Invalid verification session. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    otp_challenge = db.scalar(
        select(DoctorAuthChallenge).where(
            DoctorAuthChallenge.id == cid,
            DoctorAuthChallenge.doctor_account_id == invite_challenge.doctor_account_id,
            DoctorAuthChallenge.purpose == "invite_otp",
        )
    )
    if otp_challenge is None:
        raise DoctorAuthError(
            "Verification session not found. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )
    if otp_challenge.consumed_at is not None:
        raise DoctorAuthError(
            "This OTP has already been used. Please request a new code.",
            status_code=400,
            code="OTP_ALREADY_USED",
        )
    now = utcnow()
    expires_at = _ensure_tz(otp_challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise DoctorAuthError(
            "OTP has expired. Please request a new code.",
            status_code=400,
            code="OTP_EXPIRED",
        )
    if otp_challenge.attempt_count >= otp_challenge.max_attempts:
        raise DoctorAuthError(
            "Maximum OTP attempts reached. Please request a new code.",
            status_code=429,
            code="OTP_MAX_ATTEMPTS",
            remaining_attempts=0,
        )

    expected = _otp_hash("invite_otp", otp_challenge.destination, (otp or "").strip())
    if not constant_time_equals(otp_challenge.code_hash, expected):
        otp_challenge.attempt_count += 1
        db.commit()
        remaining = max(0, otp_challenge.max_attempts - otp_challenge.attempt_count)
        if remaining == 0:
            raise DoctorAuthError(
                "Maximum OTP attempts reached. Please request a new code.",
                status_code=429,
                code="OTP_MAX_ATTEMPTS",
                remaining_attempts=0,
            )
        raise DoctorAuthError(
            f"Invalid OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
            status_code=400,
            code="INVALID_OTP",
            remaining_attempts=remaining,
        )

    raw_setup_token = generate_session_token()
    otp_challenge.verified_at = now
    otp_challenge.token_hash = _setup_token_hash(raw_setup_token)
    otp_challenge.token_expires_at = now + timedelta(minutes=DOCTOR_SETUP_TOKEN_EXPIRY_MINUTES)
    db.commit()

    return {
        "verified": True,
        "setupToken": raw_setup_token,
        "phone": otp_challenge.destination,
        "expiresInSeconds": DOCTOR_SETUP_TOKEN_EXPIRY_MINUTES * 60,
        "message": "Mobile number verified. Set your password to activate your Doctor Portal account.",
    }


def complete_doctor_invite_activation(
    db: Session,
    *,
    invite_token: str,
    setup_token: str,
    password: str,
    confirm_password: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> DoctorLoginResult:
    if password != confirm_password:
        raise DoctorAuthError(
            "Passwords do not match.",
            status_code=400,
            code="PASSWORD_MISMATCH",
        )
    pw_errors = validate_password_strength(password)
    if pw_errors:
        raise DoctorAuthError(
            pw_errors[0],
            status_code=400,
            code="WEAK_PASSWORD",
            details=pw_errors,
        )

    invite_challenge = _load_valid_invite_challenge(db, invite_token)
    setup_hash = _setup_token_hash((setup_token or "").strip())
    otp_challenge = db.scalar(
        select(DoctorAuthChallenge).where(
            DoctorAuthChallenge.token_hash == setup_hash,
            DoctorAuthChallenge.doctor_account_id == invite_challenge.doctor_account_id,
            DoctorAuthChallenge.purpose == "invite_otp",
        )
    )
    if otp_challenge is None or otp_challenge.verified_at is None or otp_challenge.consumed_at is not None:
        raise DoctorAuthError(
            "Mobile verification has expired or is invalid. Please verify your OTP again.",
            status_code=400,
            code="INVALID_SETUP_TOKEN",
        )
    now = utcnow()
    token_exp = _ensure_tz(otp_challenge.token_expires_at)
    if token_exp is not None and token_exp <= now:
        raise DoctorAuthError(
            "Mobile verification session expired. Please verify your OTP again.",
            status_code=400,
            code="SETUP_TOKEN_EXPIRED",
        )

    account = invite_challenge.doctor_account
    account.password_hash = hash_password(password)
    account.phone_verified_at = now
    account.activated_at = account.activated_at or now
    account.status = "active"
    account.failed_login_count = 0
    account.locked_until = None
    account.last_login_at = now
    account.updated_at = now

    # Mark the initiating clinic_doctor record as accepted
    if invite_challenge.clinic_doctor is not None:
        invite_challenge.clinic_doctor.doctor_account_id = account.id
        invite_challenge.clinic_doctor.portal_link_status = "accepted"
        invite_challenge.clinic_doctor.invite_responded_at = now
        invite_challenge.clinic_doctor.updated_at = now

    # Any other clinic_doctors already linked to this account in invite_sent become pending_acceptance
    other_linked = db.scalars(
        select(ClinicDoctor).where(
            ClinicDoctor.doctor_account_id == account.id,
            ClinicDoctor.id != invite_challenge.clinic_doctor_id,
            ClinicDoctor.portal_link_status == "invite_sent",
        )
    ).all()
    for other in other_linked:
        other.portal_link_status = "pending_acceptance"
        other.updated_at = now

    invite_challenge.verified_at = now
    invite_challenge.consumed_at = now
    otp_challenge.consumed_at = now

    session, raw_token, csrf_token = create_doctor_session(
        db,
        account=account,
        metadata=metadata,
        remember_me=remember_me,
    )
    db.commit()
    db.refresh(account)

    clinic_name = (
        invite_challenge.clinic_doctor.clinic.clinic_name
        if (invite_challenge.clinic_doctor and invite_challenge.clinic_doctor.clinic)
        else "DigiQ Clinic"
    )
    target_email = account.email or (invite_challenge.clinic_doctor.email if invite_challenge.clinic_doctor else None)
    doctor_display = format_doctor(account)
    enqueue_template_notifications(
        [
            {
                "template_key": "doctor_activation_welcome",
                "owner_type": "doctor",
                "owner_name": doctor_display,
                "to_email": target_email,
                "to_phone": account.phone,
                "variables": {
                    "doctor_name": doctor_display,
                    "clinic_name": clinic_name,
                    "login_url": build_portal_url("/doctor-login"),
                },
            }
        ]
    )

    return DoctorLoginResult(
        account=account,
        session=session,
        raw_token=raw_token,
        csrf_token=csrf_token,
    )


def authenticate_doctor(
    db: Session,
    *,
    phone: str,
    password: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> DoctorLoginResult:
    norm_phone = normalize_doctor_phone(phone)
    now = utcnow()

    ip_allowed, ip_retry = doctor_login_rate_limiter.check_and_record(f"ip:{metadata.ip_address}")
    phone_allowed, phone_retry = doctor_login_rate_limiter.check_and_record(f"phone:{norm_phone}")
    if not ip_allowed or not phone_allowed:
        retry_after = max(ip_retry, phone_retry)
        raise DoctorAuthError(
            f"Too many sign-in attempts. Please retry in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    account = db.scalar(select(DoctorAccount).where(DoctorAccount.phone == norm_phone))
    if account is None:
        verify_password(_DUMMY_DOCTOR_HASH, password)
        raise DoctorAuthError(
            "Invalid mobile number or password.",
            status_code=401,
            code="INVALID_CREDENTIALS",
        )

    if account.locked_until is not None:
        locked_until = _ensure_tz(account.locked_until)
        if locked_until is not None and locked_until > now:
            raise DoctorAuthError(
                "Doctor account is temporarily locked due to multiple failed sign-in attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(locked_until),
            )
        account.locked_until = None
        account.failed_login_count = 0

    if account.status == "suspended":
        raise DoctorAuthError(
            "This doctor account is suspended. Please contact DigiQ support.",
            status_code=403,
            code="DOCTOR_ACCOUNT_SUSPENDED",
        )

    if account.status != "active" or not account.password_hash:
        raise DoctorAuthError(
            "Your Doctor Portal account is not activated yet. Open the activation link sent by your clinic to verify your mobile number and set a password.",
            status_code=403,
            code="ACCOUNT_NOT_ACTIVATED",
        )

    if not verify_password(account.password_hash, password):
        account.failed_login_count = (account.failed_login_count or 0) + 1
        if account.failed_login_count >= settings.max_failed_attempts:
            lock_until = now + timedelta(minutes=settings.lockout_duration_minutes)
            account.locked_until = lock_until
            account.failed_login_count = 0
            db.commit()
            raise DoctorAuthError(
                f"Doctor account locked for {settings.lockout_duration_minutes} minutes after repeated failed sign-in attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(lock_until),
            )
        db.commit()
        raise DoctorAuthError(
            "Invalid mobile number or password.",
            status_code=401,
            code="INVALID_CREDENTIALS",
        )

    if password_needs_rehash(account.password_hash):
        account.password_hash = hash_password(password)

    account.failed_login_count = 0
    account.locked_until = None
    account.last_login_at = now
    account.updated_at = now

    session, raw_token, csrf_token = create_doctor_session(
        db,
        account=account,
        metadata=metadata,
        remember_me=remember_me,
    )
    db.commit()
    db.refresh(account)

    return DoctorLoginResult(
        account=account,
        session=session,
        raw_token=raw_token,
        csrf_token=csrf_token,
    )


def _check_doctor_account_eligible_for_otp_login(
    account: DoctorAccount, *, now: datetime
) -> None:
    if account.locked_until is not None:
        locked_until = _ensure_tz(account.locked_until)
        if locked_until is not None and locked_until > now:
            raise DoctorAuthError(
                "Doctor account is temporarily locked due to multiple failed sign-in attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(locked_until),
            )
        account.locked_until = None
        account.failed_login_count = 0

    if account.status == "suspended":
        raise DoctorAuthError(
            "This doctor account is suspended. Please contact DigiQ support.",
            status_code=403,
            code="DOCTOR_ACCOUNT_SUSPENDED",
        )

    if account.status != "active":
        raise DoctorAuthError(
            "Your Doctor Portal account is not activated yet. Open the activation link sent by your clinic to verify your mobile number and set a password.",
            status_code=403,
            code="ACCOUNT_NOT_ACTIVATED",
        )


def send_doctor_login_otp(
    db: Session,
    *,
    phone: str,
    metadata: ClientMetadata,
) -> dict:
    norm_phone = normalize_doctor_phone(phone)
    now = utcnow()

    ip_allowed, ip_retry = doctor_otp_send_rate_limiter.check_and_record(
        f"login-otp:ip:{metadata.ip_address}"
    )
    phone_allowed, phone_retry = doctor_otp_send_rate_limiter.check_and_record(
        f"login-otp:phone:{norm_phone}"
    )
    if not ip_allowed or not phone_allowed:
        retry_after = max(ip_retry, phone_retry)
        raise DoctorAuthError(
            f"Too many OTP requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    account = db.scalar(select(DoctorAccount).where(DoctorAccount.phone == norm_phone))
    if account is None:
        raise DoctorAuthError(
            "No registered Doctor Portal account was found for this mobile number.",
            status_code=404,
            code="DOCTOR_ACCOUNT_NOT_FOUND",
        )

    _check_doctor_account_eligible_for_otp_login(account, now=now)

    latest = db.scalar(
        select(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.purpose == "login_otp",
        )
        .order_by(DoctorAuthChallenge.created_at.desc())
        .limit(1)
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < DOCTOR_OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(DOCTOR_OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise DoctorAuthError(
                    f"Please wait {wait_seconds} seconds before requesting another OTP.",
                    status_code=429,
                    code="OTP_COOLDOWN",
                    retry_after_seconds=wait_seconds,
                )

    db.execute(
        update(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.purpose == "login_otp",
            DoctorAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge = DoctorAuthChallenge(
        doctor_account_id=account.id,
        purpose="login_otp",
        channel="sms",
        destination=norm_phone,
        code_hash=_otp_hash("login_otp", norm_phone, otp),
        expires_at=now + timedelta(minutes=DOCTOR_OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=DOCTOR_OTP_MAX_ATTEMPTS,
        ip_address=metadata.ip_address,
    )
    db.add(challenge)
    db.flush()

    doctor_display = format_doctor(account)
    otp_variables = {
        "doctor_name": doctor_display,
        "otp": otp,
        "expiry_minutes": str(DOCTOR_OTP_EXPIRY_MINUTES),
    }
    masked_phone = mask_phone(norm_phone)
    deliveries: list[dict] = []

    sms_readiness = check_template_sms_ready(db, template_key="doctor_login_otp")
    if sms_readiness.ready:
        deliveries.append(
            {
                "channel": "sms",
                "template_key": "doctor_login_otp",
                "recipient": norm_phone,
                "variables": otp_variables,
                "log": {
                    "owner_name": doctor_display,
                    "owner_type": "doctor",
                    "message_preview": f"Doctor login OTP sent to {masked_phone}",
                    "provider": "kit_sms",
                    "unattempted_provider": "system",
                    "unattempted_status": "queued",
                },
            }
        )
        sms_attempted, sms_sent, sms_reason = True, True, None
    else:
        record_communication_log(
            db,
            channel="sms",
            recipient=norm_phone,
            owner_name=doctor_display,
            owner_type="doctor",
            template_key="doctor_login_otp",
            message_preview=f"Doctor login OTP sent to {masked_phone}",
            provider="system",
            status="queued",
            error_message=sms_readiness.reason,
        )
        sms_attempted, sms_sent, sms_reason = False, False, sms_readiness.reason

    doctor_email = _resolve_doctor_email(db, account)
    masked_email = mask_email(doctor_email) if doctor_email else None
    if doctor_email:
        email_readiness = check_template_email_ready(db, template_key="doctor_login_otp")
        if email_readiness.ready:
            deliveries.append(
                {
                    "channel": "email",
                    "template_key": "doctor_login_otp",
                    "recipient": doctor_email,
                    "variables": otp_variables,
                    "log": {
                        "owner_name": doctor_display,
                        "owner_type": "doctor",
                        "subject": "Your DigiQ Doctor Portal Login OTP",
                        "message_preview": f"Doctor login OTP sent to {masked_email}",
                        "provider": "smtp",
                        "unattempted_provider": "system",
                        "unattempted_status": "queued",
                    },
                }
            )
            email_attempted, email_sent, email_reason = True, True, None
        else:
            record_communication_log(
                db,
                channel="email",
                recipient=doctor_email,
                owner_name=doctor_display,
                owner_type="doctor",
                template_key="doctor_login_otp",
                subject="Your DigiQ Doctor Portal Login OTP",
                message_preview=f"Doctor login OTP sent to {masked_email}",
                provider="system",
                status="queued",
                error_message=email_readiness.reason,
            )
            email_attempted, email_sent, email_reason = False, False, email_readiness.reason
    else:
        email_attempted, email_sent, email_reason = False, False, "No email address on file."

    db.commit()
    db.refresh(challenge)

    if deliveries:
        queued = enqueue_direct_template_deliveries(deliveries)
        if not queued:
            if sms_sent:
                sms_attempted, sms_sent, sms_reason = False, False, "Notification queue is full."
            if email_sent:
                email_attempted, email_sent, email_reason = False, False, "Notification queue is full."

    if sms_sent and email_sent:
        message = (
            f"A 6-digit login OTP has been sent via SMS to {masked_phone} "
            f"and email to {masked_email}."
        )
    elif sms_sent:
        message = f"A 6-digit login OTP has been sent via SMS to {masked_phone}."
    elif email_sent:
        message = f"A 6-digit login OTP has been sent via email to {masked_email}."
    else:
        message = f"Login OTP generated for {masked_phone}."

    resp: dict = {
        "challengeId": str(challenge.id),
        "phone": norm_phone,
        "maskedPhone": masked_phone,
        "maskedEmail": masked_email,
        "expiresInSeconds": DOCTOR_OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": DOCTOR_OTP_RESEND_COOLDOWN_SECONDS,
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
        logger.info("Dev doctor login OTP for %s: %s", norm_phone, otp)
        resp["devOtp"] = otp
    return resp


def verify_doctor_login_otp(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> DoctorLoginResult:
    ip_allowed, ip_retry = doctor_otp_verify_rate_limiter.check_and_record(
        f"login-otp-verify:ip:{metadata.ip_address}"
    )
    if not ip_allowed:
        raise DoctorAuthError(
            f"Too many verification attempts. Please try again in {ip_retry} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=ip_retry,
        )

    try:
        cid = uuid.UUID(challenge_id)
    except ValueError:
        raise DoctorAuthError(
            "Invalid verification session. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    challenge = db.scalar(
        select(DoctorAuthChallenge)
        .options(joinedload(DoctorAuthChallenge.doctor_account))
        .where(
            DoctorAuthChallenge.id == cid,
            DoctorAuthChallenge.purpose == "login_otp",
        )
    )
    if challenge is None or challenge.doctor_account is None:
        raise DoctorAuthError(
            "Verification session not found. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )
    if challenge.consumed_at is not None:
        raise DoctorAuthError(
            "This OTP has already been used. Please request a new code.",
            status_code=400,
            code="OTP_ALREADY_USED",
        )

    now = utcnow()
    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise DoctorAuthError(
            "OTP has expired. Please request a new code.",
            status_code=400,
            code="OTP_EXPIRED",
        )
    if challenge.attempt_count >= challenge.max_attempts:
        raise DoctorAuthError(
            "Maximum OTP attempts reached. Please request a new code.",
            status_code=429,
            code="OTP_MAX_ATTEMPTS",
            remaining_attempts=0,
        )

    account = challenge.doctor_account
    _check_doctor_account_eligible_for_otp_login(account, now=now)

    expected = _otp_hash("login_otp", challenge.destination, (otp or "").strip())
    if not constant_time_equals(challenge.code_hash, expected):
        challenge.attempt_count += 1
        db.commit()
        remaining = max(0, challenge.max_attempts - challenge.attempt_count)
        if remaining == 0:
            raise DoctorAuthError(
                "Maximum OTP attempts reached. Please request a new code.",
                status_code=429,
                code="OTP_MAX_ATTEMPTS",
                remaining_attempts=0,
            )
        raise DoctorAuthError(
            f"Invalid OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
            status_code=400,
            code="INVALID_OTP",
            remaining_attempts=remaining,
        )

    challenge.verified_at = now
    challenge.consumed_at = now
    account.phone_verified_at = account.phone_verified_at or now
    account.failed_login_count = 0
    account.locked_until = None
    account.last_login_at = now
    account.updated_at = now

    session, raw_token, csrf_token = create_doctor_session(
        db,
        account=account,
        metadata=metadata,
        remember_me=remember_me,
    )
    db.commit()
    db.refresh(account)

    return DoctorLoginResult(
        account=account,
        session=session,
        raw_token=raw_token,
        csrf_token=csrf_token,
    )


def send_doctor_password_reset_otp(
    db: Session,
    *,
    phone: str,
    metadata: ClientMetadata,
) -> dict:
    norm_phone = normalize_doctor_phone(phone)
    now = utcnow()

    ip_allowed, ip_retry = doctor_password_reset_rate_limiter.check_and_record(
        f"reset-otp:ip:{metadata.ip_address}"
    )
    phone_allowed, phone_retry = doctor_password_reset_rate_limiter.check_and_record(
        f"reset-otp:phone:{norm_phone}"
    )
    if not ip_allowed or not phone_allowed:
        retry_after = max(ip_retry, phone_retry)
        raise DoctorAuthError(
            f"Too many password reset requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    account = db.scalar(select(DoctorAccount).where(DoctorAccount.phone == norm_phone))
    if account is None or account.status != "active":
        raise DoctorAuthError(
            "No active Doctor Portal account was found for this mobile number.",
            status_code=404,
            code="DOCTOR_ACCOUNT_NOT_FOUND",
        )

    latest = db.scalar(
        select(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.purpose == "password_reset_otp",
        )
        .order_by(DoctorAuthChallenge.created_at.desc())
        .limit(1)
    )
    if latest and latest.consumed_at is None:
        created_at = _ensure_tz(latest.created_at)
        if created_at is not None:
            elapsed = (now - created_at).total_seconds()
            if elapsed < DOCTOR_OTP_RESEND_COOLDOWN_SECONDS:
                wait_seconds = max(1, int(DOCTOR_OTP_RESEND_COOLDOWN_SECONDS - elapsed))
                raise DoctorAuthError(
                    f"Please wait {wait_seconds} seconds before requesting another OTP.",
                    status_code=429,
                    code="OTP_COOLDOWN",
                    retry_after_seconds=wait_seconds,
                )

    db.execute(
        update(DoctorAuthChallenge)
        .where(
            DoctorAuthChallenge.doctor_account_id == account.id,
            DoctorAuthChallenge.purpose == "password_reset_otp",
            DoctorAuthChallenge.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )

    otp = f"{secrets.randbelow(1_000_000):06d}"
    challenge = DoctorAuthChallenge(
        doctor_account_id=account.id,
        purpose="password_reset_otp",
        channel="sms",
        destination=norm_phone,
        code_hash=_otp_hash("password_reset_otp", norm_phone, otp),
        expires_at=now + timedelta(minutes=DOCTOR_OTP_EXPIRY_MINUTES),
        attempt_count=0,
        max_attempts=DOCTOR_OTP_MAX_ATTEMPTS,
        ip_address=metadata.ip_address,
    )
    db.add(challenge)
    db.flush()

    doctor_display = format_doctor(account)
    reset_vars = {
        "doctor_name": doctor_display,
        "otp": otp,
        "expiry_minutes": str(DOCTOR_OTP_EXPIRY_MINUTES),
    }
    masked_phone = mask_phone(norm_phone)
    deliveries = []

    sms_readiness = check_template_sms_ready(db, template_key="doctor_password_reset_otp")
    if sms_readiness.ready:
        deliveries.append(
            {
                "channel": "sms",
                "template_key": "doctor_password_reset_otp",
                "recipient": norm_phone,
                "variables": reset_vars,
                "log": {
                    "owner_name": doctor_display,
                    "owner_type": "doctor",
                    "message_preview": f"Doctor password reset OTP sent to {masked_phone}",
                    "provider": "kit_sms",
                    "unattempted_provider": "system",
                    "unattempted_status": "queued",
                },
            }
        )
        sms_attempted, sms_sent, sms_reason = True, True, None
    else:
        record_communication_log(
            db,
            channel="sms",
            recipient=norm_phone,
            owner_name=doctor_display,
            owner_type="doctor",
            template_key="doctor_password_reset_otp",
            message_preview=f"Doctor password reset OTP sent to {masked_phone}",
            provider="system",
            status="queued",
            error_message=sms_readiness.reason,
        )
        sms_attempted, sms_sent, sms_reason = False, False, sms_readiness.reason

    doctor_email = _resolve_doctor_email(db, account)
    masked_email = mask_email(doctor_email) if doctor_email else None
    if doctor_email:
        email_readiness = check_template_email_ready(db, template_key="doctor_password_reset_link")
        if email_readiness.ready:
            deliveries.append(
                {
                    "channel": "email",
                    "template_key": "doctor_password_reset_link",
                    "recipient": doctor_email,
                    "variables": reset_vars,
                    "log": {
                        "owner_name": doctor_display,
                        "owner_type": "doctor",
                        "subject": "Your DigiQ Doctor Portal password reset OTP",
                        "message_preview": f"Doctor password reset OTP sent to {masked_email}",
                        "provider": "smtp",
                        "unattempted_provider": "system",
                        "unattempted_status": "queued",
                    },
                }
            )
            email_attempted, email_sent, email_reason = True, True, None
        else:
            record_communication_log(
                db,
                channel="email",
                recipient=doctor_email,
                owner_name=doctor_display,
                owner_type="doctor",
                template_key="doctor_password_reset_link",
                subject="Your DigiQ Doctor Portal password reset OTP",
                message_preview=f"Doctor password reset OTP sent to {masked_email}",
                provider="system",
                status="queued",
                error_message=email_readiness.reason,
            )
            email_attempted, email_sent, email_reason = False, False, email_readiness.reason
    else:
        email_attempted, email_sent, email_reason = False, False, "No email address on file."

    db.commit()
    db.refresh(challenge)

    if deliveries:
        queued = enqueue_direct_template_deliveries(deliveries)
        if not queued:
            if sms_sent:
                sms_attempted, sms_sent, sms_reason = False, False, "Notification queue is full."
            if email_sent:
                email_attempted, email_sent, email_reason = False, False, "Notification queue is full."

    if sms_sent and email_sent:
        message = (
            f"A 6-digit password reset OTP has been sent via SMS to {masked_phone} "
            f"and email to {masked_email}."
        )
    elif sms_sent:
        message = f"A 6-digit password reset OTP has been sent via SMS to {masked_phone}."
    elif email_sent:
        message = f"A 6-digit password reset OTP has been sent via email to {masked_email}."
    else:
        message = f"Password reset OTP generated for {masked_phone}."

    resp: dict = {
        "challengeId": str(challenge.id),
        "phone": norm_phone,
        "maskedPhone": masked_phone,
        "maskedEmail": masked_email,
        "expiresInSeconds": DOCTOR_OTP_EXPIRY_MINUTES * 60,
        "resendAfterSeconds": DOCTOR_OTP_RESEND_COOLDOWN_SECONDS,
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
        logger.info("Dev doctor reset OTP for %s: %s", norm_phone, otp)
        resp["devOtp"] = otp
    return resp


def verify_doctor_password_reset_otp(
    db: Session,
    *,
    challenge_id: str,
    otp: str,
    metadata: ClientMetadata,
) -> dict:
    ip_allowed, ip_retry = doctor_otp_verify_rate_limiter.check_and_record(
        f"reset-otp-verify:ip:{metadata.ip_address}"
    )
    if not ip_allowed:
        raise DoctorAuthError(
            f"Too many verification attempts. Please try again in {ip_retry} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=ip_retry,
        )

    try:
        cid = uuid.UUID(challenge_id)
    except ValueError:
        raise DoctorAuthError(
            "Invalid verification session. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )

    challenge = db.scalar(
        select(DoctorAuthChallenge)
        .options(joinedload(DoctorAuthChallenge.doctor_account))
        .where(
            DoctorAuthChallenge.id == cid,
            DoctorAuthChallenge.purpose == "password_reset_otp",
        )
    )
    if challenge is None or challenge.doctor_account is None:
        raise DoctorAuthError(
            "Verification session not found. Please request a new OTP.",
            status_code=400,
            code="INVALID_CHALLENGE",
        )
    if challenge.consumed_at is not None:
        raise DoctorAuthError(
            "This OTP has already been used. Please request a new code.",
            status_code=400,
            code="OTP_ALREADY_USED",
        )

    now = utcnow()
    expires_at = _ensure_tz(challenge.expires_at)
    if expires_at is not None and expires_at <= now:
        raise DoctorAuthError(
            "OTP has expired. Please request a new code.",
            status_code=400,
            code="OTP_EXPIRED",
        )
    if challenge.attempt_count >= challenge.max_attempts:
        raise DoctorAuthError(
            "Maximum OTP attempts reached. Please request a new code.",
            status_code=429,
            code="OTP_MAX_ATTEMPTS",
            remaining_attempts=0,
        )

    expected = _otp_hash("password_reset_otp", challenge.destination, (otp or "").strip())
    if not constant_time_equals(challenge.code_hash, expected):
        challenge.attempt_count += 1
        db.commit()
        remaining = max(0, challenge.max_attempts - challenge.attempt_count)
        if remaining == 0:
            raise DoctorAuthError(
                "Maximum OTP attempts reached. Please request a new code.",
                status_code=429,
                code="OTP_MAX_ATTEMPTS",
                remaining_attempts=0,
            )
        raise DoctorAuthError(
            f"Invalid OTP. {remaining} attempt{'s' if remaining != 1 else ''} remaining.",
            status_code=400,
            code="INVALID_OTP",
            remaining_attempts=remaining,
        )

    raw_reset_token = generate_session_token()
    challenge.verified_at = now
    challenge.token_hash = _reset_token_hash(raw_reset_token)
    challenge.token_expires_at = now + timedelta(minutes=DOCTOR_RESET_TOKEN_EXPIRY_MINUTES)
    db.commit()

    return {
        "verified": True,
        "resetToken": raw_reset_token,
        "phone": challenge.destination,
        "doctorName": format_doctor(challenge.doctor_account),
        "expiresInSeconds": DOCTOR_RESET_TOKEN_EXPIRY_MINUTES * 60,
    }


def complete_doctor_password_reset(
    db: Session,
    *,
    reset_token: str,
    password: str,
    confirm_password: str,
    metadata: ClientMetadata,
) -> dict:
    if password != confirm_password:
        raise DoctorAuthError(
            "Passwords do not match.",
            status_code=400,
            code="PASSWORD_MISMATCH",
        )
    pw_errors = validate_password_strength(password)
    if pw_errors:
        raise DoctorAuthError(
            pw_errors[0],
            status_code=400,
            code="WEAK_PASSWORD",
            details=pw_errors,
        )

    token_hash = _reset_token_hash((reset_token or "").strip())
    challenge = db.scalar(
        select(DoctorAuthChallenge)
        .options(joinedload(DoctorAuthChallenge.doctor_account))
        .where(
            DoctorAuthChallenge.token_hash == token_hash,
            DoctorAuthChallenge.purpose == "password_reset_otp",
        )
    )
    if challenge is None or challenge.doctor_account is None or challenge.verified_at is None or challenge.consumed_at is not None:
        raise DoctorAuthError(
            "Invalid or expired password reset session. Please request a new OTP.",
            status_code=400,
            code="INVALID_RESET_TOKEN",
        )

    now = utcnow()
    token_exp = _ensure_tz(challenge.token_expires_at)
    if token_exp is not None and token_exp <= now:
        raise DoctorAuthError(
            "Password reset session expired. Please request a new OTP.",
            status_code=400,
            code="RESET_TOKEN_EXPIRED",
        )

    account = challenge.doctor_account
    account.password_hash = hash_password(password)
    account.failed_login_count = 0
    account.locked_until = None
    account.updated_at = now
    challenge.consumed_at = now

    revoke_all_doctor_sessions(db, doctor_account_id=account.id, now=now)
    db.commit()

    doctor_display = format_doctor(account)
    enqueue_template_notifications(
        [
            {
                "template_key": "doctor_password_changed",
                "owner_type": "doctor",
                "owner_name": doctor_display,
                "to_email": account.email,
                "to_phone": account.phone,
                "variables": {
                    "doctor_name": doctor_display,
                    "changed_at": format_ist_timestamp(now),
                    "login_url": build_portal_url("/doctor-login"),
                },
            }
        ]
    )

    return {
        "message": "Your Doctor Portal password has been reset. Please sign in with your new password."
    }
