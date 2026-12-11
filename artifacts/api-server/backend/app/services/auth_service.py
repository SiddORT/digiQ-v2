from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.models import AdminEmailToken, AdminLoginAttempt, AdminSession, AdminUser, utcnow
from app.schemas import AdminUserSchema
from app.security import (
    ClientMetadata,
    SlidingWindowRateLimiter,
    generate_session_token,
    hash_password,
    hash_session_token,
    login_rate_limiter,
    password_needs_rehash,
    validate_password_strength,
    verify_password,
)
from app.services.audit_service import record_audit_log
from app.services.communication_log_service import record_communication_log
from app.services.messaging_service import DeliveryResult, check_template_email_ready
from app.services.notification_jobs import (
    enqueue_direct_template_deliveries,
    enqueue_template_notifications,
)
from app.services.notification_service import (
    build_portal_url,
    format_ist_timestamp,
)
from app.services.rbac_service import is_superadmin
from app.services.session_service import create_session, revoke_all_sessions

# Pre-computed dummy Argon2id hash to equalize timing on unknown email lookups
_DUMMY_HASH = hash_password("DigiQ#TimingEqualizer!99281726")

ADMIN_INVITE_EXPIRY_HOURS = 48
ADMIN_PASSWORD_RESET_EXPIRY_MINUTES = 30
admin_password_reset_rate_limiter = SlidingWindowRateLimiter(max_requests=10, window_seconds=60)


class AuthError(Exception):
    def __init__(
        self,
        message: str,
        *,
        status_code: int = 401,
        code: str = "AUTH_ERROR",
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
class LoginResult:
    user: AdminUser
    session: AdminSession
    raw_token: str
    csrf_token: str


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def serialize_admin_user(user: AdminUser) -> AdminUserSchema:
    return AdminUserSchema(
        id=str(user.id),
        name=user.name,
        email=user.email,
        roleId=user.role_id,
        roleName=user.role.role_name if user.role else "unknown",
        roleStatus=user.role.status if user.role else "inactive",
        isSuperAdmin=is_superadmin(user),
        status=user.status,
        invitedAt=_iso(user.invited_at),
        createdAt=_iso(user.created_at) or "",
        updatedAt=_iso(user.updated_at) or "",
        lastLoginAt=_iso(user.last_login_at),
    )


def _detect_suspicious_attempt(
    db: Session,
    *,
    ip_address: str,
    user: AdminUser | None,
    metadata: ClientMetadata,
) -> bool:
    window_start = utcnow() - timedelta(minutes=15)
    recent_ip_failures = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.ip_address == ip_address,
                AdminLoginAttempt.success.is_(False),
                AdminLoginAttempt.created_at >= window_start,
            )
        )
        or 0
    )
    if recent_ip_failures >= 3:
        return True

    if user is not None:
        prior_success_count = (
            db.scalar(
                select(func.count(AdminLoginAttempt.id)).where(
                    AdminLoginAttempt.admin_user_id == user.id,
                    AdminLoginAttempt.success.is_(True),
                )
            )
            or 0
        )
        if prior_success_count > 0:
            seen_ip = (
                db.scalar(
                    select(func.count(AdminLoginAttempt.id)).where(
                        AdminLoginAttempt.admin_user_id == user.id,
                        AdminLoginAttempt.success.is_(True),
                        AdminLoginAttempt.ip_address == ip_address,
                    )
                )
                or 0
            )
            if seen_ip == 0:
                return True
    return False


def authenticate_superadmin(
    db: Session,
    *,
    email: str,
    password: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> LoginResult:
    normalized_email = email.strip().lower()
    now = utcnow()

    # 1. Rate limiting check (per IP and per email)
    ip_allowed, ip_retry = login_rate_limiter.check_and_record(f"ip:{metadata.ip_address}")
    email_allowed, email_retry = login_rate_limiter.check_and_record(f"email:{normalized_email}")
    if not ip_allowed or not email_allowed:
        retry_after = max(ip_retry, email_retry)
        db.add(
            AdminLoginAttempt(
                admin_user_id=None,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="rate_limited",
                is_suspicious=True,
            )
        )
        record_audit_log(
            db,
            action="AUTH_FAILURE",
            status="warning",
            description=f"Rate limit exceeded for login attempts on {normalized_email} from {metadata.ip_address}.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError(
            f"Too many login attempts. Please retry in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    # 2. Look up user
    user = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(func.lower(AdminUser.email) == normalized_email)
    )

    suspicious = _detect_suspicious_attempt(
        db, ip_address=metadata.ip_address, user=user, metadata=metadata
    )

    if user is None:
        # Equalize response timing
        verify_password(_DUMMY_HASH, password)
        db.add(
            AdminLoginAttempt(
                admin_user_id=None,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="account_not_found",
                is_suspicious=suspicious,
            )
        )
        record_audit_log(
            db,
            action="LOGIN_FAILED",
            status="failure",
            description=f"Failed login attempt for unrecognized email {normalized_email}.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError("Invalid email or password.", status_code=401, code="INVALID_CREDENTIALS")

    # 3. Check temporary account lockout
    if user.locked_until is not None:
        locked_until = user.locked_until
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=timezone.utc)
        if locked_until > now:
            db.add(
                AdminLoginAttempt(
                    admin_user_id=user.id,
                    email=normalized_email,
                    ip_address=metadata.ip_address,
                    browser=metadata.browser,
                    operating_system=metadata.operating_system,
                    success=False,
                    failure_reason="account_locked",
                    is_suspicious=True,
                )
            )
            record_audit_log(
                db,
                action="AUTH_FAILURE",
                status="warning",
                admin_user_id=user.id,
                description=f"Blocked login attempt while account {user.email} is temporarily locked.",
                ip_address=metadata.ip_address,
                user_agent=metadata.user_agent,
            )
            db.commit()
            raise AuthError(
                "Account is temporarily locked due to multiple failed login attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(locked_until),
            )
        # Lockout expired — reset counter
        user.locked_until = None
        user.failed_login_count = 0

    # 4. Reject invited, inactive, or suspended accounts
    if user.status == "invited" or not user.password_hash:
        db.add(
            AdminLoginAttempt(
                admin_user_id=user.id,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="account_invited",
                is_suspicious=False,
            )
        )
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="warning",
            admin_user_id=user.id,
            description=f"Rejected login for pending invited account {user.email}.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError(
            "Your account is awaiting activation. Please use the invitation link sent to your email to set your password.",
            status_code=403,
            code="ACCOUNT_INVITED",
        )

    if user.status != "active":
        db.add(
            AdminLoginAttempt(
                admin_user_id=user.id,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="account_inactive",
                is_suspicious=True,
            )
        )
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=user.id,
            description=f"Rejected login for inactive account {user.email} (status={user.status}).",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError(
            "This administrator account is inactive. Contact security operations.",
            status_code=403,
            code="ACCOUNT_INACTIVE",
        )

    # 5. Enforce valid active role
    if not user.role or user.role.status != "active":
        db.add(
            AdminLoginAttempt(
                admin_user_id=user.id,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="role_inactive",
                is_suspicious=True,
            )
        )
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=user.id,
            description=f"Rejected admin login for {user.email}: assigned role (role_id={user.role_id}) is inactive.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError(
            "Your assigned role is currently inactive. Contact a Super Admin.",
            status_code=403,
            code="ROLE_INACTIVE",
        )

    # 6. Verify Argon2id password
    if not verify_password(user.password_hash, password):
        user.failed_login_count = (user.failed_login_count or 0) + 1
        reached_threshold = user.failed_login_count >= settings.max_failed_attempts

        if reached_threshold:
            lock_until = now + timedelta(minutes=settings.lockout_duration_minutes)
            user.locked_until = lock_until
            user.failed_login_count = 0

            db.add(
                AdminLoginAttempt(
                    admin_user_id=user.id,
                    email=normalized_email,
                    ip_address=metadata.ip_address,
                    browser=metadata.browser,
                    operating_system=metadata.operating_system,
                    success=False,
                    failure_reason="account_locked",
                    is_suspicious=True,
                )
            )
            record_audit_log(
                db,
                action="ACCOUNT_LOCKED",
                status="warning",
                admin_user_id=user.id,
                description=(
                    f"Account {user.email} temporarily locked for {settings.lockout_duration_minutes} minutes "
                    f"after {settings.max_failed_attempts} consecutive failed login attempts."
                ),
                ip_address=metadata.ip_address,
                user_agent=metadata.user_agent,
            )
            db.commit()
            raise AuthError(
                f"Account locked for {settings.lockout_duration_minutes} minutes after repeated failed login attempts.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=_iso(lock_until),
            )

        db.add(
            AdminLoginAttempt(
                admin_user_id=user.id,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="invalid_credentials",
                is_suspicious=suspicious or user.failed_login_count >= 3,
            )
        )
        record_audit_log(
            db,
            action="LOGIN_FAILED",
            status="failure",
            admin_user_id=user.id,
            description=(
                f"Invalid password for {user.email} "
                f"(attempt {user.failed_login_count}/{settings.max_failed_attempts})."
            ),
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError("Invalid email or password.", status_code=401, code="INVALID_CREDENTIALS")

    # 7. Successful login
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)

    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = now
    user.updated_at = now

    db.add(
        AdminLoginAttempt(
            admin_user_id=user.id,
            email=normalized_email,
            ip_address=metadata.ip_address,
            browser=metadata.browser,
            operating_system=metadata.operating_system,
            success=True,
            failure_reason=None,
            is_suspicious=suspicious,
        )
    )

    session, raw_token, csrf_token = create_session(
        db, user=user, metadata=metadata, remember_me=remember_me
    )

    note = " (new IP/device detected)" if suspicious else ""
    record_audit_log(
        db,
        action="LOGIN_SUCCESS",
        status="warning" if suspicious else "success",
        admin_user_id=user.id,
        description=f"Super Admin {user.email} signed in from {metadata.device_name} ({metadata.browser}){note}.",
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()

    return LoginResult(user=user, session=session, raw_token=raw_token, csrf_token=csrf_token)


def change_password(
    db: Session,
    *,
    user: AdminUser,
    current_password: str,
    new_password: str,
    metadata: ClientMetadata,
) -> None:
    if not verify_password(user.password_hash, current_password):
        record_audit_log(
            db,
            action="AUTH_FAILURE",
            status="failure",
            admin_user_id=user.id,
            description="Password change rejected due to incorrect current password.",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError("Current password is incorrect.", status_code=401, code="INVALID_PASSWORD")

    strength_errors = validate_password_strength(new_password)
    if strength_errors:
        raise AuthError(" ".join(strength_errors), status_code=400, code="WEAK_PASSWORD")

    user.password_hash = hash_password(new_password)
    changed_now = utcnow()
    user.updated_at = changed_now
    record_audit_log(
        db,
        action="PASSWORD_CHANGED",
        status="success",
        admin_user_id=user.id,
        description=f"Admin user {user.email} updated account password using Argon2id.",
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()

    enqueue_template_notifications(
        [
            {
                "template_key": "admin_password_changed",
                "owner_type": "admin",
                "owner_name": user.name,
                "to_email": user.email,
                "send_sms": False,
                "variables": {
                    "admin_name": user.name,
                    "changed_at": format_ist_timestamp(changed_now),
                    "login_url": build_portal_url("/login"),
                },
            }
        ]
    )


def create_admin_email_token(
    db: Session,
    *,
    admin_user: AdminUser,
    purpose: str,
    expires_delta: timedelta,
    created_by_id: uuid.UUID | None = None,
) -> tuple[AdminEmailToken, str]:
    now = utcnow()
    # Invalidate any prior unused tokens for the same user and purpose
    existing = db.scalars(
        select(AdminEmailToken).where(
            AdminEmailToken.admin_user_id == admin_user.id,
            AdminEmailToken.purpose == purpose,
            AdminEmailToken.used_at.is_(None),
        )
    ).all()
    for tok in existing:
        tok.used_at = now

    raw_token = generate_session_token()
    token_hash = hash_session_token(raw_token)
    row = AdminEmailToken(
        admin_user_id=admin_user.id,
        purpose=purpose,
        token_hash=token_hash,
        expires_at=now + expires_delta,
        created_by_id=created_by_id,
        created_at=now,
    )
    db.add(row)
    db.flush()
    return row, raw_token


def send_admin_invite_email(
    db: Session,
    *,
    invited_user: AdminUser,
    invited_by: AdminUser,
    role_name: str,
    setup_url_base: str,
) -> tuple[DeliveryResult, str]:
    _, raw_token = create_admin_email_token(
        db,
        admin_user=invited_user,
        purpose="invite",
        expires_delta=timedelta(hours=ADMIN_INVITE_EXPIRY_HOURS),
        created_by_id=invited_by.id,
    )
    setup_url = f"{setup_url_base}?{urlencode({'token': raw_token})}"
    variables = {
        "admin_name": invited_user.name,
        "role_name": role_name,
        "invited_by_name": invited_by.name,
        "setup_url": setup_url,
        "expiry_hours": str(ADMIN_INVITE_EXPIRY_HOURS),
    }
    readiness = check_template_email_ready(db, template_key="admin_user_invite")
    if readiness.ready:
        queued = enqueue_direct_template_deliveries(
            [
                {
                    "channel": "email",
                    "template_key": "admin_user_invite",
                    "recipient": invited_user.email,
                    "variables": variables,
                    "log": {
                        "owner_name": invited_user.name,
                        "owner_type": "admin",
                        "subject": "You're invited to DigiQ Admin — Set your password",
                        "message_preview": f"Admin invitation sent to {invited_user.email} for role {role_name}.",
                        "provider": "smtp",
                        "default_error": "SMTP delivery failed",
                    },
                }
            ]
        )
        if queued:
            return DeliveryResult(attempted=True, sent=True), setup_url
        reason = "Notification queue is full."
    else:
        reason = readiness.reason or "SMTP delivery failed"

    record_communication_log(
        db,
        channel="email",
        recipient=invited_user.email,
        owner_name=invited_user.name,
        owner_type="admin",
        template_key="admin_user_invite",
        subject="You're invited to DigiQ Admin — Set your password",
        message_preview=f"Admin invitation sent to {invited_user.email} for role {role_name}.",
        provider="smtp",
        status="failed",
        error_message=reason,
    )
    return DeliveryResult(attempted=False, sent=False, reason=reason), setup_url


def request_admin_password_reset_email(
    db: Session,
    *,
    email: str,
    reset_url_base: str,
    metadata: ClientMetadata,
) -> dict:
    normalized_email = email.strip().lower()
    ip_ok, ip_retry = admin_password_reset_rate_limiter.check_and_record(f"ip:{metadata.ip_address}")
    email_ok, email_retry = admin_password_reset_rate_limiter.check_and_record(f"email:{normalized_email}")
    if not ip_ok or not email_ok:
        retry_after = max(ip_retry, email_retry)
        raise AuthError(
            f"Too many password reset requests. Please try again in {retry_after} seconds.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    user = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(func.lower(AdminUser.email) == normalized_email)
    )

    if user is None or user.status != "active" or not user.role or user.role.status != "active":
        record_audit_log(
            db,
            action="PASSWORD_RESET_REQUESTED",
            status="warning" if user else "failure",
            admin_user_id=user.id if user else None,
            description=(
                f"Password reset requested for ineligible admin account {user.email} (status={user.status})."
                if user
                else f"Password reset requested for unrecognized email {normalized_email}."
            ),
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        return {
            "message": "If an active administrator account matches that email, a password reset link has been sent."
        }

    _, raw_token = create_admin_email_token(
        db,
        admin_user=user,
        purpose="password_reset",
        expires_delta=timedelta(minutes=ADMIN_PASSWORD_RESET_EXPIRY_MINUTES),
    )
    reset_url = f"{reset_url_base}?{urlencode({'token': raw_token})}"
    variables = {
        "admin_name": user.name,
        "reset_url": reset_url,
        "expiry_minutes": str(ADMIN_PASSWORD_RESET_EXPIRY_MINUTES),
    }
    readiness = check_template_email_ready(db, template_key="admin_password_reset")
    queued = False
    if readiness.ready:
        queued = enqueue_direct_template_deliveries(
            [
                {
                    "channel": "email",
                    "template_key": "admin_password_reset",
                    "recipient": user.email,
                    "variables": variables,
                    "log": {
                        "owner_name": user.name,
                        "owner_type": "admin",
                        "subject": "Reset your DigiQ Admin password",
                        "message_preview": f"Admin password reset link requested for {user.email}.",
                        "provider": "smtp",
                        "default_error": "SMTP delivery failed",
                    },
                }
            ]
        )

    if not queued:
        reason = readiness.reason if not readiness.ready else "Notification queue is full."
        record_communication_log(
            db,
            channel="email",
            recipient=user.email,
            owner_name=user.name,
            owner_type="admin",
            template_key="admin_password_reset",
            subject="Reset your DigiQ Admin password",
            message_preview=f"Admin password reset link requested for {user.email}.",
            provider="smtp",
            status="failed",
            error_message=reason or "SMTP delivery failed",
        )
    else:
        reason = None

    record_audit_log(
        db,
        action="PASSWORD_RESET_REQUESTED",
        status="success" if queued else "warning",
        admin_user_id=user.id,
        description=(
            f"Password reset email queued for {user.email}."
            if queued
            else f"Password reset token generated for {user.email}, but email delivery could not be queued: {reason}."
        ),
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()
    return {
        "message": "If an active administrator account matches that email, a password reset link has been sent."
    }


def _lookup_valid_email_token(
    db: Session, *, raw_token: str, expected_purpose: str | None = None
) -> tuple[AdminEmailToken, AdminUser]:
    clean_token = (raw_token or "").strip()
    if not clean_token:
        raise AuthError("Token is missing or invalid.", status_code=400, code="TOKEN_INVALID")

    token_hash = hash_session_token(clean_token)
    row = db.scalar(
        select(AdminEmailToken)
        .options(joinedload(AdminEmailToken.admin_user).joinedload(AdminUser.role))
        .where(AdminEmailToken.token_hash == token_hash)
    )
    if row is None:
        raise AuthError("This link is invalid or has already expired.", status_code=400, code="TOKEN_INVALID")

    if expected_purpose and row.purpose != expected_purpose:
        raise AuthError("This link is not valid for this action.", status_code=400, code="TOKEN_PURPOSE_MISMATCH")

    if row.used_at is not None:
        raise AuthError("This link has already been used.", status_code=400, code="TOKEN_USED")

    expires_at = row.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at <= utcnow():
        raise AuthError("This link has expired. Please request a new one.", status_code=400, code="TOKEN_EXPIRED")

    user = row.admin_user
    if user is None:
        raise AuthError("Associated administrator account not found.", status_code=404, code="USER_NOT_FOUND")

    if row.purpose == "invite" and user.status not in ("invited",):
        raise AuthError("This invitation is no longer active.", status_code=400, code="INVITE_INACTIVE")

    if row.purpose == "password_reset" and user.status != "active":
        raise AuthError("This administrator account is not active.", status_code=403, code="ACCOUNT_INACTIVE")

    return row, user


def validate_admin_email_token(
    db: Session, *, raw_token: str, expected_purpose: str | None = None
) -> dict:
    row, user = _lookup_valid_email_token(
        db, raw_token=raw_token, expected_purpose=expected_purpose
    )
    return {
        "valid": True,
        "purpose": row.purpose,
        "name": user.name,
        "email": user.email,
        "roleName": user.role.role_name if user.role else "Admin",
        "expiresAt": _iso(row.expires_at),
    }


def complete_admin_invite_password(
    db: Session,
    *,
    raw_token: str,
    password: str,
    confirm_password: str,
    metadata: ClientMetadata,
) -> dict:
    if password != confirm_password:
        raise AuthError("Passwords do not match.", status_code=400, code="PASSWORD_MISMATCH")

    strength_errors = validate_password_strength(password)
    if strength_errors:
        raise AuthError(" ".join(strength_errors), status_code=400, code="WEAK_PASSWORD")

    row, user = _lookup_valid_email_token(
        db, raw_token=raw_token, expected_purpose="invite"
    )
    now = utcnow()
    user.password_hash = hash_password(password)
    user.status = "active"
    user.failed_login_count = 0
    user.locked_until = None
    user.updated_at = now
    row.used_at = now

    record_audit_log(
        db,
        action="ADMIN_INVITE_ACTIVATED",
        status="success",
        admin_user_id=user.id,
        description=f"Invited admin user {user.email} set password and activated account.",
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()
    return {"message": "Your password has been set and your account is now active. You can sign in now."}


def complete_admin_password_reset(
    db: Session,
    *,
    raw_token: str,
    password: str,
    confirm_password: str,
    metadata: ClientMetadata,
) -> dict:
    if password != confirm_password:
        raise AuthError("Passwords do not match.", status_code=400, code="PASSWORD_MISMATCH")

    strength_errors = validate_password_strength(password)
    if strength_errors:
        raise AuthError(" ".join(strength_errors), status_code=400, code="WEAK_PASSWORD")

    row, user = _lookup_valid_email_token(
        db, raw_token=raw_token, expected_purpose="password_reset"
    )
    now = utcnow()
    user.password_hash = hash_password(password)
    user.failed_login_count = 0
    user.locked_until = None
    user.updated_at = now
    row.used_at = now

    revoked_count = revoke_all_sessions(db, user_id=user.id, metadata=metadata)
    record_audit_log(
        db,
        action="PASSWORD_RESET_COMPLETED",
        status="success",
        admin_user_id=user.id,
        description=f"Admin user {user.email} completed email password reset ({revoked_count} active session(s) revoked).",
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()

    enqueue_template_notifications(
        [
            {
                "template_key": "admin_password_changed",
                "owner_type": "admin",
                "owner_name": user.name,
                "to_email": user.email,
                "send_sms": False,
                "variables": {
                    "admin_name": user.name,
                    "changed_at": format_ist_timestamp(now),
                    "login_url": build_portal_url("/login"),
                },
            }
        ]
    )
    return {
        "message": "Your password has been reset successfully. All existing sessions were signed out.",
        "revokedCount": revoked_count,
    }
