import html
import logging
import math
import os
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session, joinedload

from app.models import (
    AdminRole,
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationTemplate,
    InAppNotification,
    QueueBooking,
    utcnow,
)
from app.services.communication_log_service import record_communication_log
from app.services.messaging_service import (
    ensure_default_templates,
    render_sms_template_text,
    render_template_text,
    send_template_email,
    send_template_sms,
    strip_html,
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
EVENT_APPOINTMENT_RESCHEDULED = "appointment_rescheduled"
EVENT_APPOINTMENT_CANCELLED = "appointment_cancelled"
EVENT_OPD_ROOM_CHANGED = "opd_room_changed"

EVENT_SUPPORT_TICKET_CREATED = "support_ticket_created"
EVENT_SUPPORT_TICKET_REPLIED = "support_ticket_replied"
EVENT_SUPPORT_TICKET_RESOLVED = "support_ticket_resolved"
EVENT_SUPPORT_TICKET_REOPENED = "support_ticket_reopened"

EVENT_DAILY_SUMMARY_FAILED = "daily_summary_failed"
EVENT_CLINIC_TRIAL_EXPIRING = "clinic_trial_expiring"
EVENT_ADMIN_CLINIC_TRIAL_EXPIRING = "admin_clinic_trial_expiring"
EVENT_CLINIC_PLAN_EXPIRING = "clinic_plan_expiring"
EVENT_ADMIN_CLINIC_PLAN_EXPIRING = "admin_clinic_plan_expiring"
EVENT_CLINIC_PLAN_EXPIRED = "clinic_plan_expired"
EVENT_ADMIN_CLINIC_PLAN_EXPIRED = "admin_clinic_plan_expired"
EVENT_CLINIC_QUOTA_WARNING = "clinic_quota_warning"
EVENT_CLINIC_QUOTA_EXCEEDED = "clinic_quota_exceeded"
EVENT_ADMIN_CLINIC_QUOTA_WARNING = "admin_clinic_quota_warning"
EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED = "admin_clinic_quota_exceeded"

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
    from app.services.doctor_name_service import format_doctor

    branch_suffix = f" ({branch_name})" if branch_name else ""
    spec_text = doctor.specialization or "General"
    doctor_display = format_doctor(doctor)
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        branch_id=doctor.branch_id,
        event_type=EVENT_CLINIC_DOCTOR_ADDED,
        title=f"New doctor added at {clinic.clinic_name}",
        message=(
            f"{doctor_display} ({spec_text}) was onboarded at {clinic.clinic_name}{branch_suffix}."
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "doctorId": str(doctor.id),
            "doctorName": doctor_display,
            "specialization": spec_text,
            "branchId": str(doctor.branch_id) if doctor.branch_id else None,
            "branchName": branch_name,
            "linkTarget": "/doctors",
        },
    )


def notify_super_admin_daily_summary_failed(
    db: Session,
    *,
    summary_date: date,
    failed_count: int,
    sent_count: int = 0,
    clinics_sent: int = 0,
    branches_sent: int = 0,
    groups_sent: int = 0,
    doctors_sent: int = 0,
) -> InAppNotification | None:
    if failed_count <= 0:
        return None
    summary_date_iso = summary_date.isoformat()
    formatted_date = summary_date.strftime("%d %b %Y")
    email_word = "email" if failed_count == 1 else "emails"
    sent_suffix = f" ({sent_count} sent)" if sent_count > 0 else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        event_type=EVENT_DAILY_SUMMARY_FAILED,
        title=f"Daily summary delivery failed: {failed_count} {email_word} ({formatted_date})",
        message=(
            f"Scheduled daily summary sweep for {formatted_date} ({summary_date_iso}) recorded "
            f"{failed_count} failed {email_word}{sent_suffix}. Open Email Templates to review errors and retry."
        ),
        metadata={
            "summaryDate": summary_date_iso,
            "summaryDateDisplay": formatted_date,
            "failedCount": failed_count,
            "sentCount": sent_count,
            "clinicsSent": clinics_sent,
            "branchesSent": branches_sent,
            "groupsSent": groups_sent,
            "doctorsSent": doctors_sent,
            "linkTarget": "/email-templates",
        },
    )


def notify_clinic_trial_expiring(
    db: Session,
    clinic: ClinicRegistration,
    *,
    days_remaining: int,
    trial_end_date_display: str,
) -> InAppNotification | None:
    day_label = "day" if days_remaining == 1 else "days"
    return create_notification(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=clinic.id,
        event_type=EVENT_CLINIC_TRIAL_EXPIRING,
        title=f"Free trial expires in {days_remaining} {day_label}",
        message=(
            f"Your 30-day free trial ends on {trial_end_date_display} ({days_remaining} {day_label} remaining). "
            f"Enroll in a plan soon so patient bookings are not locked when the trial expires."
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "daysRemaining": days_remaining,
            "trialEndDate": trial_end_date_display,
            "linkTarget": "/clinic-portal",
        },
    )


def notify_super_admin_clinic_trial_expiring(
    db: Session,
    clinic: ClinicRegistration,
    *,
    days_remaining: int,
    trial_end_date_display: str,
) -> InAppNotification | None:
    day_label = "day" if days_remaining == 1 else "days"
    clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"
    contact_parts = [p for p in (clinic.phone, clinic.email) if p]
    contact_suffix = f" Contact: {' · '.join(contact_parts)}." if contact_parts else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        event_type=EVENT_ADMIN_CLINIC_TRIAL_EXPIRING,
        title=f"Trial expiring in {days_remaining} {day_label}: {clinic.clinic_name}",
        message=(
            f"{clinic.clinic_name} ({clinic_type_label}) has {days_remaining} {day_label} left in its 30-day free trial "
            f"(ends {trial_end_date_display}). Please contact the clinic to enroll in a plan.{contact_suffix}"
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "email": clinic.email,
            "daysRemaining": days_remaining,
            "trialEndDate": trial_end_date_display,
            "linkTarget": "/free-trials",
        },
    )


def notify_clinic_plan_expiring(
    db: Session,
    clinic: ClinicRegistration,
    *,
    plan_name: str,
    billing_cycle: str | None,
    days_remaining: int,
    plan_expiry_date_display: str,
    manual_reminder: bool = False,
    triggered_by: str | None = None,
) -> InAppNotification | None:
    day_label = "day" if days_remaining == 1 else "days"
    cycle_label = (billing_cycle or "monthly").strip().capitalize()
    metadata: dict[str, Any] = {
        "clinicId": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "planName": plan_name,
        "billingCycle": billing_cycle or "monthly",
        "daysRemaining": days_remaining,
        "planExpiryDate": plan_expiry_date_display,
        "linkTarget": "/clinic-portal",
    }
    if manual_reminder:
        metadata["manualReminder"] = True
        if triggered_by:
            metadata["triggeredBy"] = triggered_by
    return create_notification(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=clinic.id,
        event_type=EVENT_CLINIC_PLAN_EXPIRING,
        title=f"{plan_name} plan expires in {days_remaining} {day_label}",
        message=(
            f"Your {plan_name} ({cycle_label}) plan expires on {plan_expiry_date_display} "
            f"({days_remaining} {day_label} remaining). Renew your plan with DigiQ Super Admin "
            f"so patient bookings are not locked when the billing cycle ends."
        ),
        metadata=metadata,
    )


def notify_super_admin_clinic_plan_expiring(
    db: Session,
    clinic: ClinicRegistration,
    *,
    plan_name: str,
    billing_cycle: str | None,
    days_remaining: int,
    plan_expiry_date_display: str,
) -> InAppNotification | None:
    day_label = "day" if days_remaining == 1 else "days"
    cycle_label = (billing_cycle or "monthly").strip().capitalize()
    clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"
    contact_parts = [p for p in (clinic.phone, clinic.email) if p]
    contact_suffix = f" Contact: {' · '.join(contact_parts)}." if contact_parts else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        event_type=EVENT_ADMIN_CLINIC_PLAN_EXPIRING,
        title=f"Plan expiring in {days_remaining} {day_label}: {clinic.clinic_name}",
        message=(
            f"{clinic.clinic_name} ({clinic_type_label}) has {days_remaining} {day_label} left on its "
            f"{plan_name} ({cycle_label}) plan (expires {plan_expiry_date_display}). "
            f"Please contact the clinic to renew before patient bookings lock.{contact_suffix}"
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "planName": plan_name,
            "billingCycle": billing_cycle or "monthly",
            "phone": clinic.phone,
            "email": clinic.email,
            "daysRemaining": days_remaining,
            "planExpiryDate": plan_expiry_date_display,
            "linkTarget": f"/clinics/{clinic.id}",
        },
    )


def notify_clinic_plan_expired(
    db: Session,
    clinic: ClinicRegistration,
    *,
    plan_name: str,
    billing_cycle: str | None,
    plan_expiry_date_display: str,
    manual_reminder: bool = False,
    triggered_by: str | None = None,
) -> InAppNotification | None:
    cycle_label = (billing_cycle or "monthly").strip().capitalize()
    metadata: dict[str, Any] = {
        "clinicId": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "planName": plan_name,
        "billingCycle": billing_cycle or "monthly",
        "daysRemaining": 0,
        "planExpiryDate": plan_expiry_date_display,
        "bookingLocked": True,
        "linkTarget": "/clinic-portal",
    }
    if manual_reminder:
        metadata["manualReminder"] = True
        if triggered_by:
            metadata["triggeredBy"] = triggered_by
    return create_notification(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=clinic.id,
        event_type=EVENT_CLINIC_PLAN_EXPIRED,
        title=f"{plan_name} plan expired — bookings locked",
        message=(
            f"Your {plan_name} ({cycle_label}) plan expired on {plan_expiry_date_display} "
            f"and patient bookings are now locked across QR, online, and front-desk channels. "
            f"Contact DigiQ Super Admin to renew your plan and resume bookings."
        ),
        metadata=metadata,
    )


def notify_super_admin_clinic_plan_expired(
    db: Session,
    clinic: ClinicRegistration,
    *,
    plan_name: str,
    billing_cycle: str | None,
    plan_expiry_date_display: str,
) -> InAppNotification | None:
    cycle_label = (billing_cycle or "monthly").strip().capitalize()
    clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"
    contact_parts = [p for p in (clinic.phone, clinic.email) if p]
    contact_suffix = f" Contact: {' · '.join(contact_parts)}." if contact_parts else ""
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        event_type=EVENT_ADMIN_CLINIC_PLAN_EXPIRED,
        title=f"Plan expired & bookings locked: {clinic.clinic_name}",
        message=(
            f"{clinic.clinic_name} ({clinic_type_label})'s {plan_name} ({cycle_label}) plan "
            f"expired on {plan_expiry_date_display}. Patient bookings are now locked until the plan is renewed."
            f"{contact_suffix}"
        ),
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "clinicSlug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "planName": plan_name,
            "billingCycle": billing_cycle or "monthly",
            "phone": clinic.phone,
            "email": clinic.email,
            "daysRemaining": 0,
            "planExpiryDate": plan_expiry_date_display,
            "bookingLocked": True,
            "linkTarget": f"/clinics/{clinic.id}",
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


def notify_patient_appointment_rescheduled(
    db: Session,
    booking: QueueBooking,
    *,
    patient_id: uuid.UUID,
    doctor_name: str,
    clinic_name: str,
    branch_name: str | None = None,
    previous_schedule_summary: str | None = None,
    previous_token_code: str | None = None,
    reason: str | None = None,
) -> InAppNotification | None:
    slot_text = _format_slot_range(booking.slot_start_time, booking.slot_end_time, booking.slot_label)
    date_text = booking.booking_date.isoformat() if booking.booking_date else ""
    branch_suffix = f" ({branch_name})" if branch_name else ""
    prev_suffix = f" Previously: {previous_schedule_summary}." if previous_schedule_summary else ""
    reason_suffix = f" Reason: {reason}" if reason else ""

    title = f"Appointment rescheduled: Token {booking.token_code}"
    message = (
        f"Your appointment with {doctor_name} at {clinic_name}{branch_suffix} has been moved to "
        f"{date_text}, {slot_text} (New Token {booking.token_code}, est. {_format_hhmm_12h(booking.tentative_time)})."
        f"{prev_suffix}{reason_suffix}"
    )
    return create_notification(
        db,
        recipient_scope=SCOPE_PATIENT,
        clinic_id=booking.clinic_id,
        branch_id=booking.branch_id,
        patient_id=patient_id,
        event_type=EVENT_APPOINTMENT_RESCHEDULED,
        title=title,
        message=message,
        metadata={
            "bookingId": str(booking.id),
            "tokenCode": booking.token_code,
            "tokenNumber": booking.token_number,
            "previousTokenCode": previous_token_code,
            "previousScheduleSummary": previous_schedule_summary,
            "doctorId": str(booking.doctor_id),
            "doctorName": doctor_name,
            "clinicId": str(booking.clinic_id),
            "clinicName": clinic_name,
            "branchId": str(booking.branch_id) if booking.branch_id else None,
            "branchName": branch_name,
            "bookingDate": date_text,
            "slotStartTime": booking.slot_start_time,
            "slotEndTime": booking.slot_end_time,
            "slotLabel": booking.slot_label,
            "slotDisplay": slot_text,
            "tentativeTime": booking.tentative_time,
            "rescheduleReason": reason or None,
            "linkTarget": "/my-tokens",
        },
    )


def notify_patient_opd_room_changed(
    db: Session,
    booking: QueueBooking,
    *,
    patient_id: uuid.UUID,
    doctor_name: str,
    clinic_name: str,
    room_name: str,
    previous_room_name: str | None = None,
    branch_name: str | None = None,
) -> InAppNotification | None:
    slot_text = _format_slot_range(booking.slot_start_time, booking.slot_end_time, booking.slot_label)
    date_text = booking.booking_date.isoformat() if booking.booking_date else ""
    branch_suffix = f" ({branch_name})" if branch_name else ""
    prev_suffix = (
        f" (moved from {previous_room_name})"
        if previous_room_name and previous_room_name != "Unassigned"
        else ""
    )

    title = f"OPD room changed: {room_name} (Token {booking.token_code})"
    message = (
        f"{doctor_name}'s OPD session at {clinic_name}{branch_suffix} "
        f"({date_text}, {slot_text}) is now in {room_name}{prev_suffix}. "
        f"Please proceed to {room_name} for Token {booking.token_code}."
    )
    return create_notification(
        db,
        recipient_scope=SCOPE_PATIENT,
        clinic_id=booking.clinic_id,
        branch_id=booking.branch_id,
        patient_id=patient_id,
        event_type=EVENT_OPD_ROOM_CHANGED,
        title=title,
        message=message,
        metadata={
            "bookingId": str(booking.id),
            "tokenCode": booking.token_code,
            "tokenNumber": booking.token_number,
            "doctorId": str(booking.doctor_id),
            "doctorName": doctor_name,
            "clinicId": str(booking.clinic_id),
            "clinicName": clinic_name,
            "branchId": str(booking.branch_id) if booking.branch_id else None,
            "branchName": branch_name,
            "bookingDate": date_text,
            "slotStartTime": booking.slot_start_time,
            "slotEndTime": booking.slot_end_time,
            "slotLabel": booking.slot_label,
            "slotDisplay": slot_text,
            "roomName": room_name,
            "previousRoomName": previous_room_name,
            "linkTarget": "/my-tokens",
        },
    )


def notify_clinic_quota_alert(
    db: Session,
    clinic: ClinicRegistration,
    *,
    channel: str,
    severity: str,
    usage_month: str,
    usage_month_label: str,
    used: int,
    total_allowance: int,
    remaining: int,
    overage: int,
    utilization_percent: float,
) -> InAppNotification | None:
    ch_label = "SMS" if channel == "sms" else "Email"
    is_exceeded = severity == "exceeded"
    event_type = EVENT_CLINIC_QUOTA_EXCEEDED if is_exceeded else EVENT_CLINIC_QUOTA_WARNING
    if is_exceeded:
        title = (
            f"Monthly {ch_label} quota exceeded"
            if overage > 0
            else f"Monthly {ch_label} quota reached (100%)"
        )
        message = (
            f"{clinic.clinic_name} has used {used:,} of {total_allowance:,} {ch_label} messages for {usage_month_label} "
            f"({overage:,} overage). Contact DigiQ support or request a top-up pack to restore allowance."
            if overage > 0
            else f"{clinic.clinic_name} has used all {total_allowance:,} {ch_label} messages for {usage_month_label}. "
            f"Additional sends will accrue as overage unless a top-up balance is credited."
        )
    else:
        title = f"Monthly {ch_label} quota at {utilization_percent:.0f}%"
        message = (
            f"{clinic.clinic_name} has used {used:,} of {total_allowance:,} {ch_label} messages for {usage_month_label}. "
            f"{remaining:,} remaining before reaching the monthly allowance."
        )
    return create_notification(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=clinic.id,
        event_type=event_type,
        title=title,
        message=message,
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "channel": channel,
            "severity": severity,
            "usageMonth": usage_month,
            "used": used,
            "totalAllowance": total_allowance,
            "remaining": remaining,
            "overage": overage,
            "utilizationPercent": utilization_percent,
            "linkTarget": "/clinic-portal",
        },
    )


def notify_super_admin_clinic_quota_alert(
    db: Session,
    clinic: ClinicRegistration,
    *,
    channel: str,
    severity: str,
    usage_month: str,
    usage_month_label: str,
    used: int,
    total_allowance: int,
    remaining: int,
    overage: int,
    utilization_percent: float,
) -> InAppNotification | None:
    ch_label = "SMS" if channel == "sms" else "Email"
    is_exceeded = severity == "exceeded"
    event_type = EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED if is_exceeded else EVENT_ADMIN_CLINIC_QUOTA_WARNING
    if is_exceeded:
        title = (
            f"{clinic.clinic_name}: {ch_label} quota exceeded"
            if overage > 0
            else f"{clinic.clinic_name}: {ch_label} quota reached"
        )
        message = (
            f"{clinic.clinic_name} used {used:,} / {total_allowance:,} {ch_label} in {usage_month_label} "
            f"({overage:,} overage)."
            if overage > 0
            else f"{clinic.clinic_name} reached 100% of its {total_allowance:,} {ch_label} allowance for {usage_month_label}."
        )
    else:
        title = f"{clinic.clinic_name}: {ch_label} quota at {utilization_percent:.0f}%"
        message = (
            f"{clinic.clinic_name} used {used:,} / {total_allowance:,} {ch_label} in {usage_month_label} "
            f"({remaining:,} remaining)."
        )
    return create_notification(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        event_type=event_type,
        title=title,
        message=message,
        metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "channel": channel,
            "severity": severity,
            "usageMonth": usage_month,
            "used": used,
            "totalAllowance": total_allowance,
            "remaining": remaining,
            "overage": overage,
            "utilizationPercent": utilization_percent,
            "linkTarget": f"/clinics/{clinic.id}",
        },
    )


# ---------------------------------------------------------------------------
# External (Email / SMS) Support Ticket Alert Dispatch
# ---------------------------------------------------------------------------

def _build_portal_url(link_target: str) -> str:
    explicit = os.getenv("DIGIQ_PUBLIC_ORIGIN", "").strip().rstrip("/")
    if explicit:
        origin = explicit
    else:
        replit_domains = os.getenv("REPLIT_DOMAINS", "").strip()
        first_domain = next((d.strip() for d in replit_domains.split(",") if d.strip()), "")
        dev_domain = os.getenv("REPLIT_DEV_DOMAIN", "").strip()
        domain = first_domain or dev_domain
        if domain:
            origin = domain if domain.startswith(("http://", "https://")) else f"https://{domain}"
        else:
            origin = "https://app.digi-q.in"
    path = link_target if link_target.startswith("/") else f"/{link_target}"
    return f"{origin.rstrip('/')}{path}"


def build_portal_url(link_target: str) -> str:
    return _build_portal_url(link_target)


def format_ist_timestamp(dt: datetime | None = None) -> str:
    ts = dt or utcnow()
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    ist_dt = ts.astimezone(timezone(timedelta(hours=5, minutes=30)))
    return ist_dt.strftime("%d %b %Y, %I:%M %p IST")


def dispatch_template_notifications(
    db: Session,
    *,
    template_key: str,
    owner_type: str,
    owner_name: str,
    to_email: str | None = None,
    to_phone: str | None = None,
    variables: dict[str, Any] | None = None,
    email_variables: dict[str, Any] | None = None,
    sms_variables: dict[str, Any] | None = None,
    send_email: bool = True,
    send_sms: bool = True,
    redacted_preview: str | None = None,
    clinic_id: uuid.UUID | str | None = None,
    commit: bool = True,
    meter_quota: bool = True,
) -> dict[str, dict[str, Any]]:
    """
    Dispatch active-gated Email and/or SMS notifications using configured CommunicationTemplates.

    - Checks both CommunicationChannelSetting.enabled and CommunicationTemplate.is_active.
    - Skips inactive templates or disabled channels cleanly without raising or logging noise.
    - Records every attempted delivery (sent or failed) in CommunicationLog.
    - Never raises exceptions so underlying workflows cannot fail due to messaging gateways.
    """
    summary: dict[str, dict[str, Any]] = {
        "email": {"attempted": False, "sent": False, "skipped": True, "reason": None},
        "sms": {"attempted": False, "sent": False, "skipped": True, "reason": None},
    }

    clean_email = (to_email or "").strip() if send_email else ""
    clean_phone = (to_phone or "").strip() if send_sms else ""
    if not clean_email and not clean_phone:
        return summary

    clean_owner = (owner_name or "").strip() or owner_type.title()
    base_vars = {k: str(v) for k, v in (variables or {}).items() if v is not None}
    merged_email_vars = {**base_vars, **{k: str(v) for k, v in (email_variables or {}).items() if v is not None}}
    merged_sms_vars = {**base_vars, **{k: str(v) for k, v in (sms_variables or {}).items() if v is not None}}

    try:
        ensure_default_templates(db, commit=commit)
    except Exception:
        logger.exception("Failed to ensure default templates before dispatching %s", template_key)
        if commit:
            try:
                db.rollback()
            except Exception:
                pass
        return summary

    logged_any = False

    if clean_email:
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        email_tpl = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == template_key,
            )
            .first()
        )
        if email_tpl is None or not email_tpl.is_active:
            summary["email"]["reason"] = "Email template is not active."
        elif smtp_row is None or not smtp_row.enabled:
            summary["email"]["reason"] = "SMTP channel is disabled."
        else:
            rendered_subject = render_template_text(email_tpl.subject or "", merged_email_vars)
            rendered_html = render_template_text(email_tpl.body or "", merged_email_vars)
            preview = redacted_preview or strip_html(rendered_html)[:400]
            try:
                delivery = send_template_email(
                    db,
                    template_key=template_key,
                    to_email=clean_email,
                    variables=merged_email_vars,
                )
                summary["email"] = {
                    "attempted": bool(delivery.attempted),
                    "sent": bool(delivery.sent),
                    "skipped": False,
                    "reason": delivery.reason,
                }
                record_communication_log(
                    db,
                    channel="email",
                    recipient=clean_email,
                    owner_name=clean_owner,
                    owner_type=owner_type,
                    template_key=template_key,
                    subject=rendered_subject,
                    message_preview=preview,
                    provider="smtp",
                    status="sent" if delivery.sent else "failed",
                    error_message=None if delivery.sent else (delivery.reason or "Email delivery failed."),
                    clinic_id=clinic_id,
                    meter_quota=meter_quota,
                )
                logged_any = True
            except Exception as exc:
                logger.warning("Failed to dispatch email template %s to %s: %s", template_key, clean_email, exc)
                summary["email"] = {
                    "attempted": True,
                    "sent": False,
                    "skipped": False,
                    "reason": str(exc),
                }
                record_communication_log(
                    db,
                    channel="email",
                    recipient=clean_email,
                    owner_name=clean_owner,
                    owner_type=owner_type,
                    template_key=template_key,
                    subject=rendered_subject,
                    message_preview=preview,
                    provider="smtp",
                    status="failed",
                    error_message=str(exc),
                    clinic_id=clinic_id,
                    meter_quota=meter_quota,
                )
                logged_any = True

    if clean_phone:
        sms_row = db.get(CommunicationChannelSetting, "sms")
        sms_tpl = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == template_key,
            )
            .first()
        )
        if sms_tpl is None or not sms_tpl.is_active:
            summary["sms"]["reason"] = "SMS template is not active."
        elif sms_row is None or not sms_row.enabled:
            summary["sms"]["reason"] = "SMS channel is disabled."
        else:
            rendered_sms = render_sms_template_text(sms_tpl.body or "", merged_sms_vars)
            preview = redacted_preview or rendered_sms[:400]
            try:
                delivery = send_template_sms(
                    db,
                    template_key=template_key,
                    to_phone=clean_phone,
                    variables=merged_sms_vars,
                )
                summary["sms"] = {
                    "attempted": bool(delivery.attempted),
                    "sent": bool(delivery.sent),
                    "skipped": False,
                    "reason": delivery.reason,
                }
                record_communication_log(
                    db,
                    channel="sms",
                    recipient=clean_phone,
                    owner_name=clean_owner,
                    owner_type=owner_type,
                    template_key=template_key,
                    message_preview=preview,
                    provider="KIT API",
                    status="sent" if delivery.sent else "failed",
                    error_message=None if delivery.sent else (delivery.reason or "SMS delivery failed."),
                    clinic_id=clinic_id,
                    meter_quota=meter_quota,
                )
                logged_any = True
            except Exception as exc:
                logger.warning("Failed to dispatch SMS template %s to %s: %s", template_key, clean_phone, exc)
                summary["sms"] = {
                    "attempted": True,
                    "sent": False,
                    "skipped": False,
                    "reason": str(exc),
                }
                record_communication_log(
                    db,
                    channel="sms",
                    recipient=clean_phone,
                    owner_name=clean_owner,
                    owner_type=owner_type,
                    template_key=template_key,
                    message_preview=preview,
                    provider="KIT API",
                    status="failed",
                    error_message=str(exc),
                    clinic_id=clinic_id,
                    meter_quota=meter_quota,
                )
                logged_any = True

    if logged_any and commit:
        try:
            db.commit()
        except Exception:
            logger.exception("Failed to commit communication logs for %s", template_key)
            try:
                db.rollback()
            except Exception:
                pass

    return summary


def _get_active_super_admin_emails(db: Session) -> list[tuple[str, str]]:
    rows = db.scalars(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .join(AdminRole, AdminRole.id == AdminUser.role_id)
        .where(
            AdminUser.status == "active",
            AdminRole.status == "active",
            (AdminRole.role_name.in_(("Super Admin", "SUPER_ADMIN"))) | (AdminRole.is_system.is_(True)),
        )
    ).unique().all()
    recipients: list[tuple[str, str]] = []
    seen: set[str] = set()
    for admin in rows:
        email = (admin.email or "").strip().lower()
        if not email or email in seen:
            continue
        seen.add(email)
        recipients.append((email, admin.name or "Super Admin"))
    return recipients


def dispatch_clinic_quota_alert_emails(
    db: Session,
    clinic: ClinicRegistration,
    *,
    plan_name: str,
    channel: str,
    severity: str,
    usage_month: str,
    usage_month_label: str,
    used: int,
    total_allowance: int,
    remaining: int,
    overage: int,
    utilization_percent: float,
    commit: bool = False,
) -> dict[str, Any]:
    """
    Dispatch optional quota warning (80%) or exceeded (100%) email alerts to the clinic
    and active Super Admins without metering the alert emails against the clinic's quota.
    """
    is_exceeded = severity == "exceeded"
    clinic_template_key = EVENT_CLINIC_QUOTA_EXCEEDED if is_exceeded else EVENT_CLINIC_QUOTA_WARNING
    admin_template_key = EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED if is_exceeded else EVENT_ADMIN_CLINIC_QUOTA_WARNING

    ch_label = "SMS" if channel == "sms" else "Email"
    clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"
    pct_display = f"{utilization_percent:.0f}"
    clinic_portal_url = build_portal_url("/clinic-portal")
    admin_clinic_url = build_portal_url(f"/clinics/{clinic.id}")

    common_vars = {
        "clinic_name": clinic.clinic_name,
        "plan_name": plan_name or "Fixed Monthly Plan",
        "channel_label": ch_label,
        "usage_month_label": usage_month_label,
        "used_count": f"{used:,}",
        "total_allowance": f"{total_allowance:,}",
        "remaining_count": f"{remaining:,}",
        "overage_count": f"{overage:,}",
        "utilization_percent": pct_display,
    }

    clinic_result: dict[str, Any] | None = None
    if clinic.email:
        clinic_result = dispatch_template_notifications(
            db,
            template_key=clinic_template_key,
            owner_type="clinic",
            owner_name=clinic.clinic_name,
            to_email=clinic.email,
            send_email=True,
            send_sms=False,
            variables={
                **common_vars,
                "portal_url": clinic_portal_url,
            },
            clinic_id=clinic.id,
            commit=commit,
            meter_quota=False,
        )

    admin_results: list[dict[str, Any]] = []
    super_admin_recipients = _get_active_super_admin_emails(db)
    for admin_email, admin_name in super_admin_recipients:
        res = dispatch_template_notifications(
            db,
            template_key=admin_template_key,
            owner_type="admin",
            owner_name=admin_name,
            to_email=admin_email,
            send_email=True,
            send_sms=False,
            variables={
                **common_vars,
                "clinic_type": clinic_type_label,
                "clinic_phone": clinic.phone or "Not provided",
                "clinic_email": clinic.email or "Not provided",
                "admin_clinic_url": admin_clinic_url,
            },
            commit=commit,
            meter_quota=False,
        )
        admin_results.append({"email": admin_email, "result": res})

    return {"clinic": clinic_result, "admins": admin_results}


def send_support_ticket_external_alerts(
    db: Session,
    *,
    event_type: str,
    owner_type: str,
    recipient_name: str,
    recipient_email: str | None,
    recipient_phone: str | None,
    responder_name: str,
    ticket_number: str,
    ticket_subject: str,
    category_label: str,
    link_target: str,
    reply_message: str | None = None,
) -> dict[str, dict[str, Any]]:
    """
    Dispatch optional email and/or SMS alerts for support ticket replies and resolutions.

    Respects CommunicationChannelSetting.enabled and CommunicationTemplate.is_active:
    - Skips channels that are disabled or whose template is inactive (no noisy failed logs).
    - Records every enabled-channel delivery attempt (sent or failed) in CommunicationLog.
    - Never raises to callers so support ticket operations cannot fail due to external gateways.
    """
    summary: dict[str, dict[str, Any]] = {
        "email": {"attempted": False, "sent": False, "skipped": True},
        "sms": {"attempted": False, "sent": False, "skipped": True},
    }
    if event_type not in (EVENT_SUPPORT_TICKET_REPLIED, EVENT_SUPPORT_TICKET_RESOLVED):
        return summary

    template_key = event_type
    clean_email = (recipient_email or "").strip()
    clean_phone = (recipient_phone or "").strip()
    clean_name = (recipient_name or "").strip() or ("Patient" if owner_type == "patient" else "Clinic")
    clean_responder = (responder_name or "").strip() or "DigiQ Support"
    clean_subject = (ticket_subject or "").strip()
    clean_category = (category_label or "").strip() or "Support"
    portal_url = _build_portal_url(link_target)

    raw_reply = (reply_message or "").strip()
    truncated_reply = f"{raw_reply[:277]}..." if len(raw_reply) > 280 else raw_reply

    try:
        ensure_default_templates(db)
    except Exception:
        logger.exception("Failed to ensure default communication templates for %s", template_key)
        db.rollback()
        return summary

    logged_any = False

    # 1. Email delivery (if SMTP channel enabled, template active, and recipient has an email)
    if clean_email:
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        email_template = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == template_key,
            )
            .first()
        )
        if smtp_row is not None and smtp_row.enabled and email_template is not None and email_template.is_active:
            email_vars = {
                "recipient_name": clean_name,
                "responder_name": clean_responder,
                "ticket_number": ticket_number,
                "ticket_subject": clean_subject,
                "category_label": clean_category,
                "reply_preview": html.escape(truncated_reply),
                "portal_url": portal_url,
            }
            rendered_subject = render_template_text(email_template.subject or "", email_vars)
            email_preview = (
                f"{clean_responder} replied to ticket {ticket_number} ({clean_subject}): {truncated_reply}"
                if event_type == EVENT_SUPPORT_TICKET_REPLIED
                else f"{clean_responder} marked ticket {ticket_number} ({clean_subject}) as resolved."
            )
            try:
                delivery = send_template_email(
                    db,
                    template_key=template_key,
                    to_email=clean_email,
                    variables=email_vars,
                )
                summary["email"] = {
                    "attempted": True,
                    "sent": bool(delivery.sent),
                    "skipped": False,
                    "reason": delivery.reason,
                }
                record_communication_log(
                    db,
                    channel="email",
                    recipient=clean_email,
                    owner_name=clean_name,
                    owner_type=owner_type,
                    template_key=template_key,
                    subject=rendered_subject,
                    message_preview=email_preview,
                    provider="smtp",
                    status="sent" if delivery.sent else "failed",
                    error_message=None if delivery.sent else (delivery.reason or "Email delivery failed."),
                )
                logged_any = True
            except Exception as exc:
                logger.warning("Failed to send support ticket email alert to %s: %s", clean_email, exc)
                summary["email"] = {
                    "attempted": True,
                    "sent": False,
                    "skipped": False,
                    "reason": str(exc),
                }
                record_communication_log(
                    db,
                    channel="email",
                    recipient=clean_email,
                    owner_name=clean_name,
                    owner_type=owner_type,
                    template_key=template_key,
                    subject=rendered_subject,
                    message_preview=email_preview,
                    provider="smtp",
                    status="failed",
                    error_message=str(exc),
                )
                logged_any = True

    # 2. SMS delivery (if SMS channel enabled, template active, and recipient has a phone number)
    if clean_phone:
        sms_row = db.get(CommunicationChannelSetting, "sms")
        sms_template = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == template_key,
            )
            .first()
        )
        if sms_row is not None and sms_row.enabled and sms_template is not None and sms_template.is_active:
            sms_vars = {
                "recipient_name": clean_name,
                "responder_name": clean_responder,
                "ticket_number": ticket_number,
                "ticket_subject": clean_subject[:100],
            }
            rendered_sms = render_sms_template_text(sms_template.body or "", sms_vars)
            try:
                delivery = send_template_sms(
                    db,
                    template_key=template_key,
                    to_phone=clean_phone,
                    variables=sms_vars,
                )
                summary["sms"] = {
                    "attempted": True,
                    "sent": bool(delivery.sent),
                    "skipped": False,
                    "reason": delivery.reason,
                }
                record_communication_log(
                    db,
                    channel="sms",
                    recipient=clean_phone,
                    owner_name=clean_name,
                    owner_type=owner_type,
                    template_key=template_key,
                    message_preview=rendered_sms,
                    provider="KIT API",
                    status="sent" if delivery.sent else "failed",
                    error_message=None if delivery.sent else (delivery.reason or "SMS delivery failed."),
                )
                logged_any = True
            except Exception as exc:
                logger.warning("Failed to send support ticket SMS alert to %s: %s", clean_phone, exc)
                summary["sms"] = {
                    "attempted": True,
                    "sent": False,
                    "skipped": False,
                    "reason": str(exc),
                }
                record_communication_log(
                    db,
                    channel="sms",
                    recipient=clean_phone,
                    owner_name=clean_name,
                    owner_type=owner_type,
                    template_key=template_key,
                    message_preview=rendered_sms,
                    provider="KIT API",
                    status="failed",
                    error_message=str(exc),
                )
                logged_any = True

    if logged_any:
        try:
            db.commit()
        except Exception:
            logger.exception("Failed to commit communication logs for support ticket %s", ticket_number)
            db.rollback()

    return summary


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
