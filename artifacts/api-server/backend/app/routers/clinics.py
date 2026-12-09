import csv
import io
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.dependencies import AuthContext, require_any_permission, require_permission
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicRegistration,
    PatientAccount,
    PatientSession,
    QueueBooking,
    utcnow,
)
from app.routers.clinic_portal import (
    DoctorUnavailabilityBulkDeleteInput,
    DoctorUnavailabilityInput,
    _build_share_url,
    _doctor_eager_options,
    _serialize_branch,
    _serialize_doctor,
    bulk_delete_doctor_unavailabilities_for_clinic,
    create_doctor_unavailability_for_clinic,
    delete_doctor_unavailability_for_clinic,
)
from app.routers.clinic_queue import (
    ManualTokenCreateInput,
    QueueSessionStatusInput,
    TokenActionInput,
    _error_response,
)
from app.routers.clinic_registration import normalize_phone
from app.services.audit_service import record_audit_log
from app.services.clinic_queue_service import (
    BOOKING_SOURCE_LABELS,
    ClinicQueueError,
    create_manual_queue_token,
    get_clinic_slot_queue,
    update_queue_session_status,
    update_queue_token_action,
)
from app.services.notification_service import (
    build_portal_url,
    dispatch_template_notifications,
    notify_super_admin_clinic_status_changed,
)
from app.services.patient_booking_service import (
    DATE_ISO_RE,
    format_hhmm_12h,
    today_ist,
)
from app.services.rbac_service import get_scoped_clinic_ids, is_clinic_in_scope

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
    ctx: AuthContext = Depends(require_any_permission(("clinics", "view"), ("doctors", "view"))),
    db: Session = Depends(get_db),
) -> dict:
    scoped_ids = get_scoped_clinic_ids(db, ctx.user)
    base_query = db.query(ClinicRegistration)
    if scoped_ids is not None:
        if not scoped_ids:
            return {
                "items": [],
                "total": 0,
                "page": page,
                "pageSize": pageSize,
                "summary": {
                    "total": 0,
                    "active": 0,
                    "pending": 0,
                    "suspended": 0,
                    "individual": 0,
                    "group": 0,
                },
            }
        base_query = base_query.filter(ClinicRegistration.id.in_(scoped_ids))

    query = base_query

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

    total_all = base_query.with_entities(func.count(ClinicRegistration.id)).scalar() or 0
    total_active = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "active")
        .scalar()
        or 0
    )
    total_pending = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "pending")
        .scalar()
        or 0
    )
    total_suspended = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "suspended")
        .scalar()
        or 0
    )
    total_individual = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.clinic_type == "individual")
        .scalar()
        or 0
    )
    total_group = (
        base_query.with_entities(func.count(ClinicRegistration.id))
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
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_clinic_uuid(clinic_id)
    if not is_clinic_in_scope(db, ctx.user, parsed_id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )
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
    ctx: AuthContext = Depends(require_permission("clinics", "status")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_clinic_uuid(clinic_id)
    if not is_clinic_in_scope(db, ctx.user, parsed_id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )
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

        if new_status == "active":
            dispatch_template_notifications(
                db,
                template_key="clinic_account_activated",
                owner_type="clinic",
                owner_name=clinic.clinic_name,
                to_email=clinic.email,
                to_phone=clinic.phone,
                variables={
                    "clinic_name": clinic.clinic_name,
                    "clinic_slug": clinic.slug,
                    "reason": reason or "Your clinic account has been activated by DigiQ Super Admin.",
                    "login_url": build_portal_url("/clinic-login"),
                },
            )
        else:
            status_label = "Suspended" if new_status == "suspended" else "Pending Review"
            dispatch_template_notifications(
                db,
                template_key="clinic_account_suspended",
                owner_type="clinic",
                owner_name=clinic.clinic_name,
                to_email=clinic.email,
                to_phone=clinic.phone,
                variables={
                    "clinic_name": clinic.clinic_name,
                    "status_label": status_label,
                    "reason": reason or f"Account status updated to {status_label} by DigiQ Super Admin.",
                    "support_url": build_portal_url("/clinic-portal/support"),
                },
            )

    return {
        "clinic": _serialize(clinic),
        "message": (
            f"Clinic status is already {new_status}."
            if previous_status == new_status
            else f"Clinic status updated from {previous_status} to {new_status}."
        ),
    }


def _get_clinic_or_404(
    db: Session,
    clinic_id: str,
    ctx: AuthContext | None = None,
) -> ClinicRegistration:
    parsed_id = _parse_clinic_uuid(clinic_id)
    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic registration not found.", "code": "CLINIC_NOT_FOUND"},
        )
    if ctx is not None and not ctx.is_superadmin and not is_clinic_in_scope(db, ctx.user, clinic.id):
        raise HTTPException(
            status_code=403,
            detail={
                "error": "This clinic is outside your assigned clinic scope.",
                "code": "CLINIC_OUT_OF_SCOPE",
            },
        )
    return clinic


def _parse_optional_uuid(raw: str | None, label: str) -> uuid.UUID | None:
    if not raw or not raw.strip():
        return None
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} ID format.", "code": f"INVALID_{label.upper()}_ID"},
        )


def _parse_optional_iso_date(raw: str | None, fallback: date, label: str) -> date:
    if not raw or not raw.strip():
        return fallback
    clean = raw.strip()
    if not DATE_ISO_RE.match(clean):
        raise HTTPException(
            status_code=400,
            detail={"error": f"{label} must use YYYY-MM-DD format.", "code": "INVALID_DATE"},
        )
    try:
        return date.fromisoformat(clean)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label}.", "code": "INVALID_DATE"},
        )


def _serialize_booking_record(booking: QueueBooking) -> dict:
    doctor = booking.doctor
    branch = booking.branch
    return {
        "id": str(booking.id),
        "tokenNumber": booking.token_number,
        "tokenCode": booking.token_code,
        "queuePosition": booking.queue_position,
        "bookingDate": booking.booking_date.isoformat(),
        "slotId": str(booking.slot_id) if booking.slot_id else None,
        "slotStartTime": booking.slot_start_time,
        "slotEndTime": booking.slot_end_time,
        "slotLabel": booking.slot_label,
        "doctorId": str(booking.doctor_id),
        "doctorName": doctor.full_name if doctor else "Doctor",
        "doctorSpecialization": doctor.specialization if doctor else None,
        "branchId": str(booking.branch_id) if booking.branch_id else None,
        "branchName": branch.branch_name if branch else None,
        "patientId": str(booking.patient_id) if booking.patient_id else None,
        "patientName": booking.patient_name,
        "patientPhone": booking.patient_phone,
        "patientAge": booking.patient_age,
        "patientGender": booking.patient_gender,
        "notes": booking.notes,
        "bookingSource": booking.booking_source,
        "bookingSourceLabel": BOOKING_SOURCE_LABELS.get(booking.booking_source, booking.booking_source),
        "status": booking.status,
        "isOverbooked": bool(booking.is_overbooked),
        "overbookReason": booking.overbook_reason,
        "missCount": int(booking.miss_count or 0),
        "lastMissedAt": _iso(booking.last_missed_at),
        "isLate": bool(booking.is_late),
        "lateInsertedAt": _iso(booking.late_inserted_at),
        "isRescheduled": bool(
            booking.rescheduled_at is not None or int(booking.reschedule_count or 0) > 0
        ),
        "rescheduledAt": _iso(booking.rescheduled_at),
        "rescheduleCount": int(booking.reschedule_count or 0),
        "previousScheduleSummary": booking.previous_schedule_summary,
        "rescheduleReason": booking.reschedule_reason,
        "tentativeTime": booking.tentative_time,
        "tentativeTimeDisplay": format_hhmm_12h(booking.tentative_time),
        "recommendedArrivalTime": booking.recommended_arrival_time,
        "recommendedArrivalTimeDisplay": format_hhmm_12h(booking.recommended_arrival_time),
        "checkedInAt": _iso(booking.checked_in_at),
        "consultationStartedAt": _iso(booking.consultation_started_at),
        "completedAt": _iso(booking.completed_at),
        "cancelledAt": _iso(booking.cancelled_at),
        "cancelReason": booking.cancel_reason,
        "createdAt": _iso(booking.created_at),
    }


def _safe_norm_phone(raw: str | None) -> str:
    if not raw:
        return ""
    try:
        return normalize_phone(raw)
    except Exception:
        return "".join(ch for ch in raw if ch.isdigit())


_IST = timezone(timedelta(hours=5, minutes=30))
_PHONE_OR_NUM_RE = re.compile(r"^[+-]?\d[\d\s\-().]*$")
_TOKEN_STATUS_LABELS: dict[str, str] = {
    "booked": "Booked",
    "checked_in": "Arrived",
    "in_consultation": "In Consultation",
    "completed": "Completed",
    "missed": "Missed",
    "cancelled": "Cancelled",
    "no_show": "No Show",
}


def _fmt_csv_dt(dt: datetime | None) -> str:
    if dt is None:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(_IST).strftime("%Y-%m-%d %H:%M")


def _fmt_csv_iso(iso_str: str | None) -> str:
    if not iso_str:
        return ""
    try:
        return _fmt_csv_dt(datetime.fromisoformat(iso_str))
    except ValueError:
        return iso_str


def _csv_safe(value: object) -> str:
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    first = text[0]
    if first in ("=", "@", "\t", "\r"):
        return f"'{text}"
    if first in ("+", "-") and not _PHONE_OR_NUM_RE.match(text):
        return f"'{text}"
    return text


def _safe_filename_slug(slug: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "-", (slug or "clinic").strip()).strip("-")
    return cleaned[:64] or "clinic"


def _build_csv_response(headers: list[str], rows: list[list[object]], filename: str) -> Response:
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([_csv_safe(cell) for cell in row])
    return Response(
        content=buf.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/{clinic_id}/details")
def get_clinic_details(
    request: Request,
    clinic_id: str,
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)

    branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
        ).all()
    )

    doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(*_doctor_eager_options())
            .where(ClinicDoctor.clinic_id == clinic.id)
            .order_by(ClinicDoctor.created_at.asc())
        ).all()
    )

    counts_by_branch: dict[uuid.UUID, int] = {}
    for doc in doctors:
        mapped_ids = {m.branch_id for m in (doc.branch_mappings or [])}
        if not mapped_ids and doc.branch_id:
            mapped_ids.add(doc.branch_id)
        for bid in mapped_ids:
            counts_by_branch[bid] = counts_by_branch.get(bid, 0) + 1

    today = today_ist()
    total_bookings = (
        db.scalar(select(func.count(QueueBooking.id)).where(QueueBooking.clinic_id == clinic.id))
        or 0
    )
    today_bookings = (
        db.scalar(
            select(func.count(QueueBooking.id)).where(
                QueueBooking.clinic_id == clinic.id,
                QueueBooking.booking_date == today,
            )
        )
        or 0
    )

    phone_rows = db.execute(
        select(QueueBooking.patient_id, QueueBooking.patient_phone)
        .where(QueueBooking.clinic_id == clinic.id)
        .distinct()
    ).all()
    unique_patient_keys: set[str] = set()
    for pid, phone in phone_rows:
        if pid:
            unique_patient_keys.add(f"id:{pid}")
        elif phone:
            unique_patient_keys.add(f"ph:{_safe_norm_phone(phone)}")

    total_slots = sum(len(d.slots or []) for d in doctors)

    return {
        "clinic": _serialize(clinic),
        "shareUrl": _build_share_url(request, clinic.slug),
        "branches": [_serialize_branch(b, counts_by_branch.get(b.id, 0)) for b in branches],
        "doctors": [_serialize_doctor(d, clinic_slug=clinic.slug, request=request) for d in doctors],
        "stats": {
            "branchCount": len(branches),
            "activeBranchCount": sum(1 for b in branches if b.status == "active"),
            "doctorCount": len(doctors),
            "activeDoctorCount": sum(1 for d in doctors if d.status == "active"),
            "totalSlots": total_slots,
            "totalBookings": int(total_bookings),
            "todayBookings": int(today_bookings),
            "uniquePatients": len(unique_patient_keys),
        },
    }


def _query_clinic_token_history(
    db: Session,
    *,
    clinic: ClinicRegistration,
    doctor_id: str | None,
    slot_id: str | None,
    branch_id: str | None,
    start_date: str | None,
    end_date: str | None,
    status: str | None,
    search: str | None,
) -> tuple[list[QueueBooking], date, date]:
    today = today_ist()
    start_dt = _parse_optional_iso_date(start_date, today - timedelta(days=6), "Start date")
    end_dt = _parse_optional_iso_date(end_date, today, "End date")
    if end_dt < start_dt:
        raise HTTPException(
            status_code=400,
            detail={"error": "End date must be on or after the start date.", "code": "INVALID_DATE_RANGE"},
        )
    if (end_dt - start_dt).days > 366:
        raise HTTPException(
            status_code=400,
            detail={"error": "Date range cannot exceed 366 days.", "code": "DATE_RANGE_TOO_LONG"},
        )

    doctor_uuid = _parse_optional_uuid(doctor_id, "doctor")
    branch_uuid = _parse_optional_uuid(branch_id, "branch")
    slot_uuid = _parse_optional_uuid(slot_id, "slot")

    query = (
        select(QueueBooking)
        .options(joinedload(QueueBooking.doctor), joinedload(QueueBooking.branch))
        .where(
            QueueBooking.clinic_id == clinic.id,
            QueueBooking.booking_date >= start_dt,
            QueueBooking.booking_date <= end_dt,
        )
    )
    if doctor_uuid is not None:
        query = query.where(QueueBooking.doctor_id == doctor_uuid)
    if branch_uuid is not None:
        query = query.where(QueueBooking.branch_id == branch_uuid)
    if slot_uuid is not None:
        slot = db.get(ClinicDoctorSlot, slot_uuid)
        if slot is not None:
            query = query.where(
                or_(
                    QueueBooking.slot_id == slot_uuid,
                    (
                        (QueueBooking.doctor_id == slot.doctor_id)
                        & (QueueBooking.slot_start_time == slot.start_time)
                        & (QueueBooking.slot_end_time == slot.end_time)
                    ),
                )
            )
        else:
            query = query.where(QueueBooking.slot_id == slot_uuid)
    if status and status != "all":
        query = query.where(QueueBooking.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.where(
            or_(
                QueueBooking.patient_name.ilike(like),
                QueueBooking.patient_phone.ilike(like),
                QueueBooking.token_code.ilike(like),
            )
        )

    all_matching = list(
        db.scalars(
            query.order_by(
                QueueBooking.booking_date.desc(),
                QueueBooking.slot_start_time.asc(),
                QueueBooking.token_number.asc(),
            )
        ).all()
    )
    return all_matching, start_dt, end_dt


@router.get("/{clinic_id}/token-history")
def get_clinic_token_history(
    clinic_id: str,
    doctorId: str | None = Query(default=None, max_length=64),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    status: str | None = Query(default="all", max_length=32),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    all_matching, start_dt, end_dt = _query_clinic_token_history(
        db,
        clinic=clinic,
        doctor_id=doctorId,
        slot_id=slotId,
        branch_id=branchId,
        start_date=startDate,
        end_date=endDate,
        status=status,
        search=search,
    )

    total = len(all_matching)
    offset = (page - 1) * pageSize
    page_items = all_matching[offset : offset + pageSize]

    summary = {
        "total": total,
        "completed": sum(1 for b in all_matching if b.status == "completed"),
        "waiting": sum(1 for b in all_matching if b.status in ("booked", "checked_in")),
        "inConsultation": sum(1 for b in all_matching if b.status == "in_consultation"),
        "missed": sum(1 for b in all_matching if b.status == "missed"),
        "cancelled": sum(1 for b in all_matching if b.status in ("cancelled", "no_show")),
    }

    return {
        "items": [_serialize_booking_record(b) for b in page_items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "summary": summary,
    }


@router.get("/{clinic_id}/token-history/export")
def export_clinic_token_history_csv(
    clinic_id: str,
    doctorId: str | None = Query(default=None, max_length=64),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    status: str | None = Query(default="all", max_length=32),
    search: str | None = Query(default=None, max_length=160),
    ctx: AuthContext = Depends(require_permission("clinics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    all_matching, start_dt, end_dt = _query_clinic_token_history(
        db,
        clinic=clinic,
        doctor_id=doctorId,
        slot_id=slotId,
        branch_id=branchId,
        start_date=startDate,
        end_date=endDate,
        status=status,
        search=search,
    )

    headers = [
        "Booking Date",
        "Token Number",
        "Token Code",
        "Queue Position",
        "Doctor",
        "Specialization",
        "Branch",
        "Slot Window",
        "Slot Label",
        "Patient Name",
        "Patient Phone",
        "Patient Age",
        "Patient Gender",
        "Booking Source",
        "Status",
        "Estimated Time",
        "Recommended Arrival",
        "Booked At (IST)",
        "Checked In At (IST)",
        "Consultation Started At (IST)",
        "Completed At (IST)",
        "Cancelled At (IST)",
        "Cancel Reason",
        "Overbooked",
        "Miss Count",
        "Notes",
    ]
    rows: list[list[object]] = []
    for b in all_matching:
        slot_window = (
            f"{format_hhmm_12h(b.slot_start_time)} - {format_hhmm_12h(b.slot_end_time)}"
            if b.slot_start_time and b.slot_end_time
            else ""
        )
        rows.append(
            [
                b.booking_date.isoformat(),
                b.token_number,
                b.token_code,
                b.queue_position,
                b.doctor.full_name if b.doctor else "Doctor",
                b.doctor.specialization if b.doctor else "",
                b.branch.branch_name if b.branch else "",
                slot_window,
                b.slot_label or "",
                b.patient_name,
                b.patient_phone,
                b.patient_age if b.patient_age is not None else "",
                b.patient_gender or "",
                BOOKING_SOURCE_LABELS.get(b.booking_source, b.booking_source),
                _TOKEN_STATUS_LABELS.get(b.status, b.status),
                format_hhmm_12h(b.tentative_time),
                format_hhmm_12h(b.recommended_arrival_time),
                _fmt_csv_dt(b.created_at),
                _fmt_csv_dt(b.checked_in_at),
                _fmt_csv_dt(b.consultation_started_at),
                _fmt_csv_dt(b.completed_at),
                _fmt_csv_dt(b.cancelled_at),
                b.cancel_reason or "",
                "Yes" if b.is_overbooked else "No",
                int(b.miss_count or 0),
                b.notes or "",
            ]
        )

    filename = f"{_safe_filename_slug(clinic.slug)}-token-history-{start_dt.isoformat()}-to-{end_dt.isoformat()}.csv"
    return _build_csv_response(headers, rows, filename)


def _query_clinic_patients(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch_id: str | None,
    search: str | None,
) -> list[dict]:
    branch_uuid = _parse_optional_uuid(branch_id, "branch")

    query = (
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.doctor),
            joinedload(QueueBooking.branch),
            joinedload(QueueBooking.patient),
        )
        .where(QueueBooking.clinic_id == clinic.id)
    )
    if branch_uuid is not None:
        query = query.where(QueueBooking.branch_id == branch_uuid)

    bookings = list(
        db.scalars(query.order_by(QueueBooking.created_at.desc())).all()
    )

    phones = {b.patient_phone for b in bookings if b.patient_phone}
    norm_phones = {_safe_norm_phone(p) for p in phones if p}
    candidate_phones = phones | norm_phones
    accounts_by_phone: dict[str, PatientAccount] = {}
    if candidate_phones:
        accounts = list(
            db.scalars(
                select(PatientAccount).where(PatientAccount.phone.in_(candidate_phones))
            ).all()
        )
        for acc in accounts:
            accounts_by_phone[acc.phone] = acc
            accounts_by_phone[_safe_norm_phone(acc.phone)] = acc

    grouped: dict[str, dict] = {}
    for b in bookings:
        account = b.patient or accounts_by_phone.get(b.patient_phone) or accounts_by_phone.get(_safe_norm_phone(b.patient_phone))
        norm_p = _safe_norm_phone(b.patient_phone)
        key = str(account.id) if account else f"phone:{norm_p or b.patient_phone}"

        entry = grouped.get(key)
        if entry is None:
            entry = {
                "patientKey": key,
                "patientId": str(account.id) if account else None,
                "fullName": account.full_name if account else b.patient_name,
                "phone": account.phone if account else b.patient_phone,
                "email": account.email if account else None,
                "age": account.age if (account and account.age is not None) else b.patient_age,
                "gender": account.gender if (account and account.gender) else b.patient_gender,
                "hasAccount": account is not None,
                "accountStatus": account.status if account else "guest",
                "accountCreatedAt": _iso(account.created_at) if account else None,
                "lastLoginAt": _iso(account.last_login_at) if account else None,
                "firstBookedAt": b.created_at,
                "lastBookedAt": b.created_at,
                "lastBookingDate": b.booking_date,
                "totalBookings": 0,
                "completedBookings": 0,
                "activeBookings": 0,
                "missedBookings": 0,
                "cancelledBookings": 0,
                "_doctors": set(),
                "_branches": set(),
            }
            grouped[key] = entry

        entry["totalBookings"] += 1
        if b.status == "completed":
            entry["completedBookings"] += 1
        elif b.status in ("booked", "checked_in", "in_consultation"):
            entry["activeBookings"] += 1
        elif b.status == "missed":
            entry["missedBookings"] += 1
        elif b.status in ("cancelled", "no_show"):
            entry["cancelledBookings"] += 1

        if b.created_at and (entry["firstBookedAt"] is None or b.created_at < entry["firstBookedAt"]):
            entry["firstBookedAt"] = b.created_at
        if b.created_at and (entry["lastBookedAt"] is None or b.created_at > entry["lastBookedAt"]):
            entry["lastBookedAt"] = b.created_at
        if b.booking_date and (entry["lastBookingDate"] is None or b.booking_date > entry["lastBookingDate"]):
            entry["lastBookingDate"] = b.booking_date
        if b.doctor:
            entry["_doctors"].add(b.doctor.full_name)
        if b.branch:
            entry["_branches"].add(b.branch.branch_name)

    items = []
    search_term = (search or "").strip().lower()
    for entry in grouped.values():
        if search_term:
            haystack = " ".join(
                filter(
                    None,
                    [
                        entry["fullName"],
                        entry["phone"],
                        entry["email"] or "",
                    ],
                )
            ).lower()
            if search_term not in haystack:
                continue
        items.append(
            {
                "patientKey": entry["patientKey"],
                "patientId": entry["patientId"],
                "fullName": entry["fullName"],
                "phone": entry["phone"],
                "email": entry["email"],
                "age": entry["age"],
                "gender": entry["gender"],
                "hasAccount": entry["hasAccount"],
                "accountStatus": entry["accountStatus"],
                "accountCreatedAt": entry["accountCreatedAt"],
                "lastLoginAt": entry["lastLoginAt"],
                "firstBookedAt": _iso(entry["firstBookedAt"]),
                "lastBookedAt": _iso(entry["lastBookedAt"]),
                "lastBookingDate": entry["lastBookingDate"].isoformat() if entry["lastBookingDate"] else None,
                "totalBookings": entry["totalBookings"],
                "completedBookings": entry["completedBookings"],
                "activeBookings": entry["activeBookings"],
                "missedBookings": entry["missedBookings"],
                "cancelledBookings": entry["cancelledBookings"],
                "doctorsVisited": sorted(entry["_doctors"]),
                "branchesVisited": sorted(entry["_branches"]),
            }
        )

    items.sort(key=lambda x: x["lastBookedAt"] or "", reverse=True)
    return items


@router.get("/{clinic_id}/patients")
def list_clinic_patients(
    clinic_id: str,
    branchId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    items = _query_clinic_patients(
        db,
        clinic=clinic,
        branch_id=branchId,
        search=search,
    )
    total = len(items)
    offset = (page - 1) * pageSize
    return {
        "items": items[offset : offset + pageSize],
        "total": total,
        "page": page,
        "pageSize": pageSize,
    }


@router.get("/{clinic_id}/patients/export")
def export_clinic_patients_csv(
    clinic_id: str,
    branchId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    ctx: AuthContext = Depends(require_permission("clinics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    items = _query_clinic_patients(
        db,
        clinic=clinic,
        branch_id=branchId,
        search=search,
    )

    headers = [
        "Patient Name",
        "Phone",
        "Email",
        "Age",
        "Gender",
        "Account Type",
        "Account Status",
        "First Booked (IST)",
        "Last Booked (IST)",
        "Last Booking Date",
        "Last Login (IST)",
        "Total Tokens",
        "Completed Tokens",
        "Active Tokens",
        "Missed Tokens",
        "Cancelled Tokens",
        "Doctors Visited",
        "Branches Visited",
    ]
    rows: list[list[object]] = []
    for p in items:
        rows.append(
            [
                p["fullName"],
                p["phone"],
                p["email"] or "",
                p["age"] if p["age"] is not None else "",
                p["gender"] or "",
                "Registered" if p["hasAccount"] else "Guest",
                p["accountStatus"] or "",
                _fmt_csv_iso(p["firstBookedAt"]),
                _fmt_csv_iso(p["lastBookedAt"]),
                p["lastBookingDate"] or "",
                _fmt_csv_iso(p["lastLoginAt"]),
                p["totalBookings"],
                p["completedBookings"],
                p["activeBookings"],
                p["missedBookings"],
                p["cancelledBookings"],
                "; ".join(p["doctorsVisited"]),
                "; ".join(p["branchesVisited"]),
            ]
        )

    filename = f"{_safe_filename_slug(clinic.slug)}-patients-{today_ist().isoformat()}.csv"
    return _build_csv_response(headers, rows, filename)


@router.get("/{clinic_id}/patients/{patient_key}")
def get_clinic_patient_360(
    clinic_id: str,
    patient_key: str,
    branchId: str | None = Query(default=None, max_length=64),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    branch_uuid = _parse_optional_uuid(branchId, "branch")

    account: PatientAccount | None = None
    phone_candidates: set[str] = set()

    if patient_key.startswith("phone:"):
        raw_phone = patient_key[len("phone:") :].strip()
        if not raw_phone:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid patient identifier.", "code": "INVALID_PATIENT_KEY"},
            )
        norm_p = _safe_norm_phone(raw_phone)
        phone_candidates = {raw_phone, norm_p} - {""}
        account = db.scalar(
            select(PatientAccount).where(PatientAccount.phone.in_(phone_candidates))
        )
    else:
        try:
            patient_uuid = uuid.UUID(patient_key.strip())
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid patient identifier.", "code": "INVALID_PATIENT_KEY"},
            )
        account = db.get(PatientAccount, patient_uuid)
        if account is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "Patient account not found.", "code": "PATIENT_NOT_FOUND"},
            )
        phone_candidates = {account.phone, _safe_norm_phone(account.phone)} - {""}

    conditions = []
    if account is not None:
        conditions.append(QueueBooking.patient_id == account.id)
    if phone_candidates:
        conditions.append(QueueBooking.patient_phone.in_(phone_candidates))

    query = (
        select(QueueBooking)
        .options(joinedload(QueueBooking.doctor), joinedload(QueueBooking.branch))
        .where(
            QueueBooking.clinic_id == clinic.id,
            or_(*conditions),
        )
    )
    if branch_uuid is not None:
        query = query.where(QueueBooking.branch_id == branch_uuid)

    bookings = list(
        db.scalars(
            query.order_by(
                QueueBooking.booking_date.desc(),
                QueueBooking.created_at.desc(),
            )
        ).all()
    )

    if not bookings and account is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "No appointments found for this patient at this clinic.", "code": "PATIENT_NOT_FOUND"},
        )

    sessions: list[PatientSession] = []
    first_login_at: datetime | None = None
    if account is not None:
        sessions = list(
            db.scalars(
                select(PatientSession)
                .where(PatientSession.patient_id == account.id)
                .order_by(PatientSession.created_at.desc())
                .limit(10)
            ).all()
        )
        first_login_at = db.scalar(
            select(func.min(PatientSession.created_at)).where(
                PatientSession.patient_id == account.id
            )
        )
        session_count = (
            db.scalar(
                select(func.count(PatientSession.id)).where(
                    PatientSession.patient_id == account.id
                )
            )
            or 0
        )
    else:
        session_count = 0

    latest_booking = bookings[0] if bookings else None
    first_booked_at = min((b.created_at for b in bookings if b.created_at), default=None)
    last_booked_at = max((b.created_at for b in bookings if b.created_at), default=None)

    return {
        "patient": {
            "patientKey": str(account.id) if account else patient_key,
            "patientId": str(account.id) if account else None,
            "fullName": account.full_name if account else (latest_booking.patient_name if latest_booking else "Patient"),
            "phone": account.phone if account else (latest_booking.patient_phone if latest_booking else ""),
            "email": account.email if account else None,
            "age": account.age if (account and account.age is not None) else (latest_booking.patient_age if latest_booking else None),
            "gender": account.gender if (account and account.gender) else (latest_booking.patient_gender if latest_booking else None),
            "hasAccount": account is not None,
            "accountStatus": account.status if account else "guest",
            "accountCreatedAt": _iso(account.created_at) if account else None,
            "firstLoginAt": _iso(first_login_at),
            "lastLoginAt": _iso(account.last_login_at) if account else None,
            "sessionCount": int(session_count),
            "recentSessions": [
                {
                    "id": str(s.id),
                    "deviceName": s.device_name,
                    "browser": s.browser,
                    "operatingSystem": s.operating_system,
                    "ipAddress": s.ip_address,
                    "createdAt": _iso(s.created_at),
                    "lastSeenAt": _iso(s.last_seen_at),
                    "revokedAt": _iso(s.revoked_at),
                }
                for s in sessions
            ],
            "firstBookedAt": _iso(first_booked_at),
            "lastBookedAt": _iso(last_booked_at),
        },
        "summary": {
            "totalBookings": len(bookings),
            "completed": sum(1 for b in bookings if b.status == "completed"),
            "active": sum(1 for b in bookings if b.status in ("booked", "checked_in", "in_consultation")),
            "missed": sum(1 for b in bookings if b.status == "missed"),
            "cancelled": sum(1 for b in bookings if b.status in ("cancelled", "no_show")),
            "uniqueDoctors": len({str(b.doctor_id) for b in bookings}),
            "uniqueBranches": len({str(b.branch_id) for b in bookings if b.branch_id}),
        },
        "appointments": [_serialize_booking_record(b) for b in bookings],
    }


# ---------------------------------------------------------------------------
# Super Admin Live Queue Wrappers (reuses clinic_queue_service)
# ---------------------------------------------------------------------------


@router.get("/{clinic_id}/queue/slot")
def admin_get_clinic_slot_queue(
    clinic_id: str,
    doctorId: str = Query(..., min_length=1, max_length=64),
    date: str | None = Query(default=None, max_length=10),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        return get_clinic_slot_queue(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=doctorId,
            date_raw=date,
            slot_id_raw=slotId,
            branch_id_raw=branchId,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/tokens", status_code=201)
def admin_create_manual_token(
    clinic_id: str,
    payload: ManualTokenCreateInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        token = create_manual_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            booking_source=payload.bookingSource,
            patient_name_raw=payload.patientName,
            patient_phone_raw=payload.patientPhone,
            patient_age=payload.patientAge,
            patient_gender=payload.patientGender,
            notes=payload.notes,
            mark_arrived=payload.markArrived,
            confirm_overbook=payload.confirmOverbook,
            overbook_reason=payload.overbookReason,
        )
        record_audit_log(
            db,
            action="ADMIN_QUEUE_MANUAL_TOKEN",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Issued manual {payload.bookingSource} token {token['tokenCode']} "
                f"for {token['patientName']} at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return {
            "token": token,
            "message": f"Token {token['tokenCode']} issued for {token['patientName']}.",
        }
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/tokens/{booking_id}/action")
def admin_token_action(
    clinic_id: str,
    booking_id: str,
    payload: TokenActionInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        res = update_queue_token_action(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=booking_id,
            action=payload.action,
            target_position=payload.targetPosition,
            reason=payload.reason,
        )
        record_audit_log(
            db,
            action="ADMIN_QUEUE_TOKEN_ACTION",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Executed queue action '{payload.action}' on booking {booking_id} "
                f"at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return res
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/session/status")
def admin_update_queue_session_status(
    clinic_id: str,
    payload: QueueSessionStatusInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        res = update_queue_session_status(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            action=payload.action,
            reason=payload.reason,
        )
        record_audit_log(
            db,
            action="ADMIN_QUEUE_SESSION_STATUS",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated queue session ({payload.action}) for doctor {payload.doctorId} "
                f"on {payload.bookingDate} at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return res
    except ClinicQueueError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Super Admin Doctor Unavailability Wrappers (reuses clinic_portal helpers)
# ---------------------------------------------------------------------------


@router.post("/{clinic_id}/doctors/{doctor_id}/unavailabilities", status_code=201)
def admin_create_doctor_unavailability(
    request: Request,
    clinic_id: str,
    doctor_id: str,
    payload: DoctorUnavailabilityInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    res = create_doctor_unavailability_for_clinic(
        request,
        doctor_id,
        payload,
        clinic=clinic,
        scoped_branch=None,
        db=db,
    )
    record_audit_log(
        db,
        action="ADMIN_DOCTOR_UNAVAILABILITY_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Marked unavailability for doctor {doctor_id} at '{clinic.clinic_name}' "
            f"starting {payload.date}."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return res


@router.delete("/{clinic_id}/doctors/{doctor_id}/unavailabilities/{unavailability_id}")
def admin_delete_doctor_unavailability(
    request: Request,
    clinic_id: str,
    doctor_id: str,
    unavailability_id: str,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    res = delete_doctor_unavailability_for_clinic(
        request,
        doctor_id,
        unavailability_id,
        clinic=clinic,
        scoped_branch=None,
        db=db,
    )
    record_audit_log(
        db,
        action="ADMIN_DOCTOR_UNAVAILABILITY_DELETED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Removed unavailability {unavailability_id} for doctor {doctor_id} "
            f"at '{clinic.clinic_name}'."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return res


@router.post("/{clinic_id}/doctors/{doctor_id}/unavailabilities/bulk-delete")
def admin_bulk_delete_doctor_unavailabilities(
    request: Request,
    clinic_id: str,
    doctor_id: str,
    payload: DoctorUnavailabilityBulkDeleteInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    res = bulk_delete_doctor_unavailabilities_for_clinic(
        request,
        doctor_id,
        payload,
        clinic=clinic,
        scoped_branch=None,
        db=db,
    )
    record_audit_log(
        db,
        action="ADMIN_DOCTOR_UNAVAILABILITY_BULK_DELETED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Removed {res.get('deletedCount', 0)} unavailability entries for doctor {doctor_id} "
            f"at '{clinic.clinic_name}'."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return res
