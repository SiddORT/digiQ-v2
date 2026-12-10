import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.cli.seed_specializations import seed_standard_specializations
from app.database import get_db
from app.dependencies import AuthContext, require_any_permission, require_permission
from app.models import ClinicDoctor, DoctorSpecialization, utcnow
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/specializations", tags=["specializations"])


class SpecializationInput(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    status: Literal["active", "inactive"] = "active"


class SpecializationStatusPayload(BaseModel):
    status: Literal["active", "inactive"]


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_uuid(raw: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid specialization ID format.", "code": "INVALID_SPECIALIZATION_ID"},
        )


def _clean_optional_str(val: str | None) -> str | None:
    if val is None:
        return None
    trimmed = val.strip()
    return trimmed or None


def _serialize(row: DoctorSpecialization, doctor_count: int = 0) -> dict:
    return {
        "id": str(row.id),
        "name": row.name,
        "description": row.description,
        "status": row.status,
        "doctorCount": doctor_count,
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


def _doctor_counts_map(db: Session, spec_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not spec_ids:
        return {}
    rows = (
        db.query(ClinicDoctor.specialization_id, func.count(ClinicDoctor.id))
        .filter(ClinicDoctor.specialization_id.in_(spec_ids))
        .group_by(ClinicDoctor.specialization_id)
        .all()
    )
    return {spec_id: int(cnt) for spec_id, cnt in rows if spec_id is not None}


@router.get("")
def list_specializations(
    status: Literal["all", "active", "inactive"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    _ctx: AuthContext = Depends(require_any_permission(("specializations", "view"), ("doctors", "view"))),
    db: Session = Depends(get_db),
) -> dict:
    query = db.query(DoctorSpecialization)

    if status != "all":
        query = query.filter(DoctorSpecialization.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.filter(
            or_(
                DoctorSpecialization.name.ilike(like),
                DoctorSpecialization.description.ilike(like),
            )
        )

    total = query.count()
    items = (
        query.order_by(DoctorSpecialization.name.asc())
        .offset((page - 1) * pageSize)
        .limit(pageSize)
        .all()
    )

    counts = _doctor_counts_map(db, [row.id for row in items])

    total_all = db.query(func.count(DoctorSpecialization.id)).scalar() or 0
    total_active = (
        db.query(func.count(DoctorSpecialization.id))
        .filter(DoctorSpecialization.status == "active")
        .scalar()
        or 0
    )
    total_inactive = (
        db.query(func.count(DoctorSpecialization.id))
        .filter(DoctorSpecialization.status == "inactive")
        .scalar()
        or 0
    )

    return {
        "items": [_serialize(r, counts.get(r.id, 0)) for r in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": int(total_all),
            "active": int(total_active),
            "inactive": int(total_inactive),
        },
    }


@router.post("", status_code=201)
def create_specialization(
    payload: SpecializationInput,
    ctx: AuthContext = Depends(require_permission("specializations", "add")),
    db: Session = Depends(get_db),
) -> dict:
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Specialization name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    existing = db.scalar(
        select(DoctorSpecialization).where(func.lower(DoctorSpecialization.name) == name.lower())
    )
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"Specialization '{name}' already exists.",
                "code": "SPECIALIZATION_DUPLICATE",
            },
        )

    spec = DoctorSpecialization(
        name=name,
        description=_clean_optional_str(payload.description),
        status=payload.status,
    )
    db.add(spec)
    db.flush()

    record_audit_log(
        db,
        action="SPECIALIZATION_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=f"Created specialization '{spec.name}' with status '{spec.status}'.",
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(spec)

    return {
        "specialization": _serialize(spec, 0),
        "message": f"Specialization '{spec.name}' created.",
    }


@router.post("/seed")
def seed_default_specializations(
    ctx: AuthContext = Depends(require_permission("specializations", "add")),
    db: Session = Depends(get_db),
) -> dict:
    inserted, skipped = seed_standard_specializations(db, commit=False)

    if inserted > 0:
        record_audit_log(
            db,
            action="SPECIALIZATIONS_SEEDED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Seeded {inserted} standard specialization{'s' if inserted != 1 else ''} "
                f"({skipped} already existed)."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()

    total = int(db.scalar(select(func.count(DoctorSpecialization.id))) or 0)

    if inserted == 0:
        message = f"All {skipped} standard specializations already exist (0 added)."
    elif skipped == 0:
        message = f"Added {inserted} standard specialization{'s' if inserted != 1 else ''}."
    else:
        message = (
            f"Added {inserted} standard specialization{'s' if inserted != 1 else ''}; "
            f"{skipped} already existed."
        )

    return {
        "inserted": inserted,
        "skipped": skipped,
        "total": total,
        "message": message,
    }


@router.put("/{specialization_id}")
@router.patch("/{specialization_id}")
def update_specialization(
    specialization_id: str,
    payload: SpecializationInput,
    ctx: AuthContext = Depends(require_permission("specializations", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(specialization_id)
    spec = db.get(DoctorSpecialization, parsed_id)
    if spec is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Specialization not found.", "code": "SPECIALIZATION_NOT_FOUND"},
        )

    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Specialization name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    duplicate = db.scalar(
        select(DoctorSpecialization).where(
            func.lower(DoctorSpecialization.name) == name.lower(),
            DoctorSpecialization.id != spec.id,
        )
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"Another specialization named '{name}' already exists.",
                "code": "SPECIALIZATION_DUPLICATE",
            },
        )

    prev_name = spec.name
    prev_status = spec.status
    spec.name = name
    spec.description = _clean_optional_str(payload.description)
    spec.status = payload.status
    spec.updated_at = utcnow()

    if prev_name != name:
        db.execute(
            update(ClinicDoctor)
            .where(ClinicDoctor.specialization_id == spec.id)
            .values(specialization=name, updated_at=utcnow())
        )

    record_audit_log(
        db,
        action="SPECIALIZATION_UPDATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Updated specialization '{prev_name}' -> '{spec.name}' "
            f"(status: '{prev_status}' -> '{spec.status}')."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(spec)

    counts = _doctor_counts_map(db, [spec.id])
    return {
        "specialization": _serialize(spec, counts.get(spec.id, 0)),
        "message": f"Specialization '{spec.name}' updated.",
    }


@router.patch("/{specialization_id}/status")
def update_specialization_status(
    specialization_id: str,
    payload: SpecializationStatusPayload,
    ctx: AuthContext = Depends(require_permission("specializations", "status")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(specialization_id)
    spec = db.get(DoctorSpecialization, parsed_id)
    if spec is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Specialization not found.", "code": "SPECIALIZATION_NOT_FOUND"},
        )

    prev_status = spec.status
    if prev_status != payload.status:
        spec.status = payload.status
        spec.updated_at = utcnow()
        record_audit_log(
            db,
            action="SPECIALIZATION_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated specialization '{spec.name}' status from '{prev_status}' to '{payload.status}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(spec)

    counts = _doctor_counts_map(db, [spec.id])
    return {
        "specialization": _serialize(spec, counts.get(spec.id, 0)),
        "message": (
            f"Specialization is already {payload.status}."
            if prev_status == payload.status
            else f"Specialization '{spec.name}' marked as {payload.status}."
        ),
    }
