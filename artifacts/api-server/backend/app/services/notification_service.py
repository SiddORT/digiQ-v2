import logging
import math
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    InAppNotification,
    QueueBooking,
    utcnow,
)

logger = logging.getLogger("digiq.notifications")

SCOPE_SUPER_ADMIN = "super_admin"
SCOPE_CLINIC = "clinic"
SCOPE_PATIENT = "patient"

# Event type constants
EVENT_CLINIC_REGISTERED = "clinic_registered"
EVENT_CLINIC_STATUS_CHANGED = "clinic_status_changed"
EVENT_CLINIC_BRANCH_ADDED = "clinic_branch_added"
EVENT_CLINIC_DOCTOR_ADDED = "clinic_doctor_added"

EVENT_APPOINTMENT_BOOKED_ONLINE = "appointment_booked_online"
EVENT_APPOINTMENT_BOOKED_MANUAL = "appointment_booked_manual"
EVENT_APPOINTMENT_CANCELLED = "appointment_cancelled"

EVENT_SUPPORT_TICKET_CREATED = "support_ticket_created"
EVENT_SUPPORT_TICKET_REPLIED = "support_ticket_replied"
EVENT_SUPPORT_TICKET_RESOLVED = "support_ticket_resolved"

BOOKING_SOURCE_LABELS: dict[str, str] = {
    "qr_guest": "QR Guest Booking",
    "qr_patient": "QR Patient Booking",
    "portal_guest": "Online Guest Booking",
    "phone": "Phone Booking",
    "walk_in": "Walk-in Registration",
}


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _format_hhmm_12h(hhmm: str | None) -> str:
    if not hhmm or ":" not in hhmm:
        return hhmm or ""
    try:
        hour_str, minute_str = hhmm.split(":", 1)
        hour = int(hour_str)
        minute = int(minute_str)
        suffix = "AM" if hour < 12 else "PM"
        h12 = hour % 12 or 12
        return f"{h12}:{minute:02d} {suffix}"
    except Exception:
        return hhmm


def _format_slot_range(start_time: str | None, end_time: str | None, label: str | None = None) -> str:
    if start_time and end_time:
        base = f"{_format_hhmm_12h(start_time)} – {_format_hhmm_12h(end_time)}"
        return f"{label} ({base})" if label else base
    return label or "Scheduled slot"


def serialize_notification(row: InAppNotification) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "recipientScope": row.recipient_scope,
        "clinicId": str(row.clinic_id) if row.clinic_id else None,
        "branchId": str(row.branch_id) if row.branch_id else None,
        "patientId": str(row.patient_id) if row.patient_id else None,
        "eventType": row.event_type,
        "title": row.title,
        "message": row.message,
        "metadata": row.metadata_json or {},
        "isRead": bool(row.is_read),
        "readAt": _iso(row.read_at),
        "createdAt": _iso(row.created_at),
    }


def create_notification(
    db: Session,
    *,
    recipient_scope: str,
    event_type: str,
    title: str,
    message: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
    metadata: dict[str, Any] | None = None,
) -> InAppNotification | None:
    """Safely enqueue an in-app notification in the current SQLAlchemy session."""
    try:
        clean_metadata = {k: v for k, v in (metadata or {}).items() if v is not None}
        notif = InAppNotification(
            recipient_scope=recipient_scope,
            clinic_id=clinic_id,
            branch_id=branch_id,
            patient_id=patient_id,
            event_type=event_type[:64],
            title=title.strip()[:180],
            message=message.strip(),
            metadata_json=clean_metadata,
            is_read=False,
        )
        db.add(notif)
        return notif
    except Exception:
        logger.exception("Failed to create in-app notification (%s)", event_type)
        return None


# ---------------------------------------------------------------------------
# Super Admin notification triggers
# ---------------------------------------------------------------------------

def notify_super_admin_clinic_registered(
    db: Session,
    clinic: ClinicRegistration,
) -> InAppNotification | None:
    clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"
    location_parts = [p for p in (clinic.city, clinic.state) if p]
    location_suffix = f" in {', '.join(location_parts)}" if location_parts else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        event_type=EVENT_CLINIC_REGISTERED,
        title=f"New clinic registered: {clinic.clinic_name}",
        message=(
            f"{clinic.clinic_name} ({clinic_type_label}) completed registration{location_suffix}. "
            f"Public link: /c/{clinic.slug}."
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "city": clinic.city,
            "state": clinic.state,
            "phone": clinic.phone,
            "linkTarget": "/clinics",
        },
    )


def notify_super_admin_clinic_status_changed(
    db: Session,
    clinic: ClinicRegistration,
    *,
    previous_status: str,
    new_status: str,
    reason: str | None = None,
    actor_name: str | None = None,
) -> InAppNotification | None:
    reason_suffix = f" Reason: {reason}" if reason else ""
    actor_suffix = f" by {actor_name}" if actor_name else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        event_type=EVENT_CLINIC_STATUS_CHANGED,
        title=f"Clinic status updated: {clinic.clinic_name}",
        message=(
            f"{clinic.clinic_name} status changed from {previous_status} to {new_status}"
            f"{actor_suffix}.{reason_suffix}"
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "previousStatus": previous_status,
            "newStatus": new_status,
            "reason": reason or None,
            "actorName": actor_name or None,
            "linkTarget": "/clinics",
        },
    )


def notify_super_admin_branch_added(
    db: Session,
    clinic: ClinicRegistration,
    branch: ClinicBranch,
) -> InAppNotification | None:
    location_parts = [p for p in (branch.city, branch.state) if p]
    location_suffix = f" ({', '.join(location_parts)})" if location_parts else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        branch_id=branch.id,
        event_type=EVENT_CLINIC_BRANCH_ADDED,
        title=f"New branch added: {clinic.clinic_name}",
        message=(
            f"{clinic.clinic_name} added branch '{branch.branch_name}'{location_suffix}."
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "branchId": str(branch.id),
            "branchName": branch.branch_name,
            "branchCode": branch.branch_code,
            "city": branch.city,
            "state": branch.state,
            "linkTarget": "/clinics",
        },
    )


def notify_super_admin_doctor_added(
    db: Session,
    clinic: ClinicRegistration,
    doctor: ClinicDoctor,
    *,
    branch_name: str | None = None,
) -> InAppNotification | None:
    branch_suffix = f" ({branch_name})" if branch_name else ""
    spec_text = doctor.specialization or "General"
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        branch_id=doctor.branch_id,
        event_type=EVENT_CLINIC_DOCTOR_ADDED,
        title=f"New doctor added at {clinic.clinic_name}",
        message=(
            f"{doctor.full_name} ({spec_text}) was onboarded at {clinic.clinic_name}{branch_suffix}."
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "doctorId": str(doctor.id),
            "doctorName": doctor.full_name,
            "specialization": spec_text,
            "branchId": str(doctor.branch_id) if doctor.branch_id else None,
            "branchName": branch_name,
            "linkTarget": "/doctors",
        },
    )


# ---------------------------------------------------------------------------
# Clinic Portal notification triggers
# ---------------------------------------------------------------------------

def notify_clinic_appointment_booked(
    db: Session,
    booking: QueueBooking,
    *,
    doctor_name: str,
    branch_name: str | None = None,
) -> InAppNotification | None:
    is_manual = booking.booking_source in ("phone", "walk_in")
    event_type = EVENT_APPOINTMENT_BOOKED_MANUAL if is_manual else EVENT_APPOINTMENT_BOOKED_ONLINE
    source_label = BOOKING_SOURCE_LABELS.get(booking.booking_source, "Appointment")
    slot_text = _format_slot_range(booking.slot_start_time, booking.slot_end_time, booking.slot_label)
    date_text = booking.booking_date.isoformat() if booking.booking_date else ""
    branch_suffix = f" · {branch_name}" if branch_name else ""

    title = (
        f"New {source_label.lower()}: {booking.patient_name} ({booking.token_code})"
        if is_manual
        else f"New online booking: {booking.patient_name} ({booking.token_code})"
    )
    message = (
        f"{booking.patient_name} booked Token {booking.token_code} with {doctor_name} "
        f"for {date_text}, {slot_text}{branch_suffix}."
    )
    return create_notification(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=booking.clinic_id,
        branch_id=booking.branch_id,
        event_type=event_type,
        title=title,
        message=message,
        metadata={
            "bookingId": str(booking.id),
            "tokenCode": booking.token_code,
            "tokenNumber": booking.token_number,
            "patientName": booking.patient_name,
            "patientPhone": booking.patient_phone,
            "doctorId": str(booking.doctor_id),
            "doctorName": doctor_name,
            "branchId": str(booking.branch_id) if booking.branch_id else None,
            "branchName": branch_name,
            "bookingDate": date_text,
            "slotStartTime": booking.slot_start_time,
            "slotEndTime": booking.slot_end_time,
            "slotLabel": booking.slot_label,
            "slotDisplay": slot_text,
            "bookingSource": booking.booking_source,
            "bookingSourceLabel": source_label,
            "linkTarget": "/clinic-portal/queue",
        },
    )


def notify_clinic_appointment_cancelled(
    db: Session,
    booking: QueueBooking,
    *,
    doctor_name: str,
    branch_name: str | None = None,
    cancelled_by: str = "patient",
    reason: str | None = None,
) -> InAppNotification | None:
    slot_text = _format_slot_range(booking.slot_start_time, booking.slot_end_time, booking.slot_label)
    date_text = booking.booking_date.isoformat() if booking.booking_date else ""
    branch_suffix = f" · {branch_name}" if branch_name else ""
    actor_text = (
        "by patient"
        if cancelled_by == "patient"
        else ("automatically after missed turns" if cancelled_by == "system" else "by clinic staff")
    )
    reason_suffix = f" Reason: {reason}" if reason else ""

    title = f"Appointment cancelled: {booking.patient_name} ({booking.token_code})"
    message = (
        f"Token {booking.token_code} for {booking.patient_name} with {doctor_name} "
        f"({date_text}, {slot_text}{branch_suffix}) was cancelled {actor_text}.{reason_suffix}"
    )
    return create_notification(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=booking.clinic_id,
        branch_id=booking.branch_id,
        event_type=EVENT_APPOINTMENT_CANCELLED,
        title=title,
        message=message,
        metadata={
            "bookingId": str(booking.id),
            "tokenCode": booking.token_code,
            "tokenNumber": booking.token_number,
            "patientName": booking.patient_name,
            "patientPhone": booking.patient_phone,
            "doctorId": str(booking.doctor_id),
            "doctorName": doctor_name,
            "branchId": str(booking.branch_id) if booking.branch_id else None,
            "branchName": branch_name,
            "bookingDate": date_text,
            "slotStartTime": booking.slot_start_time,
            "slotEndTime": booking.slot_end_time,
            "slotLabel": booking.slot_label,
            "slotDisplay": slot_text,
            "bookingSource": booking.booking_source,
            "cancelledBy": cancelled_by,
            "cancelReason": reason or None,
            "linkTarget": "/clinic-portal/queue",
        },
    )


# ---------------------------------------------------------------------------
# Scoped query & state mutation helpers
# ---------------------------------------------------------------------------

def _scope_filters(
    *,
    recipient_scope: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
) -> list:
    clauses = [InAppNotification.recipient_scope == recipient_scope]
    if recipient_scope == SCOPE_CLINIC:
        clauses.append(InAppNotification.clinic_id == clinic_id)
        if branch_id is not None:
            clauses.append(InAppNotification.branch_id == branch_id)
    elif recipient_scope == SCOPE_PATIENT:
        clauses.append(InAppNotification.patient_id == patient_id)
    return clauses


def get_unread_count(
    db: Session,
    *,
    recipient_scope: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
) -> int:
    clauses = _scope_filters(
        recipient_scope=recipient_scope,
        clinic_id=clinic_id,
        branch_id=branch_id,
        patient_id=patient_id,
    )
    clauses.append(InAppNotification.is_read.is_(False))
    return int(db.scalar(select(func.count(InAppNotification.id)).where(*clauses)) or 0)


def list_notifications(
    db: Session,
    *,
    recipient_scope: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
    status_filter: str = "all",
    event_type: str | None = None,
    search: str | None = None,
    page: int = 1,
    page_size: int = 20,
) -> dict[str, Any]:
    page = max(1, page)
    page_size = max(1, min(page_size, 100))

    base_clauses = _scope_filters(
        recipient_scope=recipient_scope,
        clinic_id=clinic_id,
        branch_id=branch_id,
        patient_id=patient_id,
    )
    query_clauses = list(base_clauses)

    if status_filter == "unread":
        query_clauses.append(InAppNotification.is_read.is_(False))
    elif status_filter == "read":
        query_clauses.append(InAppNotification.is_read.is_(True))

    if event_type and event_type != "all":
        query_clauses.append(InAppNotification.event_type == event_type)

    clean_search = (search or "").strip()
    if clean_search:
        like_term = f"%{clean_search}%"
        query_clauses.append(
            or_(
                InAppNotification.title.ilike(like_term),
                InAppNotification.message.ilike(like_term),
            )
        )

    total = int(db.scalar(select(func.count(InAppNotification.id)).where(*query_clauses)) or 0)
    unread_count = get_unread_count(
        db,
        recipient_scope=recipient_scope,
        clinic_id=clinic_id,
        branch_id=branch_id,
        patient_id=patient_id,
    )
    total_all = int(db.scalar(select(func.count(InAppNotification.id)).where(*base_clauses)) or 0)

    offset = (page - 1) * page_size
    rows = db.scalars(
        select(InAppNotification)
        .where(*query_clauses)
        .order_by(InAppNotification.created_at.desc(), InAppNotification.id.desc())
        .offset(offset)
        .limit(page_size)
    ).all()

    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1

    return {
        "items": [serialize_notification(r) for r in rows],
        "total": total,
        "totalAll": total_all,
        "unreadCount": unread_count,
        "page": page,
        "pageSize": page_size,
        "totalPages": total_pages,
    }


def set_notification_read_state(
    db: Session,
    *,
    notification_id: uuid.UUID,
    is_read: bool,
    recipient_scope: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
) -> InAppNotification | None:
    clauses = _scope_filters(
        recipient_scope=recipient_scope,
        clinic_id=clinic_id,
        branch_id=branch_id,
        patient_id=patient_id,
    )
    clauses.append(InAppNotification.id == notification_id)
    notif = db.scalar(select(InAppNotification).where(*clauses))
    if notif is None:
        return None
    notif.is_read = bool(is_read)
    notif.read_at = utcnow() if is_read else None
    db.commit()
    db.refresh(notif)
    return notif


def mark_all_notifications_read(
    db: Session,
    *,
    recipient_scope: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
) -> int:
    clauses = _scope_filters(
        recipient_scope=recipient_scope,
        clinic_id=clinic_id,
        branch_id=branch_id,
        patient_id=patient_id,
    )
    clauses.append(InAppNotification.is_read.is_(False))
    now = utcnow()
    result = db.execute(
        update(InAppNotification)
        .where(*clauses)
        .values(is_read=True, read_at=now)
    )
    db.commit()
    return int(result.rowcount or 0)
