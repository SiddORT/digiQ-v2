"""Scheduled appointment reminder sweep and background scheduler."""

import asyncio
import logging
import os
import sys
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models import (
    ClinicDoctor,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationTemplate,
    PatientAccount,
    QueueBooking,
    utcnow,
)
from app.services.messaging_service import ensure_default_templates
from app.services.notification_service import build_portal_url, dispatch_template_notifications
from app.services.patient_booking_service import IST, format_hhmm_12h

logger = logging.getLogger("digiq.appointment_reminders")

REMINDER_TEMPLATE_KEY = "appointment_reminder"
REMINDER_ELIGIBLE_STATUSES = ("booked", "checked_in")


def _parse_hhmm(value: str | None) -> tuple[int, int] | None:
    if not value or ":" not in value:
        return None
    parts = value.strip().split(":", 1)
    try:
        hour = int(parts[0])
        minute = int(parts[1])
    except (TypeError, ValueError):
        return None
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return hour, minute


def get_booking_appointment_datetime_ist(booking: QueueBooking) -> datetime | None:
    """Return the booking's scheduled appointment datetime in IST."""
    parsed = _parse_hhmm(booking.tentative_time) or _parse_hhmm(booking.slot_start_time)
    if parsed is None or booking.booking_date is None:
        return None
    hour, minute = parsed
    return datetime(
        booking.booking_date.year,
        booking.booking_date.month,
        booking.booking_date.day,
        hour,
        minute,
        tzinfo=IST,
    )


def _active_reminder_channels(db: Session) -> tuple[bool, bool]:
    ensure_default_templates(db)
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    sms_row = db.get(CommunicationChannelSetting, "sms")
    email_tpl = db.scalar(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "email",
            CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
        )
    )
    sms_tpl = db.scalar(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "sms",
            CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
        )
    )
    email_ready = bool(smtp_row and smtp_row.enabled and email_tpl and email_tpl.is_active)
    sms_ready = bool(sms_row and sms_row.enabled and sms_tpl and sms_tpl.is_active)
    return email_ready, sms_ready


def process_due_appointment_reminders(
    db: Session,
    *,
    now: datetime | None = None,
    lead_minutes: int | None = None,
    batch_size: int | None = None,
) -> dict[str, int]:
    """
    Find upcoming active bookings within the lead window whose reminder has not been sent,
    atomically stamp `reminder_sent_at`, and dispatch `appointment_reminder` via SMS and Email.
    """
    now_utc = now if now is not None else utcnow()
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)
    else:
        now_utc = now_utc.astimezone(timezone.utc)

    effective_lead = (
        lead_minutes if lead_minutes is not None else settings.appointment_reminder_lead_minutes
    )
    effective_batch = (
        batch_size if batch_size is not None else settings.appointment_reminder_batch_size
    )

    stats = {
        "checked": 0,
        "due": 0,
        "claimed": 0,
        "email_sent": 0,
        "sms_sent": 0,
    }

    email_ready, sms_ready = _active_reminder_channels(db)
    if not email_ready and not sms_ready:
        return stats

    now_ist = now_utc.astimezone(IST)
    window_end_ist = now_ist + timedelta(minutes=effective_lead)
    candidate_dates = sorted({now_ist.date(), window_end_ist.date()})

    candidates = db.scalars(
        select(QueueBooking)
        .where(
            QueueBooking.booking_date.in_(candidate_dates),
            QueueBooking.status.in_(REMINDER_ELIGIBLE_STATUSES),
            QueueBooking.reminder_sent_at.is_(None),
        )
        .order_by(
            QueueBooking.booking_date.asc(),
            QueueBooking.tentative_time.asc(),
            QueueBooking.created_at.asc(),
        )
    ).all()

    stats["checked"] = len(candidates)

    due_bookings: list[QueueBooking] = []
    for booking in candidates:
        appt_dt_ist = get_booking_appointment_datetime_ist(booking)
        if appt_dt_ist is None:
            continue
        if now_ist < appt_dt_ist <= window_end_ist:
            due_bookings.append(booking)
            if len(due_bookings) >= effective_batch:
                break

    stats["due"] = len(due_bookings)
    portal_url = build_portal_url("/my-tokens")

    for booking in due_bookings:
        clinic = db.get(ClinicRegistration, booking.clinic_id)
        doctor = db.get(ClinicDoctor, booking.doctor_id)
        if clinic is None or doctor is None:
            continue

        booking_email = (booking.patient_email or "").strip() or None
        if booking_email:
            to_email = booking_email
        else:
            linked_patient = (
                db.get(PatientAccount, booking.patient_id)
                if booking.patient_id
                else db.scalar(select(PatientAccount).where(PatientAccount.phone == booking.patient_phone))
            )
            to_email = (
                linked_patient.email.strip()
                if linked_patient is not None and linked_patient.email and linked_patient.email.strip()
                else None
            )
        to_phone = (booking.patient_phone or "").strip() or None

        if not ((email_ready and to_email) or (sms_ready and to_phone)):
            continue

        claim_result = db.execute(
            update(QueueBooking)
            .where(
                QueueBooking.id == booking.id,
                QueueBooking.reminder_sent_at.is_(None),
                QueueBooking.status.in_(REMINDER_ELIGIBLE_STATUSES),
            )
            .values(reminder_sent_at=now_utc, updated_at=now_utc)
        )
        db.commit()
        if claim_result.rowcount != 1:
            continue

        stats["claimed"] += 1
        slot_time_display = (
            f"{format_hhmm_12h(booking.slot_start_time)} – {format_hhmm_12h(booking.slot_end_time)}"
        )
        from app.services.doctor_name_service import format_doctor

        variables = {
            "patient_name": booking.patient_name,
            "token_code": booking.token_code,
            "doctor_name": format_doctor(doctor),
            "clinic_name": clinic.clinic_name,
            "booking_date": booking.booking_date.isoformat(),
            "slot_time": slot_time_display,
            "tentative_time": format_hhmm_12h(booking.tentative_time),
            "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
            "portal_url": portal_url,
        }

        summary = dispatch_template_notifications(
            db,
            template_key=REMINDER_TEMPLATE_KEY,
            owner_type="patient",
            owner_name=booking.patient_name,
            to_email=to_email,
            to_phone=to_phone,
            variables=variables,
            clinic_id=booking.clinic_id,
        )
        if summary["email"]["sent"]:
            stats["email_sent"] += 1
        if summary["sms"]["sent"]:
            stats["sms_sent"] += 1

    return stats


def run_appointment_reminder_sweep(
    *,
    now: datetime | None = None,
    lead_minutes: int | None = None,
    batch_size: int | None = None,
) -> dict[str, int]:
    """Run a single reminder sweep using an independent database session."""
    with SessionLocal() as db:
        return process_due_appointment_reminders(
            db,
            now=now,
            lead_minutes=lead_minutes,
            batch_size=batch_size,
        )


def should_run_reminder_scheduler() -> bool:
    if not settings.appointment_reminder_enabled:
        return False
    if settings.environment.lower() == "test":
        return False
    if os.getenv("PYTEST_CURRENT_TEST") or "pytest" in sys.modules:
        return False
    return True


async def appointment_reminder_scheduler_loop(stop_event: asyncio.Event) -> None:
    poll_seconds = settings.appointment_reminder_poll_seconds
    logger.info(
        "Appointment reminder scheduler started (lead=%sm, interval=%ss)",
        settings.appointment_reminder_lead_minutes,
        poll_seconds,
    )
    while not stop_event.is_set():
        try:
            stats = await asyncio.to_thread(run_appointment_reminder_sweep)
            if stats.get("claimed", 0) > 0:
                logger.info(
                    "Appointment reminder sweep processed %s booking(s) (email=%s, sms=%s)",
                    stats["claimed"],
                    stats["email_sent"],
                    stats["sms_sent"],
                )
        except Exception:
            logger.exception("Appointment reminder sweep failed")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=poll_seconds)
        except asyncio.TimeoutError:
            continue
    logger.info("Appointment reminder scheduler stopped")
