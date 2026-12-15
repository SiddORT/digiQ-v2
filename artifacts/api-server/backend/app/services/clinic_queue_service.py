import logging
import re
import uuid
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import select, func, or_
from sqlalchemy.orm import Session, joinedload, selectinload

from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicOpdRoom,
    ClinicRegistration,
    PatientAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.routers.clinic_registration import normalize_email, normalize_phone
from app.services.clinic_quota_service import compute_clinic_booking_lock
from app.services.clinic_trial_service import (
    TRIAL_EXPIRED_BOOKING_MESSAGE,
    is_clinic_trial_expired,
)
from app.services.notification_jobs import enqueue_template_notifications
from app.services.notification_service import (
    build_portal_url,
    notify_clinic_appointment_booked,
    notify_clinic_appointment_cancelled,
    notify_patient_appointment_rescheduled,
    notify_patient_opd_room_changed,
)
from app.services.patient_booking_service import (
    ACTIVE_CAPACITY_EXCLUDED_STATUSES,
    DATE_ISO_RE,
    DAY_INDEX,
    EARLY_ARRIVAL_MINUTES,
    IST,
    VALID_DAYS,
    compute_live_queue_metrics,
    compute_slot_capacity,
    compute_tentative_and_arrival_times,
    format_hhmm_12h,
    format_minutes_to_hhmm,
    now_ist_hhmm,
    parse_hhmm_to_minutes,
    resolve_slot_online_booking_state,
    today_ist,
)
from app.services.doctor_name_service import format_doctor
from app.services.token_code_service import allocate_next_token
from app.services.token_qr_service import qr_payload

logger = logging.getLogger("digiq.clinic_queue")

WAITING_STATUSES = ("booked", "checked_in", "missed")
ACTIVE_QUEUE_STATUSES = ("booked", "checked_in", "in_consultation", "missed")
TERMINAL_STATUSES = ("completed", "cancelled", "no_show")
TURN_ALERT_MILESTONE_ORDER = ("3", "2", "next")
TURN_ALERT_BY_AHEAD_COUNT = {
    3: ("3", "queue_turn_approaching"),
    2: ("2", "queue_turn_approaching"),
    0: ("next", "queue_turn_next"),
}
BOOKING_SOURCE_LABELS = {
    "qr_guest": "QR / Online",
    "qr_patient": "QR / Patient App",
    "portal_guest": "Online Portal",
    "phone": "Phone Call",
    "walk_in": "Walk-in",
}
STAFF_MAX_ADVANCE_BOOKING_DAYS = 90
EARLY_QUEUE_START_BUFFER_MINUTES = 30


def _earliest_arrived_waiting_token(bookings: list[QueueBooking]) -> QueueBooking | None:
    """Return the earliest arrived (checked_in) waiting token by (queue_position, token_number)."""
    waiting = sorted(
        [b for b in bookings if b.status in WAITING_STATUSES],
        key=lambda b: (b.queue_position, b.token_number),
    )
    return next((b for b in waiting if b.status == "checked_in"), None)


def select_next_up_waiting_token(waiting: list[QueueBooking]) -> QueueBooking | None:
    """Pick the earliest arrived waiting token in queue sequence, falling back to the first waiting token."""
    if not waiting:
        return None
    ordered = sorted(waiting, key=lambda b: (b.queue_position, b.token_number))
    earliest_arrived = next((b for b in ordered if b.status == "checked_in"), None)
    return earliest_arrived if earliest_arrived is not None else ordered[0]


def _build_staff_booking_window(base_date: date | None = None) -> dict:
    today = base_date or today_ist()
    max_date = today + timedelta(days=STAFF_MAX_ADVANCE_BOOKING_DAYS)
    return {
        "minDate": today.isoformat(),
        "maxDate": max_date.isoformat(),
        "maxAdvanceDays": STAFF_MAX_ADVANCE_BOOKING_DAYS,
    }


class ClinicQueueError(Exception):
    def __init__(
        self,
        message: str,
        *,
        code: str,
        status_code: int = 400,
        extra: dict | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code
        self.extra = extra or {}


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        raise ClinicQueueError(f"Invalid {label} ID.", code=f"INVALID_{label.upper()}_ID", status_code=400)


def _parse_date(raw: str | None) -> date:
    if not raw or not raw.strip():
        return today_ist()
    clean = raw.strip()
    if not DATE_ISO_RE.match(clean):
        raise ClinicQueueError("Date must use YYYY-MM-DD format.", code="INVALID_DATE", status_code=400)
    try:
        return date.fromisoformat(clean)
    except ValueError:
        raise ClinicQueueError("Invalid calendar date.", code="INVALID_DATE", status_code=400)


def _doctor_eager_options():
    return (
        selectinload(ClinicDoctor.slots).joinedload(ClinicDoctorSlot.room),
        selectinload(ClinicDoctor.unavailabilities),
        selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
        joinedload(ClinicDoctor.branch),
    )


def _resolve_clinic_doctor_and_branch(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id_raw: str,
    branch_id_raw: str | None = None,
    lock_doctor: bool = False,
) -> tuple[ClinicDoctor, ClinicBranch | None, uuid.UUID | None]:
    d_uuid = _parse_uuid(doctor_id_raw, "doctor")

    if lock_doctor:
        locked = db.scalar(
            select(ClinicDoctor.id)
            .where(
                ClinicDoctor.id == d_uuid,
                ClinicDoctor.clinic_id == clinic.id,
            )
            .with_for_update()
        )
        if locked is None:
            raise ClinicQueueError("Doctor not found in your clinic.", code="DOCTOR_NOT_FOUND", status_code=404)

    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(
            ClinicDoctor.id == d_uuid,
            ClinicDoctor.clinic_id == clinic.id,
        )
    )
    if doctor is None:
        raise ClinicQueueError("Doctor not found in your clinic.", code="DOCTOR_NOT_FOUND", status_code=404)

    if scoped_branch is not None:
        # Branch-scoped login: enforce doctor is mapped/assigned to this branch
        is_mapped = any(m.branch_id == scoped_branch.id for m in (doctor.branch_mappings or []))
        if not is_mapped and doctor.branch_id != scoped_branch.id:
            raise ClinicQueueError(
                "This doctor is not assigned to your clinic branch.",
                code="DOCTOR_NOT_IN_BRANCH",
                status_code=403,
            )
        return doctor, scoped_branch, scoped_branch.id

    if clinic.clinic_type == "group":
        active_mappings = [
            m
            for m in (doctor.branch_mappings or [])
            if m.branch is not None
        ]
        if branch_id_raw and branch_id_raw.strip():
            b_uuid = _parse_uuid(branch_id_raw, "branch")
            branch = db.scalar(
                select(ClinicBranch).where(
                    ClinicBranch.id == b_uuid,
                    ClinicBranch.clinic_id == clinic.id,
                )
            )
            if branch is None:
                raise ClinicQueueError("Selected clinic branch was not found.", code="BRANCH_NOT_FOUND", status_code=404)
            is_mapped = any(m.branch_id == branch.id for m in active_mappings)
            if not is_mapped and doctor.branch_id != branch.id and active_mappings:
                raise ClinicQueueError(
                    "Selected doctor is not mapped to this clinic branch.",
                    code="BRANCH_NOT_MAPPED",
                    status_code=400,
                )
            return doctor, branch, branch.id

        if active_mappings:
            preferred = next(
                (m for m in active_mappings if m.branch and m.branch.is_primary),
                active_mappings[0],
            )
            return doctor, preferred.branch, preferred.branch_id
        if doctor.branch is not None:
            return doctor, doctor.branch, doctor.branch.id
        return doctor, None, None

    # Individual clinic
    return doctor, None, None


def _get_doctor_slots_for_scope(
    doctor: ClinicDoctor,
    scope_branch_id: uuid.UUID | None,
) -> list[ClinicDoctorSlot]:
    raw = list(doctor.slots or [])
    if scope_branch_id is not None:
        raw = [s for s in raw if s.branch_id == scope_branch_id]
    else:
        raw = [s for s in raw if s.branch_id is None]
    return sorted(
        raw,
        key=lambda s: (DAY_INDEX.get(s.day_of_week, 99), s.start_time, s.display_order),
    )


def _fetch_queue_session(
    db: Session,
    *,
    doctor_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    queue_date: date,
    slot_start_time: str,
    slot_end_time: str,
) -> QueueSession | None:
    stmt = (
        select(QueueSession)
        .options(joinedload(QueueSession.room))
        .where(
            QueueSession.doctor_id == doctor_id,
            QueueSession.queue_date == queue_date,
            QueueSession.slot_start_time == slot_start_time,
            QueueSession.slot_end_time == slot_end_time,
        )
    )
    if branch_id is not None:
        stmt = stmt.where(QueueSession.branch_id == branch_id)
    else:
        stmt = stmt.where(QueueSession.branch_id.is_(None))
    return db.scalar(stmt)


def _resolve_effective_session_room(
    slot: ClinicDoctorSlot | None,
    session: QueueSession | None,
) -> ClinicOpdRoom | None:
    """Prefer the live QueueSession's room (including an explicit None/cleared room) over the weekly slot's default."""
    if session is not None:
        return getattr(session, "room", None)
    return getattr(slot, "room", None) if slot is not None else None


def _list_active_branch_rooms(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
) -> list[ClinicOpdRoom]:
    stmt = (
        select(ClinicOpdRoom)
        .where(
            ClinicOpdRoom.clinic_id == clinic_id,
            ClinicOpdRoom.status == "active",
        )
        .order_by(ClinicOpdRoom.room_name.asc())
    )
    if branch_id is not None:
        stmt = stmt.where(ClinicOpdRoom.branch_id == branch_id)
    else:
        stmt = stmt.where(ClinicOpdRoom.branch_id.is_(None))
    return list(db.scalars(stmt).all())


def _serialize_room_brief(room: ClinicOpdRoom | None) -> dict | None:
    if room is None:
        return None
    return {
        "id": str(room.id),
        "roomName": room.room_name,
        "roomCode": room.room_code,
        "floorOrWing": room.floor_or_wing,
        "status": room.status,
    }


def _compute_session_start_meta(
    session: QueueSession | None,
) -> tuple[str | None, str | None, int | None]:
    if session is None or session.started_at is None:
        return None, None, None
    started_dt = session.started_at
    if started_dt.tzinfo is None:
        started_dt = started_dt.replace(tzinfo=timezone.utc)
    started_ist = started_dt.astimezone(IST)
    started_at_display = format_hhmm_12h(f"{started_ist.hour:02d}:{started_ist.minute:02d}")
    late_start_minutes: int | None = None
    try:
        slot_start_mins = parse_hhmm_to_minutes(session.slot_start_time)
        scheduled_dt = datetime(
            session.queue_date.year,
            session.queue_date.month,
            session.queue_date.day,
            slot_start_mins // 60,
            slot_start_mins % 60,
            tzinfo=IST,
        )
        late_start_minutes = max(0, int((started_ist - scheduled_dt).total_seconds() // 60))
    except (ValueError, TypeError):
        late_start_minutes = None
    return _iso(session.started_at), started_at_display, late_start_minutes


def resolve_early_start_buffer_minutes(clinic: ClinicRegistration | None = None) -> int:
    if clinic is None:
        return EARLY_QUEUE_START_BUFFER_MINUTES
    raw = getattr(clinic, "early_queue_start_buffer_minutes", None)
    if raw is None:
        return EARLY_QUEUE_START_BUFFER_MINUTES
    return max(0, int(raw))


def _compute_queue_start_window(
    queue_date: date | None,
    slot_start_time: str | None,
    *,
    today: date | None = None,
    current_hhmm: str | None = None,
    early_start_buffer_minutes: int = EARLY_QUEUE_START_BUFFER_MINUTES,
) -> dict:
    """Compute whether a queue session is within its allowed start window (IST)."""
    buffer_minutes = max(0, int(early_start_buffer_minutes))
    if queue_date is None or not slot_start_time:
        return {
            "canStartNow": True,
            "earliestStartTime": None,
            "earliestStartTimeDisplay": None,
            "earlyStartBufferMinutes": buffer_minutes,
        }
    try:
        slot_start_mins = parse_hhmm_to_minutes(slot_start_time)
    except (ValueError, TypeError):
        return {
            "canStartNow": True,
            "earliestStartTime": None,
            "earliestStartTimeDisplay": None,
            "earlyStartBufferMinutes": buffer_minutes,
        }

    earliest_mins = max(0, slot_start_mins - buffer_minutes)
    earliest_hhmm = format_minutes_to_hhmm(earliest_mins)
    earliest_display = format_hhmm_12h(earliest_hhmm)

    resolved_today = today if today is not None else today_ist()
    if queue_date > resolved_today:
        can_start_now = False
    elif queue_date < resolved_today:
        can_start_now = True
    else:
        resolved_now = current_hhmm if current_hhmm is not None else now_ist_hhmm()
        try:
            now_mins = parse_hhmm_to_minutes(resolved_now)
            can_start_now = now_mins >= earliest_mins
        except (ValueError, TypeError):
            can_start_now = True

    return {
        "canStartNow": can_start_now,
        "earliestStartTime": earliest_hhmm,
        "earliestStartTimeDisplay": earliest_display,
        "earlyStartBufferMinutes": buffer_minutes,
    }


def serialize_queue_session(
    session: QueueSession | None,
    *,
    default_room: ClinicOpdRoom | None = None,
    slot: ClinicDoctorSlot | None = None,
    has_consultation_activity: bool = False,
    queue_date: date | None = None,
    slot_start_time: str | None = None,
    early_start_buffer_minutes: int = EARLY_QUEUE_START_BUFFER_MINUTES,
) -> dict:
    effective_queue_date = queue_date if queue_date is not None else (session.queue_date if session is not None else None)
    effective_slot_start_time = (
        slot_start_time if slot_start_time is not None else (session.slot_start_time if session is not None else None)
    )
    start_window = _compute_queue_start_window(
        effective_queue_date,
        effective_slot_start_time,
        early_start_buffer_minutes=early_start_buffer_minutes,
    )
    online_booking_state = resolve_slot_online_booking_state(slot, session)

    if session is None:
        room = default_room
        is_started = bool(has_consultation_activity)
        can_start_now = (
            (effective_queue_date is None or effective_queue_date <= today_ist())
            if is_started
            else start_window["canStartNow"]
        )
        return {
            "id": None,
            "roomId": str(room.id) if room else None,
            "roomName": room.room_name if room else None,
            "roomCode": room.room_code if room else None,
            "floorOrWing": room.floor_or_wing if room else None,
            "room": _serialize_room_brief(room),
            "status": "active",
            "statusReason": None,
            "startedAt": None,
            "startedAtDisplay": None,
            "isStarted": is_started,
            "lateStartMinutes": None,
            "canStartNow": can_start_now,
            "earliestStartTime": start_window["earliestStartTime"],
            "earliestStartTimeDisplay": start_window["earliestStartTimeDisplay"],
            "earlyStartBufferMinutes": start_window["earlyStartBufferMinutes"],
            "pausedAt": None,
            "resumedAt": None,
            "stoppedAt": None,
            "endedAt": None,
            "updatedAt": None,
            **online_booking_state,
        }
    room = getattr(session, "room", None) if session.room_id else None
    started_at_iso, started_at_display, late_start_minutes = _compute_session_start_meta(session)
    is_started = bool(session.started_at is not None or has_consultation_activity)
    can_start_now = (
        (effective_queue_date is None or effective_queue_date <= today_ist())
        if is_started
        else start_window["canStartNow"]
    )
    return {
        "id": str(session.id),
        "roomId": str(session.room_id) if session.room_id else None,
        "roomName": room.room_name if room else None,
        "roomCode": room.room_code if room else None,
        "floorOrWing": room.floor_or_wing if room else None,
        "room": _serialize_room_brief(room),
        "status": session.status,
        "statusReason": session.status_reason,
        "startedAt": started_at_iso,
        "startedAtDisplay": started_at_display,
        "isStarted": is_started,
        "lateStartMinutes": late_start_minutes,
        "canStartNow": can_start_now,
        "earliestStartTime": start_window["earliestStartTime"],
        "earliestStartTimeDisplay": start_window["earliestStartTimeDisplay"],
        "earlyStartBufferMinutes": start_window["earlyStartBufferMinutes"],
        "pausedAt": _iso(session.paused_at),
        "resumedAt": _iso(session.resumed_at),
        "stoppedAt": _iso(session.stopped_at),
        "endedAt": _iso(session.ended_at),
        "updatedAt": _iso(session.updated_at),
        **online_booking_state,
    }


def serialize_clinic_queue_token(
    booking: QueueBooking,
    *,
    waiting_position: int | None = None,
) -> dict:
    tentative_12h = format_hhmm_12h(booking.tentative_time)
    arrival_12h = format_hhmm_12h(booking.recommended_arrival_time)
    room_obj = getattr(booking, "room", None)
    resolved_room_name = booking.room_name or (room_obj.room_name if room_obj else None)
    return {
        "id": str(booking.id),
        "tokenNumber": booking.token_number,
        "tokenCode": booking.token_code,
        "checkInQrPayload": qr_payload(booking.check_in_code),
        "queuePosition": booking.queue_position,
        "waitingPosition": waiting_position,
        "bookingDate": booking.booking_date.isoformat(),
        "slotId": str(booking.slot_id) if booking.slot_id else None,
        "slotStartTime": booking.slot_start_time,
        "slotEndTime": booking.slot_end_time,
        "slotLabel": booking.slot_label,
        "roomId": str(booking.room_id) if booking.room_id else (str(room_obj.id) if room_obj else None),
        "roomName": resolved_room_name,
        "roomCode": room_obj.room_code if room_obj else None,
        "floorOrWing": room_obj.floor_or_wing if room_obj else None,
        "bookingSource": booking.booking_source,
        "bookingSourceLabel": BOOKING_SOURCE_LABELS.get(booking.booking_source, booking.booking_source),
        "patientName": booking.patient_name,
        "patientPhone": booking.patient_phone,
        "patientEmail": booking.patient_email,
        "patientAge": booking.patient_age,
        "patientGender": booking.patient_gender,
        "notes": booking.notes,
        "avgConsultationMinutes": booking.avg_consultation_minutes,
        "tentativeTime": booking.tentative_time,
        "tentativeTimeDisplay": tentative_12h,
        "recommendedArrivalTime": booking.recommended_arrival_time,
        "recommendedArrivalTimeDisplay": arrival_12h,
        "earlyArrivalMinutes": EARLY_ARRIVAL_MINUTES,
        "arrivalNotice": (
            f"Arrive by {arrival_12h} ({EARLY_ARRIVAL_MINUTES} mins before {tentative_12h})"
        ),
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
        "isPriorityOverride": bool(booking.is_priority_override),
        "priorityOverrideReason": booking.priority_override_reason,
        "priorityOverrideBy": booking.priority_override_by,
        "priorityOverrideAt": _iso(booking.priority_override_at),
        "checkedInAt": _iso(booking.checked_in_at),
        "consultationStartedAt": _iso(booking.consultation_started_at or booking.called_at),
        "completedAt": _iso(booking.completed_at),
        "cancelledAt": _iso(booking.cancelled_at),
        "cancelReason": booking.cancel_reason,
        "createdAt": _iso(booking.created_at),
    }


def _phone_lookup_candidates(raw_phone: str | None) -> list[str]:
    stripped = (raw_phone or "").strip()
    if not stripped:
        return []
    candidates: list[str] = []

    def _add(val: str | None) -> None:
        if val and val not in candidates:
            candidates.append(val)

    _add(stripped)
    try:
        _add(normalize_phone(stripped))
    except Exception:
        pass
    digits = re.sub(r"\D+", "", stripped)
    if digits:
        _add(digits)
        if len(digits) == 10:
            _add(f"+91{digits}")
            _add(f"91{digits}")
            _add(f"0{digits}")
        elif len(digits) == 11 and digits.startswith("0"):
            local10 = digits[1:]
            _add(local10)
            _add(f"+91{local10}")
            _add(f"91{local10}")
        elif len(digits) == 12 and digits.startswith("91"):
            local10 = digits[2:]
            _add(f"+{digits}")
            _add(local10)
            _add(f"0{local10}")
        elif len(digits) > 10:
            _add(f"+{digits}")
    return candidates


def _lookup_patient_by_phone(db: Session, raw_phone: str | None) -> PatientAccount | None:
    candidates = _phone_lookup_candidates(raw_phone)
    if not candidates:
        return None
    return db.scalar(
        select(PatientAccount)
        .where(PatientAccount.phone.in_(candidates))
        .order_by(PatientAccount.email.is_(None), PatientAccount.updated_at.desc())
    )


def _resolve_booking_patient_email(
    db: Session,
    booking: QueueBooking,
    *,
    linked_patient: PatientAccount | None = None,
) -> str | None:
    booking_email = (booking.patient_email or "").strip()
    if booking_email:
        return booking_email
    patient = linked_patient
    if patient is None:
        patient = booking.patient if "patient" in booking.__dict__ else None
    if patient is None and booking.patient_id:
        patient = db.get(PatientAccount, booking.patient_id)
    if patient is not None and patient.email and patient.email.strip():
        return patient.email.strip()
    if booking.patient_phone:
        by_phone = _lookup_patient_by_phone(db, booking.patient_phone)
        if by_phone is not None and by_phone.email and by_phone.email.strip():
            return by_phone.email.strip()
    return None


def _parse_turn_alerts_sent(raw: str | None) -> set[str]:
    if not raw:
        return set()
    return {part.strip() for part in raw.split(",") if part.strip()}


def _format_turn_alerts_sent(milestones: set[str]) -> str | None:
    if not milestones:
        return None
    ordered = [m for m in TURN_ALERT_MILESTONE_ORDER if m in milestones]
    extras = sorted(m for m in milestones if m not in TURN_ALERT_MILESTONE_ORDER)
    return ",".join(ordered + extras)


def _resolve_booking_room_label(
    booking: QueueBooking,
    *,
    queue_session: QueueSession | None = None,
) -> str:
    if queue_session is not None:
        sess_room = getattr(queue_session, "room", None)
        if sess_room is not None and sess_room.room_name:
            return sess_room.room_name.strip()
        if queue_session.room_id is None:
            return "Consultation Room"
    if booking.room_name and booking.room_name.strip():
        return booking.room_name.strip()
    room_obj = getattr(booking, "room", None)
    if room_obj is not None and room_obj.room_name:
        return room_obj.room_name
    slot_obj = getattr(booking, "slot", None)
    if slot_obj is not None:
        slot_room = getattr(slot_obj, "room", None)
        if slot_room is not None and slot_room.room_name:
            return slot_room.room_name
    return "Consultation Room"


def dispatch_turn_milestone_alerts(
    db: Session,
    *,
    clinic: ClinicRegistration,
    doctor_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    booking_date: date,
    slot_start_time: str,
    slot_end_time: str,
    now_dt: datetime | None = None,
) -> list[dict]:
    """Evaluate waiting bookings in an active today slot and send 3/2/next SMS+email turn alerts once per milestone."""
    effective_today = now_dt.astimezone(IST).date() if now_dt is not None else today_ist()
    if booking_date != effective_today:
        return []

    qs = _fetch_queue_session(
        db,
        doctor_id=doctor_id,
        branch_id=branch_id,
        queue_date=booking_date,
        slot_start_time=slot_start_time,
        slot_end_time=slot_end_time,
    )
    if qs is not None and qs.status in ("paused", "stopped", "ended"):
        return []

    stmt = (
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.doctor),
            joinedload(QueueBooking.room),
            joinedload(QueueBooking.slot).joinedload(ClinicDoctorSlot.room),
            joinedload(QueueBooking.patient),
        )
        .where(
            QueueBooking.doctor_id == doctor_id,
            QueueBooking.booking_date == booking_date,
            QueueBooking.slot_start_time == slot_start_time,
            QueueBooking.slot_end_time == slot_end_time,
            QueueBooking.status.notin_(("cancelled", "no_show")),
        )
        .order_by(QueueBooking.queue_position.asc(), QueueBooking.token_number.asc())
    )
    if branch_id is not None:
        stmt = stmt.where(QueueBooking.branch_id == branch_id)
    else:
        stmt = stmt.where(QueueBooking.branch_id.is_(None))

    slot_bookings = list(db.scalars(stmt).unique().all())
    waiting = sorted(
        [b for b in slot_bookings if b.status in WAITING_STATUSES],
        key=lambda b: (b.queue_position, b.token_number),
    )
    if not waiting:
        return []

    now_utc = utcnow()
    portal_url = build_portal_url("/my-tokens")
    clinic_name = clinic.clinic_name
    notifications: list[dict] = []
    dispatched: list[dict] = []

    for waiting_ahead, w_booking in enumerate(waiting):
        milestone_spec = TURN_ALERT_BY_AHEAD_COUNT.get(waiting_ahead)
        if milestone_spec is None:
            continue
        milestone_code, template_key = milestone_spec
        sent_set = _parse_turn_alerts_sent(w_booking.turn_alerts_sent)
        if milestone_code in sent_set:
            continue

        sent_set.add(milestone_code)
        w_booking.turn_alerts_sent = _format_turn_alerts_sent(sent_set)
        w_booking.updated_at = now_utc

        metrics = compute_live_queue_metrics(
            w_booking,
            slot_peers=slot_bookings,
            queue_session=qs,
            now_dt=now_dt,
        )

        patient_email = _resolve_booking_patient_email(db, w_booking)
        doctor_name = format_doctor(w_booking.doctor)
        room_name = _resolve_booking_room_label(w_booking, queue_session=qs)
        est_time_display = metrics.get("liveEstimatedTimeDisplay") or format_hhmm_12h(w_booking.tentative_time)

        notifications.append(
            {
                "template_key": template_key,
                "owner_type": "patient",
                "owner_name": w_booking.patient_name,
                "to_email": patient_email,
                "to_phone": w_booking.patient_phone,
                "clinic_id": str(w_booking.clinic_id),
                "variables": {
                    "patient_name": w_booking.patient_name,
                    "token_code": w_booking.token_code,
                    "doctor_name": doctor_name,
                    "clinic_name": clinic_name,
                    "room_name": room_name,
                    "patients_ahead": str(waiting_ahead),
                    "tentative_time": est_time_display,
                    "portal_url": portal_url,
                },
            }
        )
        dispatched.append(
            {
                "bookingId": str(w_booking.id),
                "tokenCode": w_booking.token_code,
                "milestone": milestone_code,
                "templateKey": template_key,
                "roomName": room_name,
            }
        )

    if not notifications:
        return []

    db.commit()

    # Only primitive values cross the thread boundary; deliveries own their sessions.
    queued = enqueue_template_notifications(notifications)
    for item in dispatched:
        item["queued"] = queued
    return dispatched


def _fetch_slot_bookings(
    db: Session,
    *,
    doctor_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    booking_date: date,
    slot_start_time: str,
    slot_end_time: str,
) -> list[QueueBooking]:
    stmt = (
        select(QueueBooking)
        .where(
            QueueBooking.doctor_id == doctor_id,
            QueueBooking.booking_date == booking_date,
            QueueBooking.slot_start_time == slot_start_time,
            QueueBooking.slot_end_time == slot_end_time,
        )
        .order_by(QueueBooking.queue_position.asc(), QueueBooking.token_number.asc())
    )
    if branch_id is not None:
        stmt = stmt.where(QueueBooking.branch_id == branch_id)
    else:
        stmt = stmt.where(QueueBooking.branch_id.is_(None))
    return list(db.scalars(stmt).all())


def _reindex_slot_queue(
    all_bookings: list[QueueBooking],
    *,
    ordered_waiting: list[QueueBooking],
    now: datetime,
) -> None:
    """Atomically re-index queue_position and recompute tentative/arrival times for active tokens.

    Ordering convention:
    1. Completed tokens (preserve completion/token order)
    2. Currently in-consultation token(s)
    3. Waiting tokens (`booked`, `checked_in`, `missed`) in `ordered_waiting` order
    Cancelled / no_show tokens are excluded from active sequence positions.
    """
    completed = sorted(
        [b for b in all_bookings if b.status == "completed"],
        key=lambda b: (b.completed_at or b.created_at, b.token_number),
    )
    in_consult = sorted(
        [b for b in all_bookings if b.status == "in_consultation"],
        key=lambda b: (b.queue_position, b.token_number),
    )
    today = today_ist()
    current_hhmm = now_ist_hhmm()
    completed_count = len(completed)
    combined = completed + in_consult + ordered_waiting
    for idx, token in enumerate(combined, start=1):
        changed = False
        if token.queue_position != idx:
            token.queue_position = idx
            changed = True
        if token.status in WAITING_STATUSES:
            token_current_hhmm = current_hhmm if token.booking_date == today else None
            is_mid_slot_today = (
                token_current_hhmm is not None
                and parse_hhmm_to_minutes(token_current_hhmm) > parse_hhmm_to_minutes(token.slot_start_time)
            )
            estimate_position = (idx - completed_count) if is_mid_slot_today else idx
            new_tentative, new_arrival = compute_tentative_and_arrival_times(
                token.slot_start_time,
                estimate_position,
                token.avg_consultation_minutes or 15,
                current_time_hhmm=token_current_hhmm,
            )
            if token.tentative_time != new_tentative:
                token.tentative_time = new_tentative
                changed = True
            if token.recommended_arrival_time != new_arrival:
                token.recommended_arrival_time = new_arrival
                changed = True
        if changed:
            token.updated_at = now


def _is_slot_past(
    target_date: date,
    slot_end_time: str,
    *,
    today: date | None = None,
    current_hhmm: str | None = None,
) -> bool:
    """Return True when the target date is in the past or today's slot end time has passed (IST)."""
    resolved_today = today if today is not None else today_ist()
    if target_date < resolved_today:
        return True
    if target_date > resolved_today:
        return False
    resolved_now = current_hhmm if current_hhmm is not None else now_ist_hhmm()
    return parse_hhmm_to_minutes(slot_end_time) <= parse_hhmm_to_minutes(resolved_now)


def get_clinic_doctor_availability_calendar(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id: str,
    branch_id_raw: str | None = None,
    days: int = STAFF_MAX_ADVANCE_BOOKING_DAYS,
) -> dict:
    """Return a day-by-day availability summary for a doctor/branch over the advance booking window."""
    horizon_days = max(1, min(int(days), STAFF_MAX_ADVANCE_BOOKING_DAYS))
    today = today_ist()
    max_date = today + timedelta(days=horizon_days)
    current_hhmm = now_ist_hhmm()

    doctor, selected_branch, scope_branch_id = _resolve_clinic_doctor_and_branch(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        doctor_id_raw=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=False,
    )

    avg_mins = (
        doctor.avg_consultation_minutes
        if (doctor.avg_consultation_minutes and doctor.avg_consultation_minutes > 0)
        else 15
    )
    all_slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    slots_by_dow: dict[str, list[ClinicDoctorSlot]] = {dow: [] for dow in VALID_DAYS}
    for slot in all_slots:
        if slot.day_of_week in slots_by_dow:
            slots_by_dow[slot.day_of_week].append(slot)

    # Pre-index unavailabilities within [today, max_date] for the resolved branch scope
    full_day_unavail_by_date: dict[date, ClinicDoctorUnavailability] = {}
    slot_unavail_by_date: dict[date, dict[uuid.UUID, ClinicDoctorUnavailability]] = {}
    for u in doctor.unavailabilities or []:
        if u.unavailable_date < today or u.unavailable_date > max_date:
            continue
        if scope_branch_id is not None:
            if u.branch_id != scope_branch_id:
                continue
        else:
            if u.branch_id is not None:
                continue
        if u.is_full_day:
            full_day_unavail_by_date[u.unavailable_date] = u
        elif u.slot_id is not None:
            slot_unavail_by_date.setdefault(u.unavailable_date, {})[u.slot_id] = u

    # Batch-fetch queue sessions for the 90-day window
    sessions_stmt = select(QueueSession).where(
        QueueSession.doctor_id == doctor.id,
        QueueSession.queue_date >= today,
        QueueSession.queue_date <= max_date,
    )
    if scope_branch_id is not None:
        sessions_stmt = sessions_stmt.where(QueueSession.branch_id == scope_branch_id)
    else:
        sessions_stmt = sessions_stmt.where(QueueSession.branch_id.is_(None))

    sessions_by_key: dict[tuple[date, str, str], QueueSession] = {
        (qs.queue_date, qs.slot_start_time, qs.slot_end_time): qs
        for qs in db.scalars(sessions_stmt).all()
    }

    # Batch-count active (capacity-consuming) bookings grouped by date + slot window
    booking_counts_stmt = (
        select(
            QueueBooking.booking_date,
            QueueBooking.slot_start_time,
            QueueBooking.slot_end_time,
            func.count(QueueBooking.id),
        )
        .where(
            QueueBooking.doctor_id == doctor.id,
            QueueBooking.booking_date >= today,
            QueueBooking.booking_date <= max_date,
            QueueBooking.status.notin_(ACTIVE_CAPACITY_EXCLUDED_STATUSES),
        )
        .group_by(
            QueueBooking.booking_date,
            QueueBooking.slot_start_time,
            QueueBooking.slot_end_time,
        )
    )
    if scope_branch_id is not None:
        booking_counts_stmt = booking_counts_stmt.where(QueueBooking.branch_id == scope_branch_id)
    else:
        booking_counts_stmt = booking_counts_stmt.where(QueueBooking.branch_id.is_(None))

    booking_counts_by_key: dict[tuple[date, str, str], int] = {
        (row[0], row[1], row[2]): int(row[3] or 0)
        for row in db.execute(booking_counts_stmt).all()
    }

    days_out: list[dict] = []
    available_days = 0
    full_days = 0
    leave_days = 0
    closed_days = 0
    no_opd_days = 0
    next_available_date: str | None = None

    for offset in range(horizon_days + 1):
        target_date = today + timedelta(days=offset)
        dow = VALID_DAYS[target_date.weekday()]
        day_slots = slots_by_dow.get(dow, [])
        full_day_u = full_day_unavail_by_date.get(target_date)
        slot_u_map = slot_unavail_by_date.get(target_date, {})

        total_slots = len(day_slots)
        if total_slots == 0:
            no_opd_days += 1
            days_out.append(
                {
                    "date": target_date.isoformat(),
                    "dayOfWeek": dow,
                    "offsetDays": offset,
                    "status": "no_opd",
                    "totalSlots": 0,
                    "bookableSlots": 0,
                    "openSlots": 0,
                    "fullSlots": 0,
                    "unavailableSlots": 0,
                    "closedSlots": 0,
                    "pastSlots": 0,
                    "totalSpots": 0,
                    "bookedCount": 0,
                    "remainingSpots": 0,
                    "unavailabilityReason": full_day_u.reason if full_day_u else None,
                }
            )
            continue

        open_slots = 0
        full_slots = 0
        unavailable_slots = 0
        closed_slots = 0
        past_slots = 0
        total_spots = 0
        booked_count = 0
        remaining_spots = 0
        first_slot_unavail_reason: str | None = None

        for slot in day_slots:
            slot_u = slot_u_map.get(slot.id)
            is_unavail = bool(full_day_u or slot_u)
            if is_unavail:
                unavailable_slots += 1
                if first_slot_unavail_reason is None and slot_u and slot_u.reason:
                    first_slot_unavail_reason = slot_u.reason
                continue

            qs = sessions_by_key.get((target_date, slot.start_time, slot.end_time))
            queue_status = qs.status if qs else "active"
            if queue_status in ("stopped", "ended"):
                closed_slots += 1
                continue

            is_past = _is_slot_past(
                target_date,
                slot.end_time,
                today=today,
                current_hhmm=current_hhmm if offset == 0 else None,
            )
            if is_past:
                past_slots += 1
                continue

            slot_capacity = compute_slot_capacity(slot.start_time, slot.end_time, avg_mins)
            slot_booked = booking_counts_by_key.get((target_date, slot.start_time, slot.end_time), 0)
            slot_remaining = max(0, slot_capacity - slot_booked)

            total_spots += slot_capacity
            booked_count += slot_booked
            remaining_spots += slot_remaining

            if slot_capacity > 0 and slot_booked >= slot_capacity:
                full_slots += 1
            else:
                open_slots += 1

        bookable_slots = open_slots + full_slots
        unavail_reason = full_day_u.reason if full_day_u else first_slot_unavail_reason

        if open_slots > 0:
            day_status = "available"
            available_days += 1
            if next_available_date is None:
                next_available_date = target_date.isoformat()
        elif full_slots > 0:
            day_status = "full"
            full_days += 1
        elif full_day_u is not None or unavailable_slots > 0:
            day_status = "leave"
            leave_days += 1
        elif closed_slots > 0:
            day_status = "closed"
            closed_days += 1
        else:
            day_status = "past"
            closed_days += 1

        days_out.append(
            {
                "date": target_date.isoformat(),
                "dayOfWeek": dow,
                "offsetDays": offset,
                "status": day_status,
                "totalSlots": total_slots,
                "bookableSlots": bookable_slots,
                "openSlots": open_slots,
                "fullSlots": full_slots,
                "unavailableSlots": unavailable_slots,
                "closedSlots": closed_slots,
                "pastSlots": past_slots,
                "totalSpots": total_spots,
                "bookedCount": booked_count,
                "remainingSpots": remaining_spots,
                "unavailabilityReason": unavail_reason,
            }
        )

    return {
        "doctor": {
            "id": str(doctor.id),
            "salutation": doctor.salutation,
            "fullName": doctor.full_name,
            "displayName": format_doctor(doctor),
            "specialization": doctor.specialization,
            "avgConsultationMinutes": avg_mins,
            "status": doctor.status,
        },
        "branch": {
            "id": str(selected_branch.id),
            "branchName": selected_branch.branch_name,
            "city": selected_branch.city,
        }
        if selected_branch
        else None,
        "bookingWindow": _build_staff_booking_window(today),
        "workingDays": [d for d in VALID_DAYS if slots_by_dow.get(d)],
        "summary": {
            "totalDays": len(days_out),
            "availableDays": available_days,
            "fullDays": full_days,
            "leaveDays": leave_days,
            "closedDays": closed_days,
            "noOpdDays": no_opd_days,
            "nextAvailableDate": next_available_date,
        },
        "days": days_out,
    }


def get_clinic_slot_queue(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id: str,
    date_raw: str | None = None,
    slot_id_raw: str | None = None,
    branch_id_raw: str | None = None,
) -> dict:
    target_date = _parse_date(date_raw)
    target_dow = VALID_DAYS[target_date.weekday()]
    doctor, selected_branch, scope_branch_id = _resolve_clinic_doctor_and_branch(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        doctor_id_raw=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=False,
    )

    avg_mins = (
        doctor.avg_consultation_minutes
        if (doctor.avg_consultation_minutes and doctor.avg_consultation_minutes > 0)
        else 15
    )
    all_slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    day_slots = [s for s in all_slots if s.day_of_week == target_dow]

    # Unavailabilities for this date
    day_unavails = [
        u
        for u in (doctor.unavailabilities or [])
        if u.unavailable_date == target_date
        and (u.branch_id == scope_branch_id if scope_branch_id is not None else u.branch_id is None)
    ]
    full_day_u = next((u for u in day_unavails if u.is_full_day), None)
    slot_unavail_map = {u.slot_id: u for u in day_unavails if not u.is_full_day and u.slot_id}

    # Fetch all bookings & queue sessions for this doctor/branch/date
    day_bookings_stmt = (
        select(QueueBooking)
        .options(joinedload(QueueBooking.room))
        .where(
            QueueBooking.doctor_id == doctor.id,
            QueueBooking.booking_date == target_date,
        )
    )
    day_sessions_stmt = (
        select(QueueSession)
        .options(joinedload(QueueSession.room))
        .where(
            QueueSession.doctor_id == doctor.id,
            QueueSession.queue_date == target_date,
        )
    )
    if scope_branch_id is not None:
        day_bookings_stmt = day_bookings_stmt.where(QueueBooking.branch_id == scope_branch_id)
        day_sessions_stmt = day_sessions_stmt.where(QueueSession.branch_id == scope_branch_id)
    else:
        day_bookings_stmt = day_bookings_stmt.where(QueueBooking.branch_id.is_(None))
        day_sessions_stmt = day_sessions_stmt.where(QueueSession.branch_id.is_(None))

    day_bookings = list(db.scalars(day_bookings_stmt).all())
    day_sessions = list(db.scalars(day_sessions_stmt).all())
    sessions_by_key = {(qs.slot_start_time, qs.slot_end_time): qs for qs in day_sessions}
    available_rooms_out = [
        _serialize_room_brief(r)
        for r in _list_active_branch_rooms(db, clinic_id=clinic.id, branch_id=scope_branch_id)
    ]

    bookings_by_slot_key: dict[tuple[str, str], list[QueueBooking]] = {}
    for b in day_bookings:
        bookings_by_slot_key.setdefault((b.slot_start_time, b.slot_end_time), []).append(b)

    today = today_ist()
    current_hhmm = now_ist_hhmm()

    available_slots_out: list[dict] = []
    slot_by_id: dict[str, ClinicDoctorSlot] = {}
    for s in day_slots:
        key = (s.start_time, s.end_time)
        slot_b = bookings_by_slot_key.get(key, [])
        active_b = [b for b in slot_b if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES]
        in_consult_b = [b for b in slot_b if b.status == "in_consultation"]
        waiting_b = [b for b in slot_b if b.status in WAITING_STATUSES]
        completed_b = [b for b in slot_b if b.status == "completed"]
        qs = sessions_by_key.get(key)
        slot_u = slot_unavail_map.get(s.id)
        total_spots = compute_slot_capacity(s.start_time, s.end_time, avg_mins)
        effective_room = _resolve_effective_session_room(s, qs)
        win_state = _slot_window_state_for_date(
            s.start_time,
            s.end_time,
            target_date=target_date,
            today=today,
            current_hhmm=current_hhmm,
        )
        is_past = _is_slot_past(target_date, s.end_time, today=today, current_hhmm=current_hhmm)
        is_overtime = bool(win_state == "ended" and (in_consult_b or waiting_b))
        ob_state = resolve_slot_online_booking_state(s, qs)
        slot_id_str = str(s.id)
        slot_by_id[slot_id_str] = s
        available_slots_out.append(
            {
                "id": slot_id_str,
                "dayOfWeek": s.day_of_week,
                "startTime": s.start_time,
                "endTime": s.end_time,
                "label": s.label,
                "windowState": win_state,
                "isOvertime": is_overtime,
                "roomId": str(effective_room.id) if effective_room else None,
                "roomName": effective_room.room_name if effective_room else None,
                "roomCode": effective_room.room_code if effective_room else None,
                "room": _serialize_room_brief(effective_room),
                "totalSpots": total_spots,
                "bookedCount": len(active_b),
                "inConsultationCount": len(in_consult_b),
                "waitingCount": len(waiting_b),
                "completedCount": len(completed_b),
                "queueStatus": qs.status if qs else "active",
                "queueStatusReason": qs.status_reason if qs else None,
                "isPast": is_past,
                "isUnavailable": bool(full_day_u or slot_u),
                "unavailabilityReason": (
                    full_day_u.reason if full_day_u else (slot_u.reason if slot_u else None)
                ),
                **ob_state,
            }
        )

    selected_slot: ClinicDoctorSlot | None = None
    if slot_id_raw and slot_id_raw.strip():
        s_uuid = _parse_uuid(slot_id_raw, "slot")
        selected_slot = next((s for s in day_slots if s.id == s_uuid), None)
    elif day_slots:
        def _is_operational(item: dict) -> bool:
            return (
                not item["isUnavailable"]
                and item["queueStatus"] not in ("stopped", "ended")
            )

        preferred_summary = (
            next((item for item in available_slots_out if item["windowState"] == "live" and _is_operational(item)), None)
            or next((item for item in available_slots_out if item["windowState"] == "live"), None)
            or next((item for item in available_slots_out if item["windowState"] == "upcoming" and _is_operational(item)), None)
            or next((item for item in available_slots_out if item["windowState"] == "upcoming"), None)
            or next((item for item in available_slots_out if item["isOvertime"] and item["inConsultationCount"] > 0), None)
            or next((item for item in available_slots_out if item["isOvertime"]), None)
        )
        selected_slot = slot_by_id[preferred_summary["id"]] if preferred_summary else day_slots[0]

    if selected_slot is None:
        return {
            "doctor": {
                "id": str(doctor.id),
                "salutation": doctor.salutation,
                "fullName": doctor.full_name,
                "displayName": format_doctor(doctor),
                "specialization": doctor.specialization,
                "avgConsultationMinutes": avg_mins,
                "status": doctor.status,
            },
            "branch": {
                "id": str(selected_branch.id),
                "branchName": selected_branch.branch_name,
                "city": selected_branch.city,
            }
            if selected_branch
            else None,
            "date": target_date.isoformat(),
            "dayOfWeek": target_dow,
            "bookingWindow": _build_staff_booking_window(),
            "availableSlots": available_slots_out,
            "availableRooms": available_rooms_out,
            "selectedSlot": None,
            "session": serialize_queue_session(
                None,
                early_start_buffer_minutes=resolve_early_start_buffer_minutes(clinic),
            ),
            "capacity": {
                "totalSpots": 0,
                "activeCount": 0,
                "overbookedCount": 0,
                "remainingSpots": 0,
                "isFull": False,
                "waitingCount": 0,
                "arrivedCount": 0,
                "inConsultationCount": 0,
                "completedCount": 0,
                "missedCount": 0,
                "cancelledCount": 0,
            },
            "currentlyServing": None,
            "nextUp": None,
            "tokens": [],
        }

    key = (selected_slot.start_time, selected_slot.end_time)
    slot_session = sessions_by_key.get(key)
    slot_tokens = bookings_by_slot_key.get(key, [])

    in_consult = sorted(
        [b for b in slot_tokens if b.status == "in_consultation"],
        key=lambda b: (b.queue_position, b.token_number),
    )
    waiting = sorted(
        [b for b in slot_tokens if b.status in WAITING_STATUSES],
        key=lambda b: (b.queue_position, b.token_number),
    )
    completed = sorted(
        [b for b in slot_tokens if b.status == "completed"],
        key=lambda b: (b.completed_at or b.created_at, b.token_number),
    )
    cancelled = sorted(
        [b for b in slot_tokens if b.status in ("cancelled", "no_show")],
        key=lambda b: (b.cancelled_at or b.created_at, b.token_number),
    )

    waiting_pos_map = {b.id: idx for idx, b in enumerate(waiting, start=1)}

    ordered_all = in_consult + waiting + completed + cancelled
    serialized_tokens = [
        serialize_clinic_queue_token(b, waiting_position=waiting_pos_map.get(b.id))
        for b in ordered_all
    ]

    total_spots = compute_slot_capacity(selected_slot.start_time, selected_slot.end_time, avg_mins)
    active_non_cancelled = [b for b in slot_tokens if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES]
    overbooked_count = sum(1 for b in active_non_cancelled if b.is_overbooked)
    remaining_spots = max(0, total_spots - len(active_non_cancelled))

    currently_serving = (
        serialize_clinic_queue_token(in_consult[0], waiting_position=None)
        if in_consult
        else None
    )
    next_up_booking = select_next_up_waiting_token(waiting)
    next_up = (
        serialize_clinic_queue_token(
            next_up_booking,
            waiting_position=waiting_pos_map.get(next_up_booking.id),
        )
        if next_up_booking is not None
        else None
    )
    selected_slot_summary = next(
        (item for item in available_slots_out if item["id"] == str(selected_slot.id)),
        None,
    )

    return {
        "doctor": {
            "id": str(doctor.id),
            "salutation": doctor.salutation,
            "fullName": doctor.full_name,
            "displayName": format_doctor(doctor),
            "specialization": doctor.specialization,
            "avgConsultationMinutes": avg_mins,
            "status": doctor.status,
        },
        "branch": {
            "id": str(selected_branch.id),
            "branchName": selected_branch.branch_name,
            "city": selected_branch.city,
        }
        if selected_branch
        else None,
        "date": target_date.isoformat(),
        "dayOfWeek": target_dow,
        "bookingWindow": _build_staff_booking_window(),
        "availableSlots": available_slots_out,
        "availableRooms": available_rooms_out,
        "selectedSlot": selected_slot_summary,
        "session": serialize_queue_session(
            slot_session,
            default_room=selected_slot.room if slot_session is None else None,
            slot=selected_slot,
            has_consultation_activity=bool(in_consult or completed),
            queue_date=target_date,
            slot_start_time=selected_slot.start_time,
            early_start_buffer_minutes=resolve_early_start_buffer_minutes(clinic),
        ),
        "capacity": {
            "totalSpots": total_spots,
            "activeCount": len(active_non_cancelled),
            "overbookedCount": overbooked_count,
            "remainingSpots": remaining_spots,
            "isFull": total_spots > 0 and len(active_non_cancelled) >= total_spots,
            "waitingCount": len(waiting),
            "arrivedCount": sum(1 for b in waiting if b.status == "checked_in"),
            "inConsultationCount": len(in_consult),
            "completedCount": len(completed),
            "missedCount": sum(1 for b in waiting if b.status == "missed"),
            "cancelledCount": len(cancelled),
        },
        "currentlyServing": currently_serving,
        "nextUp": next_up,
        "tokens": serialized_tokens,
    }


def lookup_clinic_patient_by_phone(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    phone_raw: str,
) -> dict:
    """Look up a returning patient by exact normalized mobile number within clinic (or branch) scope."""
    try:
        clean_phone = normalize_phone(phone_raw)
    except Exception as exc:
        raise ClinicQueueError(
            getattr(exc, "detail", {}).get("error", "Please enter a valid mobile number.")
            if hasattr(exc, "detail") and isinstance(exc.detail, dict)
            else "Please enter a valid mobile number.",
            code="INVALID_PHONE",
            status_code=400,
        )

    stmt = (
        select(QueueBooking)
        .where(
            QueueBooking.clinic_id == clinic.id,
            QueueBooking.patient_phone == clean_phone,
        )
        .order_by(QueueBooking.booking_date.desc(), QueueBooking.created_at.desc())
    )
    if scoped_branch is not None:
        stmt = stmt.where(QueueBooking.branch_id == scoped_branch.id)

    bookings = list(db.scalars(stmt).all())
    if not bookings:
        return {
            "found": False,
            "phone": clean_phone,
            "patient": None,
        }

    full_name: str | None = None
    email: str | None = None
    age: int | None = None
    gender: str | None = None

    for b in bookings:
        if full_name is None and b.patient_name and b.patient_name.strip():
            full_name = b.patient_name.strip()
        if email is None and b.patient_email and b.patient_email.strip():
            email = b.patient_email.strip()
        if age is None and b.patient_age is not None:
            age = b.patient_age
        if gender is None and b.patient_gender and b.patient_gender.strip():
            gender = b.patient_gender.strip()
        if full_name is not None and email is not None and age is not None and gender is not None:
            break

    if full_name is None or email is None or age is None or gender is None:
        patient_account = db.scalar(
            select(PatientAccount).where(PatientAccount.phone == clean_phone)
        )
        if patient_account is not None:
            if full_name is None and patient_account.full_name and patient_account.full_name.strip():
                full_name = patient_account.full_name.strip()
            if email is None and patient_account.email and patient_account.email.strip():
                email = patient_account.email.strip()
            if age is None and patient_account.age is not None:
                age = patient_account.age
            if gender is None and patient_account.gender and patient_account.gender.strip():
                gender = patient_account.gender.strip()

    latest_booking = bookings[0]
    return {
        "found": True,
        "phone": clean_phone,
        "patient": {
            "fullName": full_name or "",
            "phone": clean_phone,
            "email": email,
            "age": age,
            "gender": gender,
            "visitCount": len(bookings),
            "lastVisitDate": latest_booking.booking_date.isoformat() if latest_booking.booking_date else None,
        },
    }


def lookup_doctor_patient_by_phone(
    db: Session,
    *,
    allowed_doctor_ids: list[uuid.UUID],
    phone_raw: str,
) -> dict:
    """Look up a returning patient by exact normalized mobile number strictly within a doctor's own bookings."""
    try:
        clean_phone = normalize_phone(phone_raw)
    except Exception as exc:
        raise ClinicQueueError(
            getattr(exc, "detail", {}).get("error", "Please enter a valid mobile number.")
            if hasattr(exc, "detail") and isinstance(exc.detail, dict)
            else "Please enter a valid mobile number.",
            code="INVALID_PHONE",
            status_code=400,
        )

    if not allowed_doctor_ids:
        return {
            "found": False,
            "phone": clean_phone,
            "patient": None,
        }

    stmt = (
        select(QueueBooking)
        .where(
            QueueBooking.doctor_id.in_(allowed_doctor_ids),
            QueueBooking.patient_phone == clean_phone,
        )
        .order_by(QueueBooking.booking_date.desc(), QueueBooking.created_at.desc())
    )
    bookings = list(db.scalars(stmt).all())
    if not bookings:
        return {
            "found": False,
            "phone": clean_phone,
            "patient": None,
        }

    full_name: str | None = None
    email: str | None = None
    age: int | None = None
    gender: str | None = None

    for b in bookings:
        if full_name is None and b.patient_name and b.patient_name.strip():
            full_name = b.patient_name.strip()
        if email is None and b.patient_email and b.patient_email.strip():
            email = b.patient_email.strip()
        if age is None and b.patient_age is not None:
            age = b.patient_age
        if gender is None and b.patient_gender and b.patient_gender.strip():
            gender = b.patient_gender.strip()
        if full_name is not None and email is not None and age is not None and gender is not None:
            break

    if full_name is None or email is None or age is None or gender is None:
        patient_account = db.scalar(
            select(PatientAccount).where(PatientAccount.phone == clean_phone)
        )
        if patient_account is not None:
            if full_name is None and patient_account.full_name and patient_account.full_name.strip():
                full_name = patient_account.full_name.strip()
            if email is None and patient_account.email and patient_account.email.strip():
                email = patient_account.email.strip()
            if age is None and patient_account.age is not None:
                age = patient_account.age
            if gender is None and patient_account.gender and patient_account.gender.strip():
                gender = patient_account.gender.strip()

    latest_booking = bookings[0]
    return {
        "found": True,
        "phone": clean_phone,
        "patient": {
            "fullName": full_name or "",
            "phone": clean_phone,
            "email": email,
            "age": age,
            "gender": gender,
            "visitCount": len(bookings),
            "lastVisitDate": latest_booking.booking_date.isoformat() if latest_booking.booking_date else None,
        },
    }


def create_manual_queue_token(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id: str,
    branch_id_raw: str | None,
    booking_date_raw: str,
    slot_id_raw: str,
    booking_source: str,
    patient_name_raw: str,
    patient_phone_raw: str,
    patient_email_raw: str | None = None,
    patient_age: int | None = None,
    patient_gender: str | None = None,
    notes: str | None = None,
    mark_arrived: bool = False,
    confirm_overbook: bool = False,
    overbook_reason: str | None = None,
) -> dict:
    booking_lock = compute_clinic_booking_lock(db, clinic)
    if booking_lock["bookingLocked"]:
        raise ClinicQueueError(
            booking_lock["message"] or TRIAL_EXPIRED_BOOKING_MESSAGE,
            code=booking_lock["code"] or "BOOKING_LOCKED",
            status_code=403,
        )
    if booking_source not in ("phone", "walk_in"):
        raise ClinicQueueError(
            "Manual registration source must be 'phone' or 'walk_in'.",
            code="INVALID_BOOKING_SOURCE",
            status_code=400,
        )

    target_date = _parse_date(booking_date_raw)
    today = today_ist()
    max_booking_date = today + timedelta(days=STAFF_MAX_ADVANCE_BOOKING_DAYS)
    if target_date < today:
        raise ClinicQueueError(
            f"Cannot book appointments in the past ({target_date.isoformat()}). Select today or a future date up to {max_booking_date.isoformat()}.",
            code="PAST_BOOKING_DATE",
            status_code=400,
        )
    if target_date > max_booking_date:
        raise ClinicQueueError(
            f"Advance bookings can only be made up to 3 months ahead ({today.isoformat()} to {max_booking_date.isoformat()}, max {STAFF_MAX_ADVANCE_BOOKING_DAYS} days).",
            code="BOOKING_HORIZON_EXCEEDED",
            status_code=400,
            extra={
                "minDate": today.isoformat(),
                "maxDate": max_booking_date.isoformat(),
                "maxAdvanceDays": STAFF_MAX_ADVANCE_BOOKING_DAYS,
            },
        )
    target_dow = VALID_DAYS[target_date.weekday()]
    s_uuid = _parse_uuid(slot_id_raw, "slot")

    clean_name = (patient_name_raw or "").strip()
    if len(clean_name) < 2:
        raise ClinicQueueError(
            "Patient full name is required (at least 2 characters).",
            code="PATIENT_NAME_REQUIRED",
            status_code=400,
        )
    try:
        clean_phone = normalize_phone(patient_phone_raw)
    except Exception as exc:
        raise ClinicQueueError(
            getattr(exc, "detail", {}).get("error", "Please enter a valid mobile number.")
            if hasattr(exc, "detail") and isinstance(exc.detail, dict)
            else "Please enter a valid mobile number.",
            code="INVALID_PHONE",
            status_code=400,
        )
    try:
        clean_email = normalize_email(patient_email_raw)
    except Exception as exc:
        raise ClinicQueueError(
            getattr(exc, "detail", {}).get("error", "Please enter a valid email address.")
            if hasattr(exc, "detail") and isinstance(exc.detail, dict)
            else "Please enter a valid email address.",
            code="INVALID_EMAIL",
            status_code=400,
        )

    doctor, _branch, scope_branch_id = _resolve_clinic_doctor_and_branch(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        doctor_id_raw=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=True,
    )

    slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    slot = next((s for s in slots if s.id == s_uuid), None)
    if slot is None:
        raise ClinicQueueError(
            "Selected time slot was not found for this doctor and clinic.",
            code="SLOT_NOT_FOUND",
            status_code=404,
        )
    if slot.day_of_week != target_dow:
        raise ClinicQueueError(
            f"Selected slot is for {slot.day_of_week}, which does not match {target_date.isoformat()} ({target_dow}).",
            code="SLOT_DAY_MISMATCH",
            status_code=400,
        )

    if _is_slot_past(target_date, slot.end_time, today=today):
        raise ClinicQueueError(
            "This time slot has already ended for today. Please select an upcoming slot or date.",
            code="SLOT_PAST",
            status_code=400,
        )

    day_unavails = [
        u
        for u in (doctor.unavailabilities or [])
        if u.unavailable_date == target_date
        and (u.branch_id == scope_branch_id if scope_branch_id is not None else u.branch_id is None)
    ]
    full_day_u = next((u for u in day_unavails if u.is_full_day), None)
    if full_day_u is not None:
        reason_suffix = f" ({full_day_u.reason})" if full_day_u.reason else ""
        raise ClinicQueueError(
            f"{doctor.full_name} is marked unavailable for the full day on {target_date.isoformat()}{reason_suffix}.",
            code="DOCTOR_UNAVAILABLE",
            status_code=409,
        )
    slot_u = next((u for u in day_unavails if not u.is_full_day and u.slot_id == slot.id), None)
    if slot_u is not None:
        reason_suffix = f" ({slot_u.reason})" if slot_u.reason else ""
        raise ClinicQueueError(
            f"{doctor.full_name} is marked unavailable for this slot on {target_date.isoformat()}{reason_suffix}.",
            code="DOCTOR_UNAVAILABLE",
            status_code=409,
        )

    slot_session = _fetch_queue_session(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        queue_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    if slot_session is not None and slot_session.status in ("stopped", "ended"):
        reason_suffix = f" Reason: {slot_session.status_reason}" if slot_session.status_reason else ""
        raise ClinicQueueError(
            f"Cannot issue new tokens because this queue is {slot_session.status}.{reason_suffix}",
            code=f"QUEUE_{slot_session.status.upper()}",
            status_code=409,
        )

    existing_bookings = _fetch_slot_bookings(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    active_bookings = [b for b in existing_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES]

    duplicate = next((b for b in active_bookings if b.patient_phone == clean_phone), None)
    if duplicate is not None:
        raise ClinicQueueError(
            f"Token {duplicate.token_code} is already registered for {clean_phone} in this slot.",
            code="DUPLICATE_BOOKING",
            status_code=409,
        )

    avg_mins = (
        doctor.avg_consultation_minutes
        if (doctor.avg_consultation_minutes and doctor.avg_consultation_minutes > 0)
        else 15
    )
    total_spots = compute_slot_capacity(slot.start_time, slot.end_time, avg_mins)
    is_at_capacity = total_spots > 0 and len(active_bookings) >= total_spots

    if is_at_capacity and not confirm_overbook:
        raise ClinicQueueError(
            f"This slot has reached its calculated capacity ({len(active_bookings)}/{total_spots} spots). Confirm capacity override to still issue a token.",
            code="SLOT_CAPACITY_REACHED",
            status_code=409,
            extra={
                "requiresOverbookConfirm": True,
                "totalSpots": total_spots,
                "bookedSpots": len(active_bookings),
            },
        )

    now = utcnow()
    effective_mark_arrived = bool(mark_arrived and target_date == today)
    initial_status = "checked_in" if effective_mark_arrived else "booked"
    effective_room = _resolve_effective_session_room(slot, slot_session)
    next_token_number, token_code = allocate_next_token(
        db,
        clinic_id=clinic.id,
        branch_id=scope_branch_id,
        room=effective_room,
        booking_date=target_date,
    )
    next_queue_position = max((b.queue_position for b in active_bookings), default=0) + 1
    current_hhmm = now_ist_hhmm() if target_date == today else None
    is_mid_slot_today = (
        current_hhmm is not None
        and parse_hhmm_to_minutes(current_hhmm) > parse_hhmm_to_minutes(slot.start_time)
    )
    if is_mid_slot_today:
        active_ahead = sum(1 for b in active_bookings if b.status in ACTIVE_QUEUE_STATUSES)
        estimate_position = active_ahead + 1
    else:
        estimate_position = next_queue_position
    tentative_time, recommended_arrival_time = compute_tentative_and_arrival_times(
        slot.start_time,
        estimate_position,
        avg_mins,
        current_time_hhmm=current_hhmm,
    )

    booking = QueueBooking(
        clinic_id=clinic.id,
        branch_id=scope_branch_id,
        doctor_id=doctor.id,
        slot_id=slot.id,
        room_id=effective_room.id if effective_room else None,
        room_name=effective_room.room_name if effective_room else None,
        patient_id=None,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
        slot_label=slot.label,
        token_number=next_token_number,
        token_code=token_code,
        queue_position=next_queue_position,
        booking_source=booking_source,
        patient_name=clean_name[:160],
        patient_phone=clean_phone,
        patient_email=clean_email,
        patient_age=patient_age,
        patient_gender=(patient_gender.strip()[:24] if patient_gender and patient_gender.strip() else None),
        notes=(notes.strip()[:500] if notes and notes.strip() else None),
        avg_consultation_minutes=avg_mins,
        tentative_time=tentative_time,
        recommended_arrival_time=recommended_arrival_time,
        status=initial_status,
        checked_in_at=now if effective_mark_arrived else None,
        is_overbooked=bool(is_at_capacity and confirm_overbook),
        overbook_reason=(
            (overbook_reason.strip()[:255] if overbook_reason and overbook_reason.strip() else "Staff capacity override")
            if (is_at_capacity and confirm_overbook)
            else None
        ),
    )
    db.add(booking)
    db.flush()

    # Keep waiting sequence cleanly indexed
    all_slot_bookings = existing_bookings + [booking]
    ordered_waiting = sorted(
        [b for b in all_slot_bookings if b.status in WAITING_STATUSES],
        key=lambda b: (b.queue_position, b.token_number),
    )
    _reindex_slot_queue(all_slot_bookings, ordered_waiting=ordered_waiting, now=now)
    linked_patient = db.scalar(select(PatientAccount).where(PatientAccount.phone == booking.patient_phone))
    if linked_patient is not None and clean_email and not (linked_patient.email and linked_patient.email.strip()):
        linked_patient.email = clean_email
        linked_patient.updated_at = now
    notify_clinic_appointment_booked(
        db,
        booking,
        doctor_name=format_doctor(doctor),
        branch_name=_branch.branch_name if _branch else None,
    )
    db.commit()
    db.refresh(booking)

    patient_email = _resolve_booking_patient_email(db, booking, linked_patient=linked_patient)
    slot_time_display = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
    branch_label = _branch.branch_name if _branch else "Main Clinic"
    doctor_display = format_doctor(doctor)
    clinic_notify_email = (_branch.email if _branch and _branch.email else None) or clinic.email
    clinic_notify_phone = (_branch.phone if _branch and _branch.phone else None) or clinic.phone

    # Only primitive values cross the thread boundary; deliveries own their sessions.
    enqueue_template_notifications(
        [
            dict(
                template_key="appointment_booked_patient",
                email_variables={"check_in_qr_payload": qr_payload(booking.check_in_code)},
                owner_type="patient",
                owner_name=booking.patient_name,
                to_email=patient_email,
                to_phone=booking.patient_phone,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": booking.patient_name,
                    "token_code": booking.token_code,
                    "doctor_name": doctor_display,
                    "clinic_name": clinic.clinic_name,
                    "branch_name": branch_label,
                    "booking_date": booking.booking_date.isoformat(),
                    "slot_time": slot_time_display,
                    "tentative_time": format_hhmm_12h(booking.tentative_time),
                    "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                    "portal_url": build_portal_url("/my-tokens"),
                },
            ),
            dict(
                template_key="appointment_booked_clinic",
                owner_type="clinic",
                owner_name=clinic.clinic_name,
                to_email=clinic_notify_email,
                to_phone=clinic_notify_phone,
                clinic_id=str(clinic.id),
                variables={
                    "clinic_name": clinic.clinic_name,
                    "branch_name": branch_label,
                    "doctor_name": doctor_display,
                    "patient_name": booking.patient_name,
                    "patient_phone": booking.patient_phone,
                    "token_code": booking.token_code,
                    "booking_date": booking.booking_date.isoformat(),
                    "slot_time": slot_time_display,
                    "tentative_time": format_hhmm_12h(booking.tentative_time),
                    "booking_source": BOOKING_SOURCE_LABELS.get(booking.booking_source, "Manual Booking"),
                    "portal_url": build_portal_url("/clinic-portal/queue"),
                },
            ),
        ]
    )

    waiting_pos = next((i for i, b in enumerate(ordered_waiting, start=1) if b.id == booking.id), None)
    return serialize_clinic_queue_token(booking, waiting_position=waiting_pos)


def update_queue_token_action(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    booking_id: str,
    action: str,
    target_position: int | None = None,
    reason: str | None = None,
    priority_override: bool = False,
    actor_label: str | None = None,
) -> dict:
    b_uuid = _parse_uuid(booking_id, "booking")
    booking = db.scalar(
        select(QueueBooking).where(
            QueueBooking.id == b_uuid,
            QueueBooking.clinic_id == clinic.id,
        )
    )
    if booking is None:
        raise ClinicQueueError("Queue token not found.", code="TOKEN_NOT_FOUND", status_code=404)

    if scoped_branch is not None and booking.branch_id != scoped_branch.id:
        raise ClinicQueueError(
            "You do not have permission to manage tokens for another clinic branch.",
            code="BRANCH_FORBIDDEN",
            status_code=403,
        )

    # Lock doctor row to serialize concurrent queue mutations
    db.scalar(
        select(ClinicDoctor.id)
        .where(ClinicDoctor.id == booking.doctor_id)
        .with_for_update()
    )
    db.refresh(booking)

    all_bookings = _fetch_slot_bookings(
        db,
        doctor_id=booking.doctor_id,
        branch_id=booking.branch_id,
        booking_date=booking.booking_date,
        slot_start_time=booking.slot_start_time,
        slot_end_time=booking.slot_end_time,
    )
    now = utcnow()
    clean_reason = reason.strip()[:255] if reason and reason.strip() else None

    if (
        action in ("arrived", "start_consultation", "complete", "missed", "late_insert")
        and booking.booking_date > today_ist()
    ):
        raise ClinicQueueError(
            f"Live queue actions are only available on the OPD date. This token is scheduled for {booking.booking_date.isoformat()}.",
            code="FUTURE_DATE_ACTION_NOT_ALLOWED",
            status_code=400,
        )

    requires_active_session = action in ("start_consultation", "missed", "late_insert") or (
        action == "complete" and booking.status != "in_consultation"
    )
    if requires_active_session:
        slot_session = _fetch_queue_session(
            db,
            doctor_id=booking.doctor_id,
            branch_id=booking.branch_id,
            queue_date=booking.booking_date,
            slot_start_time=booking.slot_start_time,
            slot_end_time=booking.slot_end_time,
        )
        has_consultation_activity = any(
            b.status in ("in_consultation", "completed") for b in all_bookings
        )
        if slot_session is None or (
            slot_session.status == "active"
            and slot_session.started_at is None
            and not has_consultation_activity
        ):
            raise ClinicQueueError(
                "Queue is not started yet. Start the queue before calling patients in, marking missed, or inserting late arrivals.",
                code="QUEUE_NOT_ACTIVE",
                status_code=400,
            )
        if slot_session.status == "paused":
            raise ClinicQueueError(
                "Queue is paused. Resume the queue before calling patients in, marking missed, or inserting late arrivals.",
                code="QUEUE_NOT_ACTIVE",
                status_code=400,
            )
        if slot_session.status == "stopped":
            raise ClinicQueueError(
                "Queue is stopped. Resume the queue before calling patients in, marking missed, or inserting late arrivals.",
                code="QUEUE_NOT_ACTIVE",
                status_code=400,
            )
        if slot_session.status == "ended":
            raise ClinicQueueError(
                "Queue has ended. Live queue progression actions are no longer available for this slot.",
                code="QUEUE_NOT_ACTIVE",
                status_code=400,
            )

    if action == "arrived":
        if booking.status not in ("booked", "missed"):
            raise ClinicQueueError(
                f"Cannot mark token as Arrived from status '{booking.status}'.",
                code="INVALID_TRANSITION",
                status_code=400,
            )
        booking.status = "checked_in"
        booking.checked_in_at = booking.checked_in_at or now
        booking.updated_at = now
        message = f"Token {booking.token_code} marked as Arrived."

    elif action == "start_consultation":
        if booking.status in ("booked", "missed"):
            raise ClinicQueueError(
                "Patient must be checked in before starting consultation.",
                code="CHECK_IN_REQUIRED",
                status_code=400,
            )
        if booking.status != "checked_in":
            raise ClinicQueueError(
                f"Cannot start consultation from status '{booking.status}'.",
                code="INVALID_TRANSITION",
                status_code=400,
            )
        already_in = next(
            (b for b in all_bookings if b.status == "in_consultation" and b.id != booking.id),
            None,
        )
        if already_in is not None:
            raise ClinicQueueError(
                f"Token {already_in.token_code} ({already_in.patient_name}) is currently in consultation. Complete their consultation first.",
                code="CONSULTATION_ALREADY_IN_PROGRESS",
                status_code=409,
            )
        earliest_arrived = _earliest_arrived_waiting_token(all_bookings)
        is_out_of_sequence = earliest_arrived is not None and earliest_arrived.id != booking.id
        if is_out_of_sequence:
            if not priority_override:
                raise ClinicQueueError(
                    f"Token {earliest_arrived.token_code} ({earliest_arrived.patient_name}) is earlier in the queue and has already arrived. Call {earliest_arrived.token_code} in first.",
                    code="OUT_OF_SEQUENCE_TOKEN",
                    status_code=409,
                )
            if not clean_reason or len(clean_reason) < 3:
                raise ClinicQueueError(
                    "A brief clinical reason (at least 3 characters) is required for a priority call-in override.",
                    code="PRIORITY_REASON_REQUIRED",
                    status_code=400,
                )
        booking.status = "in_consultation"
        booking.checked_in_at = booking.checked_in_at or now
        booking.called_at = now
        booking.consultation_started_at = now
        if is_out_of_sequence and priority_override:
            clean_actor = actor_label.strip()[:160] if actor_label and actor_label.strip() else "Clinic Staff"
            booking.is_priority_override = True
            booking.priority_override_reason = clean_reason
            booking.priority_override_by = clean_actor
            booking.priority_override_at = now
        booking.updated_at = now
        # Ensure the slot's queue session is marked as started when consultations begin
        slot_session_for_start = _fetch_queue_session(
            db,
            doctor_id=booking.doctor_id,
            branch_id=booking.branch_id,
            queue_date=booking.booking_date,
            slot_start_time=booking.slot_start_time,
            slot_end_time=booking.slot_end_time,
        )
        if slot_session_for_start is None:
            slot_session_for_start = QueueSession(
                clinic_id=clinic.id,
                branch_id=booking.branch_id,
                doctor_id=booking.doctor_id,
                slot_id=booking.slot_id,
                room_id=booking.room_id,
                queue_date=booking.booking_date,
                slot_start_time=booking.slot_start_time,
                slot_end_time=booking.slot_end_time,
                slot_label=booking.slot_label,
                status="active",
                started_at=now,
            )
            db.add(slot_session_for_start)
        elif slot_session_for_start.started_at is None:
            slot_session_for_start.started_at = now
            slot_session_for_start.updated_at = now
        ordered_waiting = sorted(
            [b for b in all_bookings if b.status in WAITING_STATUSES and b.id != booking.id],
            key=lambda b: (b.queue_position, b.token_number),
        )
        _reindex_slot_queue(all_bookings, ordered_waiting=ordered_waiting, now=now)
        message = (
            f"Token {booking.token_code} called in via priority override."
            if is_out_of_sequence and priority_override
            else f"Token {booking.token_code} is now in consultation."
        )

    elif action == "complete":
        if booking.status in ("booked", "missed"):
            raise ClinicQueueError(
                "Patient must be checked in before completing consultation.",
                code="CHECK_IN_REQUIRED",
                status_code=400,
            )
        if booking.status not in ("in_consultation", "checked_in"):
            raise ClinicQueueError(
                f"Cannot complete consultation from status '{booking.status}'.",
                code="INVALID_TRANSITION",
                status_code=400,
            )
        if booking.checked_in_at is None:
            raise ClinicQueueError(
                "Patient must be checked in before completing consultation.",
                code="CHECK_IN_REQUIRED",
                status_code=400,
            )
        if booking.status == "checked_in":
            already_in = next(
                (b for b in all_bookings if b.status == "in_consultation" and b.id != booking.id),
                None,
            )
            if already_in is not None:
                raise ClinicQueueError(
                    f"Token {already_in.token_code} ({already_in.patient_name}) is currently in consultation. Complete their consultation first.",
                    code="CONSULTATION_ALREADY_IN_PROGRESS",
                    status_code=409,
                )
            earliest_arrived = _earliest_arrived_waiting_token(all_bookings)
            if earliest_arrived is not None and earliest_arrived.id != booking.id:
                raise ClinicQueueError(
                    f"Token {earliest_arrived.token_code} ({earliest_arrived.patient_name}) is earlier in the queue and has already arrived. Call {earliest_arrived.token_code} in first.",
                    code="OUT_OF_SEQUENCE_TOKEN",
                    status_code=409,
                )
        booking.status = "completed"
        booking.consultation_started_at = booking.consultation_started_at or booking.called_at or now
        booking.called_at = booking.called_at or now
        booking.completed_at = now
        booking.updated_at = now
        ordered_waiting = sorted(
            [b for b in all_bookings if b.status in WAITING_STATUSES and b.id != booking.id],
            key=lambda b: (b.queue_position, b.token_number),
        )
        _reindex_slot_queue(all_bookings, ordered_waiting=ordered_waiting, now=now)
        message = f"Consultation completed for token {booking.token_code}."

    elif action == "missed":
        if booking.status not in WAITING_STATUSES:
            raise ClinicQueueError(
                f"Cannot mark token as Missed from status '{booking.status}'.",
                code="INVALID_TRANSITION",
                status_code=400,
            )
        new_miss_count = int(booking.miss_count or 0) + 1
        booking.miss_count = new_miss_count
        booking.last_missed_at = now

        current_waiting = sorted(
            [b for b in all_bookings if b.status in WAITING_STATUSES],
            key=lambda b: (b.queue_position, b.token_number),
        )

        if new_miss_count >= 2:
            booking.status = "cancelled"
            booking.cancelled_at = now
            booking.cancel_reason = clean_reason or "Auto-cancelled after 2nd missed turn"
            booking.updated_at = now
            remaining_waiting = [b for b in current_waiting if b.id != booking.id]
            _reindex_slot_queue(all_bookings, ordered_waiting=remaining_waiting, now=now)
            notify_clinic_appointment_cancelled(
                db,
                booking,
                doctor_name=format_doctor(booking.doctor),
                branch_name=booking.branch.branch_name if booking.branch else None,
                cancelled_by="system",
                reason=booking.cancel_reason,
            )
            message = f"Token {booking.token_code} missed a 2nd time and was automatically cancelled."
        else:
            # First miss: move back in the waiting sequence to revisit after 3 waiting tokens
            current_idx = next((i for i, b in enumerate(current_waiting) if b.id == booking.id), 0)
            remaining_waiting = [b for b in current_waiting if b.id != booking.id]
            insert_idx = min(current_idx + 3, len(remaining_waiting))
            remaining_waiting.insert(insert_idx, booking)
            booking.status = "missed"
            booking.updated_at = now
            _reindex_slot_queue(all_bookings, ordered_waiting=remaining_waiting, now=now)
            revisit_after = insert_idx - current_idx
            if revisit_after >= 3:
                message = f"Token {booking.token_code} marked Missed (1st miss) and moved back after 3 waiting tokens."
            else:
                message = f"Token {booking.token_code} marked Missed (1st miss) and moved to the end of the waiting queue."

    elif action == "late_insert":
        if booking.status not in WAITING_STATUSES:
            raise ClinicQueueError(
                f"Cannot mark token as Late from status '{booking.status}'.",
                code="INVALID_TRANSITION",
                status_code=400,
            )
        if target_position is None or target_position < 1:
            raise ClinicQueueError(
                "Please specify a valid queue position (1 or greater).",
                code="INVALID_TARGET_POSITION",
                status_code=400,
            )
        current_waiting = sorted(
            [b for b in all_bookings if b.status in WAITING_STATUSES],
            key=lambda b: (b.queue_position, b.token_number),
        )
        remaining_waiting = [b for b in current_waiting if b.id != booking.id]
        clamped_idx = max(0, min(target_position - 1, len(remaining_waiting)))
        remaining_waiting.insert(clamped_idx, booking)

        booking.is_late = True
        booking.late_inserted_at = now
        booking.status = "checked_in"
        booking.checked_in_at = booking.checked_in_at or now
        booking.updated_at = now
        _reindex_slot_queue(all_bookings, ordered_waiting=remaining_waiting, now=now)
        message = f"Token {booking.token_code} marked Late and inserted at waiting position #{clamped_idx + 1}."

    elif action == "cancel":
        if booking.status in ("completed", "cancelled", "no_show"):
            raise ClinicQueueError(
                f"Token is already '{booking.status}'.",
                code="INVALID_TRANSITION",
                status_code=400,
            )
        booking.status = "cancelled"
        booking.cancelled_at = now
        booking.cancel_reason = clean_reason or "Cancelled by clinic staff"
        booking.updated_at = now
        remaining_waiting = sorted(
            [b for b in all_bookings if b.status in WAITING_STATUSES and b.id != booking.id],
            key=lambda b: (b.queue_position, b.token_number),
        )
        _reindex_slot_queue(all_bookings, ordered_waiting=remaining_waiting, now=now)
        notify_clinic_appointment_cancelled(
            db,
            booking,
            doctor_name=format_doctor(booking.doctor),
            branch_name=booking.branch.branch_name if booking.branch else None,
            cancelled_by="staff",
            reason=booking.cancel_reason,
        )
        message = f"Token {booking.token_code} cancelled."

    else:
        raise ClinicQueueError(
            f"Unsupported queue token action '{action}'.",
            code="INVALID_ACTION",
            status_code=400,
        )

    db.commit()
    db.refresh(booking)

    refreshed_waiting = sorted(
        [
            b
            for b in _fetch_slot_bookings(
                db,
                doctor_id=booking.doctor_id,
                branch_id=booking.branch_id,
                booking_date=booking.booking_date,
                slot_start_time=booking.slot_start_time,
                slot_end_time=booking.slot_end_time,
            )
            if b.status in WAITING_STATUSES
        ],
        key=lambda b: (b.queue_position, b.token_number),
    )
    waiting_pos = next((i for i, b in enumerate(refreshed_waiting, start=1) if b.id == booking.id), None)

    # Enqueue active-gated patient notifications for queue token transitions in the background
    patient_email = _resolve_booking_patient_email(db, booking)
    doctor_name = format_doctor(booking.doctor)
    branch_label = booking.branch.branch_name if booking.branch else "Main Clinic"
    slot_time_display = f"{format_hhmm_12h(booking.slot_start_time)} – {format_hhmm_12h(booking.slot_end_time)}"
    portal_url = build_portal_url("/my-tokens")

    notifications: list[dict] = []
    if action == "start_consultation":
        slot_session_for_alert = _fetch_queue_session(
            db,
            doctor_id=booking.doctor_id,
            branch_id=booking.branch_id,
            queue_date=booking.booking_date,
            slot_start_time=booking.slot_start_time,
            slot_end_time=booking.slot_end_time,
        )
        notifications.append(
            dict(
                template_key="token_called",
                owner_type="patient",
                owner_name=booking.patient_name,
                to_phone=booking.patient_phone,
                send_email=False,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": booking.patient_name,
                    "token_code": booking.token_code,
                    "doctor_name": doctor_name,
                    "clinic_name": clinic.clinic_name,
                    "branch_name": branch_label,
                    "room_name": _resolve_booking_room_label(booking, queue_session=slot_session_for_alert),
                },
            )
        )
    elif action == "complete":
        notifications.append(
            dict(
                template_key="consultation_completed",
                owner_type="patient",
                owner_name=booking.patient_name,
                to_email=patient_email,
                to_phone=booking.patient_phone,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": booking.patient_name,
                    "token_code": booking.token_code,
                    "doctor_name": doctor_name,
                    "clinic_name": clinic.clinic_name,
                    "booking_date": booking.booking_date.isoformat(),
                    "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                    "portal_url": portal_url,
                },
            )
        )
    elif action == "missed":
        if booking.status == "cancelled":
            notifications.append(
                dict(
                    template_key="appointment_cancelled_by_clinic",
                    owner_type="patient",
                    owner_name=booking.patient_name,
                    to_email=patient_email,
                    to_phone=booking.patient_phone,
                    clinic_id=str(clinic.id),
                    variables={
                        "patient_name": booking.patient_name,
                        "token_code": booking.token_code,
                        "doctor_name": doctor_name,
                        "clinic_name": clinic.clinic_name,
                        "branch_name": branch_label,
                        "booking_date": booking.booking_date.isoformat(),
                        "slot_time": slot_time_display,
                        "tentative_time": format_hhmm_12h(booking.tentative_time),
                        "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                        "reason": booking.cancel_reason or "Auto-cancelled after 2nd missed turn",
                        "portal_url": portal_url,
                    },
                )
            )
        else:
            notifications.append(
                dict(
                    template_key="token_missed",
                    owner_type="patient",
                    owner_name=booking.patient_name,
                    to_email=patient_email,
                    to_phone=booking.patient_phone,
                    clinic_id=str(clinic.id),
                    variables={
                        "patient_name": booking.patient_name,
                        "token_code": booking.token_code,
                        "doctor_name": doctor_name,
                        "clinic_name": clinic.clinic_name,
                        "miss_count": str(booking.miss_count or 1),
                        "queue_position": str(waiting_pos or booking.queue_position),
                        "tentative_time": format_hhmm_12h(booking.tentative_time),
                        "portal_url": portal_url,
                    },
                )
            )
    elif action == "late_insert":
        notifications.append(
            dict(
                template_key="token_late_inserted",
                owner_type="patient",
                owner_name=booking.patient_name,
                to_phone=booking.patient_phone,
                send_email=False,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": booking.patient_name,
                    "token_code": booking.token_code,
                    "doctor_name": doctor_name,
                    "clinic_name": clinic.clinic_name,
                    "queue_position": str(waiting_pos or booking.queue_position),
                    "tentative_time": format_hhmm_12h(booking.tentative_time),
                },
            )
        )
    elif action == "cancel":
        notifications.append(
            dict(
                template_key="appointment_cancelled_by_clinic",
                owner_type="patient",
                owner_name=booking.patient_name,
                to_email=patient_email,
                to_phone=booking.patient_phone,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": booking.patient_name,
                    "token_code": booking.token_code,
                    "doctor_name": doctor_name,
                    "clinic_name": clinic.clinic_name,
                    "branch_name": branch_label,
                    "booking_date": booking.booking_date.isoformat(),
                    "slot_time": slot_time_display,
                    "tentative_time": format_hhmm_12h(booking.tentative_time),
                    "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                    "reason": booking.cancel_reason or "Cancelled by clinic staff",
                    "portal_url": portal_url,
                },
            )
        )

    # Only primitive values cross the thread boundary; deliveries own their sessions.
    if notifications:
        enqueue_template_notifications(notifications)

    if action in ("start_consultation", "complete", "missed", "late_insert", "cancel"):
        dispatch_turn_milestone_alerts(
            db,
            clinic=clinic,
            doctor_id=booking.doctor_id,
            branch_id=booking.branch_id,
            booking_date=booking.booking_date,
            slot_start_time=booking.slot_start_time,
            slot_end_time=booking.slot_end_time,
        )

    return {
        "token": serialize_clinic_queue_token(booking, waiting_position=waiting_pos),
        "message": message,
    }


def reschedule_queue_token(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    booking_id: str,
    booking_date_raw: str,
    slot_id_raw: str,
    reason: str | None = None,
    confirm_overbook: bool = False,
    overbook_reason: str | None = None,
) -> dict:
    b_uuid = _parse_uuid(booking_id, "booking")
    target_date = _parse_date(booking_date_raw)
    target_dow = VALID_DAYS[target_date.weekday()]
    s_uuid = _parse_uuid(slot_id_raw, "slot")

    booking = db.scalar(
        select(QueueBooking).where(
            QueueBooking.id == b_uuid,
            QueueBooking.clinic_id == clinic.id,
        )
    )
    if booking is None:
        raise ClinicQueueError("Queue token not found.", code="TOKEN_NOT_FOUND", status_code=404)

    if scoped_branch is not None and booking.branch_id != scoped_branch.id:
        raise ClinicQueueError(
            "You do not have permission to reschedule tokens for another clinic branch.",
            code="BRANCH_FORBIDDEN",
            status_code=403,
        )

    # Lock doctor row to serialize concurrent queue mutations
    locked = db.scalar(
        select(ClinicDoctor.id)
        .where(
            ClinicDoctor.id == booking.doctor_id,
            ClinicDoctor.clinic_id == clinic.id,
        )
        .with_for_update()
    )
    if locked is None:
        raise ClinicQueueError("Doctor not found in your clinic.", code="DOCTOR_NOT_FOUND", status_code=404)

    db.refresh(booking)

    if booking.status not in WAITING_STATUSES:
        raise ClinicQueueError(
            f"Only active waiting appointments can be rescheduled (current status: '{booking.status}').",
            code="INVALID_TRANSITION",
            status_code=400,
        )

    today = today_ist()
    if target_date < today:
        raise ClinicQueueError(
            "Cannot reschedule an appointment to a past date.",
            code="PAST_DATE_NOT_ALLOWED",
            status_code=400,
        )

    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(
            ClinicDoctor.id == booking.doctor_id,
            ClinicDoctor.clinic_id == clinic.id,
        )
    )
    if doctor is None:
        raise ClinicQueueError("Doctor not found in your clinic.", code="DOCTOR_NOT_FOUND", status_code=404)

    scope_branch_id = booking.branch_id
    slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    slot = next((s for s in slots if s.id == s_uuid), None)
    if slot is None:
        raise ClinicQueueError(
            "Selected time slot was not found for this doctor and clinic.",
            code="SLOT_NOT_FOUND",
            status_code=404,
        )
    if slot.day_of_week != target_dow:
        raise ClinicQueueError(
            f"Selected slot is for {slot.day_of_week}, which does not match {target_date.isoformat()} ({target_dow}).",
            code="SLOT_DAY_MISMATCH",
            status_code=400,
        )

    if (
        booking.booking_date == target_date
        and booking.slot_start_time == slot.start_time
        and booking.slot_end_time == slot.end_time
    ):
        raise ClinicQueueError(
            "Please select a different date or time slot to reschedule this appointment.",
            code="SAME_SLOT_RESCHEDULE",
            status_code=400,
        )

    if _is_slot_past(target_date, slot.end_time, today=today):
        raise ClinicQueueError(
            "Cannot reschedule to a time slot that has already ended for today. Please select an upcoming slot or date.",
            code="SLOT_PAST",
            status_code=400,
        )

    day_unavails = [
        u
        for u in (doctor.unavailabilities or [])
        if u.unavailable_date == target_date
        and (u.branch_id == scope_branch_id if scope_branch_id is not None else u.branch_id is None)
    ]
    full_day_u = next((u for u in day_unavails if u.is_full_day), None)
    if full_day_u is not None:
        reason_suffix = f" ({full_day_u.reason})" if full_day_u.reason else ""
        raise ClinicQueueError(
            f"{format_doctor(doctor)} is marked unavailable for the full day on {target_date.isoformat()}{reason_suffix}.",
            code="DOCTOR_UNAVAILABLE",
            status_code=409,
        )
    slot_u = next((u for u in day_unavails if not u.is_full_day and u.slot_id == slot.id), None)
    if slot_u is not None:
        reason_suffix = f" ({slot_u.reason})" if slot_u.reason else ""
        raise ClinicQueueError(
            f"{format_doctor(doctor)} is marked unavailable for this slot on {target_date.isoformat()}{reason_suffix}.",
            code="DOCTOR_UNAVAILABLE",
            status_code=409,
        )

    target_session = _fetch_queue_session(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        queue_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    if target_session is not None and target_session.status in ("stopped", "ended"):
        reason_suffix = f" Reason: {target_session.status_reason}" if target_session.status_reason else ""
        raise ClinicQueueError(
            f"Cannot reschedule into this slot because its queue is {target_session.status}.{reason_suffix}",
            code=f"QUEUE_{target_session.status.upper()}",
            status_code=409,
        )

    target_bookings = _fetch_slot_bookings(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    active_target_bookings = [
        b for b in target_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES
    ]

    duplicate = next(
        (b for b in active_target_bookings if b.id != booking.id and b.patient_phone == booking.patient_phone),
        None,
    )
    if duplicate is not None:
        raise ClinicQueueError(
            f"Token {duplicate.token_code} is already registered for {booking.patient_phone} in the selected slot.",
            code="DUPLICATE_BOOKING",
            status_code=409,
        )

    avg_mins = (
        doctor.avg_consultation_minutes
        if (doctor.avg_consultation_minutes and doctor.avg_consultation_minutes > 0)
        else 15
    )
    total_spots = compute_slot_capacity(slot.start_time, slot.end_time, avg_mins)
    is_at_capacity = total_spots > 0 and len(active_target_bookings) >= total_spots

    if is_at_capacity and not confirm_overbook:
        raise ClinicQueueError(
            f"The selected slot has reached its calculated capacity ({len(active_target_bookings)}/{total_spots} spots). Confirm capacity override to reschedule into this slot.",
            code="SLOT_CAPACITY_REACHED",
            status_code=409,
            extra={
                "requiresOverbookConfirm": True,
                "totalSpots": total_spots,
                "bookedSpots": len(active_target_bookings),
            },
        )

    now = utcnow()
    clean_reason = reason.strip()[:255] if reason and reason.strip() else None

    old_date = booking.booking_date
    old_slot_start = booking.slot_start_time
    old_slot_end = booking.slot_end_time
    old_token_code = booking.token_code
    old_slot_display = f"{format_hhmm_12h(old_slot_start)} – {format_hhmm_12h(old_slot_end)}"
    previous_summary = f"{old_date.isoformat()} · {old_slot_display} ({old_token_code})"

    old_slot_bookings = [
        b
        for b in _fetch_slot_bookings(
            db,
            doctor_id=doctor.id,
            branch_id=scope_branch_id,
            booking_date=old_date,
            slot_start_time=old_slot_start,
            slot_end_time=old_slot_end,
        )
        if b.id != booking.id
    ]

    branch_obj = db.get(ClinicBranch, scope_branch_id) if scope_branch_id else None
    effective_target_room = _resolve_effective_session_room(slot, target_session)
    next_token_number, new_token_code = allocate_next_token(
        db,
        clinic_id=clinic.id,
        branch_id=scope_branch_id,
        room=effective_target_room,
        booking_date=target_date,
        exclude_booking_id=booking.id,
    )
    next_queue_position = max((b.queue_position for b in active_target_bookings), default=0) + 1
    current_hhmm = now_ist_hhmm() if target_date == today_ist() else None
    is_mid_slot_today = (
        current_hhmm is not None
        and parse_hhmm_to_minutes(current_hhmm) > parse_hhmm_to_minutes(slot.start_time)
    )
    if is_mid_slot_today:
        active_ahead = sum(1 for b in active_target_bookings if b.status in ACTIVE_QUEUE_STATUSES)
        estimate_position = active_ahead + 1
    else:
        estimate_position = next_queue_position
    tentative_time, recommended_arrival_time = compute_tentative_and_arrival_times(
        slot.start_time,
        estimate_position,
        avg_mins,
        current_time_hhmm=current_hhmm,
    )

    booking.slot_id = slot.id
    booking.room_id = effective_target_room.id if effective_target_room else None
    booking.room_name = effective_target_room.room_name if effective_target_room else None
    booking.booking_date = target_date
    booking.slot_start_time = slot.start_time
    booking.slot_end_time = slot.end_time
    booking.slot_label = slot.label
    booking.token_number = next_token_number
    booking.token_code = new_token_code
    booking.queue_position = next_queue_position
    booking.avg_consultation_minutes = avg_mins
    booking.tentative_time = tentative_time
    booking.recommended_arrival_time = recommended_arrival_time

    # Reset per-slot queue progression fields when moving to a new slot
    booking.status = "booked"
    booking.checked_in_at = None
    booking.called_at = None
    booking.consultation_started_at = None
    booking.miss_count = 0
    booking.last_missed_at = None
    booking.is_late = False
    booking.late_inserted_at = None
    booking.reminder_sent_at = None
    booking.turn_alerts_sent = None

    booking.is_overbooked = bool(is_at_capacity and confirm_overbook)
    booking.overbook_reason = (
        (overbook_reason.strip()[:255] if overbook_reason and overbook_reason.strip() else "Staff capacity override")
        if (is_at_capacity and confirm_overbook)
        else None
    )

    booking.rescheduled_at = now
    booking.reschedule_count = int(booking.reschedule_count or 0) + 1
    booking.previous_schedule_summary = previous_summary[:255]
    booking.reschedule_reason = clean_reason
    booking.updated_at = now

    db.flush()

    # Reindex remaining waiting bookings in old slot
    if old_slot_bookings:
        old_waiting = sorted(
            [b for b in old_slot_bookings if b.status in WAITING_STATUSES],
            key=lambda b: (b.queue_position, b.token_number),
        )
        _reindex_slot_queue(old_slot_bookings, ordered_waiting=old_waiting, now=now)

    # Reindex waiting bookings in new slot including moved booking
    all_new_slot_bookings = target_bookings + [booking]
    new_waiting = sorted(
        [b for b in all_new_slot_bookings if b.status in WAITING_STATUSES],
        key=lambda b: (b.queue_position, b.token_number),
    )
    _reindex_slot_queue(all_new_slot_bookings, ordered_waiting=new_waiting, now=now)

    linked_patient = (
        db.get(PatientAccount, booking.patient_id)
        if booking.patient_id
        else db.scalar(select(PatientAccount).where(PatientAccount.phone == booking.patient_phone))
    )
    branch_obj = db.get(ClinicBranch, scope_branch_id) if scope_branch_id else None
    branch_name = branch_obj.branch_name if branch_obj else None

    if linked_patient is not None:
        notify_patient_appointment_rescheduled(
            db,
            booking,
            patient_id=linked_patient.id,
            doctor_name=format_doctor(doctor),
            clinic_name=clinic.clinic_name,
            branch_name=branch_name,
            previous_schedule_summary=previous_summary,
            previous_token_code=old_token_code,
            reason=clean_reason,
        )

    db.commit()
    db.refresh(booking)

    waiting_pos = next((i for i, b in enumerate(new_waiting, start=1) if b.id == booking.id), None)
    slot_time_display = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
    portal_url = build_portal_url("/my-tokens")

    enqueue_template_notifications(
        [
            dict(
                template_key="appointment_rescheduled",
                owner_type="patient",
                owner_name=booking.patient_name,
                to_email=_resolve_booking_patient_email(db, booking, linked_patient=linked_patient),
                to_phone=booking.patient_phone,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": booking.patient_name,
                    "token_code": booking.token_code,
                    "doctor_name": format_doctor(doctor),
                    "clinic_name": clinic.clinic_name,
                    "branch_name": branch_name or "Main Clinic",
                    "booking_date": booking.booking_date.isoformat(),
                    "slot_time": slot_time_display,
                    "tentative_time": format_hhmm_12h(booking.tentative_time),
                    "arrival_time": format_hhmm_12h(booking.recommended_arrival_time),
                    "previous_schedule": previous_summary,
                    "reason": clean_reason or "Rescheduled by clinic staff",
                    "portal_url": portal_url,
                },
            )
        ]
    )

    dispatch_turn_milestone_alerts(
        db,
        clinic=clinic,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        booking_date=old_date,
        slot_start_time=old_slot_start,
        slot_end_time=old_slot_end,
    )
    dispatch_turn_milestone_alerts(
        db,
        clinic=clinic,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )

    return {
        "token": serialize_clinic_queue_token(booking, waiting_position=waiting_pos),
        "previousTokenCode": old_token_code,
        "previousDate": old_date.isoformat(),
        "previousSlotStartTime": old_slot_start,
        "previousSlotEndTime": old_slot_end,
        "message": (
            f"Rescheduled {booking.patient_name} to {target_date.isoformat()} "
            f"({slot_time_display}) as Token {booking.token_code}."
        ),
    }


def update_queue_session_status(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id: str,
    branch_id_raw: str | None,
    booking_date_raw: str,
    slot_id_raw: str,
    action: str,
    reason: str | None = None,
    cancel_mode: str = "none",
    cancel_booking_ids: list[str] | None = None,
) -> dict:
    if action not in ("start", "pause", "resume", "stop", "end"):
        raise ClinicQueueError(
            "Action must be one of: start, pause, resume, stop, end.",
            code="INVALID_SESSION_ACTION",
            status_code=400,
        )

    if cancel_mode not in ("none", "all", "selected"):
        raise ClinicQueueError(
            "cancelMode must be one of: none, all, selected.",
            code="INVALID_CANCEL_MODE",
            status_code=400,
        )
    if cancel_mode != "none" and action not in ("stop", "end"):
        raise ClinicQueueError(
            "Cancelling remaining patients is only supported when stopping or ending a queue.",
            code="CANCEL_MODE_NOT_ALLOWED",
            status_code=400,
        )

    selected_cancel_uuids: set[uuid.UUID] = set()
    if cancel_mode == "selected":
        raw_ids = [bid.strip() for bid in (cancel_booking_ids or []) if isinstance(bid, str) and bid.strip()]
        if not raw_ids:
            raise ClinicQueueError(
                "Please select at least one remaining patient to cancel.",
                code="CANCEL_SELECTION_REQUIRED",
                status_code=400,
            )
        selected_cancel_uuids = {_parse_uuid(bid, "booking") for bid in raw_ids}

    clean_reason = reason.strip()[:500] if reason and reason.strip() else None
    if action in ("pause", "stop", "end") and not clean_reason:
        raise ClinicQueueError(
            f"Please provide a reason before marking the queue as {action}.",
            code="REASON_REQUIRED",
            status_code=400,
        )

    target_date = _parse_date(booking_date_raw)
    if target_date > today_ist():
        raise ClinicQueueError(
            f"Live OPD session controls are only available on the OPD date. {target_date.isoformat()} is in the future.",
            code="FUTURE_DATE_ACTION_NOT_ALLOWED",
            status_code=400,
        )
    target_dow = VALID_DAYS[target_date.weekday()]
    s_uuid = _parse_uuid(slot_id_raw, "slot")

    doctor, _branch, scope_branch_id = _resolve_clinic_doctor_and_branch(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        doctor_id_raw=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=True,
    )
    slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    slot = next((s for s in slots if s.id == s_uuid), None)
    if slot is None:
        raise ClinicQueueError("Selected time slot was not found.", code="SLOT_NOT_FOUND", status_code=404)
    if slot.day_of_week != target_dow:
        raise ClinicQueueError(
            f"Selected slot is for {slot.day_of_week}, which does not match {target_date.isoformat()} ({target_dow}).",
            code="SLOT_DAY_MISMATCH",
            status_code=400,
        )

    session = _fetch_queue_session(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        queue_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    now = utcnow()
    slot_room_id = getattr(slot, "room_id", None)
    was_existing = session is not None
    was_started = bool(session is not None and session.started_at is not None)
    previous_status = session.status if session is not None else "active"

    if session is not None and session.status == "ended" and action != "end":
        raise ClinicQueueError(
            "This slot queue has already ended and cannot be reopened.",
            code="QUEUE_ALREADY_ENDED",
            status_code=409,
        )

    early_buffer_minutes = resolve_early_start_buffer_minutes(clinic)

    if action == "start" or (action == "resume" and not was_started):
        if not was_started:
            start_window = _compute_queue_start_window(
                target_date,
                slot.start_time,
                early_start_buffer_minutes=early_buffer_minutes,
            )
            if not start_window["canStartNow"]:
                earliest_display = start_window["earliestStartTimeDisplay"]
                slot_start_display = format_hhmm_12h(slot.start_time)
                if early_buffer_minutes == 0:
                    window_note = f"at the scheduled {slot_start_display} session start"
                else:
                    minute_word = "minute" if early_buffer_minutes == 1 else "minutes"
                    window_note = f"{early_buffer_minutes} {minute_word} before the {slot_start_display} session"
                raise ClinicQueueError(
                    f"This queue can only be started from {earliest_display} ({window_note}).",
                    code="QUEUE_START_TOO_EARLY",
                    status_code=400,
                )

    if session is None:
        session = QueueSession(
            clinic_id=clinic.id,
            branch_id=scope_branch_id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            room_id=slot_room_id,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
            slot_label=getattr(slot, "label", None),
            status="active",
        )
        db.add(session)
        db.flush()

    if action == "start":
        session.status = "active"
        if session.started_at is None:
            session.started_at = now
        if clean_reason:
            session.status_reason = clean_reason
        elif previous_status != "active":
            session.status_reason = None
        _, _, late_start_minutes = _compute_session_start_meta(session)
        if was_started and previous_status == "active":
            message = "Queue is already started and live."
        elif (late_start_minutes or 0) > 0:
            message = f"Queue started ({late_start_minutes} min after scheduled start)."
        else:
            message = "Queue started and live."
    elif action == "pause":
        session.status = "paused"
        session.status_reason = clean_reason
        session.paused_at = now
        message = "Queue paused."
    elif action == "resume":
        session.status = "active"
        session.status_reason = clean_reason
        session.resumed_at = now
        if session.started_at is None:
            session.started_at = now
        message = "Queue resumed and active."
    elif action == "stop":
        session.status = "stopped"
        session.status_reason = clean_reason
        session.stopped_at = now
        message = "Queue stopped. New public QR bookings for this slot are now blocked."
    else:  # end
        session.status = "ended"
        session.status_reason = clean_reason
        session.ended_at = now
        message = "Queue ended. New public QR bookings for this slot are now closed."

    cancelled_tokens_info: list[dict] = []
    cancelled_booking_ids_set: set[uuid.UUID] = set()
    if action in ("stop", "end") and cancel_mode in ("all", "selected"):
        pre_slot_bookings = _fetch_slot_bookings(
            db,
            doctor_id=doctor.id,
            branch_id=scope_branch_id,
            booking_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
        )
        pre_waiting = [b for b in pre_slot_bookings if b.status in WAITING_STATUSES]
        if cancel_mode == "all":
            tokens_to_cancel = list(pre_waiting)
        else:
            tokens_to_cancel = [b for b in pre_waiting if b.id in selected_cancel_uuids]
            if not tokens_to_cancel:
                raise ClinicQueueError(
                    "None of the selected patients are currently waiting in this slot.",
                    code="NO_MATCHING_WAITING_TOKENS",
                    status_code=400,
                )

        if tokens_to_cancel:
            cancel_reason_text = (clean_reason or f"Queue {'stopped' if action == 'stop' else 'ended'} by clinic")[:255]
            doctor_display = format_doctor(doctor)
            branch_name_opt = _branch.branch_name if _branch else None
            for tb in tokens_to_cancel:
                tb.status = "cancelled"
                tb.cancelled_at = now
                tb.cancel_reason = cancel_reason_text
                tb.updated_at = now
                cancelled_booking_ids_set.add(tb.id)
                notify_clinic_appointment_cancelled(
                    db,
                    tb,
                    doctor_name=doctor_display,
                    branch_name=branch_name_opt,
                    cancelled_by="staff",
                    reason=cancel_reason_text,
                )
                cancelled_tokens_info.append(
                    {
                        "id": tb.id,
                        "patient_name": tb.patient_name,
                        "patient_phone": tb.patient_phone,
                        "patient_email": _resolve_booking_patient_email(db, tb),
                        "token_code": tb.token_code,
                        "branch_name": (tb.branch.branch_name if tb.branch else branch_name_opt) or "Main Clinic",
                        "tentative_time": format_hhmm_12h(tb.tentative_time),
                        "arrival_time": format_hhmm_12h(tb.recommended_arrival_time),
                        "cancel_reason": cancel_reason_text,
                    }
                )

            remaining_waiting = sorted(
                [b for b in pre_slot_bookings if b.status in WAITING_STATUSES and b.id not in cancelled_booking_ids_set],
                key=lambda b: (b.queue_position, b.token_number),
            )
            _reindex_slot_queue(pre_slot_bookings, ordered_waiting=remaining_waiting, now=now)

            cancelled_count = len(cancelled_tokens_info)
            action_past = "stopped" if action == "stop" else "ended"
            message = (
                f"Queue {action_past}. Cancelled {cancelled_count} remaining "
                f"token{'s' if cancelled_count != 1 else ''} and queued cancellation SMS/email alerts."
            )

    session.updated_at = now
    db.commit()
    session = (
        _fetch_queue_session(
            db,
            doctor_id=doctor.id,
            branch_id=scope_branch_id,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
        )
        or session
    )

    # Repeated controls are idempotent: do not notify again for the same state unless tokens were cancelled.
    if action == "start":
        if was_started and previous_status == "active":
            return {
                "session": serialize_queue_session(
                    session, early_start_buffer_minutes=early_buffer_minutes
                ),
                "cancelledCount": 0,
                "message": message,
            }
    elif previous_status == session.status and not cancelled_tokens_info:
        return {
            "session": serialize_queue_session(
                session, early_start_buffer_minutes=early_buffer_minutes
            ),
            "cancelledCount": 0,
            "message": message,
        }

    # Notify active waiting patients about OPD session status change, and cancelled patients with cancellation SMS/email.
    if action == "start":
        session_status_label = "Started"
        _, _, late_start_mins = _compute_session_start_meta(session)
        default_status_reason = (
            f"Queue started ({late_start_mins} min after scheduled start)"
            if (late_start_mins or 0) > 0
            else "Queue started by clinic"
        )
    else:
        status_label_map = {
            "paused": "Paused",
            "active": "Resumed",
            "stopped": "Stopped",
            "ended": "Ended",
        }
        session_status_label = status_label_map.get(session.status, session.status.title())
        default_status_reason = f"Queue {session_status_label.lower()} by clinic"

    slot_bookings = _fetch_slot_bookings(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    waiting_patients = [
        b
        for b in slot_bookings
        if b.status in WAITING_STATUSES and b.id not in cancelled_booking_ids_set
    ]
    slot_time_display = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
    portal_url = build_portal_url("/my-tokens")
    doctor_display = format_doctor(doctor)
    notifications = []

    for cinfo in cancelled_tokens_info:
        notifications.append(
            dict(
                template_key="appointment_cancelled_by_clinic",
                owner_type="patient",
                owner_name=cinfo["patient_name"],
                to_email=cinfo["patient_email"],
                to_phone=cinfo["patient_phone"],
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": cinfo["patient_name"],
                    "token_code": cinfo["token_code"],
                    "doctor_name": doctor_display,
                    "clinic_name": clinic.clinic_name,
                    "branch_name": cinfo["branch_name"],
                    "booking_date": target_date.isoformat(),
                    "slot_time": slot_time_display,
                    "tentative_time": cinfo["tentative_time"],
                    "arrival_time": cinfo["arrival_time"],
                    "reason": cinfo["cancel_reason"],
                    "portal_url": portal_url,
                },
            )
        )

    if action == "start" or previous_status != session.status:
        for wb in waiting_patients:
            notifications.append(dict(
                template_key="opd_session_status_changed",
                owner_type="patient",
                owner_name=wb.patient_name,
                to_email=_resolve_booking_patient_email(db, wb),
                to_phone=wb.patient_phone,
                clinic_id=str(clinic.id),
                variables={
                    "patient_name": wb.patient_name,
                    "token_code": wb.token_code,
                    "doctor_name": doctor_display,
                    "clinic_name": clinic.clinic_name,
                    "booking_date": target_date.isoformat(),
                    "slot_time": slot_time_display,
                    "session_status": session_status_label,
                    "reason": clean_reason or default_status_reason,
                    "portal_url": portal_url,
                },
            ))

    # Only primitive values cross the thread boundary; deliveries own their sessions.
    if notifications:
        enqueue_template_notifications(notifications)

    return {
        "session": serialize_queue_session(
            session,
            slot=slot,
            early_start_buffer_minutes=early_buffer_minutes,
        ),
        "cancelledCount": len(cancelled_tokens_info),
        "cancelledTokenCodes": [c["token_code"] for c in cancelled_tokens_info],
        "message": message,
    }


def update_queue_session_room(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id: str,
    branch_id_raw: str | None,
    booking_date_raw: str,
    slot_id_raw: str,
    room_id_raw: str | None,
    notify_waiting_patients: bool = False,
) -> dict:
    """Switch or clear the OPD room for a live date/slot QueueSession without modifying the weekly schedule."""
    target_date = _parse_date(booking_date_raw)
    target_dow = VALID_DAYS[target_date.weekday()]
    s_uuid = _parse_uuid(slot_id_raw, "slot")

    doctor, _branch, scope_branch_id = _resolve_clinic_doctor_and_branch(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        doctor_id_raw=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=True,
    )
    slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    slot = next((s for s in slots if s.id == s_uuid), None)
    if slot is None:
        raise ClinicQueueError("Selected time slot was not found.", code="SLOT_NOT_FOUND", status_code=404)
    if slot.day_of_week != target_dow:
        raise ClinicQueueError(
            f"Selected slot is for {slot.day_of_week}, which does not match {target_date.isoformat()} ({target_dow}).",
            code="SLOT_DAY_MISMATCH",
            status_code=400,
        )

    session = _fetch_queue_session(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        queue_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    if session is not None and session.status == "ended":
        raise ClinicQueueError(
            "This OPD session has already ended and its room can no longer be changed.",
            code="QUEUE_ALREADY_ENDED",
            status_code=409,
        )

    target_room: ClinicOpdRoom | None = None
    clean_room_id = room_id_raw.strip() if isinstance(room_id_raw, str) and room_id_raw.strip() else None
    if clean_room_id is not None:
        r_uuid = _parse_uuid(clean_room_id, "room")
        target_room = db.scalar(
            select(ClinicOpdRoom)
            .where(
                ClinicOpdRoom.id == r_uuid,
                ClinicOpdRoom.clinic_id == clinic.id,
            )
            .with_for_update()
        )
        if target_room is None:
            raise ClinicQueueError(
                "Selected OPD room was not found for this clinic.",
                code="ROOM_NOT_FOUND",
                status_code=404,
            )
        if scope_branch_id is not None:
            if target_room.branch_id != scope_branch_id:
                raise ClinicQueueError(
                    f"OPD room '{target_room.room_name}' does not belong to the selected clinic branch.",
                    code="ROOM_BRANCH_MISMATCH",
                    status_code=400,
                )
        elif target_room.branch_id is not None:
            raise ClinicQueueError(
                f"OPD room '{target_room.room_name}' belongs to a specific branch.",
                code="ROOM_BRANCH_MISMATCH",
                status_code=400,
            )
        if target_room.status != "active":
            raise ClinicQueueError(
                f"OPD room '{target_room.room_name}' is inactive. Choose an active room.",
                code="ROOM_INACTIVE",
                status_code=400,
            )

        # Check overlapping live sessions for other doctors on the same date & branch
        other_sessions_stmt = (
            select(QueueSession)
            .options(joinedload(QueueSession.doctor))
            .where(
                QueueSession.clinic_id == clinic.id,
                QueueSession.queue_date == target_date,
                QueueSession.doctor_id != doctor.id,
            )
        )
        if scope_branch_id is not None:
            other_sessions_stmt = other_sessions_stmt.where(QueueSession.branch_id == scope_branch_id)
        else:
            other_sessions_stmt = other_sessions_stmt.where(QueueSession.branch_id.is_(None))
        other_sessions = list(db.scalars(other_sessions_stmt).all())
        other_sessions_by_key = {
            (qs.doctor_id, qs.slot_start_time, qs.slot_end_time): qs for qs in other_sessions
        }

        for other_sess in other_sessions:
            if other_sess.status == "ended" or other_sess.room_id != target_room.id:
                continue
            if other_sess.slot_start_time < slot.end_time and slot.start_time < other_sess.slot_end_time:
                other_doc_name = format_doctor(other_sess.doctor, fallback="another doctor")
                raise ClinicQueueError(
                    (
                        f"{target_room.room_name} is already occupied on {target_date.isoformat()} "
                        f"from {format_hhmm_12h(other_sess.slot_start_time)} to {format_hhmm_12h(other_sess.slot_end_time)} "
                        f"by {other_doc_name}. Choose a different room."
                    ),
                    code="ROOM_SESSION_CONFLICT",
                    status_code=409,
                    extra={
                        "conflict": {
                            "roomId": str(target_room.id),
                            "roomName": target_room.room_name,
                            "date": target_date.isoformat(),
                            "conflictingDoctorName": other_doc_name,
                            "conflictingStartTime": other_sess.slot_start_time,
                            "conflictingEndTime": other_sess.slot_end_time,
                        }
                    },
                )

        # Also check other active doctors' scheduled weekly slots on this date & branch
        # unless that doctor already has a live QueueSession (handled above) or is unavailable
        other_slots_stmt = (
            select(ClinicDoctorSlot)
            .options(
                joinedload(ClinicDoctorSlot.doctor).selectinload(ClinicDoctor.unavailabilities),
            )
            .join(ClinicDoctor, ClinicDoctor.id == ClinicDoctorSlot.doctor_id)
            .where(
                ClinicDoctor.clinic_id == clinic.id,
                ClinicDoctor.id != doctor.id,
                ClinicDoctor.status == "active",
                ClinicDoctorSlot.day_of_week == target_dow,
                ClinicDoctorSlot.room_id == target_room.id,
            )
        )
        if scope_branch_id is not None:
            other_slots_stmt = other_slots_stmt.where(ClinicDoctorSlot.branch_id == scope_branch_id)
        else:
            other_slots_stmt = other_slots_stmt.where(ClinicDoctorSlot.branch_id.is_(None))
        other_slots = list(db.scalars(other_slots_stmt).unique().all())

        for other_slot in other_slots:
            if not (other_slot.start_time < slot.end_time and slot.start_time < other_slot.end_time):
                continue
            if (other_slot.doctor_id, other_slot.start_time, other_slot.end_time) in other_sessions_by_key:
                # Live session already governs this slot (ended or switched away if not caught above)
                continue
            other_doc = other_slot.doctor
            is_other_unavail = False
            if other_doc is not None:
                for u in other_doc.unavailabilities or []:
                    if u.unavailable_date != target_date:
                        continue
                    if scope_branch_id is not None:
                        if u.branch_id is not None and u.branch_id != scope_branch_id:
                            continue
                    elif u.branch_id is not None:
                        continue
                    if u.is_full_day or u.slot_id == other_slot.id or (
                        u.slot_start_time == other_slot.start_time
                        and u.slot_end_time == other_slot.end_time
                    ):
                        is_other_unavail = True
                        break
            if is_other_unavail:
                continue
            other_doc_name = format_doctor(other_doc, fallback="another doctor")
            raise ClinicQueueError(
                (
                    f"{target_room.room_name} is already assigned on {target_date.isoformat()} "
                    f"from {format_hhmm_12h(other_slot.start_time)} to {format_hhmm_12h(other_slot.end_time)} "
                    f"to {other_doc_name}. Choose a different room."
                ),
                code="ROOM_SESSION_CONFLICT",
                status_code=409,
                extra={
                    "conflict": {
                        "roomId": str(target_room.id),
                        "roomName": target_room.room_name,
                        "date": target_date.isoformat(),
                        "conflictingDoctorName": other_doc_name,
                        "conflictingStartTime": other_slot.start_time,
                        "conflictingEndTime": other_slot.end_time,
                    }
                },
            )

    now = utcnow()
    previous_room = _resolve_effective_session_room(slot, session)
    previous_room_id = previous_room.id if previous_room is not None else None
    previous_room_name = (
        previous_room.room_name
        if previous_room is not None and previous_room.room_name
        else "Unassigned"
    )
    new_room_id = target_room.id if target_room is not None else None
    new_room_name = target_room.room_name if target_room is not None else None

    if session is None:
        session = QueueSession(
            clinic_id=clinic.id,
            branch_id=scope_branch_id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            room_id=new_room_id,
            room=target_room,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
            slot_label=getattr(slot, "label", None),
            status="active",
        )
        db.add(session)
        db.flush()
    else:
        session.room_id = new_room_id
        session.room = target_room
        session.updated_at = now

    # Propagate updated room to active/waiting/in-consultation bookings for this session,
    # preserving completed and cancelled booking history intact and keeping issued token codes
    # and token numbers completely unchanged.
    slot_bookings = _fetch_slot_bookings(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        booking_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    updated_count = 0
    for b in slot_bookings:
        if b.status not in ACTIVE_QUEUE_STATUSES:
            continue
        if b.room_id != new_room_id or b.room_name != new_room_name:
            b.room_id = new_room_id
            b.room_name = new_room_name
            b.updated_at = now
            updated_count += 1

    notifications: list[dict] = []
    if (
        notify_waiting_patients
        and target_room is not None
        and new_room_id != previous_room_id
    ):
        waiting_patients = [b for b in slot_bookings if b.status in WAITING_STATUSES]
        slot_time_display = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
        portal_url = build_portal_url("/my-tokens")
        branch_name = _branch.branch_name if _branch is not None else None
        for wb in waiting_patients:
            linked_patient = (
                db.get(PatientAccount, wb.patient_id)
                if wb.patient_id
                else _lookup_patient_by_phone(db, wb.patient_phone)
            )
            if linked_patient is not None:
                notify_patient_opd_room_changed(
                    db,
                    wb,
                    patient_id=linked_patient.id,
                    doctor_name=format_doctor(doctor),
                    clinic_name=clinic.clinic_name,
                    room_name=target_room.room_name,
                    previous_room_name=previous_room_name,
                    branch_name=branch_name,
                )
            notifications.append(
                dict(
                    template_key="opd_room_changed",
                    owner_type="patient",
                    owner_name=wb.patient_name,
                    to_email=_resolve_booking_patient_email(db, wb, linked_patient=linked_patient),
                    to_phone=wb.patient_phone,
                    clinic_id=str(clinic.id),
                    variables={
                        "patient_name": wb.patient_name,
                        "token_code": wb.token_code,
                        "doctor_name": format_doctor(doctor),
                        "clinic_name": clinic.clinic_name,
                        "booking_date": target_date.isoformat(),
                        "slot_time": slot_time_display,
                        "previous_room_name": previous_room_name,
                        "room_name": target_room.room_name,
                        "portal_url": portal_url,
                    },
                )
            )

    db.commit()

    notifications_queued = False
    if notifications:
        # Only primitive values cross the thread boundary; deliveries own their sessions.
        notifications_queued = bool(enqueue_template_notifications(notifications))

    session = (
        _fetch_queue_session(
            db,
            doctor_id=doctor.id,
            branch_id=scope_branch_id,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
        )
        or session
    )
    notified_count = len(notifications)
    if target_room is not None:
        if notified_count > 0:
            patient_word = "patient" if notified_count == 1 else "patients"
            message = (
                f"OPD room switched to {target_room.room_name}. "
                f"Notifying {notified_count} waiting {patient_word}."
            )
        else:
            message = f"OPD room switched to {target_room.room_name}."
    else:
        message = "OPD room cleared for this live session."
    return {
        "session": serialize_queue_session(
            session,
            slot=slot,
            early_start_buffer_minutes=resolve_early_start_buffer_minutes(clinic),
        ),
        "updatedBookingsCount": updated_count,
        "notifiedPatientsCount": notified_count,
        "notificationsQueued": notifications_queued,
        "message": message,
    }


def update_queue_session_online_booking(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    doctor_id: str,
    branch_id_raw: str | None,
    booking_date_raw: str,
    slot_id_raw: str,
    enabled: bool,
    reason: str | None = None,
) -> dict:
    """Stop or reopen patient online/QR booking for a specific date and slot without altering OPD queue status."""
    target_date = _parse_date(booking_date_raw)
    today = today_ist()
    if target_date < today:
        raise ClinicQueueError(
            "Online booking can only be changed for today or upcoming dates.",
            code="PAST_DATE_NOT_ALLOWED",
            status_code=400,
        )

    target_dow = VALID_DAYS[target_date.weekday()]
    s_uuid = _parse_uuid(slot_id_raw, "slot")

    doctor, _branch, scope_branch_id = _resolve_clinic_doctor_and_branch(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        doctor_id_raw=doctor_id,
        branch_id_raw=branch_id_raw,
        lock_doctor=True,
    )
    slots = _get_doctor_slots_for_scope(doctor, scope_branch_id)
    slot = next((s for s in slots if s.id == s_uuid), None)
    if slot is None:
        raise ClinicQueueError("Selected time slot was not found.", code="SLOT_NOT_FOUND", status_code=404)
    if slot.day_of_week != target_dow:
        raise ClinicQueueError(
            f"Selected slot is for {slot.day_of_week}, which does not match {target_date.isoformat()} ({target_dow}).",
            code="SLOT_DAY_MISMATCH",
            status_code=400,
        )

    session = _fetch_queue_session(
        db,
        doctor_id=doctor.id,
        branch_id=scope_branch_id,
        queue_date=target_date,
        slot_start_time=slot.start_time,
        slot_end_time=slot.end_time,
    )
    now = utcnow()
    clean_reason = (reason or "").strip()[:500] or None

    if session is None:
        session = QueueSession(
            clinic_id=clinic.id,
            branch_id=scope_branch_id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            room_id=slot.room_id,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
            slot_label=slot.label,
            status="active",
        )
        db.add(session)

    session.slot_id = slot.id
    session.slot_label = slot.label
    session.online_booking_enabled_override = bool(enabled)
    session.online_booking_closed_reason = None if enabled else clean_reason
    session.online_booking_updated_at = now
    session.updated_at = now

    db.commit()
    session = (
        _fetch_queue_session(
            db,
            doctor_id=doctor.id,
            branch_id=scope_branch_id,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
        )
        or session
    )
    slot_range = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
    if enabled:
        message = f"Online booking reopened for {slot_range} on {target_date.isoformat()}."
    else:
        message = (
            f"Online booking stopped for {slot_range} on {target_date.isoformat()}. "
            "Reception walk-in and phone bookings remain open."
        )
    return {
        "session": serialize_queue_session(
            session,
            default_room=slot.room if session is None else None,
            slot=slot,
            queue_date=target_date,
            slot_start_time=slot.start_time,
            early_start_buffer_minutes=resolve_early_start_buffer_minutes(clinic),
        ),
        "message": message,
    }


def _slot_window_state_for_date(
    start_time: str,
    end_time: str,
    *,
    target_date: date,
    today: date,
    current_hhmm: str,
) -> str:
    if target_date > today:
        return "upcoming"
    if target_date < today:
        return "ended"
    now_mins = parse_hhmm_to_minutes(current_hhmm)
    start_mins = parse_hhmm_to_minutes(start_time)
    end_mins = parse_hhmm_to_minutes(end_time)
    if now_mins < start_mins:
        return "upcoming"
    if now_mins < end_mins:
        return "live"
    return "ended"


def list_clinic_active_opds(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    date_raw: str | None = None,
    branch_id_raw: str | None = None,
    allowed_doctor_ids: set[uuid.UUID] | None = None,
) -> dict:
    """Return live, upcoming, and overtime OPD slots for the given date across active doctors in scope.

    Excludes slots whose IST window has ended, or whose session is stopped/ended or unavailable,
    unless a patient is still in consultation or waiting.
    """
    target_date = _parse_date(date_raw)
    target_dow = VALID_DAYS[target_date.weekday()]
    today = today_ist()
    current_hhmm = now_ist_hhmm()
    is_group = clinic.clinic_type == "group"

    all_branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.branch_name.asc())
        ).all()
    )
    branches_by_id = {b.id: b for b in all_branches}

    filter_branch: ClinicBranch | None = None
    if scoped_branch is not None:
        filter_branch = scoped_branch
    elif is_group and branch_id_raw and branch_id_raw.strip() and branch_id_raw.strip().lower() != "all":
        b_uuid = _parse_uuid(branch_id_raw, "branch")
        filter_branch = branches_by_id.get(b_uuid)
        if filter_branch is None:
            raise ClinicQueueError("Selected clinic branch was not found.", code="BRANCH_NOT_FOUND", status_code=404)

    all_doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(*_doctor_eager_options())
            .where(
                ClinicDoctor.clinic_id == clinic.id,
                ClinicDoctor.status == "active",
            )
            .order_by(ClinicDoctor.full_name.asc())
        )
        .unique()
        .all()
    )
    if allowed_doctor_ids is not None:
        all_doctors = [d for d in all_doctors if d.id in allowed_doctor_ids]

    date_bookings = list(
        db.scalars(
            select(QueueBooking)
            .options(joinedload(QueueBooking.room))
            .where(
                QueueBooking.clinic_id == clinic.id,
                QueueBooking.booking_date == target_date,
            )
            .order_by(QueueBooking.queue_position.asc(), QueueBooking.token_number.asc())
        ).all()
    )
    date_sessions = list(
        db.scalars(
            select(QueueSession)
            .options(joinedload(QueueSession.room))
            .where(
                QueueSession.clinic_id == clinic.id,
                QueueSession.queue_date == target_date,
            )
        ).all()
    )

    bookings_by_key: dict[tuple[uuid.UUID, uuid.UUID | None, str, str], list[QueueBooking]] = {}
    for b in date_bookings:
        bookings_by_key.setdefault(
            (b.doctor_id, b.branch_id, b.slot_start_time, b.slot_end_time), []
        ).append(b)

    sessions_by_key: dict[tuple[uuid.UUID, uuid.UUID | None, str, str], QueueSession] = {
        (qs.doctor_id, qs.branch_id, qs.slot_start_time, qs.slot_end_time): qs
        for qs in date_sessions
    }

    opds: list[dict] = []

    def _append_slot_opd(doc: ClinicDoctor, branch_obj: ClinicBranch | None, slot: ClinicDoctorSlot) -> None:
        b_id = branch_obj.id if branch_obj is not None else None
        slot_bookings = bookings_by_key.get((doc.id, b_id, slot.start_time, slot.end_time), [])
        sess = sessions_by_key.get((doc.id, b_id, slot.start_time, slot.end_time))
        sess_status = sess.status if sess else "active"

        # Check unavailability
        is_unavail = False
        unavail_reason: str | None = None
        for u in doc.unavailabilities or []:
            if u.unavailable_date != target_date:
                continue
            if b_id is not None:
                if u.branch_id is not None and u.branch_id != b_id:
                    continue
            elif u.branch_id is not None:
                continue
            if u.is_full_day or u.slot_id == slot.id or (
                u.slot_start_time == slot.start_time and u.slot_end_time == slot.end_time
            ):
                is_unavail = True
                unavail_reason = u.reason
                break

        avg_mins = (
            doc.avg_consultation_minutes
            if (doc.avg_consultation_minutes and doc.avg_consultation_minutes > 0)
            else 15
        )
        total_spots = compute_slot_capacity(slot.start_time, slot.end_time, avg_mins)
        in_consult = [b for b in slot_bookings if b.status == "in_consultation"]
        waiting = sorted(
            [b for b in slot_bookings if b.status in WAITING_STATUSES],
            key=lambda b: (b.queue_position, b.token_number),
        )
        active_used = sum(1 for b in slot_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES)
        arrived_count = sum(1 for b in waiting if b.status == "checked_in")
        completed_count = sum(1 for b in slot_bookings if b.status == "completed")
        win_state = _slot_window_state_for_date(
            slot.start_time,
            slot.end_time,
            target_date=target_date,
            today=today,
            current_hhmm=current_hhmm,
        )
        has_active_patients = bool(in_consult or waiting)
        is_session_closed = sess_status in ("stopped", "ended")
        if (win_state == "ended" or is_session_closed or is_unavail) and not has_active_patients:
            return
        is_overtime = bool(win_state == "ended" and has_active_patients)
        cur = in_consult[0] if in_consult else None
        nxt = select_next_up_waiting_token(waiting)
        room_obj = _resolve_effective_session_room(slot, sess)
        ob_state = resolve_slot_online_booking_state(slot, sess)

        opds.append(
            {
                "key": f"{doc.id}:{b_id or 'main'}:{slot.id}",
                "doctorId": str(doc.id),
                "doctorName": format_doctor(doc),
                "specialization": doc.specialization,
                "branchId": str(b_id) if b_id else None,
                "branchName": branch_obj.branch_name if branch_obj else None,
                "bookingDate": target_date.isoformat(),
                "slotId": str(slot.id),
                "startTime": slot.start_time,
                "endTime": slot.end_time,
                "timeRangeDisplay": f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}",
                "label": slot.label,
                "windowState": win_state,
                "isOvertime": is_overtime,
                "room": _serialize_room_brief(room_obj),
                "roomId": str(room_obj.id) if room_obj else None,
                "roomName": room_obj.room_name if room_obj else None,
                "roomCode": room_obj.room_code if room_obj else None,
                "sessionStatus": sess_status,
                "sessionStatusReason": sess.status_reason if sess else None,
                **ob_state,
                "isUnavailable": is_unavail,
                "unavailabilityReason": unavail_reason,
                "currentToken": {
                    "id": str(cur.id),
                    "tokenCode": cur.token_code,
                    "patientName": cur.patient_name,
                }
                if cur
                else None,
                "nextToken": {
                    "id": str(nxt.id),
                    "tokenCode": nxt.token_code,
                    "patientName": nxt.patient_name,
                    "status": nxt.status,
                }
                if nxt
                else None,
                "waitingCount": len(waiting),
                "arrivedCount": arrived_count,
                "completedCount": completed_count,
                "bookedCount": active_used,
                "totalSpots": total_spots,
                "_sortScore": (
                    1 if cur else 0,
                    1 if (win_state == "live" and not is_unavail and not is_session_closed) else 0,
                    1 if len(waiting) > 0 else 0,
                    1 if (win_state == "upcoming" and not is_unavail) else 0,
                ),
            }
        )

    for doc in all_doctors:
        if is_group:
            if filter_branch is not None:
                mapped_ids = {m.branch_id for m in (doc.branch_mappings or [])}
                if filter_branch.id not in mapped_ids and doc.branch_id != filter_branch.id:
                    continue
                target_branches = [filter_branch]
            else:
                mapped_ids = {m.branch_id for m in (doc.branch_mappings or [])}
                if doc.branch_id:
                    mapped_ids.add(doc.branch_id)
                target_branches = [
                    branches_by_id[bid]
                    for bid in mapped_ids
                    if bid in branches_by_id and branches_by_id[bid].status == "active"
                ]
                target_branches.sort(key=lambda b: (not b.is_primary, b.branch_name))
            for br in target_branches:
                day_slots = sorted(
                    [s for s in (doc.slots or []) if s.branch_id == br.id and s.day_of_week == target_dow],
                    key=lambda s: (s.start_time, s.display_order),
                )
                for slot in day_slots:
                    _append_slot_opd(doc, br, slot)
        else:
            day_slots = sorted(
                [s for s in (doc.slots or []) if s.branch_id is None and s.day_of_week == target_dow],
                key=lambda s: (s.start_time, s.display_order),
            )
            for slot in day_slots:
                _append_slot_opd(doc, None, slot)

    opds.sort(
        key=lambda item: (
            -item["_sortScore"][0],
            -item["_sortScore"][1],
            -item["_sortScore"][2],
            -item["_sortScore"][3],
            item["startTime"],
            (item["roomName"] or "ZZZ").lower(),
            item["doctorName"].lower(),
        )
    )
    for item in opds:
        item.pop("_sortScore", None)

    return {
        "date": target_date.isoformat(),
        "dayOfWeek": target_dow,
        "currentTimeIst": current_hhmm,
        "opds": opds,
    }


def get_public_waiting_room_display(
    db: Session,
    *,
    slug: str,
    branch_id_raw: str | None = None,
    slot_id_raw: str | None = None,
) -> dict:
    """Return a strictly PII-free, read-only snapshot of today's concurrent OPDs
    (or a single scoped OPD slot) for a clinic's public Waiting Room TV display.
    """
    normalized_slug = (slug or "").strip().lower()
    if not normalized_slug:
        raise ClinicQueueError("Clinic not found.", code="CLINIC_NOT_FOUND", status_code=404)

    clinic = db.scalar(
        select(ClinicRegistration).where(
            ClinicRegistration.slug == normalized_slug,
            ClinicRegistration.status == "active",
        )
    )
    if clinic is None:
        raise ClinicQueueError("Clinic not found.", code="CLINIC_NOT_FOUND", status_code=404)

    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    current_hhmm = now_ist_hhmm()
    is_group = clinic.clinic_type == "group"

    all_branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id, ClinicBranch.status == "active")
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.branch_name.asc())
        ).all()
    )
    branches_by_id = {b.id: b for b in all_branches}

    filter_branch: ClinicBranch | None = None
    if branch_id_raw and branch_id_raw.strip() and branch_id_raw.strip().lower() != "all":
        b_uuid = _parse_uuid(branch_id_raw, "branch")
        filter_branch = branches_by_id.get(b_uuid)
        if filter_branch is None:
            raise ClinicQueueError(
                "Selected clinic branch was not found.",
                code="BRANCH_NOT_FOUND",
                status_code=404,
            )

    all_doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(*_doctor_eager_options())
            .where(
                ClinicDoctor.clinic_id == clinic.id,
                ClinicDoctor.status == "active",
            )
            .order_by(ClinicDoctor.full_name.asc())
        )
        .unique()
        .all()
    )

    today_bookings = list(
        db.scalars(
            select(QueueBooking)
            .options(joinedload(QueueBooking.room))
            .where(
                QueueBooking.clinic_id == clinic.id,
                QueueBooking.booking_date == today,
            )
            .order_by(QueueBooking.queue_position.asc(), QueueBooking.token_number.asc())
        ).all()
    )
    today_sessions = list(
        db.scalars(
            select(QueueSession)
            .options(joinedload(QueueSession.room))
            .where(
                QueueSession.clinic_id == clinic.id,
                QueueSession.queue_date == today,
            )
        ).all()
    )

    bookings_by_key: dict[tuple[uuid.UUID, uuid.UUID | None, str, str], list[QueueBooking]] = {}
    for b in today_bookings:
        bookings_by_key.setdefault(
            (b.doctor_id, b.branch_id, b.slot_start_time, b.slot_end_time), []
        ).append(b)

    sessions_by_key: dict[tuple[uuid.UUID, uuid.UUID | None, str, str], QueueSession] = {
        (qs.doctor_id, qs.branch_id, qs.slot_start_time, qs.slot_end_time): qs
        for qs in today_sessions
    }

    opds: list[dict] = []

    def _append_display_opd(doc: ClinicDoctor, branch_obj: ClinicBranch | None, slot: ClinicDoctorSlot) -> None:
        b_id = branch_obj.id if branch_obj is not None else None
        slot_bookings = bookings_by_key.get((doc.id, b_id, slot.start_time, slot.end_time), [])
        sess = sessions_by_key.get((doc.id, b_id, slot.start_time, slot.end_time))
        sess_status = sess.status if sess else "active"

        is_unavail = False
        unavail_reason: str | None = None
        for u in doc.unavailabilities or []:
            if u.unavailable_date != today:
                continue
            if b_id is not None:
                if u.branch_id is not None and u.branch_id != b_id:
                    continue
            elif u.branch_id is not None:
                continue
            if u.is_full_day or u.slot_id == slot.id or (
                u.slot_start_time == slot.start_time and u.slot_end_time == slot.end_time
            ):
                is_unavail = True
                unavail_reason = u.reason
                break

        in_consult = [b for b in slot_bookings if b.status == "in_consultation"]
        waiting = sorted(
            [b for b in slot_bookings if b.status in WAITING_STATUSES],
            key=lambda b: (b.queue_position, b.token_number),
        )
        arrived_count = sum(1 for b in waiting if b.status == "checked_in")
        completed_count = sum(1 for b in slot_bookings if b.status == "completed")
        win_state = _slot_window_state_for_date(
            slot.start_time,
            slot.end_time,
            target_date=today,
            today=today,
            current_hhmm=current_hhmm,
        )
        cur = in_consult[0] if in_consult else None
        room_obj = _resolve_effective_session_room(slot, sess)
        started_at_iso, started_at_display, late_start_minutes = _compute_session_start_meta(sess)
        has_consultation_activity = bool(cur is not None or completed_count > 0)
        is_started = bool(
            (sess is not None and sess.started_at is not None) or has_consultation_activity
        )

        if is_unavail:
            display_status = "unavailable"
            status_reason = unavail_reason
        elif sess_status in ("stopped", "ended"):
            display_status = "ended"
            status_reason = sess.status_reason if sess else None
        elif sess_status == "paused":
            display_status = "paused"
            status_reason = sess.status_reason if sess else None
        elif cur is not None:
            display_status = "serving"
            status_reason = None
        elif win_state == "ended" and len(waiting) == 0:
            display_status = "ended"
            status_reason = None
        elif not is_started:
            display_status = "not_started"
            status_reason = None
        else:
            display_status = "active"
            status_reason = None

        status_priority = {
            "serving": 0,
            "active": 1,
            "paused": 2,
            "not_started": 3,
            "ended": 4,
            "unavailable": 5,
        }[display_status]

        opds.append(
            {
                "key": f"{doc.id}:{b_id or 'main'}:{slot.id}",
                "slotId": str(slot.id),
                "doctorId": str(doc.id),
                "doctorName": format_doctor(doc),
                "specialization": doc.specialization,
                "qualification": doc.qualification,
                "branchId": str(b_id) if b_id else None,
                "branchName": branch_obj.branch_name if branch_obj else None,
                "room": (
                    {
                        "id": str(room_obj.id),
                        "roomName": room_obj.room_name,
                        "roomCode": room_obj.room_code,
                        "floorOrWing": room_obj.floor_or_wing,
                    }
                    if room_obj
                    else None
                ),
                "roomName": room_obj.room_name if room_obj else None,
                "roomCode": room_obj.room_code if room_obj else None,
                "floorOrWing": room_obj.floor_or_wing if room_obj else None,
                "startTime": slot.start_time,
                "endTime": slot.end_time,
                "timeRangeDisplay": f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}",
                "label": slot.label,
                "windowState": win_state,
                "sessionStatus": sess_status,
                "displayStatus": display_status,
                "statusReason": status_reason,
                "startedAt": started_at_iso,
                "startedAtDisplay": started_at_display,
                "isStarted": is_started,
                "lateStartMinutes": late_start_minutes,
                "nowServing": (
                    {
                        "tokenCode": cur.token_code,
                        "tokenNumber": cur.token_number,
                    }
                    if cur
                    else None
                ),
                "nextUp": [
                    {
                        "tokenCode": b.token_code,
                        "tokenNumber": b.token_number,
                        "arrived": b.status == "checked_in",
                        "isMissedRequeued": b.status == "missed",
                    }
                    for b in waiting[:5]
                ],
                "waitingCount": len(waiting),
                "arrivedCount": arrived_count,
                "completedCount": completed_count,
                "_sortKey": (
                    status_priority,
                    (room_obj.room_name.lower() if room_obj and room_obj.room_name else "zzz"),
                    slot.start_time,
                    doc.full_name.lower(),
                ),
            }
        )

    selected_slot_meta: dict | None = None
    matched_doc: ClinicDoctor | None = None
    matched_branch: ClinicBranch | None = None
    matched_slot: ClinicDoctorSlot | None = None

    if slot_id_raw and slot_id_raw.strip():
        try:
            slot_uuid = uuid.UUID(slot_id_raw.strip())
        except ValueError:
            raise ClinicQueueError(
                "Selected OPD session was not found.",
                code="SLOT_NOT_FOUND",
                status_code=404,
            )

        for doc in all_doctors:
            for slot in doc.slots or []:
                if slot.id == slot_uuid:
                    matched_doc = doc
                    matched_slot = slot
                    break
            if matched_slot is not None:
                break

        if matched_doc is None or matched_slot is None:
            raise ClinicQueueError(
                "Selected OPD session was not found.",
                code="SLOT_NOT_FOUND",
                status_code=404,
            )

        if is_group:
            mapped_ids = {
                m.branch_id for m in (matched_doc.branch_mappings or []) if m.status == "active"
            }
            if matched_doc.branch_id:
                mapped_ids.add(matched_doc.branch_id)
            if filter_branch is not None:
                if matched_slot.branch_id != filter_branch.id or filter_branch.id not in mapped_ids:
                    raise ClinicQueueError(
                        "Selected OPD session was not found for this branch.",
                        code="SLOT_NOT_FOUND",
                        status_code=404,
                    )
                matched_branch = filter_branch
            else:
                if (
                    matched_slot.branch_id is None
                    or matched_slot.branch_id not in branches_by_id
                    or matched_slot.branch_id not in mapped_ids
                ):
                    raise ClinicQueueError(
                        "Selected OPD session was not found.",
                        code="SLOT_NOT_FOUND",
                        status_code=404,
                    )
                matched_branch = branches_by_id[matched_slot.branch_id]
        else:
            if matched_slot.branch_id is not None:
                raise ClinicQueueError(
                    "Selected OPD session was not found.",
                    code="SLOT_NOT_FOUND",
                    status_code=404,
                )
            matched_branch = None

        matched_sess = (
            sessions_by_key.get(
                (
                    matched_doc.id,
                    matched_branch.id if matched_branch else None,
                    matched_slot.start_time,
                    matched_slot.end_time,
                )
            )
            if matched_slot.day_of_week == today_dow
            else None
        )
        matched_room = _resolve_effective_session_room(matched_slot, matched_sess)
        selected_slot_meta = {
            "slotId": str(matched_slot.id),
            "doctorId": str(matched_doc.id),
            "doctorName": format_doctor(matched_doc),
            "specialization": matched_doc.specialization,
            "branchId": str(matched_branch.id) if matched_branch else None,
            "branchName": matched_branch.branch_name if matched_branch else None,
            "roomName": matched_room.room_name if matched_room else None,
            "dayOfWeek": matched_slot.day_of_week,
            "startTime": matched_slot.start_time,
            "endTime": matched_slot.end_time,
            "timeRangeDisplay": f"{format_hhmm_12h(matched_slot.start_time)} – {format_hhmm_12h(matched_slot.end_time)}",
            "label": matched_slot.label,
            "isScheduledToday": matched_slot.day_of_week == today_dow,
        }

    if matched_slot is not None and matched_doc is not None:
        if matched_slot.day_of_week == today_dow:
            _append_display_opd(matched_doc, matched_branch, matched_slot)
    else:
        for doc in all_doctors:
            if is_group:
                if filter_branch is not None:
                    mapped_ids = {
                        m.branch_id for m in (doc.branch_mappings or []) if m.status == "active"
                    }
                    if filter_branch.id not in mapped_ids and doc.branch_id != filter_branch.id:
                        continue
                    target_branches = [filter_branch]
                else:
                    mapped_ids = {
                        m.branch_id for m in (doc.branch_mappings or []) if m.status == "active"
                    }
                    if doc.branch_id:
                        mapped_ids.add(doc.branch_id)
                    target_branches = [
                        branches_by_id[bid]
                        for bid in mapped_ids
                        if bid in branches_by_id
                    ]
                    target_branches.sort(key=lambda b: (not b.is_primary, b.branch_name))
                for br in target_branches:
                    day_slots = sorted(
                        [s for s in (doc.slots or []) if s.branch_id == br.id and s.day_of_week == today_dow],
                        key=lambda s: (s.start_time, s.display_order),
                    )
                    for slot in day_slots:
                        _append_display_opd(doc, br, slot)
            else:
                day_slots = sorted(
                    [s for s in (doc.slots or []) if s.branch_id is None and s.day_of_week == today_dow],
                    key=lambda s: (s.start_time, s.display_order),
                )
                for slot in day_slots:
                    _append_display_opd(doc, None, slot)

    opds.sort(key=lambda item: item["_sortKey"])
    for item in opds:
        item.pop("_sortKey", None)

    return {
        "clinic": {
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "city": clinic.city,
            "state": clinic.state,
        },
        "selectedBranch": (
            {
                "id": str(filter_branch.id),
                "branchName": filter_branch.branch_name,
                "branchCode": filter_branch.branch_code,
                "city": filter_branch.city,
            }
            if filter_branch
            else None
        ),
        "selectedSlot": selected_slot_meta,
        "branches": [
            {
                "id": str(b.id),
                "branchName": b.branch_name,
                "branchCode": b.branch_code,
                "city": b.city,
                "isPrimary": bool(b.is_primary),
            }
            for b in all_branches
        ],
        "date": today.isoformat(),
        "dayOfWeek": today_dow,
        "currentTimeIst": current_hhmm,
        "serverTimestamp": _iso(utcnow()),
        "refreshIntervalSeconds": 5,
        "summary": {
            "totalOpds": len(opds),
            "liveOpds": sum(1 for o in opds if o["displayStatus"] in ("serving", "active", "paused")),
            "servingCount": sum(1 for o in opds if o["displayStatus"] == "serving"),
            "pausedCount": sum(1 for o in opds if o["displayStatus"] == "paused"),
            "notStartedCount": sum(1 for o in opds if o["displayStatus"] == "not_started"),
            "totalWaiting": sum(
                o["waitingCount"]
                for o in opds
                if o["displayStatus"] not in ("ended", "unavailable")
            ),
        },
        "opds": opds,
    }


TIME_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
VALID_TOKEN_LIST_STATUSES = frozenset(
    ("booked", "checked_in", "in_consultation", "completed", "missed", "no_show", "cancelled")
)
TOKEN_LIST_STATUS_GROUPS: dict[str, tuple[str, ...]] = {
    "active": ("booked", "checked_in", "in_consultation"),
    "missed_no_show": ("missed", "no_show"),
}


def _parse_optional_hhmm(raw: str | None, label: str) -> str | None:
    if not raw or not raw.strip():
        return None
    clean = raw.strip()
    if not TIME_HHMM_RE.match(clean):
        raise ClinicQueueError(
            f"{label} must use HH:MM 24-hour format.",
            code="INVALID_TIME_FILTER",
            status_code=400,
        )
    return clean


def _parse_status_filter(raw: str | None) -> list[str] | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    resolved: list[str] = []
    for part in raw.split(","):
        key = part.strip().lower()
        if not key or key == "all":
            continue
        if key in TOKEN_LIST_STATUS_GROUPS:
            for s in TOKEN_LIST_STATUS_GROUPS[key]:
                if s not in resolved:
                    resolved.append(s)
        elif key in VALID_TOKEN_LIST_STATUSES:
            if key not in resolved:
                resolved.append(key)
        else:
            raise ClinicQueueError(
                f"Invalid status filter '{part.strip()}'.",
                code="INVALID_STATUS_FILTER",
                status_code=400,
            )
    return resolved or None


def _serialize_listed_queue_token(booking: QueueBooking) -> dict:
    base = serialize_clinic_queue_token(booking)
    slot_obj = getattr(booking, "slot", None)
    room_obj = getattr(booking, "room", None) or (getattr(slot_obj, "room", None) if slot_obj else None)
    clinic_obj = getattr(booking, "clinic", None)
    branch_obj = getattr(booking, "branch", None)
    doctor_obj = getattr(booking, "doctor", None)

    resolved_room_name = booking.room_name or (room_obj.room_name if room_obj else None)
    slot_window_display = (
        f"{format_hhmm_12h(booking.slot_start_time)} – {format_hhmm_12h(booking.slot_end_time)}"
        if booking.slot_start_time and booking.slot_end_time
        else None
    )

    return {
        **base,
        "roomId": str(booking.room_id) if booking.room_id else (str(room_obj.id) if room_obj else None),
        "roomName": resolved_room_name,
        "roomCode": room_obj.room_code if room_obj else None,
        "floorOrWing": room_obj.floor_or_wing if room_obj else None,
        "slotWindowDisplay": slot_window_display,
        "calledAt": _iso(booking.called_at),
        "consultationStartedAt": _iso(booking.consultation_started_at),
        "updatedAt": _iso(booking.updated_at),
        "clinicId": str(booking.clinic_id),
        "clinicName": clinic_obj.clinic_name if clinic_obj else None,
        "branchId": str(booking.branch_id) if booking.branch_id else None,
        "branchName": branch_obj.branch_name if branch_obj else None,
        "branchCity": branch_obj.city if branch_obj else None,
        "doctorId": str(booking.doctor_id),
        "doctorName": format_doctor(doctor_obj) if doctor_obj else "Doctor",
        "doctorSpecialization": doctor_obj.specialization if doctor_obj else None,
    }


def _build_available_token_slots(
    db: Session,
    *,
    clinic: ClinicRegistration | None,
    effective_branch_id: uuid.UUID | None,
    effective_doctor_ids: list[uuid.UUID] | None,
    scope_conditions: list,
) -> list[dict]:
    options_by_value: dict[str, dict] = {}

    # 1. Active configured weekly slots in scope
    slot_stmt = select(ClinicDoctorSlot).options(
        joinedload(ClinicDoctorSlot.doctor),
        joinedload(ClinicDoctorSlot.branch),
    )
    if effective_doctor_ids is not None:
        if not effective_doctor_ids:
            configured_slots: list[ClinicDoctorSlot] = []
        else:
            slot_stmt = slot_stmt.where(ClinicDoctorSlot.doctor_id.in_(effective_doctor_ids))
            if effective_branch_id is not None:
                slot_stmt = slot_stmt.where(ClinicDoctorSlot.branch_id == effective_branch_id)
            configured_slots = list(db.scalars(slot_stmt).all())
    elif clinic is not None:
        slot_stmt = slot_stmt.join(ClinicDoctor, ClinicDoctorSlot.doctor_id == ClinicDoctor.id).where(
            ClinicDoctor.clinic_id == clinic.id
        )
        if effective_branch_id is not None:
            slot_stmt = slot_stmt.where(ClinicDoctorSlot.branch_id == effective_branch_id)
        configured_slots = list(db.scalars(slot_stmt).all())
    else:
        configured_slots = []

    for slot in configured_slots:
        val = str(slot.id)
        window_display = f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}"
        doc_name = format_doctor(slot.doctor) if slot.doctor else None
        branch_name = slot.branch.branch_name if slot.branch else None
        label_parts = [slot.day_of_week, window_display]
        if slot.label:
            label_parts.append(slot.label)
        if doc_name and (effective_doctor_ids is None or len(effective_doctor_ids) != 1):
            label_parts.append(doc_name)
        options_by_value[val] = {
            "value": val,
            "slotId": val,
            "dayOfWeek": slot.day_of_week,
            "startTime": slot.start_time,
            "endTime": slot.end_time,
            "timeRangeDisplay": window_display,
            "label": slot.label,
            "doctorId": str(slot.doctor_id),
            "doctorName": doc_name,
            "branchId": str(slot.branch_id) if slot.branch_id else None,
            "branchName": branch_name,
            "displayLabel": " · ".join(label_parts),
        }

    # 2. Any slots present in matching bookings whose slot_id was cleared or deleted
    booking_slots_stmt = (
        select(
            QueueBooking.slot_id,
            QueueBooking.slot_start_time,
            QueueBooking.slot_end_time,
            QueueBooking.slot_label,
        )
        .where(*scope_conditions)
        .distinct()
    )
    for b_slot_id, b_start, b_end, b_label in db.execute(booking_slots_stmt).all():
        if b_slot_id is not None and str(b_slot_id) in options_by_value:
            continue
        if b_slot_id is not None:
            val = str(b_slot_id)
        else:
            val = f"window:{b_start}-{b_end}"
        if val in options_by_value:
            continue
        window_display = f"{format_hhmm_12h(b_start)} – {format_hhmm_12h(b_end)}"
        label_parts = [window_display]
        if b_label:
            label_parts.append(b_label)
        options_by_value[val] = {
            "value": val,
            "slotId": str(b_slot_id) if b_slot_id else None,
            "dayOfWeek": None,
            "startTime": b_start,
            "endTime": b_end,
            "timeRangeDisplay": window_display,
            "label": b_label,
            "doctorId": None,
            "doctorName": None,
            "branchId": None,
            "branchName": None,
            "displayLabel": " · ".join(label_parts),
        }

    return sorted(
        options_by_value.values(),
        key=lambda item: (
            DAY_INDEX.get(item["dayOfWeek"], 99) if item["dayOfWeek"] else 99,
            item["startTime"] or "",
            item["endTime"] or "",
            item["displayLabel"],
        ),
    )


def list_queue_tokens(
    db: Session,
    *,
    clinic: ClinicRegistration | None = None,
    scoped_branch: ClinicBranch | None = None,
    allowed_clinic_doctor_ids: list[uuid.UUID] | None = None,
    clinic_doctor_id_raw: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    slot_id_raw: str | None = None,
    time_from_raw: str | None = None,
    time_to_raw: str | None = None,
    status_raw: str | None = None,
    booking_source_raw: str | None = None,
    search_raw: str | None = None,
    page: int = 1,
    page_size: int = 25,
) -> dict:
    """List generated queue tokens with rich filters, status counter summary, and pagination."""
    page = max(1, int(page))
    page_size = max(1, min(100, int(page_size)))

    start_date = _parse_date(start_date_raw) if (start_date_raw and start_date_raw.strip()) else None
    end_date = _parse_date(end_date_raw) if (end_date_raw and end_date_raw.strip()) else None
    if start_date and end_date and start_date > end_date:
        raise ClinicQueueError(
            "Start date cannot be after end date.",
            code="INVALID_DATE_RANGE",
            status_code=400,
        )

    time_from = _parse_optional_hhmm(time_from_raw, "Start time")
    time_to = _parse_optional_hhmm(time_to_raw, "End time")
    if time_from and time_to and time_from > time_to:
        raise ClinicQueueError(
            "Start time cannot be after end time.",
            code="INVALID_TIME_RANGE",
            status_code=400,
        )

    status_values = _parse_status_filter(status_raw)

    booking_source: str | None = None
    if booking_source_raw and booking_source_raw.strip() and booking_source_raw.strip().lower() != "all":
        candidate_source = booking_source_raw.strip().lower()
        if candidate_source not in BOOKING_SOURCE_LABELS:
            raise ClinicQueueError(
                f"Invalid booking source '{booking_source_raw.strip()}'.",
                code="INVALID_BOOKING_SOURCE",
                status_code=400,
            )
        booking_source = candidate_source

    # Resolve scope conditions
    scope_conditions: list = []
    effective_branch_id: uuid.UUID | None = None
    effective_doctor_ids: list[uuid.UUID] | None = None

    if clinic is not None:
        scope_conditions.append(QueueBooking.clinic_id == clinic.id)

        if scoped_branch is not None:
            effective_branch_id = scoped_branch.id
            scope_conditions.append(QueueBooking.branch_id == scoped_branch.id)
        elif branch_id_raw and branch_id_raw.strip() and branch_id_raw.strip().lower() != "all":
            b_uuid = _parse_uuid(branch_id_raw, "branch")
            branch_obj = db.scalar(
                select(ClinicBranch).where(
                    ClinicBranch.id == b_uuid,
                    ClinicBranch.clinic_id == clinic.id,
                )
            )
            if branch_obj is None:
                raise ClinicQueueError(
                    "Selected clinic branch was not found.",
                    code="BRANCH_NOT_FOUND",
                    status_code=404,
                )
            effective_branch_id = branch_obj.id
            scope_conditions.append(QueueBooking.branch_id == branch_obj.id)

        if doctor_id_raw and doctor_id_raw.strip() and doctor_id_raw.strip().lower() != "all":
            d_uuid = _parse_uuid(doctor_id_raw, "doctor")
            doctor_obj = db.scalar(
                select(ClinicDoctor)
                .options(selectinload(ClinicDoctor.branch_mappings))
                .where(
                    ClinicDoctor.id == d_uuid,
                    ClinicDoctor.clinic_id == clinic.id,
                )
            )
            if doctor_obj is None:
                raise ClinicQueueError(
                    "Doctor not found in your clinic.",
                    code="DOCTOR_NOT_FOUND",
                    status_code=404,
                )
            if scoped_branch is not None:
                is_mapped = any(m.branch_id == scoped_branch.id for m in (doctor_obj.branch_mappings or []))
                if not is_mapped and doctor_obj.branch_id != scoped_branch.id:
                    raise ClinicQueueError(
                        "This doctor is not assigned to your clinic branch.",
                        code="DOCTOR_NOT_IN_BRANCH",
                        status_code=403,
                    )
            effective_doctor_ids = [doctor_obj.id]
            scope_conditions.append(QueueBooking.doctor_id == doctor_obj.id)

    elif allowed_clinic_doctor_ids is not None:
        if not allowed_clinic_doctor_ids:
            return {
                "items": [],
                "total": 0,
                "page": page,
                "pageSize": page_size,
                "summary": {
                    "totalGenerated": 0,
                    "activeWaiting": 0,
                    "booked": 0,
                    "checkedIn": 0,
                    "inConsultation": 0,
                    "served": 0,
                    "missedNoShow": 0,
                    "missed": 0,
                    "noShow": 0,
                    "cancelled": 0,
                },
                "availableSlots": [],
            }
        allowed_set = set(allowed_clinic_doctor_ids)
        if (
            clinic_doctor_id_raw
            and clinic_doctor_id_raw.strip()
            and clinic_doctor_id_raw.strip().lower() != "all"
        ):
            cd_uuid = _parse_uuid(clinic_doctor_id_raw, "clinic doctor")
            if cd_uuid not in allowed_set:
                raise ClinicQueueError(
                    "Accepted clinic link not found.",
                    code="CLINIC_LINK_NOT_FOUND",
                    status_code=404,
                )
            effective_doctor_ids = [cd_uuid]
            scope_conditions.append(QueueBooking.doctor_id == cd_uuid)
        else:
            effective_doctor_ids = list(allowed_clinic_doctor_ids)
            scope_conditions.append(QueueBooking.doctor_id.in_(effective_doctor_ids))

        if branch_id_raw and branch_id_raw.strip() and branch_id_raw.strip().lower() != "all":
            b_uuid = _parse_uuid(branch_id_raw, "branch")
            effective_branch_id = b_uuid
            scope_conditions.append(QueueBooking.branch_id == b_uuid)
    else:
        raise ClinicQueueError(
            "A clinic or doctor scope is required to list tokens.",
            code="SCOPE_REQUIRED",
            status_code=400,
        )

    # Conditions excluding status (used for summary counter cards so clicking a card preserves all counts)
    base_conditions = list(scope_conditions)

    if start_date is not None:
        base_conditions.append(QueueBooking.booking_date >= start_date)
    if end_date is not None:
        base_conditions.append(QueueBooking.booking_date <= end_date)

    if slot_id_raw and slot_id_raw.strip() and slot_id_raw.strip().lower() != "all":
        clean_slot = slot_id_raw.strip()
        if clean_slot.startswith("window:"):
            window_part = clean_slot[len("window:") :]
            parts = window_part.split("-", 1)
            if len(parts) != 2 or not TIME_HHMM_RE.match(parts[0]) or not TIME_HHMM_RE.match(parts[1]):
                raise ClinicQueueError(
                    "Invalid slot window filter.",
                    code="INVALID_SLOT_ID",
                    status_code=400,
                )
            base_conditions.append(QueueBooking.slot_start_time == parts[0])
            base_conditions.append(QueueBooking.slot_end_time == parts[1])
        else:
            s_uuid = _parse_uuid(clean_slot, "slot")
            base_conditions.append(QueueBooking.slot_id == s_uuid)

    if time_from is not None:
        base_conditions.append(QueueBooking.tentative_time >= time_from)
    if time_to is not None:
        base_conditions.append(QueueBooking.tentative_time <= time_to)

    if booking_source is not None:
        base_conditions.append(QueueBooking.booking_source == booking_source)

    if search_raw and search_raw.strip():
        clean_search = search_raw.strip()
        like_term = f"%{clean_search}%"
        search_clauses = [
            QueueBooking.patient_name.ilike(like_term),
            QueueBooking.patient_phone.ilike(like_term),
            QueueBooking.token_code.ilike(like_term),
            QueueBooking.patient_email.ilike(like_term),
        ]
        digits = re.sub(r"\D", "", clean_search)
        if digits and digits != clean_search:
            search_clauses.append(QueueBooking.patient_phone.ilike(f"%{digits}%"))
        base_conditions.append(or_(*search_clauses))

    # Summary counters across base_conditions (independent of status filter)
    counts_by_status: dict[str, int] = {s: 0 for s in VALID_TOKEN_LIST_STATUSES}
    counts_rows = db.execute(
        select(QueueBooking.status, func.count(QueueBooking.id))
        .where(*base_conditions)
        .group_by(QueueBooking.status)
    ).all()
    for st, cnt in counts_rows:
        counts_by_status[st] = int(cnt or 0)

    total_generated = sum(counts_by_status.values())
    active_waiting = (
        counts_by_status["booked"]
        + counts_by_status["checked_in"]
        + counts_by_status["in_consultation"]
    )
    served = counts_by_status["completed"]
    missed_no_show = counts_by_status["missed"] + counts_by_status["no_show"]
    cancelled = counts_by_status["cancelled"]

    # Apply status filter for paginated items
    item_conditions = list(base_conditions)
    if status_values:
        item_conditions.append(QueueBooking.status.in_(status_values))
        total = sum(counts_by_status.get(s, 0) for s in status_values)
    else:
        total = total_generated

    offset = (page - 1) * page_size
    rows = list(
        db.scalars(
            select(QueueBooking)
            .options(
                joinedload(QueueBooking.clinic),
                joinedload(QueueBooking.branch),
                joinedload(QueueBooking.doctor),
                joinedload(QueueBooking.slot).joinedload(ClinicDoctorSlot.room),
                joinedload(QueueBooking.room),
            )
            .where(*item_conditions)
            .order_by(
                QueueBooking.booking_date.desc(),
                QueueBooking.created_at.desc(),
                QueueBooking.token_number.desc(),
            )
            .offset(offset)
            .limit(page_size)
        ).all()
    )

    available_slots = _build_available_token_slots(
        db,
        clinic=clinic,
        effective_branch_id=effective_branch_id,
        effective_doctor_ids=effective_doctor_ids,
        scope_conditions=scope_conditions,
    )

    return {
        "items": [_serialize_listed_queue_token(b) for b in rows],
        "total": total,
        "page": page,
        "pageSize": page_size,
        "summary": {
            "totalGenerated": total_generated,
            "activeWaiting": active_waiting,
            "booked": counts_by_status["booked"],
            "checkedIn": counts_by_status["checked_in"],
            "inConsultation": counts_by_status["in_consultation"],
            "served": served,
            "missedNoShow": missed_no_show,
            "missed": counts_by_status["missed"],
            "noShow": counts_by_status["no_show"],
            "cancelled": cancelled,
        },
        "availableSlots": available_slots,
    }
