"""Shared clinic, staff and public capability-based arrival scanning."""

import secrets
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import ClinicBranch, ClinicDoctor, ClinicRegistration, QueueBooking
from app.services.clinic_queue_service import (
    ClinicQueueError,
    _fetch_queue_session,
    update_queue_token_action,
)
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import today_ist
from app.services.token_qr_service import (
    extract_phone_last4,
    is_valid_phone_last4,
    parse_check_in_code,
    parse_token_code,
)

CHECKIN_ELIGIBLE_STATUSES = ("booked", "missed", "checked_in")

DEFAULT_KIOSK_SUCCESS_RESET_SECONDS = 8
DEFAULT_KIOSK_ERROR_RESET_SECONDS = 6
MIN_KIOSK_RESET_SECONDS = 2
MAX_KIOSK_RESET_SECONDS = 60


def _clamp_reset_seconds(raw: int | None, default: int) -> int:
    if raw is None:
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    if value < MIN_KIOSK_RESET_SECONDS or value > MAX_KIOSK_RESET_SECONDS:
        return default
    return value


def _phone_matches(patient_phone: str | None, expected_last4: str) -> bool:
    actual = extract_phone_last4(patient_phone)
    return actual is not None and secrets.compare_digest(actual, expected_last4)


def _resolve_short_token_booking(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    token_code: str,
    allowed_doctor_ids: set[uuid.UUID] | list[uuid.UUID] | None,
    selected_branch_id: str | None,
    phone_last4: str | None,
    require_phone_for_token_code: bool,
) -> tuple[QueueBooking, str | None]:
    cleaned_last4 = phone_last4.strip() if phone_last4 is not None else ""
    if require_phone_for_token_code:
        if not cleaned_last4:
            raise ClinicQueueError(
                "Enter the last 4 digits of your mobile number to check in with a token code.",
                code="PHONE_VERIFICATION_REQUIRED",
                status_code=400,
            )
        if not is_valid_phone_last4(cleaned_last4):
            raise ClinicQueueError(
                "Enter the last 4 digits of your mobile number (4 digits).",
                code="INVALID_PHONE_LAST4",
                status_code=400,
            )
    elif cleaned_last4 and not is_valid_phone_last4(cleaned_last4):
        raise ClinicQueueError(
            "Enter 4 digits for the mobile number suffix.",
            code="INVALID_PHONE_LAST4",
            status_code=400,
        )

    stmt = select(QueueBooking).where(
        QueueBooking.clinic_id == clinic.id,
        QueueBooking.booking_date == today_ist(),
        func.upper(QueueBooking.token_code) == token_code,
    )
    if require_phone_for_token_code and scoped_branch is not None:
        stmt = stmt.where(QueueBooking.branch_id == scoped_branch.id)

    candidates = list(db.scalars(stmt).all())
    if not candidates:
        if require_phone_for_token_code:
            raise ClinicQueueError(
                "No matching token found for today. Check your token code and mobile digits, or visit the front desk.",
                code="TOKEN_NOT_FOUND",
                status_code=404,
            )
        raise ClinicQueueError(
            "No token with that code was found for today at this clinic.",
            code="TOKEN_NOT_FOUND",
            status_code=404,
        )

    if not require_phone_for_token_code:
        if scoped_branch is not None:
            candidates = [b for b in candidates if b.branch_id == scoped_branch.id]
            if not candidates:
                raise ClinicQueueError(
                    "This token belongs to another branch. Visit the branch on your pass.",
                    code="BRANCH_FORBIDDEN",
                    status_code=403,
                )
        if selected_branch_id:
            candidates = [b for b in candidates if str(b.branch_id) == selected_branch_id]
            if not candidates:
                raise ClinicQueueError(
                    "This token belongs to another branch. Select the correct branch.",
                    code="BRANCH_FORBIDDEN",
                    status_code=403,
                )
        if allowed_doctor_ids is not None:
            candidates = [b for b in candidates if b.doctor_id in allowed_doctor_ids]
            if not candidates:
                raise ClinicQueueError(
                    "You are not assigned to this doctor. Ask an authorized front desk colleague.",
                    code="DOCTOR_NOT_ASSIGNED",
                    status_code=403,
                )

    verified_last4 = cleaned_last4 or None
    if verified_last4 is not None:
        candidates = [b for b in candidates if _phone_matches(b.patient_phone, verified_last4)]
        if not candidates:
            raise ClinicQueueError(
                "Token code and mobile number did not match a booking for today. Check both details or visit the front desk.",
                code="PHONE_MISMATCH",
                status_code=400,
            )

    if len(candidates) > 1:
        eligible = [b for b in candidates if b.status in CHECKIN_ELIGIBLE_STATUSES]
        if len(eligible) == 1:
            candidates = eligible

    if len(candidates) > 1:
        if require_phone_for_token_code:
            raise ClinicQueueError(
                "Multiple bookings match this token code today. Please scan your QR pass or visit the front desk for help.",
                code="AMBIGUOUS_TOKEN",
                status_code=409,
            )
        raise ClinicQueueError(
            "Multiple tokens match this code today. Scan the QR pass or select a branch to check in.",
            code="AMBIGUOUS_TOKEN",
            status_code=409,
        )

    return candidates[0], verified_last4


def resolve_kiosk_reset_seconds(
    clinic: ClinicRegistration | None,
    branch: ClinicBranch | None = None,
) -> tuple[int, int]:
    clinic_success = _clamp_reset_seconds(
        getattr(clinic, "kiosk_success_reset_seconds", None) if clinic is not None else None,
        DEFAULT_KIOSK_SUCCESS_RESET_SECONDS,
    )
    clinic_error = _clamp_reset_seconds(
        getattr(clinic, "kiosk_error_reset_seconds", None) if clinic is not None else None,
        DEFAULT_KIOSK_ERROR_RESET_SECONDS,
    )
    if branch is None:
        return clinic_success, clinic_error
    success = _clamp_reset_seconds(
        getattr(branch, "kiosk_success_reset_seconds", None),
        clinic_success,
    )
    error = _clamp_reset_seconds(
        getattr(branch, "kiosk_error_reset_seconds", None),
        clinic_error,
    )
    return success, error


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
    phone_last4: str | None = None,
    require_phone_for_token_code: bool = False,
) -> dict:
    verified_last4: str | None = None
    code = parse_check_in_code(raw_code)
    if code is not None:
        booking = db.scalar(select(QueueBooking).where(
            QueueBooking.check_in_code == code, QueueBooking.clinic_id == clinic.id,
        ))
        if booking is None:
            raise ClinicQueueError("Token not found at this clinic. Check your token pass and clinic.",
                                   code="TOKEN_NOT_FOUND", status_code=404)
    else:
        token_code = parse_token_code(raw_code)
        if token_code is None:
            raise ClinicQueueError(
                "Scan the check-in QR on your token pass, or enter today's token code (for example, T2).",
                code="INVALID_QR",
                status_code=400,
            )
        booking, verified_last4 = _resolve_short_token_booking(
            db,
            clinic=clinic,
            scoped_branch=scoped_branch,
            token_code=token_code,
            allowed_doctor_ids=allowed_doctor_ids,
            selected_branch_id=selected_branch_id,
            phone_last4=phone_last4,
            require_phone_for_token_code=require_phone_for_token_code,
        )
    # Match the existing mutation lock order; validate refreshed scope and status
    # after waiting, including concurrent reschedules or consultation changes.
    db.scalar(select(ClinicDoctor.id).where(
        ClinicDoctor.id == booking.doctor_id
    ).with_for_update())
    db.refresh(booking)
    if verified_last4 is not None and not _phone_matches(booking.patient_phone, verified_last4):
        raise ClinicQueueError(
            "Token code and mobile number did not match a booking for today. Check both details or visit the front desk.",
            code="PHONE_MISMATCH",
            status_code=400,
        )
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
