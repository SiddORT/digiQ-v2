from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.models import AdminLoginAttempt, AdminSession, AdminUser, utcnow
from app.schemas import AdminUserSchema
from app.security import (
    ClientMetadata,
    hash_password,
    login_rate_limiter,
    password_needs_rehash,
    validate_password_strength,
    verify_password,
)
from app.services.audit_service import record_audit_log
from app.services.session_service import create_session

# Pre-computed dummy Argon2id hash to equalize timing on unknown email lookups
_DUMMY_HASH = hash_password("DigiQ#TimingEqualizer!99281726")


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
        status=user.status,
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

    # 4. Reject inactive or suspended accounts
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

    # 5. Enforce Role ID 1 (superadmin) exclusively
    if user.role_id != 1 or not user.role or user.role.role_name != "superadmin":
        db.add(
            AdminLoginAttempt(
                admin_user_id=user.id,
                email=normalized_email,
                ip_address=metadata.ip_address,
                browser=metadata.browser,
                operating_system=metadata.operating_system,
                success=False,
                failure_reason="unauthorized_role",
                is_suspicious=True,
            )
        )
        record_audit_log(
            db,
            action="UNAUTHORIZED_ACCESS",
            status="failure",
            admin_user_id=user.id,
            description=f"Rejected Super Admin portal login for non-superadmin account {user.email} (role_id={user.role_id}).",
            ip_address=metadata.ip_address,
            user_agent=metadata.user_agent,
        )
        db.commit()
        raise AuthError(
            "Access restricted to authorized Super Admin accounts.",
            status_code=403,
            code="UNAUTHORIZED_ROLE",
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
    user.updated_at = utcnow()
    record_audit_log(
        db,
        action="PASSWORD_CHANGED",
        status="success",
        admin_user_id=user.id,
        description=f"Super Admin {user.email} updated account password using Argon2id.",
        ip_address=metadata.ip_address,
        user_agent=metadata.user_agent,
    )
    db.commit()
