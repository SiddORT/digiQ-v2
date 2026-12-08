import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.models import ClinicRegistration, utcnow
from app.services.audit_service import record_audit_log
from app.services.notification_service import notify_super_admin_clinic_status_changed

router = APIRouter(prefix="/clinics", tags=["clinics"])


class ClinicStatusUpdatePayload(BaseModel):
    status: Literal["active", "pending", "suspended"]
    reason: str | None = Field(default=None, max_length=300)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _serialize(row: ClinicRegistration) -> dict:
    return {
        "id": str(row.id),
        "clinicName": row.clinic_name,
        "slug": row.slug,
        "clinicType": row.clinic_type,
        "phone": row.phone,
        "email": row.email,
        "pincode": row.pincode,
        "country": row.country,
        "state": row.state,
        "city": row.city,
        "addressLine1": row.address_line_1,
        "addressLine2": row.address_line_2,
        "status": row.status,
        "phoneVerifiedAt": _iso(row.phone_verified_at),
        "emailVerifiedAt": _iso(row.email_verified_at),
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


def _parse_clinic_uuid(clinic_id: str) -> uuid.UUID:
    try:
        return uuid.UUID(clinic_id)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid clinic ID format.", "code": "INVALID_CLINIC_ID"},
        )


@router.get("")
def list_clinics(
    clinicType: Literal["all", "individual", "group"] = Query(default="all"),
    status: Literal["all", "active", "pending", "suspended"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    query = db.query(ClinicRegistration)

    if clinicType != "all":
        query = query.filter(ClinicRegistration.clinic_type == clinicType)
    if status != "all":
        query = query.filter(ClinicRegistration.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.filter(
            or_(
                ClinicRegistration.clinic_name.ilike(like),
                ClinicRegistration.slug.ilike(like),
                ClinicRegistration.phone.ilike(like),
                ClinicRegistration.email.ilike(like),
                ClinicRegistration.city.ilike(like),
                ClinicRegistration.state.ilike(like),
                ClinicRegistration.pincode.ilike(like),
            )
        )

    total = query.count()
    items = (
        query.order_by(ClinicRegistration.created_at.desc())
        .offset((page - 1) * pageSize)
        .limit(pageSize)
        .all()
    )

    total_all = db.query(func.count(ClinicRegistration.id)).scalar() or 0
    total_active = (
        db.query(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "active")
        .scalar()
        or 0
    )
    total_pending = (
        db.query(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "pending")
        .scalar()
        or 0
    )
    total_suspended = (
        db.query(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "suspended")
        .scalar()
        or 0
    )
    total_individual = (
        db.query(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.clinic_type == "individual")
        .scalar()
        or 0
    )
    total_group = (
        db.query(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.clinic_type == "group")
        .scalar()
        or 0
    )

    return {
        "items": [_serialize(r) for r in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": total_all,
            "active": total_active,
            "pending": total_pending,
            "suspended": total_suspended,
            "individual": total_individual,
            "group": total_group,
        },
    }


@router.get("/{clinic_id}")
def get_clinic(
    clinic_id: str,
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_clinic_uuid(clinic_id)
    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic registration not found.", "code": "CLINIC_NOT_FOUND"},
        )
    return {"clinic": _serialize(clinic)}


@router.patch("/{clinic_id}/status")
def update_clinic_status(
    clinic_id: str,
    payload: ClinicStatusUpdatePayload,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_clinic_uuid(clinic_id)
    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic registration not found.", "code": "CLINIC_NOT_FOUND"},
        )

    previous_status = clinic.status
    new_status = payload.status
    reason = (payload.reason or "").strip()

    if previous_status != new_status:
        clinic.status = new_status
        clinic.updated_at = utcnow()
        reason_suffix = f" Reason: {reason}" if reason else ""
        record_audit_log(
            db,
            action="CLINIC_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated clinic '{clinic.clinic_name}' ({clinic.slug}) "
                f"status from '{previous_status}' to '{new_status}'.{reason_suffix}"
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        notify_super_admin_clinic_status_changed(
            db,
            clinic,
            previous_status=previous_status,
            new_status=new_status,
            reason=reason or None,
            actor_name=ctx.user.name,
        )
        db.commit()
        db.refresh(clinic)

    return {
        "clinic": _serialize(clinic),
        "message": (
            f"Clinic status is already {new_status}."
            if previous_status == new_status
            else f"Clinic status updated from {previous_status} to {new_status}."
        ),
    }
