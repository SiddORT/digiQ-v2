import re
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.models import ClinicDoctor, ClinicRegistration, DoctorSpecialization, utcnow
from app.routers.doctor_auth import build_doctor_portal_urls
from app.services.audit_service import record_audit_log
from app.services.notification_service import build_portal_url, dispatch_template_notifications
from app.services.doctor_auth_service import (
    DoctorAuthError,
    auto_link_doctor_if_active_account,
    invite_doctor_to_portal,
)
from app.services.rbac_service import get_scoped_clinic_ids, is_clinic_in_scope

router = APIRouter(prefix="/doctors", tags=["doctors"])

VALID_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
DAY_INDEX = {day: idx for idx, day in enumerate(VALID_DAYS)}
COUNTRY_CODE_RE = re.compile(r"^\+[0-9]{1,4}$")
TIME_24H_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AdminDoctorInput(BaseModel):
    fullName: str = Field(..., min_length=2, max_length=160)
    email: str = Field(..., min_length=5, max_length=255)
    phoneCountryCode: str = Field(default="+91", min_length=2, max_length=12)
    phone: str = Field(..., min_length=6, max_length=24)
    specializationId: str = Field(..., min_length=1, max_length=64)
    clinicDays: list[Literal["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]] = Field(..., min_length=1)
    clinicStartTime: str = Field(..., min_length=5, max_length=10)
    clinicEndTime: str = Field(..., min_length=5, max_length=10)
    clinicId: str | None = Field(default=None, max_length=64)
    status: Literal["active", "inactive"] = "active"


class DoctorStatusPayload(BaseModel):
    status: Literal["active", "inactive"]


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} ID format.", "code": "INVALID_ID"},
        )


def _normalize_country_code(raw: str) -> str:
    cleaned = raw.strip()
    if not COUNTRY_CODE_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Country code must start with '+' followed by 1 to 4 digits (e.g. +91).",
                "code": "INVALID_COUNTRY_CODE",
            },
        )
    return cleaned


def _normalize_local_phone(raw: str) -> str:
    digits = re.sub(r"[^\d]", "", raw.strip())
    if len(digits) < 6 or len(digits) > 15:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Phone number must contain between 6 and 15 digits.",
                "code": "INVALID_PHONE",
            },
        )
    return digits


def _normalize_email(raw: str) -> str:
    cleaned = raw.strip().lower()
    if not EMAIL_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid email address.", "code": "INVALID_EMAIL"},
        )
    return cleaned


def _normalize_schedule(
    days: list[str], start_time: str, end_time: str
) -> tuple[list[str], str, str]:
    deduped = sorted(set(days), key=lambda d: DAY_INDEX[d])
    if not deduped:
        raise HTTPException(
            status_code=400,
            detail={"error": "Select at least one clinic day.", "code": "INVALID_CLINIC_DAYS"},
        )

    start_clean = start_time.strip()
    end_clean = end_time.strip()
    if not TIME_24H_RE.match(start_clean) or not TIME_24H_RE.match(end_clean):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Clinic start and end time must use 24-hour HH:MM format.",
                "code": "INVALID_CLINIC_TIME",
            },
        )
    if end_clean <= start_clean:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Clinic end time must be later than start time.",
                "code": "INVALID_CLINIC_TIME_RANGE",
            },
        )
    return deduped, start_clean, end_clean


def _serialize(doctor: ClinicDoctor) -> dict:
    return {
        "id": str(doctor.id),
        "fullName": doctor.full_name,
        "email": doctor.email,
        "phoneCountryCode": doctor.phone_country_code or "+91",
        "phone": doctor.phone,
        "specializationId": str(doctor.specialization_id) if doctor.specialization_id else None,
        "specialization": doctor.specialization_ref.name if doctor.specialization_ref else doctor.specialization,
        "specializationStatus": doctor.specialization_ref.status if doctor.specialization_ref else None,
        "clinicId": str(doctor.clinic_id) if doctor.clinic_id else None,
        "clinicName": doctor.clinic.clinic_name if doctor.clinic else None,
        "branchId": str(doctor.branch_id) if doctor.branch_id else None,
        "branchName": doctor.branch.branch_name if doctor.branch else None,
        "clinicDays": doctor.clinic_days or [],
        "clinicStartTime": doctor.clinic_start_time,
        "clinicEndTime": doctor.clinic_end_time,
        "qualification": doctor.qualification,
        "registrationNumber": doctor.registration_number,
        "experienceYears": doctor.experience_years,
        "consultationFee": doctor.consultation_fee,
        "avgConsultationMinutes": doctor.avg_consultation_minutes,
        "status": doctor.status,
        "doctorAccountId": str(doctor.doctor_account_id) if doctor.doctor_account_id else None,
        "portalLinkStatus": doctor.portal_link_status or "not_invited",
        "portalAccountStatus": doctor.doctor_account.status if doctor.doctor_account else None,
        "invitedAt": _iso(doctor.invited_at),
        "inviteRespondedAt": _iso(doctor.invite_responded_at),
        "createdAt": _iso(doctor.created_at),
        "updatedAt": _iso(doctor.updated_at),
    }


def _resolve_clinic(db: Session, clinic_id_raw: str | None) -> ClinicRegistration | None:
    if clinic_id_raw is None or not clinic_id_raw.strip():
        return None
    clinic_uuid = _parse_uuid(clinic_id_raw.strip(), "clinic")
    clinic = db.get(ClinicRegistration, clinic_uuid)
    if clinic is None:
        raise HTTPException(
            status_code=400,
            detail={"error": "Selected clinic was not found.", "code": "CLINIC_NOT_FOUND"},
        )
    return clinic


def _resolve_specialization(
    db: Session,
    spec_id_raw: str,
    *,
    allow_inactive_id: uuid.UUID | None = None,
) -> DoctorSpecialization:
    spec_uuid = _parse_uuid(spec_id_raw.strip(), "specialization")
    spec = db.get(DoctorSpecialization, spec_uuid)
    if spec is None:
        raise HTTPException(
            status_code=400,
            detail={"error": "Selected specialization was not found.", "code": "SPECIALIZATION_NOT_FOUND"},
        )
    if spec.status != "active" and spec.id != allow_inactive_id:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Specialization '{spec.name}' is inactive. Please choose an active specialization.",
                "code": "SPECIALIZATION_INACTIVE",
            },
        )
    return spec


@router.get("")
def list_admin_doctors(
    status: Literal["all", "active", "inactive"] = Query(default="all"),
    specializationId: str | None = Query(default=None, max_length=64),
    clinicId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("doctors", "view")),
    db: Session = Depends(get_db),
) -> dict:
    scoped_ids = get_scoped_clinic_ids(db, ctx.user)
    if scoped_ids is not None and not scoped_ids:
        return {
            "items": [],
            "total": 0,
            "page": page,
            "pageSize": pageSize,
            "summary": {
                "total": 0,
                "active": 0,
                "inactive": 0,
                "assignedToClinic": 0,
                "unassignedClinic": 0,
            },
        }

    base_query = db.query(ClinicDoctor)
    if scoped_ids is not None:
        base_query = base_query.filter(ClinicDoctor.clinic_id.in_(scoped_ids))

    query = base_query.options(
        joinedload(ClinicDoctor.clinic),
        joinedload(ClinicDoctor.branch),
        joinedload(ClinicDoctor.specialization_ref),
        joinedload(ClinicDoctor.doctor_account),
    )

    if status != "all":
        query = query.filter(ClinicDoctor.status == status)

    if specializationId and specializationId.strip() and specializationId != "all":
        spec_uuid = _parse_uuid(specializationId.strip(), "specialization")
        query = query.filter(ClinicDoctor.specialization_id == spec_uuid)

    if clinicId and clinicId.strip() and clinicId != "all":
        if clinicId == "unassigned":
            query = query.filter(ClinicDoctor.clinic_id.is_(None))
        else:
            clinic_uuid = _parse_uuid(clinicId.strip(), "clinic")
            if scoped_ids is not None and clinic_uuid not in scoped_ids:
                raise HTTPException(
                    status_code=403,
                    detail={"error": "This clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
                )
            query = query.filter(ClinicDoctor.clinic_id == clinic_uuid)

    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.outerjoin(ClinicRegistration, ClinicDoctor.clinic_id == ClinicRegistration.id).filter(
            or_(
                ClinicDoctor.full_name.ilike(like),
                ClinicDoctor.email.ilike(like),
                ClinicDoctor.phone.ilike(like),
                ClinicDoctor.specialization.ilike(like),
                ClinicRegistration.clinic_name.ilike(like),
            )
        )

    total = query.count()
    items = (
        query.order_by(ClinicDoctor.created_at.desc())
        .offset((page - 1) * pageSize)
        .limit(pageSize)
        .all()
    )

    total_all = base_query.with_entities(func.count(ClinicDoctor.id)).scalar() or 0
    total_active = (
        base_query.with_entities(func.count(ClinicDoctor.id))
        .filter(ClinicDoctor.status == "active")
        .scalar()
        or 0
    )
    total_inactive = (
        base_query.with_entities(func.count(ClinicDoctor.id))
        .filter(ClinicDoctor.status == "inactive")
        .scalar()
        or 0
    )
    total_assigned = (
        base_query.with_entities(func.count(ClinicDoctor.id))
        .filter(ClinicDoctor.clinic_id.is_not(None))
        .scalar()
        or 0
    )

    return {
        "items": [_serialize(d) for d in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": int(total_all),
            "active": int(total_active),
            "inactive": int(total_inactive),
            "assignedToClinic": int(total_assigned),
            "unassignedClinic": int(total_all - total_assigned),
        },
    }


@router.post("", status_code=201)
def create_admin_doctor(
    payload: AdminDoctorInput,
    ctx: AuthContext = Depends(require_permission("doctors", "add")),
    db: Session = Depends(get_db),
) -> dict:
    full_name = payload.fullName.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    email = _normalize_email(payload.email)
    country_code = _normalize_country_code(payload.phoneCountryCode)
    phone = _normalize_local_phone(payload.phone)
    clinic_days, start_time, end_time = _normalize_schedule(
        payload.clinicDays, payload.clinicStartTime, payload.clinicEndTime
    )
    spec = _resolve_specialization(db, payload.specializationId)
    clinic = _resolve_clinic(db, payload.clinicId)
    if not is_clinic_in_scope(db, ctx.user, clinic.id if clinic else None):
        raise HTTPException(
            status_code=403,
            detail={"error": "Selected clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    doctor = ClinicDoctor(
        clinic_id=clinic.id if clinic else None,
        branch_id=None,
        specialization_id=spec.id,
        full_name=full_name,
        specialization=spec.name,
        phone_country_code=country_code,
        phone=phone,
        email=email,
        clinic_days=clinic_days,
        clinic_start_time=start_time,
        clinic_end_time=end_time,
        status=payload.status,
    )
    db.add(doctor)
    db.flush()
    auto_link_doctor_if_active_account(db, clinic_doctor=doctor)

    clinic_note = f" at clinic '{clinic.clinic_name}'" if clinic else " (unassigned clinic)"
    record_audit_log(
        db,
        action="DOCTOR_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Created doctor '{doctor.full_name}' ({spec.name}, {country_code} {phone}){clinic_note}."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    created = db.scalar(
        select(ClinicDoctor)
        .options(
            joinedload(ClinicDoctor.clinic),
            joinedload(ClinicDoctor.branch),
            joinedload(ClinicDoctor.specialization_ref),
            joinedload(ClinicDoctor.doctor_account),
        )
        .where(ClinicDoctor.id == doctor.id)
    )
    return {
        "doctor": _serialize(created or doctor),
        "message": f"Doctor '{doctor.full_name}' added.",
    }


@router.put("/{doctor_id}")
@router.patch("/{doctor_id}")
def update_admin_doctor(
    doctor_id: str,
    payload: AdminDoctorInput,
    ctx: AuthContext = Depends(require_permission("doctors", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(
            joinedload(ClinicDoctor.clinic),
            joinedload(ClinicDoctor.branch),
            joinedload(ClinicDoctor.specialization_ref),
        )
        .where(ClinicDoctor.id == parsed_id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    if not is_clinic_in_scope(db, ctx.user, doctor.clinic_id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This doctor belongs to a clinic outside your assigned scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    full_name = payload.fullName.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    email = _normalize_email(payload.email)
    country_code = _normalize_country_code(payload.phoneCountryCode)
    phone = _normalize_local_phone(payload.phone)
    clinic_days, start_time, end_time = _normalize_schedule(
        payload.clinicDays, payload.clinicStartTime, payload.clinicEndTime
    )
    spec = _resolve_specialization(
        db,
        payload.specializationId,
        allow_inactive_id=doctor.specialization_id,
    )
    clinic = _resolve_clinic(db, payload.clinicId)
    if not is_clinic_in_scope(db, ctx.user, clinic.id if clinic else None):
        raise HTTPException(
            status_code=403,
            detail={"error": "Selected clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    prev_clinic_id = doctor.clinic_id
    doctor.full_name = full_name
    doctor.email = email
    doctor.phone_country_code = country_code
    doctor.phone = phone
    doctor.specialization_id = spec.id
    doctor.specialization = spec.name
    doctor.clinic_days = clinic_days
    doctor.clinic_start_time = start_time
    doctor.clinic_end_time = end_time
    doctor.clinic_id = clinic.id if clinic else None
    if prev_clinic_id != doctor.clinic_id:
        doctor.branch_id = None
    doctor.status = payload.status
    doctor.updated_at = utcnow()
    auto_link_doctor_if_active_account(db, clinic_doctor=doctor)

    record_audit_log(
        db,
        action="DOCTOR_UPDATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Updated doctor '{doctor.full_name}' ({spec.name}, status: '{doctor.status}')."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    updated = db.scalar(
        select(ClinicDoctor)
        .options(
            joinedload(ClinicDoctor.clinic),
            joinedload(ClinicDoctor.branch),
            joinedload(ClinicDoctor.specialization_ref),
            joinedload(ClinicDoctor.doctor_account),
        )
        .where(ClinicDoctor.id == doctor.id)
    )
    return {
        "doctor": _serialize(updated or doctor),
        "message": f"Doctor '{doctor.full_name}' updated.",
    }


@router.post("/{doctor_id}/invite")
def invite_admin_doctor_portal(
    request: Request,
    doctor_id: str,
    ctx: AuthContext = Depends(require_permission("doctors", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(
            joinedload(ClinicDoctor.clinic),
            joinedload(ClinicDoctor.branch),
            joinedload(ClinicDoctor.specialization_ref),
            joinedload(ClinicDoctor.doctor_account),
        )
        .where(ClinicDoctor.id == parsed_id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    if not ctx.is_superadmin and (
        doctor.clinic_id is None or not is_clinic_in_scope(db, ctx.user, doctor.clinic_id)
    ):
        raise HTTPException(
            status_code=403,
            detail={"error": "This doctor is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    setup_url_base, login_url_base = build_doctor_portal_urls(request)
    try:
        invite_result = invite_doctor_to_portal(
            db,
            clinic_doctor=doctor,
            setup_url_base=setup_url_base,
            login_url_base=login_url_base,
            inviter_name=doctor.clinic.clinic_name if doctor.clinic else "DigiQ Super Admin",
        )
    except DoctorAuthError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"error": exc.message, "code": exc.code},
        )

    record_audit_log(
        db,
        action="DOCTOR_PORTAL_INVITED",
        status="success",
        admin_user_id=ctx.user.id,
        description=f"Sent Doctor Portal invite to '{doctor.full_name}' ({invite_result.get('phone')}).",
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(
            joinedload(ClinicDoctor.clinic),
            joinedload(ClinicDoctor.branch),
            joinedload(ClinicDoctor.specialization_ref),
            joinedload(ClinicDoctor.doctor_account),
        )
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "doctor": _serialize(refreshed or doctor),
        **invite_result,
    }


@router.patch("/{doctor_id}/status")
def update_admin_doctor_status(
    doctor_id: str,
    payload: DoctorStatusPayload,
    ctx: AuthContext = Depends(require_permission("doctors", "status")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(
            joinedload(ClinicDoctor.clinic),
            joinedload(ClinicDoctor.branch),
            joinedload(ClinicDoctor.specialization_ref),
        )
        .where(ClinicDoctor.id == parsed_id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    if not is_clinic_in_scope(db, ctx.user, doctor.clinic_id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This doctor belongs to a clinic outside your assigned scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    prev_status = doctor.status
    if prev_status != payload.status:
        doctor.status = payload.status
        doctor.updated_at = utcnow()
        record_audit_log(
            db,
            action="DOCTOR_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated doctor '{doctor.full_name}' status from '{prev_status}' to '{payload.status}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(doctor)

        clinic_name = doctor.clinic.clinic_name if doctor.clinic else "DigiQ Clinic"
        dispatch_template_notifications(
            db,
            template_key="doctor_status_changed",
            owner_type="doctor",
            owner_name=doctor.full_name,
            to_email=doctor.email,
            to_phone=doctor.phone,
            variables={
                "doctor_name": doctor.full_name,
                "clinic_name": clinic_name,
                "status_label": "Active" if doctor.status == "active" else "Inactive",
                "login_url": build_portal_url("/doctor-login"),
            },
        )

    return {
        "doctor": _serialize(doctor),
        "message": (
            f"Doctor is already {payload.status}."
            if prev_status == payload.status
            else f"Doctor '{doctor.full_name}' marked as {payload.status}."
        ),
    }
