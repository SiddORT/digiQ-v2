import re
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.database import get_db
from app.dependencies import AuthContext, require_any_permission, require_permission
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicOpdRoom,
    ClinicRegistration,
    DoctorSpecialization,
    utcnow,
)
from app.routers.clinic_portal import (
    DoctorBranchMappingInput,
    DoctorSlotInput,
    _check_doctor_cross_clinic_overlaps,
    _compute_doctor_cross_clinic_overlaps,
    _serialize_opd_room,
    _serialize_slot,
    _sorted_doctor_slots,
    _sync_doctor_branch_mappings,
    _sync_doctor_schedule,
)
from app.routers.doctor_auth import build_doctor_portal_urls
from app.services.audit_service import record_audit_log
from app.services.notification_jobs import enqueue_template_notifications
from app.services.notification_service import build_portal_url
from app.services.doctor_auth_service import (
    DoctorAuthError,
    auto_link_doctor_if_active_account,
    invite_doctor_to_portal,
)
from app.services.doctor_name_service import (
    format_doctor,
    split_and_normalize_doctor_name,
)
from app.services.rbac_service import get_scoped_clinic_ids, is_clinic_in_scope
from app.services.token_code_service import (
    generate_unique_doctor_token_prefix,
    normalize_token_prefix,
    resolve_clinic_doctor_prefixes,
)

router = APIRouter(prefix="/doctors", tags=["doctors"])

VALID_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
DAY_INDEX = {day: idx for idx, day in enumerate(VALID_DAYS)}
COUNTRY_CODE_RE = re.compile(r"^\+[0-9]{1,4}$")
TIME_24H_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class AdminDoctorInput(BaseModel):
    salutation: str | None = Field(default=None, max_length=24)
    fullName: str = Field(..., min_length=2, max_length=160)
    tokenPrefix: str | None = Field(default=None, max_length=12)
    email: str | None = Field(default=None, max_length=255)
    phoneCountryCode: str = Field(default="+91", min_length=2, max_length=12)
    phone: str | None = Field(default=None, max_length=24)
    specializationId: str = Field(..., min_length=1, max_length=64)
    qualification: str | None = Field(default=None, max_length=160)
    registrationNumber: str | None = Field(default=None, max_length=80)
    experienceYears: int | None = Field(default=None, ge=0, le=80)
    consultationFee: int | None = Field(default=None, ge=0, le=100000)
    avgConsultationMinutes: int | None = Field(default=15, ge=5, le=180)
    bio: str | None = Field(default=None, max_length=1000)
    clinicDays: list[Literal["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]] | None = None
    clinicStartTime: str | None = Field(default=None, max_length=10)
    clinicEndTime: str | None = Field(default=None, max_length=10)
    slots: list[DoctorSlotInput] | None = None
    branchMappings: list[DoctorBranchMappingInput] | None = None
    branchId: str | None = Field(default=None, max_length=64)
    clinicId: str | None = Field(default=None, max_length=64)
    confirmOverlaps: bool = False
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


def _clean_optional_str(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    return cleaned if cleaned else None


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


def _normalize_optional_local_phone(
    raw: str | None, country_code: str | None = None
) -> str | None:
    if raw is None or not raw.strip():
        return None
    trimmed = raw.strip()
    cc_digits = re.sub(r"[^\d]", "", country_code or "")
    if cc_digits:
        explicit_prefix = re.match(
            rf"^(?:\+|00)\s*{re.escape(cc_digits)}(?=[\s\-()]*\d)[\s\-]*",
            trimmed,
        )
        if explicit_prefix:
            candidate = trimmed[explicit_prefix.end() :].strip()
            if len(re.sub(r"[^\d]", "", candidate)) >= 6:
                trimmed = candidate
        else:
            all_digits = re.sub(r"[^\d]", "", trimmed)
            if (
                all_digits.startswith(cc_digits)
                and len(all_digits) > 10
                and len(all_digits) - len(cc_digits) >= 6
            ):
                trimmed = all_digits[len(cc_digits) :]
    digits = re.sub(r"[^\d]", "", trimmed)
    if len(digits) < 6 or len(digits) > 15:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Phone number must contain between 6 and 15 digits.",
                "code": "INVALID_PHONE",
            },
        )
    return digits


def _normalize_optional_email(raw: str | None) -> str | None:
    if raw is None or not raw.strip():
        return None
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


def _admin_doctor_eager_options():
    return (
        joinedload(ClinicDoctor.clinic),
        joinedload(ClinicDoctor.branch),
        joinedload(ClinicDoctor.specialization_ref),
        joinedload(ClinicDoctor.doctor_account),
        selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
        selectinload(ClinicDoctor.slots).joinedload(ClinicDoctorSlot.room),
        selectinload(ClinicDoctor.unavailabilities),
    )


def _resolve_doctor_token_prefix(
    db: Session,
    *,
    clinic: ClinicRegistration | None,
    full_name: str,
    raw_token_prefix: str | None,
    exclude_doctor_id: uuid.UUID | None = None,
) -> str:
    try:
        token_prefix = normalize_token_prefix(
            raw_token_prefix, field_label="Doctor token prefix"
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_TOKEN_PREFIX"},
        )

    if token_prefix:
        if clinic is not None:
            stmt = select(ClinicDoctor).where(
                ClinicDoctor.clinic_id == clinic.id,
                func.upper(ClinicDoctor.token_prefix) == token_prefix,
            )
            if exclude_doctor_id is not None:
                stmt = stmt.where(ClinicDoctor.id != exclude_doctor_id)
            dup_doc = db.scalar(stmt)
            if dup_doc is not None:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "error": f"Token prefix '{token_prefix}' is already assigned to {dup_doc.full_name}. Choose a different short code.",
                        "code": "DUPLICATE_DOCTOR_TOKEN_PREFIX",
                    },
                )
        return token_prefix

    if clinic is not None:
        existing_prefixes = {
            code
            for doc_id, code in resolve_clinic_doctor_prefixes(
                db, clinic_id=clinic.id
            ).items()
            if doc_id != exclude_doctor_id
        }
        return generate_unique_doctor_token_prefix(full_name, existing_prefixes)

    return generate_unique_doctor_token_prefix(full_name, set())


def _serialize_branch_mapping_admin(
    doctor: ClinicDoctor, mapping: ClinicDoctorBranchMapping
) -> dict:
    b_id = mapping.branch_id
    sorted_slots = _sorted_doctor_slots(doctor, branch_id=b_id, filter_by_branch=True)
    derived_days = (
        sorted({s.day_of_week for s in sorted_slots}, key=lambda d: DAY_INDEX[d])
        if sorted_slots
        else list(mapping.clinic_days or [])
    )
    branch = mapping.branch
    return {
        "id": str(mapping.id),
        "branchId": str(b_id),
        "branchName": branch.branch_name if branch else "",
        "branchCode": branch.branch_code if branch else None,
        "city": branch.city if branch else None,
        "status": mapping.status,
        "clinicDays": derived_days,
        "clinicStartTime": mapping.clinic_start_time,
        "clinicEndTime": mapping.clinic_end_time,
        "slots": [_serialize_slot(s) for s in sorted_slots],
    }


def _serialize(
    doctor: ClinicDoctor,
    *,
    effective_token_prefix: str | None = None,
) -> dict:
    all_mappings = list(doctor.branch_mappings or [])
    sorted_slots = _sorted_doctor_slots(doctor, filter_by_branch=False)
    derived_days = (
        sorted({s.day_of_week for s in sorted_slots}, key=lambda d: DAY_INDEX[d])
        if sorted_slots
        else list(doctor.clinic_days or [])
    )
    first_branch = (
        all_mappings[0].branch
        if (all_mappings and all_mappings[0].branch)
        else doctor.branch
    )
    resolved_branch_id = (
        str(all_mappings[0].branch_id)
        if all_mappings
        else (str(doctor.branch_id) if doctor.branch_id else None)
    )
    resolved_branch_name = first_branch.branch_name if first_branch else None
    computed_token_prefix = (
        effective_token_prefix
        or doctor.token_prefix
        or generate_unique_doctor_token_prefix(doctor.full_name, set())
    )

    return {
        "id": str(doctor.id),
        "salutation": doctor.salutation,
        "fullName": doctor.full_name,
        "displayName": format_doctor(doctor),
        "tokenPrefix": doctor.token_prefix,
        "effectiveTokenPrefix": computed_token_prefix,
        "email": doctor.email,
        "phoneCountryCode": doctor.phone_country_code or "+91",
        "phone": doctor.phone,
        "specializationId": str(doctor.specialization_id) if doctor.specialization_id else None,
        "specialization": doctor.specialization_ref.name if doctor.specialization_ref else doctor.specialization,
        "specializationStatus": doctor.specialization_ref.status if doctor.specialization_ref else None,
        "clinicId": str(doctor.clinic_id) if doctor.clinic_id else None,
        "clinicName": doctor.clinic.clinic_name if doctor.clinic else None,
        "clinicType": doctor.clinic.clinic_type if doctor.clinic else None,
        "branchId": resolved_branch_id,
        "branchName": resolved_branch_name,
        "branchMappings": [
            _serialize_branch_mapping_admin(doctor, m) for m in all_mappings
        ],
        "scheduleOverlaps": _compute_doctor_cross_clinic_overlaps(doctor),
        "clinicDays": derived_days,
        "clinicStartTime": doctor.clinic_start_time,
        "clinicEndTime": doctor.clinic_end_time,
        "slots": [_serialize_slot(s) for s in sorted_slots],
        "qualification": doctor.qualification,
        "registrationNumber": doctor.registration_number,
        "experienceYears": doctor.experience_years,
        "consultationFee": doctor.consultation_fee,
        "avgConsultationMinutes": doctor.avg_consultation_minutes,
        "bio": doctor.bio,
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


def _apply_admin_doctor_schedule(
    db: Session,
    *,
    doctor: ClinicDoctor,
    clinic: ClinicRegistration | None,
    payload: AdminDoctorInput,
    clinic_changed: bool = False,
) -> None:
    if clinic_changed:
        for mapping in list(doctor.branch_mappings or []):
            db.delete(mapping)
        for slot in list(doctor.slots or []):
            db.delete(slot)
        for unavail in list(doctor.unavailabilities or []):
            db.delete(unavail)
        doctor.branch_id = None
        db.flush()
        db.refresh(doctor, attribute_names=["branch_mappings", "slots", "unavailabilities"])

    if clinic is not None and clinic.clinic_type == "group" and payload.branchMappings is not None:
        # Remove any stray non-branch slots when saving group branch mappings
        for slot in list(doctor.slots or []):
            if slot.branch_id is None:
                db.delete(slot)
        db.flush()
        db.refresh(doctor, attribute_names=["slots"])
        _sync_doctor_branch_mappings(
            db,
            doctor=doctor,
            clinic=clinic,
            mappings_input=payload.branchMappings,
        )
        _check_doctor_cross_clinic_overlaps(
            db,
            doctor=doctor,
            clinic=clinic,
            confirm_overlaps=payload.confirmOverlaps,
        )
        return

    # Single clinic or unassigned clinic: remove any leftover group branch mappings
    if doctor.branch_mappings:
        for mapping in list(doctor.branch_mappings or []):
            db.delete(mapping)
        for slot in list(doctor.slots or []):
            if slot.branch_id is not None:
                db.delete(slot)
        doctor.branch_id = None
        db.flush()
        db.refresh(doctor, attribute_names=["branch_mappings", "slots"])

    if payload.slots is not None:
        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=payload.slots,
            clinic_days_input=payload.clinicDays,
            start_time_input=payload.clinicStartTime,
            end_time_input=payload.clinicEndTime,
            branch_id=None,
        )
    elif payload.clinicDays is not None:
        if payload.clinicDays and payload.clinicStartTime and payload.clinicEndTime:
            clinic_days, start_time, end_time = _normalize_schedule(
                payload.clinicDays, payload.clinicStartTime, payload.clinicEndTime
            )
            doctor.clinic_days = clinic_days
            doctor.clinic_start_time = start_time
            doctor.clinic_end_time = end_time
        else:
            doctor.clinic_days = (
                sorted(set(payload.clinicDays), key=lambda d: DAY_INDEX[d])
                if payload.clinicDays
                else None
            )
            doctor.clinic_start_time = _clean_optional_str(payload.clinicStartTime)
            doctor.clinic_end_time = _clean_optional_str(payload.clinicEndTime)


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

    query = base_query.options(*_admin_doctor_eager_options())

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
                func.concat_ws(" ", ClinicDoctor.salutation, ClinicDoctor.full_name).ilike(like),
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

    prefixes_by_clinic: dict[uuid.UUID, dict[uuid.UUID, str]] = {}
    for d in items:
        if d.clinic_id is not None and d.clinic_id not in prefixes_by_clinic:
            prefixes_by_clinic[d.clinic_id] = resolve_clinic_doctor_prefixes(
                db, clinic_id=d.clinic_id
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
        "items": [
            _serialize(
                d,
                effective_token_prefix=(
                    prefixes_by_clinic.get(d.clinic_id, {}).get(d.id)
                    if d.clinic_id is not None
                    else None
                ),
            )
            for d in items
        ],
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


@router.get("/clinic-context/{clinic_id}")
def get_admin_clinic_scheduling_context(
    clinic_id: str,
    ctx: AuthContext = Depends(
        require_any_permission(("doctors", "view"), ("doctors", "add"), ("doctors", "edit"))
    ),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _resolve_clinic(db, clinic_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic not found.", "code": "CLINIC_NOT_FOUND"},
        )
    if not is_clinic_in_scope(db, ctx.user, clinic.id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.branch_name.asc())
        ).all()
    )
    active_rooms = list(
        db.scalars(
            select(ClinicOpdRoom)
            .options(joinedload(ClinicOpdRoom.branch))
            .where(
                ClinicOpdRoom.clinic_id == clinic.id,
                ClinicOpdRoom.status == "active",
            )
            .order_by(ClinicOpdRoom.room_name.asc())
        ).all()
    )

    return {
        "clinic": {
            "id": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicType": clinic.clinic_type,
        },
        "branches": [
            {
                "id": str(b.id),
                "branchName": b.branch_name,
                "branchCode": b.branch_code,
                "city": b.city,
                "isPrimary": bool(b.is_primary),
                "status": b.status,
            }
            for b in branches
        ],
        "rooms": [_serialize_opd_room(r) for r in active_rooms],
    }


@router.get("/{doctor_id}")
def get_admin_doctor_detail(
    doctor_id: str,
    ctx: AuthContext = Depends(
        require_any_permission(("doctors", "view"), ("doctors", "edit"))
    ),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_admin_doctor_eager_options())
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

    effective_prefix = (
        resolve_clinic_doctor_prefixes(db, clinic_id=doctor.clinic_id).get(doctor.id)
        if doctor.clinic_id is not None
        else None
    )
    return {
        "doctor": _serialize(doctor, effective_token_prefix=effective_prefix),
    }


@router.post("", status_code=201)
def create_admin_doctor(
    payload: AdminDoctorInput,
    ctx: AuthContext = Depends(require_permission("doctors", "add")),
    db: Session = Depends(get_db),
) -> dict:
    try:
        salutation, full_name = split_and_normalize_doctor_name(
            payload.fullName,
            payload.salutation,
            salutation_provided="salutation" in payload.model_fields_set,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_SALUTATION"},
        )
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    email = _normalize_optional_email(payload.email)
    country_code = _normalize_country_code(payload.phoneCountryCode)
    phone = _normalize_optional_local_phone(payload.phone, country_code)
    spec = _resolve_specialization(db, payload.specializationId)
    clinic = _resolve_clinic(db, payload.clinicId)
    if not is_clinic_in_scope(db, ctx.user, clinic.id if clinic else None):
        raise HTTPException(
            status_code=403,
            detail={"error": "Selected clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )

    token_prefix = _resolve_doctor_token_prefix(
        db,
        clinic=clinic,
        full_name=full_name,
        raw_token_prefix=payload.tokenPrefix,
    )

    doctor = ClinicDoctor(
        clinic_id=clinic.id if clinic else None,
        branch_id=None,
        specialization_id=spec.id,
        salutation=salutation,
        full_name=full_name,
        token_prefix=token_prefix,
        specialization=spec.name,
        qualification=_clean_optional_str(payload.qualification),
        registration_number=_clean_optional_str(payload.registrationNumber),
        phone_country_code=country_code,
        phone=phone,
        email=email,
        experience_years=payload.experienceYears,
        consultation_fee=payload.consultationFee,
        avg_consultation_minutes=payload.avgConsultationMinutes or 15,
        bio=_clean_optional_str(payload.bio),
        status=payload.status,
    )
    db.add(doctor)
    db.flush()

    _apply_admin_doctor_schedule(
        db,
        doctor=doctor,
        clinic=clinic,
        payload=payload,
        clinic_changed=False,
    )
    auto_link_doctor_if_active_account(db, clinic_doctor=doctor)

    display_name = format_doctor(doctor)
    clinic_note = f" at clinic '{clinic.clinic_name}'" if clinic else " (unassigned clinic)"
    contact_note = f", {country_code} {phone}" if phone else ""
    record_audit_log(
        db,
        action="DOCTOR_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Created doctor '{display_name}' ({spec.name}{contact_note}){clinic_note}."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    created = db.scalar(
        select(ClinicDoctor)
        .options(*_admin_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    effective_prefix = (
        resolve_clinic_doctor_prefixes(db, clinic_id=clinic.id).get(doctor.id)
        if clinic is not None
        else doctor.token_prefix
    )
    return {
        "doctor": _serialize(created or doctor, effective_token_prefix=effective_prefix),
        "message": f"Doctor '{display_name}' added.",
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
        .options(*_admin_doctor_eager_options())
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

    try:
        salutation, full_name = split_and_normalize_doctor_name(
            payload.fullName,
            payload.salutation,
            salutation_provided="salutation" in payload.model_fields_set,
            fallback_salutation=doctor.salutation,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_SALUTATION"},
        )
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    email = _normalize_optional_email(payload.email)
    country_code = _normalize_country_code(payload.phoneCountryCode)
    phone = _normalize_optional_local_phone(payload.phone, country_code)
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

    token_prefix = _resolve_doctor_token_prefix(
        db,
        clinic=clinic,
        full_name=full_name,
        raw_token_prefix=payload.tokenPrefix,
        exclude_doctor_id=doctor.id,
    )

    prev_clinic_id = doctor.clinic_id
    new_clinic_id = clinic.id if clinic else None
    clinic_changed = prev_clinic_id != new_clinic_id
    doctor.salutation = salutation
    doctor.full_name = full_name
    doctor.token_prefix = token_prefix
    doctor.email = email
    doctor.phone_country_code = country_code
    doctor.phone = phone
    doctor.specialization_id = spec.id
    doctor.specialization = spec.name
    doctor.qualification = _clean_optional_str(payload.qualification)
    doctor.registration_number = _clean_optional_str(payload.registrationNumber)
    doctor.experience_years = payload.experienceYears
    doctor.consultation_fee = payload.consultationFee
    doctor.avg_consultation_minutes = payload.avgConsultationMinutes or 15
    doctor.bio = _clean_optional_str(payload.bio)
    doctor.clinic_id = new_clinic_id
    doctor.status = payload.status
    doctor.updated_at = utcnow()

    _apply_admin_doctor_schedule(
        db,
        doctor=doctor,
        clinic=clinic,
        payload=payload,
        clinic_changed=clinic_changed,
    )
    auto_link_doctor_if_active_account(db, clinic_doctor=doctor)

    display_name = format_doctor(doctor)
    record_audit_log(
        db,
        action="DOCTOR_UPDATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Updated doctor '{display_name}' ({spec.name}, status: '{doctor.status}')."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    updated = db.scalar(
        select(ClinicDoctor)
        .options(*_admin_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    effective_prefix = (
        resolve_clinic_doctor_prefixes(db, clinic_id=new_clinic_id).get(doctor.id)
        if new_clinic_id is not None
        else doctor.token_prefix
    )
    return {
        "doctor": _serialize(updated or doctor, effective_token_prefix=effective_prefix),
        "message": f"Doctor '{display_name}' updated.",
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
        .options(*_admin_doctor_eager_options())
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

    display_name = format_doctor(doctor)
    record_audit_log(
        db,
        action="DOCTOR_PORTAL_INVITED",
        status="success",
        admin_user_id=ctx.user.id,
        description=f"Sent Doctor Portal invite to '{display_name}' ({invite_result.get('phone')}).",
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_admin_doctor_eager_options())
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
        .options(*_admin_doctor_eager_options())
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
    display_name = format_doctor(doctor)
    if prev_status != payload.status:
        doctor.status = payload.status
        doctor.updated_at = utcnow()
        record_audit_log(
            db,
            action="DOCTOR_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated doctor '{display_name}' status from '{prev_status}' to '{payload.status}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(doctor)

        clinic_name = doctor.clinic.clinic_name if doctor.clinic else "DigiQ Clinic"
        enqueue_template_notifications(
            [
                {
                    "template_key": "doctor_status_changed",
                    "owner_type": "doctor",
                    "owner_name": display_name,
                    "to_email": doctor.email,
                    "to_phone": doctor.phone,
                    "variables": {
                        "doctor_name": display_name,
                        "clinic_name": clinic_name,
                        "status_label": "Active" if doctor.status == "active" else "Inactive",
                        "login_url": build_portal_url("/doctor-login"),
                    },
                }
            ]
        )

    return {
        "doctor": _serialize(doctor),
        "message": (
            f"Doctor is already {payload.status}."
            if prev_status == payload.status
            else f"Doctor '{display_name}' marked as {payload.status}."
        ),
    }
