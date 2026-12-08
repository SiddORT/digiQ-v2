import logging
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.database import get_db
from app.models import ClinicBranch, ClinicDoctor, ClinicRegistration, ClinicSession, utcnow
from app.routers.clinic_registration import PINCODE_RE, normalize_email, normalize_phone
from app.security import (
    ClientMetadata,
    SlidingWindowRateLimiter,
    constant_time_equals,
    extract_client_metadata,
    generate_csrf_token,
    generate_session_token,
    hash_session_token,
    is_secure_request,
    verify_password,
)

logger = logging.getLogger("digiq.clinic_portal")

router = APIRouter(prefix="/clinic-portal", tags=["clinic-portal"])

CLINIC_SESSION_COOKIE = "digiq_clinic_session"
CLINIC_CSRF_COOKIE = "digiq_clinic_csrf_token"
MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

clinic_login_rate_limiter = SlidingWindowRateLimiter(max_requests=15, window_seconds=60)


@dataclass
class ClinicAuthContext:
    clinic: ClinicRegistration
    session: ClinicSession
    metadata: ClientMetadata


class ClinicLoginPayload(BaseModel):
    identifier: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = False


class DoctorInput(BaseModel):
    fullName: str = Field(..., min_length=2, max_length=160)
    specialization: str = Field(..., min_length=2, max_length=120)
    qualification: str | None = Field(default=None, max_length=160)
    registrationNumber: str | None = Field(default=None, max_length=80)
    phone: str | None = Field(default=None, max_length=24)
    email: str | None = Field(default=None, max_length=255)
    experienceYears: int | None = Field(default=None, ge=0, le=80)
    consultationFee: int | None = Field(default=None, ge=0, le=100000)
    avgConsultationMinutes: int | None = Field(default=15, ge=5, le=180)
    bio: str | None = Field(default=None, max_length=1000)
    branchId: str | None = Field(default=None, max_length=64)
    status: Literal["active", "inactive"] = "active"


class BranchInput(BaseModel):
    branchName: str = Field(..., min_length=2, max_length=160)
    branchCode: str | None = Field(default=None, max_length=64)
    phone: str | None = Field(default=None, max_length=24)
    email: str | None = Field(default=None, max_length=255)
    pincode: str = Field(..., min_length=6, max_length=12)
    country: str = Field(..., min_length=2, max_length=80)
    state: str = Field(..., min_length=2, max_length=120)
    city: str = Field(..., min_length=2, max_length=120)
    addressLine1: str = Field(..., min_length=2, max_length=255)
    addressLine2: str | None = Field(default=None, max_length=255)
    isPrimary: bool = False
    status: Literal["active", "inactive"] = "active"


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _ensure_tz(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _build_public_origin(request: Request) -> str:
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    if origin:
        return origin
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "app.digi-q.in"
    return f"{proto}://{host}"


def _build_share_url(request: Request, slug: str, branch_id: str | None = None) -> str:
    base = f"{_build_public_origin(request)}/c/{slug}"
    if branch_id:
        return f"{base}?branch={branch_id}"
    return base


def _serialize_clinic(clinic: ClinicRegistration) -> dict:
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
        "createdAt": _iso(clinic.created_at),
    }


def _serialize_branch(branch: ClinicBranch, doctor_count: int = 0) -> dict:
    return {
        "id": str(branch.id),
        "clinicId": str(branch.clinic_id),
        "branchName": branch.branch_name,
        "branchCode": branch.branch_code,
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
        "doctorCount": doctor_count,
        "createdAt": _iso(branch.created_at),
        "updatedAt": _iso(branch.updated_at),
    }


def _serialize_doctor(doctor: ClinicDoctor) -> dict:
    return {
        "id": str(doctor.id),
        "clinicId": str(doctor.clinic_id),
        "branchId": str(doctor.branch_id) if doctor.branch_id else None,
        "branchName": doctor.branch.branch_name if doctor.branch else None,
        "fullName": doctor.full_name,
        "specialization": doctor.specialization,
        "qualification": doctor.qualification,
        "registrationNumber": doctor.registration_number,
        "phone": doctor.phone,
        "email": doctor.email,
        "experienceYears": doctor.experience_years,
        "consultationFee": doctor.consultation_fee,
        "avgConsultationMinutes": doctor.avg_consultation_minutes,
        "bio": doctor.bio,
        "status": doctor.status,
        "createdAt": _iso(doctor.created_at),
        "updatedAt": _iso(doctor.updated_at),
    }


def _set_clinic_cookies(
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
        key=CLINIC_SESSION_COOKIE,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=CLINIC_CSRF_COOKIE,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_clinic_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=CLINIC_SESSION_COOKIE,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=CLINIC_CSRF_COOKIE,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


def require_clinic_session(
    request: Request,
    db: Session = Depends(get_db),
) -> ClinicAuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(CLINIC_SESSION_COOKIE)
    if not raw_token:
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic authentication required.", "code": "CLINIC_UNAUTHENTICATED"},
        )

    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(ClinicSession)
        .options(joinedload(ClinicSession.clinic))
        .where(ClinicSession.session_token_hash == token_hash)
    )
    if session is None or session.status != "active" or session.revoked_at is not None:
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic session is invalid or expired.", "code": "CLINIC_SESSION_INVALID"},
        )

    now = utcnow()
    if _ensure_tz(session.expires_at) <= now:
        session.status = "expired"
        db.commit()
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic session has expired. Please sign in again.", "code": "CLINIC_SESSION_EXPIRED"},
        )

    clinic = session.clinic
    if clinic is None or clinic.status != "active":
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic account is not active.", "code": "CLINIC_INACTIVE"},
        )

    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(CLINIC_CSRF_COOKIE)
        if (
            not constant_time_equals(csrf_header, session.csrf_token)
            or not constant_time_equals(csrf_cookie, session.csrf_token)
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )

    session.last_activity_at = now
    db.commit()
    return ClinicAuthContext(clinic=clinic, session=session, metadata=metadata)


def _clean_optional_str(val: str | None) -> str | None:
    if val is None:
        return None
    trimmed = val.strip()
    return trimmed or None


def _clean_optional_phone(raw: str | None) -> str | None:
    val = _clean_optional_str(raw)
    if not val:
        return None
    return normalize_phone(val)


def _clean_branch_code(raw: str | None) -> str | None:
    val = _clean_optional_str(raw)
    if not val:
        return None
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", val).strip("-").upper()
    return cleaned[:64] or None


def _parse_uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} identifier.", "code": "INVALID_ID"},
        )


def _resolve_branch_for_clinic(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch_id_raw: str | None,
) -> uuid.UUID | None:
    cleaned = _clean_optional_str(branch_id_raw)
    if not cleaned:
        return None
    branch_uuid = _parse_uuid(cleaned, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(
            ClinicBranch.id == branch_uuid,
            ClinicBranch.clinic_id == clinic.id,
        )
    )
    if branch is None:
        raise HTTPException(
            status_code=400,
            detail={"error": "Selected branch does not belong to this clinic.", "code": "BRANCH_NOT_FOUND"},
        )
    return branch.id


# ---------------------------------------------------------------------------
# Clinic Portal Authentication
# ---------------------------------------------------------------------------


@router.post("/auth/login")
def clinic_login(
    payload: ClinicLoginPayload,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> dict:
    metadata = extract_client_metadata(request)
    allowed, retry_after = clinic_login_rate_limiter.check_and_record(f"clinic-login:{metadata.ip_address}")
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail={
                "error": f"Too many sign-in attempts. Please try again in {retry_after} seconds.",
                "code": "RATE_LIMITED",
                "retryAfterSeconds": retry_after,
            },
        )

    identifier = payload.identifier.strip()
    clinic: ClinicRegistration | None = None

    if "@" in identifier:
        email = identifier.lower()
        clinic = db.scalar(select(ClinicRegistration).where(func.lower(ClinicRegistration.email) == email))
    else:
        try:
            normalized = normalize_phone(identifier)
        except HTTPException:
            normalized = identifier
        clinic = db.scalar(select(ClinicRegistration).where(ClinicRegistration.phone == normalized))

    if clinic is None or not verify_password(clinic.password_hash, payload.password):
        raise HTTPException(
            status_code=401,
            detail={"error": "Invalid mobile/email or password.", "code": "INVALID_CREDENTIALS"},
        )

    if clinic.status != "active":
        raise HTTPException(
            status_code=403,
            detail={
                "error": f"This clinic account is currently {clinic.status}. Please contact DigiQ support.",
                "code": "CLINIC_INACTIVE",
            },
        )

    now = utcnow()
    raw_token = generate_session_token()
    csrf_token = generate_csrf_token()
    expires_at = (
        now + timedelta(days=settings.session_remember_me_days)
        if payload.rememberMe
        else now + timedelta(hours=settings.session_absolute_timeout_hours)
    )

    session = ClinicSession(
        clinic_id=clinic.id,
        session_token_hash=hash_session_token(raw_token),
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
    db.commit()
    db.refresh(session)

    _set_clinic_cookies(
        response,
        request=request,
        raw_token=raw_token,
        csrf_token=csrf_token,
        remember_me=payload.rememberMe,
    )

    return {
        "clinic": _serialize_clinic(clinic),
        "sessionId": str(session.id),
        "csrfToken": csrf_token,
        "sessionExpiresAt": _iso(session.expires_at),
        "shareUrl": _build_share_url(request, clinic.slug),
        "message": "Signed in to Clinic Portal.",
    }


@router.get("/auth/me")
def get_clinic_me(
    request: Request,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    doctor_total = db.scalar(
        select(func.count(ClinicDoctor.id)).where(ClinicDoctor.clinic_id == ctx.clinic.id)
    ) or 0
    doctor_active = db.scalar(
        select(func.count(ClinicDoctor.id)).where(
            ClinicDoctor.clinic_id == ctx.clinic.id,
            ClinicDoctor.status == "active",
        )
    ) or 0
    branch_total = db.scalar(
        select(func.count(ClinicBranch.id)).where(ClinicBranch.clinic_id == ctx.clinic.id)
    ) or 0
    branch_active = db.scalar(
        select(func.count(ClinicBranch.id)).where(
            ClinicBranch.clinic_id == ctx.clinic.id,
            ClinicBranch.status == "active",
        )
    ) or 0

    return {
        "clinic": _serialize_clinic(ctx.clinic),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": _iso(ctx.session.expires_at),
        "shareUrl": _build_share_url(request, ctx.clinic.slug),
        "stats": {
            "doctorCount": int(doctor_total),
            "activeDoctorCount": int(doctor_active),
            "branchCount": int(branch_total),
            "activeBranchCount": int(branch_active),
        },
    }


@router.post("/auth/logout")
def clinic_logout(
    request: Request,
    response: Response,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    ctx.session.status = "revoked"
    ctx.session.revoked_at = utcnow()
    db.commit()
    _clear_clinic_cookies(response, request)
    return {"message": "Signed out from Clinic Portal."}


# ---------------------------------------------------------------------------
# Doctors CRUD
# ---------------------------------------------------------------------------


@router.get("/doctors")
def list_clinic_doctors(
    search: str | None = Query(default=None, max_length=120),
    status: Literal["active", "inactive"] | None = Query(default=None),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    all_doctors = db.scalars(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.branch))
        .where(ClinicDoctor.clinic_id == ctx.clinic.id)
        .order_by(ClinicDoctor.created_at.desc())
    ).all()

    total_count = len(all_doctors)
    active_count = sum(1 for d in all_doctors if d.status == "active")

    filtered = list(all_doctors)
    if status:
        filtered = [d for d in filtered if d.status == status]
    if branchId:
        if branchId == "unassigned":
            filtered = [d for d in filtered if d.branch_id is None]
        else:
            b_uuid = _parse_uuid(branchId, "branch")
            filtered = [d for d in filtered if d.branch_id == b_uuid]
    if search and search.strip():
        q = search.strip().lower()
        filtered = [
            d
            for d in filtered
            if q in d.full_name.lower()
            or q in d.specialization.lower()
            or (d.qualification and q in d.qualification.lower())
            or (d.registration_number and q in d.registration_number.lower())
            or (d.branch and q in d.branch.branch_name.lower())
        ]

    return {
        "doctors": [_serialize_doctor(d) for d in filtered],
        "totalCount": total_count,
        "activeCount": active_count,
    }


@router.post("/doctors", status_code=201)
def create_clinic_doctor(
    payload: DoctorInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    full_name = payload.fullName.strip()
    specialization = payload.specialization.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor full name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )
    if len(specialization) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Specialization must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    phone = _clean_optional_phone(payload.phone)
    email = normalize_email(payload.email)
    branch_id = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)

    doctor = ClinicDoctor(
        clinic_id=ctx.clinic.id,
        branch_id=branch_id,
        full_name=full_name,
        specialization=specialization,
        qualification=_clean_optional_str(payload.qualification),
        registration_number=_clean_optional_str(payload.registrationNumber),
        phone=phone,
        email=email,
        experience_years=payload.experienceYears,
        consultation_fee=payload.consultationFee,
        avg_consultation_minutes=payload.avgConsultationMinutes or 15,
        bio=_clean_optional_str(payload.bio),
        status=payload.status,
    )
    db.add(doctor)
    db.commit()

    created = db.scalar(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.branch))
        .where(ClinicDoctor.id == doctor.id)
    )
    return {"doctor": _serialize_doctor(created or doctor)}


@router.put("/doctors/{doctor_id}")
@router.patch("/doctors/{doctor_id}")
def update_clinic_doctor(
    doctor_id: str,
    payload: DoctorInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.branch))
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    full_name = payload.fullName.strip()
    specialization = payload.specialization.strip()
    if len(full_name) < 2 or len(specialization) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name and specialization are required.", "code": "VALIDATION_ERROR"},
        )

    doctor.full_name = full_name
    doctor.specialization = specialization
    doctor.qualification = _clean_optional_str(payload.qualification)
    doctor.registration_number = _clean_optional_str(payload.registrationNumber)
    doctor.phone = _clean_optional_phone(payload.phone)
    doctor.email = normalize_email(payload.email)
    doctor.experience_years = payload.experienceYears
    doctor.consultation_fee = payload.consultationFee
    doctor.avg_consultation_minutes = payload.avgConsultationMinutes or 15
    doctor.bio = _clean_optional_str(payload.bio)
    doctor.branch_id = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)
    doctor.status = payload.status
    doctor.updated_at = utcnow()
    db.commit()

    updated = db.scalar(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.branch))
        .where(ClinicDoctor.id == doctor.id)
    )
    return {"doctor": _serialize_doctor(updated or doctor)}


@router.delete("/doctors/{doctor_id}")
def delete_clinic_doctor(
    doctor_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor).where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    db.delete(doctor)
    db.commit()
    return {"deleted": True, "id": doctor_id}


# ---------------------------------------------------------------------------
# Branches & Addresses CRUD (Group Clinics)
# ---------------------------------------------------------------------------


def _require_group_clinic(clinic: ClinicRegistration) -> None:
    if clinic.clinic_type != "group":
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Multi-branch management is only available for Group clinic accounts.",
                "code": "GROUP_CLINIC_REQUIRED",
            },
        )


@router.get("/branches")
def list_clinic_branches(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    branches = db.scalars(
        select(ClinicBranch)
        .where(ClinicBranch.clinic_id == ctx.clinic.id)
        .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
    ).all()

    counts_rows = db.execute(
        select(ClinicDoctor.branch_id, func.count(ClinicDoctor.id))
        .where(ClinicDoctor.clinic_id == ctx.clinic.id, ClinicDoctor.branch_id.isnot(None))
        .group_by(ClinicDoctor.branch_id)
    ).all()
    counts_by_branch = {row[0]: int(row[1]) for row in counts_rows}

    return {
        "clinicType": ctx.clinic.clinic_type,
        "branches": [_serialize_branch(b, counts_by_branch.get(b.id, 0)) for b in branches],
        "totalCount": len(branches),
        "activeCount": sum(1 for b in branches if b.status == "active"),
    }


@router.post("/branches", status_code=201)
def create_clinic_branch(
    payload: BranchInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_clinic(ctx.clinic)

    pincode = payload.pincode.strip()
    if not PINCODE_RE.match(pincode):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid 6-digit Indian pincode.", "code": "INVALID_PINCODE"},
        )

    existing_count = db.scalar(
        select(func.count(ClinicBranch.id)).where(ClinicBranch.clinic_id == ctx.clinic.id)
    ) or 0
    should_be_primary = payload.isPrimary or existing_count == 0

    if should_be_primary:
        existing_primaries = db.scalars(
            select(ClinicBranch).where(
                ClinicBranch.clinic_id == ctx.clinic.id,
                ClinicBranch.is_primary.is_(True),
            )
        ).all()
        for b in existing_primaries:
            b.is_primary = False

    branch = ClinicBranch(
        clinic_id=ctx.clinic.id,
        branch_name=payload.branchName.strip(),
        branch_code=_clean_branch_code(payload.branchCode),
        phone=_clean_optional_phone(payload.phone),
        email=normalize_email(payload.email),
        pincode=pincode,
        country=payload.country.strip(),
        state=payload.state.strip(),
        city=payload.city.strip(),
        address_line_1=payload.addressLine1.strip(),
        address_line_2=_clean_optional_str(payload.addressLine2),
        is_primary=should_be_primary,
        status=payload.status,
    )
    db.add(branch)
    db.commit()
    db.refresh(branch)
    return {"branch": _serialize_branch(branch, doctor_count=0)}


@router.put("/branches/{branch_id}")
@router.patch("/branches/{branch_id}")
def update_clinic_branch(
    branch_id: str,
    payload: BranchInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_clinic(ctx.clinic)
    b_uuid = _parse_uuid(branch_id, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
        )

    pincode = payload.pincode.strip()
    if not PINCODE_RE.match(pincode):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid 6-digit Indian pincode.", "code": "INVALID_PINCODE"},
        )

    if payload.isPrimary and not branch.is_primary:
        other_primaries = db.scalars(
            select(ClinicBranch).where(
                ClinicBranch.clinic_id == ctx.clinic.id,
                ClinicBranch.id != branch.id,
                ClinicBranch.is_primary.is_(True),
            )
        ).all()
        for other in other_primaries:
            other.is_primary = False

    branch.branch_name = payload.branchName.strip()
    branch.branch_code = _clean_branch_code(payload.branchCode)
    branch.phone = _clean_optional_phone(payload.phone)
    branch.email = normalize_email(payload.email)
    branch.pincode = pincode
    branch.country = payload.country.strip()
    branch.state = payload.state.strip()
    branch.city = payload.city.strip()
    branch.address_line_1 = payload.addressLine1.strip()
    branch.address_line_2 = _clean_optional_str(payload.addressLine2)
    branch.is_primary = payload.isPrimary
    branch.status = payload.status
    branch.updated_at = utcnow()
    db.commit()
    db.refresh(branch)

    doc_count = db.scalar(
        select(func.count(ClinicDoctor.id)).where(
            ClinicDoctor.clinic_id == ctx.clinic.id,
            ClinicDoctor.branch_id == branch.id,
        )
    ) or 0
    return {"branch": _serialize_branch(branch, doctor_count=int(doc_count))}


@router.delete("/branches/{branch_id}")
def delete_clinic_branch(
    branch_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_clinic(ctx.clinic)
    b_uuid = _parse_uuid(branch_id, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
        )

    was_primary = branch.is_primary
    db.delete(branch)
    db.flush()

    if was_primary:
        replacement = db.scalar(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == ctx.clinic.id)
            .order_by(ClinicBranch.created_at.asc())
        )
        if replacement is not None:
            replacement.is_primary = True

    db.commit()
    return {"deleted": True, "id": branch_id}


# ---------------------------------------------------------------------------
# Branded QR Metadata & Public Clinic Page
# ---------------------------------------------------------------------------


@router.get("/qr")
def get_clinic_qr_info(
    request: Request,
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    branch_obj: ClinicBranch | None = None
    if branchId:
        b_uuid = _parse_uuid(branchId, "branch")
        branch_obj = db.scalar(
            select(ClinicBranch).where(
                ClinicBranch.id == b_uuid,
                ClinicBranch.clinic_id == ctx.clinic.id,
            )
        )
        if branch_obj is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
            )

    doctor_query = select(func.count(ClinicDoctor.id)).where(
        ClinicDoctor.clinic_id == ctx.clinic.id,
        ClinicDoctor.status == "active",
    )
    if branch_obj is not None:
        doctor_query = doctor_query.where(ClinicDoctor.branch_id == branch_obj.id)
    active_doctor_count = int(db.scalar(doctor_query) or 0)

    return {
        "clinicName": ctx.clinic.clinic_name,
        "slug": ctx.clinic.slug,
        "clinicType": ctx.clinic.clinic_type,
        "shareUrl": _build_share_url(request, ctx.clinic.slug, str(branch_obj.id) if branch_obj else None),
        "branch": _serialize_branch(branch_obj, active_doctor_count) if branch_obj else None,
        "activeDoctorCount": active_doctor_count,
        "tagline": "Know. Plan. Arrive. Consult.",
    }


@router.get("/public/{slug}")
def get_public_clinic_profile(
    slug: str,
    branch: str | None = Query(default=None, max_length=64),
    db: Session = Depends(get_db),
) -> dict:
    clinic = db.scalar(
        select(ClinicRegistration).where(
            ClinicRegistration.slug == slug.strip().lower(),
            ClinicRegistration.status == "active",
        )
    )
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic not found.", "code": "CLINIC_NOT_FOUND"},
        )

    branches = db.scalars(
        select(ClinicBranch)
        .where(ClinicBranch.clinic_id == clinic.id, ClinicBranch.status == "active")
        .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
    ).all()

    selected_branch_id: uuid.UUID | None = None
    if branch:
        try:
            b_uuid = uuid.UUID(branch)
            if any(b.id == b_uuid for b in branches):
                selected_branch_id = b_uuid
        except ValueError:
            pass

    doctor_stmt = (
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.branch))
        .where(ClinicDoctor.clinic_id == clinic.id, ClinicDoctor.status == "active")
        .order_by(ClinicDoctor.full_name.asc())
    )
    if selected_branch_id is not None:
        doctor_stmt = doctor_stmt.where(ClinicDoctor.branch_id == selected_branch_id)

    doctors = db.scalars(doctor_stmt).all()

    return {
        "clinic": {
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "pincode": clinic.pincode,
            "country": clinic.country,
            "state": clinic.state,
            "city": clinic.city,
            "addressLine1": clinic.address_line_1,
            "addressLine2": clinic.address_line_2,
        },
        "selectedBranchId": str(selected_branch_id) if selected_branch_id else None,
        "branches": [_serialize_branch(b) for b in branches],
        "doctors": [
            {
                "id": str(d.id),
                "fullName": d.full_name,
                "specialization": d.specialization,
                "qualification": d.qualification,
                "experienceYears": d.experience_years,
                "consultationFee": d.consultation_fee,
                "avgConsultationMinutes": d.avg_consultation_minutes,
                "bio": d.bio,
                "branchId": str(d.branch_id) if d.branch_id else None,
                "branchName": d.branch.branch_name if d.branch else None,
            }
            for d in doctors
        ],
    }
