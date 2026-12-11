"""Shared clinic, staff and public capability-based arrival scanning."""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ClinicBranch, ClinicDoctor, ClinicRegistration, QueueBooking
from app.services.clinic_queue_service import (
    ClinicQueueError,
    _fetch_queue_session,
    update_queue_token_action,
)
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import today_ist
from app.services.token_qr_service import parse_check_in_code


def resolve_kiosk(db: Session, slug: str, branch_id: str | None = None):
    clinic = db.scalar(select(ClinicRegistration).where(
        ClinicRegistration.slug == slug, ClinicRegistration.status == "active"
    ))
    if clinic is None:
        raise ClinicQueueError("Clinic is unavailable. Please ask the front desk for help.",
                               code="CLINIC_UNAVAILABLE", status_code=404)
    branch = None
    if branch_id:
        try:
            parsed = uuid.UUID(branch_id)
        except ValueError:
            raise ClinicQueueError("Invalid branch. Open the kiosk link from your clinic.",
                                   code="INVALID_BRANCH", status_code=400)
        branch = db.scalar(select(ClinicBranch).where(
            ClinicBranch.id == parsed, ClinicBranch.clinic_id == clinic.id,
            ClinicBranch.status == "active",
        ))
        if branch is None:
            raise ClinicQueueError("Branch is unavailable. Please ask the front desk for help.",
                                   code="BRANCH_UNAVAILABLE", status_code=404)
    return clinic, branch


def scan_arrival(
    db: Session, *, clinic: ClinicRegistration, scoped_branch: ClinicBranch | None,
    raw_code: str, allowed_doctor_ids: set[uuid.UUID] | list[uuid.UUID] | None = None,
    selected_branch_id: str | None = None,
) -> dict:
    code = parse_check_in_code(raw_code)
    if code is None:
        raise ClinicQueueError("Scan the check-in QR on your token pass, or paste its full code.",
                               code="INVALID_QR", status_code=400)
    booking = db.scalar(select(QueueBooking).where(
        QueueBooking.check_in_code == code, QueueBooking.clinic_id == clinic.id,
    ))
    if booking is None:
        raise ClinicQueueError("Token not found at this clinic. Check your token pass and clinic.",
                               code="TOKEN_NOT_FOUND", status_code=404)
    # Match the existing mutation lock order; validate refreshed scope and status
    # after waiting, including concurrent reschedules or consultation changes.
    db.scalar(select(ClinicDoctor.id).where(
        ClinicDoctor.id == booking.doctor_id
    ).with_for_update())
    db.refresh(booking)
    if scoped_branch is not None and booking.branch_id != scoped_branch.id:
        raise ClinicQueueError("This token belongs to another branch. Visit the branch on your pass.",
                               code="BRANCH_FORBIDDEN", status_code=403)
    if selected_branch_id and str(booking.branch_id) != selected_branch_id:
        raise ClinicQueueError("This token belongs to another branch. Select the correct branch.",
                               code="BRANCH_FORBIDDEN", status_code=403)
    if allowed_doctor_ids is not None and booking.doctor_id not in allowed_doctor_ids:
        raise ClinicQueueError("You are not assigned to this doctor. Ask an authorized front desk colleague.",
                               code="DOCTOR_NOT_ASSIGNED", status_code=403)
    if booking.booking_date != today_ist():
        raise ClinicQueueError(
            f"This token is for {booking.booking_date.isoformat()}. Check in on your appointment date.",
            code="WRONG_DATE", status_code=400,
        )
    already_arrived = booking.status == "checked_in"
    if booking.status not in ("booked", "missed", "checked_in"):
        raise ClinicQueueError(
            f"This token is {booking.status.replace('_', ' ')} and cannot check in. Please contact the front desk.",
            code="INVALID_TRANSITION", status_code=409,
        )
    session = _fetch_queue_session(
        db, doctor_id=booking.doctor_id, branch_id=booking.branch_id,
        queue_date=booking.booking_date, slot_start_time=booking.slot_start_time,
        slot_end_time=booking.slot_end_time,
    )
    if not already_arrived and session is not None and session.status in ("stopped", "ended"):
        raise ClinicQueueError("This queue is closed. Please contact the front desk.",
                               code="QUEUE_CLOSED", status_code=409)
    if not already_arrived:
        update_queue_token_action(
            db, clinic=clinic, scoped_branch=scoped_branch,
            booking_id=str(booking.id), action="arrived",
        )
    arrival = {
        "patientName": booking.patient_name,
        "tokenCode": booking.token_code,
        "doctorName": format_doctor(booking.doctor),
        "roomName": booking.room_name or (session.room.room_name if session and session.room else None),
        "bookingDate": booking.booking_date.isoformat(),
        "status": booking.status,
    }
    db.commit()
    return {
        "alreadyArrived": already_arrived,
        "message": f"Token {booking.token_code} {'has already arrived' if already_arrived else 'marked as Arrived'}.",
        "arrival": arrival,
    }
