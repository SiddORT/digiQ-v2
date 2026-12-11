import logging
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session, joinedload, selectinload

from app.config import settings
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicRegistration,
    FrontDeskDoctorAssignment,
    FrontDeskSession,
    FrontDeskUser,
    utcnow,
)
from app.security import (
    ClientMetadata,
    front_desk_login_rate_limiter,
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    password_needs_rehash,
    validate_password_strength,
    verify_password,
)
from app.services.doctor_name_service import format_doctor

logger = logging.getLogger("digiq.frontdesk_auth")

USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")

# Pre-computed dummy Argon2id hash to equalize timing on unknown username lookups
_DUMMY_FRONTDESK_HASH = hash_password("DigiQ#FrontDeskTimingEqualizer!91827364")


class FrontDeskAuthError(Exception):
    def __init__(
        self,
        message: str,
        *,
        status_code: int = 401,
        code: str = "FRONTDESK_AUTH_ERROR",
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
class FrontDeskLoginResult:
    user: FrontDeskUser
    clinic: ClinicRegistration
    branch: ClinicBranch | None
    session: FrontDeskSession
    raw_token: str
    csrf_token: str
    assigned_doctor_ids: set[uuid.UUID]


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def normalize_front_desk_username(raw: str) -> str:
    cleaned = (raw or "").strip().lower()
    if not USERNAME_RE.match(cleaned):
        raise FrontDeskAuthError(
            "Username must be 3 to 64 characters, start with a letter or number, and contain only lowercase letters, numbers, dots, underscores, or hyphens.",
            status_code=400,
            code="INVALID_USERNAME",
        )
    return cleaned


def validate_front_desk_password(password: str) -> None:
    errors = validate_password_strength(password or "")
    if errors:
        raise FrontDeskAuthError(
            errors[0],
            status_code=400,
            code="WEAK_PASSWORD",
            details=errors,
        )


def is_doctor_in_branch(doctor: ClinicDoctor, branch_id: uuid.UUID) -> bool:
    if doctor.branch_id == branch_id:
        return True
    return any(m.branch_id == branch_id for m in (doctor.branch_mappings or []))


def resolve_assigned_doctors(user: FrontDeskUser) -> list[ClinicDoctor]:
    """Return doctors assigned to this Front Desk user within their clinic and optional branch scope."""
    doctors: list[ClinicDoctor] = []
    seen: set[uuid.UUID] = set()
    for assignment in user.doctor_assignments or []:
        doc = assignment.doctor
        if doc is None or doc.id in seen:
            continue
        if doc.clinic_id != user.clinic_id:
            continue
        if user.branch_id is not None and not is_doctor_in_branch(doc, user.branch_id):
            continue
        seen.add(doc.id)
        doctors.append(doc)
    doctors.sort(key=lambda d: (d.full_name or "").lower())
    return doctors


def serialize_front_desk_user(user: FrontDeskUser) -> dict:
    assigned_doctors = resolve_assigned_doctors(user)
    return {
        "id": str(user.id),
        "clinicId": str(user.clinic_id),
        "branchId": str(user.branch_id) if user.branch_id else None,
        "branchName": user.branch.branch_name if user.branch else None,
        "displayName": user.display_name,
        "username": user.username,
        "status": user.status,
        "assignedDoctorIds": [str(d.id) for d in assigned_doctors],
        "assignedDoctors": [
            {
                "id": str(d.id),
                "salutation": d.salutation,
                "fullName": d.full_name,
                "displayName": format_doctor(d),
                "specialization": d.specialization,
                "status": d.status,
            }
            for d in assigned_doctors
        ],
        "lastLoginAt": _iso(user.last_login_at),
        "createdAt": _iso(user.created_at),
        "updatedAt": _iso(user.updated_at),
    }


def _is_front_desk_session_expired(session: FrontDeskSession, now: datetime) -> bool:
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


def create_front_desk_session(
    db: Session,
    *,
    user: FrontDeskUser,
    metadata: ClientMetadata,
    remember_me: bool = False,
) -> tuple[FrontDeskSession, str, str]:
    now = utcnow()
    raw_token = generate_session_token()
    token_hash = hash_session_token(raw_token)
    csrf_token = generate_csrf_token()

    if remember_me:
        expires_at = now + timedelta(days=settings.session_remember_me_days)
    else:
        expires_at = now + timedelta(hours=settings.session_absolute_timeout_hours)

    session = FrontDeskSession(
        front_desk_user_id=user.id,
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


def authenticate_front_desk(
    db: Session,
    *,
    username_raw: str,
    password: str,
    remember_me: bool,
    metadata: ClientMetadata,
) -> FrontDeskLoginResult:
    allowed, retry_after = front_desk_login_rate_limiter.check_and_record(
        f"frontdesk:login:{metadata.ip_address}"
    )
    if not allowed:
        raise FrontDeskAuthError(
            f"Too many sign-in attempts. Please wait {retry_after} seconds and try again.",
            status_code=429,
            code="RATE_LIMITED",
            retry_after_seconds=retry_after,
        )

    cleaned_username = (username_raw or "").strip().lower()
    if not cleaned_username or not password:
        raise FrontDeskAuthError(
            "Username and password are required.",
            status_code=400,
            code="MISSING_CREDENTIALS",
        )

    user = db.scalar(
        select(FrontDeskUser)
        .options(
            joinedload(FrontDeskUser.clinic),
            joinedload(FrontDeskUser.branch),
            selectinload(FrontDeskUser.doctor_assignments)
            .joinedload(FrontDeskDoctorAssignment.doctor)
            .selectinload(ClinicDoctor.branch_mappings),
        )
        .where(FrontDeskUser.username == cleaned_username)
    )

    if user is None:
        verify_password(_DUMMY_FRONTDESK_HASH, password)
        raise FrontDeskAuthError(
            "Invalid username or password.",
            status_code=401,
            code="INVALID_CREDENTIALS",
        )

    now = utcnow()
    if user.clinic is None or user.clinic.status != "active":
        raise FrontDeskAuthError(
            "This clinic account is not active. Please contact your clinic administrator.",
            status_code=403,
            code="CLINIC_INACTIVE",
        )

    if user.branch is not None and user.branch.status != "active":
        raise FrontDeskAuthError(
            "This clinic branch is inactive. Please contact your clinic administrator.",
            status_code=403,
            code="BRANCH_INACTIVE",
        )

    if user.status != "active":
        raise FrontDeskAuthError(
            "This Front Desk account has been deactivated. Please contact your clinic administrator.",
            status_code=403,
            code="ACCOUNT_INACTIVE",
        )

    if user.locked_until is not None:
        locked_until = user.locked_until
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=timezone.utc)
        if locked_until > now:
            retry_secs = max(1, int((locked_until - now).total_seconds()))
            raise FrontDeskAuthError(
                "Account temporarily locked due to multiple failed sign-in attempts. Please try again later or ask your clinic admin to reset your password.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=locked_until.isoformat(),
                retry_after_seconds=retry_secs,
            )

    if not verify_password(user.password_hash, password):
        user.failed_login_count = (user.failed_login_count or 0) + 1
        remaining = max(0, settings.max_failed_attempts - user.failed_login_count)
        if user.failed_login_count >= settings.max_failed_attempts:
            locked_until = now + timedelta(minutes=settings.lockout_duration_minutes)
            user.locked_until = locked_until
            db.commit()
            raise FrontDeskAuthError(
                "Account temporarily locked due to multiple failed sign-in attempts. Please try again later or ask your clinic admin to reset your password.",
                status_code=423,
                code="ACCOUNT_LOCKED",
                locked_until=locked_until.isoformat(),
                retry_after_seconds=settings.lockout_duration_minutes * 60,
                remaining_attempts=0,
            )
        db.commit()
        raise FrontDeskAuthError(
            "Invalid username or password.",
            status_code=401,
            code="INVALID_CREDENTIALS",
            remaining_attempts=remaining,
        )

    # Successful login
    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = now
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)

    session, raw_token, csrf_token = create_front_desk_session(
        db,
        user=user,
        metadata=metadata,
        remember_me=remember_me,
    )
    db.commit()

    assigned = resolve_assigned_doctors(user)
    return FrontDeskLoginResult(
        user=user,
        clinic=user.clinic,
        branch=user.branch,
        session=session,
        raw_token=raw_token,
        csrf_token=csrf_token,
        assigned_doctor_ids={d.id for d in assigned},
    )


def validate_front_desk_session_token(
    db: Session,
    raw_token: str,
) -> tuple[FrontDeskSession, FrontDeskUser] | None:
    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(FrontDeskSession)
        .options(
            joinedload(FrontDeskSession.front_desk_user).joinedload(FrontDeskUser.clinic),
            joinedload(FrontDeskSession.front_desk_user).joinedload(FrontDeskUser.branch),
            joinedload(FrontDeskSession.front_desk_user)
            .selectinload(FrontDeskUser.doctor_assignments)
            .joinedload(FrontDeskDoctorAssignment.doctor)
            .selectinload(ClinicDoctor.slots)
            .joinedload(ClinicDoctorSlot.room),
            joinedload(FrontDeskSession.front_desk_user)
            .selectinload(FrontDeskUser.doctor_assignments)
            .joinedload(FrontDeskDoctorAssignment.doctor)
            .selectinload(ClinicDoctor.unavailabilities),
            joinedload(FrontDeskSession.front_desk_user)
            .selectinload(FrontDeskUser.doctor_assignments)
            .joinedload(FrontDeskDoctorAssignment.doctor)
            .selectinload(ClinicDoctor.branch_mappings)
            .joinedload(ClinicDoctorBranchMapping.branch),
            joinedload(FrontDeskSession.front_desk_user)
            .selectinload(FrontDeskUser.doctor_assignments)
            .joinedload(FrontDeskDoctorAssignment.doctor)
            .joinedload(ClinicDoctor.branch),
        )
        .where(FrontDeskSession.session_token_hash == token_hash)
    )
    if session is None or session.status != "active":
        return None

    now = utcnow()
    if _is_front_desk_session_expired(session, now):
        session.status = "expired"
        db.commit()
        return None

    user = session.front_desk_user
    if user is None or user.status != "active":
        return None
    if user.clinic is None or user.clinic.status != "active":
        return None
    if user.branch is not None and user.branch.status != "active":
        return None

    session.last_activity_at = now
    db.commit()
    return session, user


def revoke_front_desk_session(
    db: Session,
    *,
    front_desk_user_id: uuid.UUID,
    session_id: uuid.UUID,
) -> None:
    now = utcnow()
    db.execute(
        update(FrontDeskSession)
        .where(
            FrontDeskSession.id == session_id,
            FrontDeskSession.front_desk_user_id == front_desk_user_id,
            FrontDeskSession.status == "active",
        )
        .values(status="revoked", revoked_at=now)
    )
    db.commit()


def revoke_all_front_desk_sessions(
    db: Session,
    *,
    front_desk_user_id: uuid.UUID,
) -> int:
    now = utcnow()
    result = db.execute(
        update(FrontDeskSession)
        .where(
            FrontDeskSession.front_desk_user_id == front_desk_user_id,
            FrontDeskSession.status == "active",
        )
        .values(status="revoked", revoked_at=now)
    )
    return int(result.rowcount or 0)
