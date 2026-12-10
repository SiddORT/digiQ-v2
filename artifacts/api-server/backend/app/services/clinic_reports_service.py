import csv
import io
import statistics
import uuid
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicOpdRoom,
    ClinicRegistration,
    QueueBooking,
)
from app.services.clinic_dashboard_service import (
    PHONE_WALKIN_SOURCES,
    QR_ONLINE_SOURCES,
    _doctor_in_branch,
    _slot_is_unavailable_on_date,
    _slots_for_doctor_in_scope,
)
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import (
    ACTIVE_CAPACITY_EXCLUDED_STATUSES,
    DATE_ISO_RE,
    VALID_DAYS,
    compute_slot_capacity,
    format_hhmm_12h,
    today_ist,
)

MAX_REPORT_RANGE_DAYS = 366

VALID_PRESETS = {"today", "last_7_days", "last_30_days", "this_month", "custom"}
VALID_BOOKING_SOURCES = {"qr_guest", "qr_patient", "portal_guest", "walk_in", "phone"}

BOOKING_SOURCE_DISPLAY: dict[str, str] = {
    "qr_guest": "QR Guest",
    "qr_patient": "QR Patient",
    "portal_guest": "Portal Guest",
    "walk_in": "Walk-in",
    "phone": "Phone",
}

AGE_BUCKETS = [
    ("0–17", 0, 17),
    ("18–30", 18, 30),
    ("31–45", 31, 45),
    ("46–60", 46, 60),
    ("60+", 61, 200),
]


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_optional_uuid(raw: str | None, param_name: str, error_code: str) -> uuid.UUID | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    try:
        return uuid.UUID(raw.strip())
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {param_name} parameter.", "code": error_code},
        ) from exc


def _parse_iso_date(raw: str | None, field_name: str) -> date | None:
    if not raw or not raw.strip():
        return None
    cleaned = raw.strip()
    if not DATE_ISO_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {field_name} format. Expected YYYY-MM-DD.", "code": "INVALID_DATE"},
        )
    try:
        return date.fromisoformat(cleaned)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {field_name} value.", "code": "INVALID_DATE"},
        ) from exc


def resolve_date_range(
    preset: str | None,
    start_date_raw: str | None,
    end_date_raw: str | None,
) -> tuple[str, date, date]:
    today = today_ist()
    normalized_preset = (preset or "").strip().lower()

    if normalized_preset and normalized_preset not in VALID_PRESETS:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid date range preset.", "code": "INVALID_PRESET"},
        )

    parsed_start = _parse_iso_date(start_date_raw, "startDate")
    parsed_end = _parse_iso_date(end_date_raw, "endDate")

    if not normalized_preset:
        if parsed_start or parsed_end:
            normalized_preset = "custom"
        else:
            normalized_preset = "last_30_days"

    if normalized_preset == "today":
        start_d, end_d = today, today
    elif normalized_preset == "last_7_days":
        start_d, end_d = today - timedelta(days=6), today
    elif normalized_preset == "last_30_days":
        start_d, end_d = today - timedelta(days=29), today
    elif normalized_preset == "this_month":
        start_d, end_d = today.replace(day=1), today
    else:
        end_d = parsed_end or today
        start_d = parsed_start or (end_d - timedelta(days=29))

    if start_d > end_d:
        raise HTTPException(
            status_code=400,
            detail={"error": "Start date must be on or before end date.", "code": "INVALID_DATE_RANGE"},
        )

    if (end_d - start_d).days + 1 > MAX_REPORT_RANGE_DAYS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Date range cannot exceed {MAX_REPORT_RANGE_DAYS} days.",
                "code": "DATE_RANGE_TOO_LARGE",
            },
        )

    return normalized_preset, start_d, end_d


def _normalize_booking_source(raw: str | None) -> str | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    cleaned = raw.strip().lower()
    if cleaned not in VALID_BOOKING_SOURCES:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid bookingSource filter.", "code": "INVALID_BOOKING_SOURCE"},
        )
    return cleaned


def _pct(numerator: int | float, denominator: int | float) -> float:
    if not denominator:
        return 0.0
    return round((float(numerator) / float(denominator)) * 100.0, 1)


def _round1(val: float | None) -> float | None:
    if val is None:
        return None
    return round(val, 1)


def _booking_wait_minutes(booking: QueueBooking) -> float | None:
    checked = _ensure_utc(booking.checked_in_at)
    started = _ensure_utc(booking.consultation_started_at)
    called = _ensure_utc(booking.called_at)

    if checked is not None and started is not None:
        mins = (started - checked).total_seconds() / 60.0
        if 0.0 <= mins <= 720.0:
            return mins
    if checked is not None and called is not None:
        mins = (called - checked).total_seconds() / 60.0
        if 0.0 <= mins <= 720.0:
            return mins
    return None


def _booking_consult_minutes(booking: QueueBooking) -> float | None:
    started = _ensure_utc(booking.consultation_started_at)
    completed = _ensure_utc(booking.completed_at)
    if started is not None and completed is not None:
        mins = (completed - started).total_seconds() / 60.0
        if 0.0 <= mins <= 360.0:
            return mins
    return None


def _extract_hour(booking: QueueBooking) -> int | None:
    raw = (booking.tentative_time or booking.slot_start_time or "").strip()
    if ":" not in raw:
        return None
    try:
        hour = int(raw.split(":")[0])
        if 0 <= hour <= 23:
            return hour
    except ValueError:
        return None
    return None


def _format_hour_label(hour: int) -> str:
    suffix = "AM" if hour < 12 else "PM"
    h12 = hour % 12
    if h12 == 0:
        h12 = 12
    return f"{h12:02d} {suffix}"


def _format_hour_range(hour: int) -> str:
    next_hour = (hour + 1) % 24
    return f"{_format_hour_label(hour)} – {_format_hour_label(next_hour)}"


def _patient_key(booking: QueueBooking) -> str:
    phone = (booking.patient_phone or "").strip()
    if phone:
        return f"phone:{phone}"
    if booking.patient_id is not None:
        return f"id:{booking.patient_id}"
    return f"booking:{booking.id}"


def _normalize_gender(raw: str | None) -> str:
    if not raw or not raw.strip():
        return "Not captured"
    cleaned = raw.strip().lower()
    if cleaned in {"m", "male"}:
        return "Male"
    if cleaned in {"f", "female"}:
        return "Female"
    if cleaned in {"other", "non-binary", "nonbinary", "prefer_not_to_say"}:
        return "Other"
    return raw.strip().title()


def _age_bucket(age: int | None) -> str:
    if age is None or age < 0 or age > 150:
        return "Not captured"
    for label, lo, hi in AGE_BUCKETS:
        if lo <= age <= hi:
            return label
    return "Not captured"


def _csv_safe_cell(value: object) -> str:
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        # Allow plain negative numbers like "-2.5"
        try:
            float(text)
            return text
        except ValueError:
            return f"'{text}"
    return text


def _build_csv(headers: list[str], rows: list[list[object]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(headers)
    for row in rows:
        writer.writerow([_csv_safe_cell(cell) for cell in row])
    return buf.getvalue()


class _ReportContext:
    def __init__(
        self,
        *,
        clinic: ClinicRegistration,
        scoped_branch: ClinicBranch | None,
        preset: str,
        start_date: date,
        end_date: date,
        all_branches: list[ClinicBranch],
        branches_by_id: dict[uuid.UUID, ClinicBranch],
        filter_branch: ClinicBranch | None,
        filter_doctor: ClinicDoctor | None,
        booking_source: str | None,
        scoped_doctors: list[ClinicDoctor],
        doctors_by_id: dict[uuid.UUID, ClinicDoctor],
        all_rooms: list[ClinicOpdRoom],
        scoped_rooms: list[ClinicOpdRoom],
        rooms_by_id: dict[uuid.UUID, ClinicOpdRoom],
        bookings: list[QueueBooking],
    ) -> None:
        self.clinic = clinic
        self.scoped_branch = scoped_branch
        self.is_group = clinic.clinic_type == "group"
        self.is_branch_session = scoped_branch is not None
        self.preset = preset
        self.start_date = start_date
        self.end_date = end_date
        self.all_branches = all_branches
        self.branches_by_id = branches_by_id
        self.valid_branch_ids = set(branches_by_id.keys())
        self.filter_branch = filter_branch
        self.filter_branch_id = filter_branch.id if filter_branch is not None else None
        self.filter_doctor = filter_doctor
        self.filter_doctor_id = filter_doctor.id if filter_doctor is not None else None
        self.booking_source = booking_source
        self.scoped_doctors = scoped_doctors
        self.doctors_by_id = doctors_by_id
        self.all_rooms = all_rooms
        self.scoped_rooms = scoped_rooms
        self.rooms_by_id = rooms_by_id
        self.bookings = bookings

    def filters_payload(self) -> dict:
        return {
            "preset": self.preset,
            "startDate": self.start_date.isoformat(),
            "endDate": self.end_date.isoformat(),
            "branchId": str(self.filter_branch_id) if self.filter_branch_id else None,
            "branchName": self.filter_branch.branch_name if self.filter_branch else None,
            "doctorId": str(self.filter_doctor_id) if self.filter_doctor_id else None,
            "doctorName": format_doctor(self.filter_doctor) if self.filter_doctor else None,
            "bookingSource": self.booking_source or "all",
            "isGroup": self.is_group,
            "isBranchSession": self.is_branch_session,
            "canCompareBranches": self.is_group and not self.is_branch_session,
        }


def _load_report_context(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    preset: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    booking_source_raw: str | None = None,
    load_patients: bool = False,
) -> _ReportContext:
    is_group = clinic.clinic_type == "group"
    is_branch_session = scoped_branch is not None

    resolved_preset, start_d, end_d = resolve_date_range(preset, start_date_raw, end_date_raw)
    booking_source = _normalize_booking_source(booking_source_raw)

    all_branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.branch_name.asc())
        ).all()
    )
    branches_by_id = {b.id: b for b in all_branches}

    filter_branch: ClinicBranch | None = None
    if is_branch_session:
        # Strictly lock branch-scoped clinic sessions to their assigned branch
        filter_branch = scoped_branch
    elif is_group:
        requested_branch_id = _parse_optional_uuid(branch_id_raw, "branchId", "INVALID_BRANCH_ID")
        if requested_branch_id is not None:
            filter_branch = branches_by_id.get(requested_branch_id)
            if filter_branch is None:
                raise HTTPException(
                    status_code=404,
                    detail={"error": "Selected clinic branch was not found.", "code": "BRANCH_NOT_FOUND"},
                )

    filter_branch_id = filter_branch.id if filter_branch is not None else None

    all_doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(
                joinedload(ClinicDoctor.branch),
                selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
                selectinload(ClinicDoctor.slots),
                selectinload(ClinicDoctor.unavailabilities),
            )
            .where(ClinicDoctor.clinic_id == clinic.id)
            .order_by(ClinicDoctor.full_name.asc())
        )
        .unique()
        .all()
    )

    if filter_branch_id is not None:
        scoped_doctors = [d for d in all_doctors if _doctor_in_branch(d, filter_branch_id)]
    else:
        scoped_doctors = all_doctors

    doctors_by_id = {d.id: d for d in all_doctors}
    scoped_doctor_ids = {d.id for d in scoped_doctors}

    filter_doctor: ClinicDoctor | None = None
    requested_doctor_id = _parse_optional_uuid(doctor_id_raw, "doctorId", "INVALID_DOCTOR_ID")
    if requested_doctor_id is not None:
        if requested_doctor_id not in scoped_doctor_ids:
            raise HTTPException(
                status_code=404,
                detail={"error": "Selected doctor was not found in this scope.", "code": "DOCTOR_NOT_FOUND"},
            )
        filter_doctor = doctors_by_id[requested_doctor_id]
        scoped_doctors = [filter_doctor]

    stmt = select(QueueBooking).where(
        QueueBooking.clinic_id == clinic.id,
        QueueBooking.booking_date >= start_d,
        QueueBooking.booking_date <= end_d,
    )
    if load_patients:
        stmt = stmt.options(joinedload(QueueBooking.patient))
    if filter_branch_id is not None:
        stmt = stmt.where(QueueBooking.branch_id == filter_branch_id)
    if filter_doctor is not None:
        stmt = stmt.where(QueueBooking.doctor_id == filter_doctor.id)
    if booking_source is not None:
        stmt = stmt.where(QueueBooking.booking_source == booking_source)

    stmt = stmt.order_by(QueueBooking.booking_date.asc(), QueueBooking.token_number.asc())
    bookings = list(db.scalars(stmt).unique().all())

    all_rooms = list(
        db.scalars(
            select(ClinicOpdRoom)
            .where(ClinicOpdRoom.clinic_id == clinic.id)
            .order_by(ClinicOpdRoom.room_name.asc())
        ).all()
    )
    rooms_by_id = {r.id: r for r in all_rooms}
    if filter_branch_id is not None:
        scoped_rooms = [r for r in all_rooms if r.branch_id == filter_branch_id]
    elif is_group:
        scoped_rooms = all_rooms
    else:
        scoped_rooms = [r for r in all_rooms if r.branch_id is None]

    return _ReportContext(
        clinic=clinic,
        scoped_branch=scoped_branch,
        preset=resolved_preset,
        start_date=start_d,
        end_date=end_d,
        all_branches=all_branches,
        branches_by_id=branches_by_id,
        filter_branch=filter_branch,
        filter_doctor=filter_doctor,
        booking_source=booking_source,
        scoped_doctors=scoped_doctors,
        doctors_by_id=doctors_by_id,
        all_rooms=all_rooms,
        scoped_rooms=scoped_rooms,
        rooms_by_id=rooms_by_id,
        bookings=bookings,
    )


def _compute_doctor_capacity_in_range(
    doctor: ClinicDoctor,
    *,
    start_date: date,
    end_date: date,
    is_group: bool,
    filter_branch_id: uuid.UUID | None,
    valid_branch_ids: set[uuid.UUID],
) -> dict:
    doc_slots = _slots_for_doctor_in_scope(
        doctor,
        is_group=is_group,
        filter_branch_id=filter_branch_id,
        valid_branch_ids=valid_branch_ids,
    )
    slots_by_day: dict[str, list[ClinicDoctorSlot]] = defaultdict(list)
    for slot in doc_slots:
        slots_by_day[slot.day_of_week].append(slot)

    scheduled_slots = 0
    scheduled_capacity = 0
    unavailable_slots = 0
    unavailable_capacity = 0
    effective_capacity = 0

    current = start_date
    while current <= end_date:
        dow = VALID_DAYS[current.weekday()]
        for slot in slots_by_day.get(dow, []):
            cap = compute_slot_capacity(slot.start_time, slot.end_time, doctor.avg_consultation_minutes)
            scheduled_slots += 1
            scheduled_capacity += cap
            scope_bid = slot.branch_id if is_group else None
            is_unavail, _ = _slot_is_unavailable_on_date(doctor, slot, current, scope_bid)
            if is_unavail:
                unavailable_slots += 1
                unavailable_capacity += cap
            else:
                effective_capacity += cap
        current += timedelta(days=1)

    leave_dates: set[date] = set()
    for unavail in doctor.unavailabilities or []:
        if not (start_date <= unavail.unavailable_date <= end_date):
            continue
        if filter_branch_id is not None:
            if unavail.branch_id is not None and unavail.branch_id != filter_branch_id:
                continue
        elif not is_group and unavail.branch_id is not None:
            continue
        leave_dates.add(unavail.unavailable_date)

    return {
        "scheduledSlots": scheduled_slots,
        "scheduledCapacity": scheduled_capacity,
        "unavailableSlots": unavailable_slots,
        "unavailableCapacity": unavailable_capacity,
        "effectiveCapacity": effective_capacity,
        "leaveDays": len(leave_dates),
    }


def _resolve_booking_room(
    booking: QueueBooking,
    rooms_by_id: dict[uuid.UUID, ClinicOpdRoom],
) -> tuple[str, ClinicOpdRoom | None, str, bool]:
    if booking.room_id is not None and booking.room_id in rooms_by_id:
        room = rooms_by_id[booking.room_id]
        return f"room:{room.id}", room, room.room_name, False
    cleaned_name = (booking.room_name or "").strip()
    if cleaned_name:
        return f"name:{cleaned_name.lower()}", None, cleaned_name, False
    return "unassigned", None, "Unassigned", True


def _compute_room_utilization_breakdown(ctx: _ReportContext) -> list[dict]:
    buckets: dict[str, dict] = {}

    def _ensure_bucket(
        key: str,
        room: ClinicOpdRoom | None,
        display_name: str,
        is_unassigned: bool,
        branch_id: uuid.UUID | None = None,
    ) -> dict:
        existing = buckets.get(key)
        if existing is not None:
            return existing
        resolved_bid = room.branch_id if room is not None else branch_id
        branch = ctx.branches_by_id.get(resolved_bid) if resolved_bid is not None else None
        status = room.status if room is not None else ("unassigned" if is_unassigned else "archived")
        bucket = {
            "roomKey": key,
            "roomId": str(room.id) if room is not None else None,
            "roomName": display_name,
            "roomCode": room.room_code if room is not None else None,
            "floorOrWing": room.floor_or_wing if room is not None else None,
            "branchId": str(branch.id) if branch is not None else None,
            "branchName": branch.branch_name if branch is not None else None,
            "status": status,
            "isUnassigned": is_unassigned,
            "doctorIds": set(),
            "scheduledSlots": 0,
            "scheduledCapacity": 0,
            "unavailableSlots": 0,
            "unavailableCapacity": 0,
            "effectiveCapacity": 0,
            "bookedTokens": 0,
            "activeBookedTokens": 0,
            "completedTokens": 0,
            "cancelledTokens": 0,
            "noShowTokens": 0,
            "missedTokens": 0,
            "overbookedTokens": 0,
            "waits": [],
        }
        buckets[key] = bucket
        return bucket

    # Include active configured rooms even when they had zero bookings in the range
    if ctx.filter_doctor is None:
        for room in ctx.scoped_rooms:
            if room.status == "active":
                _ensure_bucket(f"room:{room.id}", room, room.room_name, False)

    # Aggregate scheduled & effective slot capacity by OPD room
    for doc in ctx.scoped_doctors:
        doc_slots = _slots_for_doctor_in_scope(
            doc,
            is_group=ctx.is_group,
            filter_branch_id=ctx.filter_branch_id,
            valid_branch_ids=ctx.valid_branch_ids,
        )
        slots_by_day: dict[str, list[ClinicDoctorSlot]] = defaultdict(list)
        for slot in doc_slots:
            slots_by_day[slot.day_of_week].append(slot)

        current = ctx.start_date
        while current <= ctx.end_date:
            dow = VALID_DAYS[current.weekday()]
            for slot in slots_by_day.get(dow, []):
                cap = compute_slot_capacity(
                    slot.start_time, slot.end_time, doc.avg_consultation_minutes
                )
                if slot.room_id is not None and slot.room_id in ctx.rooms_by_id:
                    room = ctx.rooms_by_id[slot.room_id]
                    bkt = _ensure_bucket(f"room:{room.id}", room, room.room_name, False)
                else:
                    bkt = _ensure_bucket(
                        "unassigned",
                        None,
                        "Unassigned",
                        True,
                        branch_id=slot.branch_id if ctx.filter_branch_id is not None else None,
                    )
                bkt["doctorIds"].add(doc.id)
                bkt["scheduledSlots"] += 1
                bkt["scheduledCapacity"] += cap
                scope_bid = slot.branch_id if ctx.is_group else None
                is_unavail, _ = _slot_is_unavailable_on_date(doc, slot, current, scope_bid)
                if is_unavail:
                    bkt["unavailableSlots"] += 1
                    bkt["unavailableCapacity"] += cap
                else:
                    bkt["effectiveCapacity"] += cap
            current += timedelta(days=1)

    # Aggregate bookings and outcomes by OPD room
    for booking in ctx.bookings:
        key, room, display_name, is_unassigned = _resolve_booking_room(booking, ctx.rooms_by_id)
        bkt = _ensure_bucket(
            key,
            room,
            display_name,
            is_unassigned,
            branch_id=booking.branch_id if not is_unassigned else ctx.filter_branch_id,
        )
        bkt["doctorIds"].add(booking.doctor_id)
        bkt["bookedTokens"] += 1
        if booking.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES:
            bkt["activeBookedTokens"] += 1
        if booking.status == "completed":
            bkt["completedTokens"] += 1
        elif booking.status == "cancelled":
            bkt["cancelledTokens"] += 1
        elif booking.status == "no_show":
            bkt["noShowTokens"] += 1
        elif booking.status == "missed":
            bkt["missedTokens"] += 1
        if booking.is_overbooked:
            bkt["overbookedTokens"] += 1
        wait_m = _booking_wait_minutes(booking)
        if wait_m is not None:
            bkt["waits"].append(wait_m)

    rows: list[dict] = []
    for bkt in buckets.values():
        if bkt["isUnassigned"] and bkt["bookedTokens"] == 0 and bkt["scheduledCapacity"] == 0:
            continue
        waits = bkt["waits"]
        rows.append(
            {
                "roomKey": bkt["roomKey"],
                "roomId": bkt["roomId"],
                "roomName": bkt["roomName"],
                "roomCode": bkt["roomCode"],
                "floorOrWing": bkt["floorOrWing"],
                "branchId": bkt["branchId"],
                "branchName": bkt["branchName"],
                "status": bkt["status"],
                "isUnassigned": bkt["isUnassigned"],
                "doctorCount": len(bkt["doctorIds"]),
                "scheduledSlots": bkt["scheduledSlots"],
                "scheduledCapacity": bkt["scheduledCapacity"],
                "unavailableCapacity": bkt["unavailableCapacity"],
                "effectiveCapacity": bkt["effectiveCapacity"],
                "bookedTokens": bkt["bookedTokens"],
                "activeBookedTokens": bkt["activeBookedTokens"],
                "completedTokens": bkt["completedTokens"],
                "cancelledTokens": bkt["cancelledTokens"],
                "noShowTokens": bkt["noShowTokens"],
                "missedTokens": bkt["missedTokens"],
                "overbookedTokens": bkt["overbookedTokens"],
                "utilizationPct": _pct(bkt["activeBookedTokens"], bkt["effectiveCapacity"]),
                "completionRatePct": _pct(bkt["completedTokens"], bkt["bookedTokens"]),
                "avgWaitMinutes": _round1(statistics.fmean(waits)) if waits else None,
            }
        )

    rows.sort(
        key=lambda r: (
            1 if r["isUnassigned"] else 0,
            -r["bookedTokens"],
            -r["utilizationPct"],
            r["roomName"].lower(),
        )
    )
    return rows


# ---------------------------------------------------------------------------
# 1. OPD Token & Outcome Report
# ---------------------------------------------------------------------------


def get_opd_report(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    preset: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    booking_source_raw: str | None = None,
) -> dict:
    ctx = _load_report_context(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        preset=preset,
        start_date_raw=start_date_raw,
        end_date_raw=end_date_raw,
        branch_id_raw=branch_id_raw,
        doctor_id_raw=doctor_id_raw,
        booking_source_raw=booking_source_raw,
    )

    total = len(ctx.bookings)
    status_counts = Counter(b.status for b in ctx.bookings)
    overbooked = sum(1 for b in ctx.bookings if b.is_overbooked)
    late_arrivals = sum(1 for b in ctx.bookings if b.is_late)

    booked = status_counts.get("booked", 0)
    checked_in = status_counts.get("checked_in", 0)
    in_consultation = status_counts.get("in_consultation", 0)
    completed = status_counts.get("completed", 0)
    cancelled = status_counts.get("cancelled", 0)
    no_show = status_counts.get("no_show", 0)
    missed = status_counts.get("missed", 0)

    # Daily trend
    daily_map: dict[date, dict] = {}
    cur = ctx.start_date
    while cur <= ctx.end_date:
        daily_map[cur] = {
            "date": cur.isoformat(),
            "label": cur.strftime("%d %b"),
            "day": VALID_DAYS[cur.weekday()],
            "total": 0,
            "completed": 0,
            "cancelled": 0,
            "noShow": 0,
            "missed": 0,
            "active": 0,
            "overbooked": 0,
        }
        cur += timedelta(days=1)

    source_counts = Counter()
    cancel_reasons = Counter()
    daily_room_counts: dict[date, Counter] = defaultdict(Counter)

    for b in ctx.bookings:
        bucket = daily_map.get(b.booking_date)
        if bucket is not None:
            bucket["total"] += 1
            if b.status == "completed":
                bucket["completed"] += 1
            elif b.status == "cancelled":
                bucket["cancelled"] += 1
            elif b.status == "no_show":
                bucket["noShow"] += 1
            elif b.status == "missed":
                bucket["missed"] += 1
            else:
                bucket["active"] += 1
            if b.is_overbooked:
                bucket["overbooked"] += 1

        _, _, room_display, _ = _resolve_booking_room(b, ctx.rooms_by_id)
        daily_room_counts[b.booking_date][room_display] += 1

        source_counts[b.booking_source] += 1
        if b.status == "cancelled":
            reason = (b.cancel_reason or "").strip() or "No reason specified"
            cancel_reasons[reason] += 1

    for d_key, bucket in daily_map.items():
        rc = daily_room_counts.get(d_key)
        if rc:
            bucket["roomBreakdown"] = "; ".join(
                f"{name} ({cnt})" for name, cnt in rc.most_common()
            )
        else:
            bucket["roomBreakdown"] = ""

    daily_trend = [daily_map[d] for d in sorted(daily_map.keys())]
    room_utilization = _compute_room_utilization_breakdown(ctx)

    booking_source_mix = [
        {
            "source": src,
            "label": BOOKING_SOURCE_DISPLAY.get(src, src),
            "count": source_counts.get(src, 0),
            "percentage": _pct(source_counts.get(src, 0), total),
        }
        for src in ("qr_guest", "qr_patient", "portal_guest", "walk_in", "phone")
    ]

    qr_online_count = sum(source_counts.get(s, 0) for s in QR_ONLINE_SOURCES)
    desk_manual_count = sum(source_counts.get(s, 0) for s in PHONE_WALKIN_SOURCES)

    top_cancellation_reasons = [
        {
            "reason": reason,
            "count": count,
            "percentage": _pct(count, cancelled),
        }
        for reason, count in cancel_reasons.most_common(10)
    ]

    return {
        "filters": ctx.filters_payload(),
        "summary": {
            "totalTokens": total,
            "booked": booked,
            "checkedIn": checked_in,
            "inConsultation": in_consultation,
            "completed": completed,
            "cancelled": cancelled,
            "noShow": no_show,
            "missed": missed,
            "overbooked": overbooked,
            "lateArrivals": late_arrivals,
            "completionRatePct": _pct(completed, total),
            "cancellationRatePct": _pct(cancelled, total),
            "noShowRatePct": _pct(no_show, total),
            "qrOnlineCount": qr_online_count,
            "deskManualCount": desk_manual_count,
        },
        "dailyTrend": daily_trend,
        "bookingSourceMix": booking_source_mix,
        "topCancellationReasons": top_cancellation_reasons,
        "roomUtilization": room_utilization,
    }


def export_opd_report_csv(report: dict) -> str:
    headers = [
        "Date",
        "Day",
        "Total Tokens",
        "Completed",
        "Active (Booked/Checked-in/In Consultation)",
        "Cancelled",
        "No-Show",
        "Missed",
        "Overbooked",
        "OPD Rooms",
    ]
    rows = [
        [
            row["date"],
            row["day"],
            row["total"],
            row["completed"],
            row["active"],
            row["cancelled"],
            row["noShow"],
            row["missed"],
            row["overbooked"],
            row.get("roomBreakdown", ""),
        ]
        for row in report["dailyTrend"]
    ]
    return _build_csv(headers, rows)


def export_room_utilization_csv(report: dict) -> str:
    headers = [
        "OPD Room",
        "Room Code",
        "Floor / Wing",
        "Branch",
        "Doctors",
        "Scheduled Capacity",
        "Effective Capacity",
        "Booked Tokens",
        "Completed Tokens",
        "Cancelled Tokens",
        "No-Show Tokens",
        "Overbooked Tokens",
        "Utilization (%)",
        "Completion Rate (%)",
        "Avg Wait (min)",
    ]
    rows = [
        [
            r["roomName"],
            r["roomCode"] or "",
            r["floorOrWing"] or "",
            r["branchName"] or "",
            r["doctorCount"],
            r["scheduledCapacity"],
            r["effectiveCapacity"],
            r["bookedTokens"],
            r["completedTokens"],
            r["cancelledTokens"],
            r["noShowTokens"],
            r["overbookedTokens"],
            r["utilizationPct"],
            r["completionRatePct"],
            r["avgWaitMinutes"] if r["avgWaitMinutes"] is not None else "",
        ]
        for r in report.get("roomUtilization", [])
    ]
    return _build_csv(headers, rows)


# ---------------------------------------------------------------------------
# 2. Wait-Time & Consultation Pace Report
# ---------------------------------------------------------------------------


def get_wait_time_report(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    preset: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    booking_source_raw: str | None = None,
) -> dict:
    ctx = _load_report_context(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        preset=preset,
        start_date_raw=start_date_raw,
        end_date_raw=end_date_raw,
        branch_id_raw=branch_id_raw,
        doctor_id_raw=doctor_id_raw,
        booking_source_raw=booking_source_raw,
    )

    all_waits: list[float] = []
    all_consults: list[float] = []
    all_configured: list[float] = []

    doc_waits: dict[uuid.UUID, list[float]] = defaultdict(list)
    doc_consults: dict[uuid.UUID, list[float]] = defaultdict(list)
    doc_completed: Counter = Counter()
    doc_total: Counter = Counter()

    slot_groups: dict[tuple[uuid.UUID, str, str, str], dict] = {}
    hour_stats: dict[int, dict] = {}
    day_stats: dict[str, dict] = {
        day: {"day": day, "tokenCount": 0, "completedCount": 0, "waits": []}
        for day in VALID_DAYS
    }

    for b in ctx.bookings:
        doc = ctx.doctors_by_id.get(b.doctor_id)
        configured = float(b.avg_consultation_minutes or (doc.avg_consultation_minutes if doc else None) or 15)
        all_configured.append(configured)
        doc_total[b.doctor_id] += 1
        if b.status == "completed":
            doc_completed[b.doctor_id] += 1

        wait_m = _booking_wait_minutes(b)
        consult_m = _booking_consult_minutes(b)

        if wait_m is not None:
            all_waits.append(wait_m)
            doc_waits[b.doctor_id].append(wait_m)
        if consult_m is not None:
            all_consults.append(consult_m)
            doc_consults[b.doctor_id].append(consult_m)

        slot_key = (b.doctor_id, b.slot_start_time, b.slot_end_time, b.slot_label or "")
        sg = slot_groups.get(slot_key)
        if sg is None:
            sg = {
                "doctorId": str(b.doctor_id),
                "doctorName": format_doctor(doc, fallback="Unknown Doctor") if doc else "Unknown Doctor",
                "slotLabel": b.slot_label or "OPD Slot",
                "slotStartTime": b.slot_start_time,
                "slotEndTime": b.slot_end_time,
                "slotWindow": f"{format_hhmm_12h(b.slot_start_time)} – {format_hhmm_12h(b.slot_end_time)}",
                "totalTokens": 0,
                "completedTokens": 0,
                "waits": [],
                "consults": [],
                "configured": int(doc.avg_consultation_minutes or 15) if doc else int(configured),
            }
            slot_groups[slot_key] = sg
        sg["totalTokens"] += 1
        if b.status == "completed":
            sg["completedTokens"] += 1
        if wait_m is not None:
            sg["waits"].append(wait_m)
        if consult_m is not None:
            sg["consults"].append(consult_m)

        hour = _extract_hour(b)
        if hour is not None:
            hs = hour_stats.get(hour)
            if hs is None:
                hs = {"hour": hour, "label": _format_hour_label(hour), "tokenCount": 0, "completedCount": 0, "waits": []}
                hour_stats[hour] = hs
            hs["tokenCount"] += 1
            if b.status == "completed":
                hs["completedCount"] += 1
            if wait_m is not None:
                hs["waits"].append(wait_m)

        dow = VALID_DAYS[b.booking_date.weekday()]
        ds = day_stats[dow]
        ds["tokenCount"] += 1
        if b.status == "completed":
            ds["completedCount"] += 1
        if wait_m is not None:
            ds["waits"].append(wait_m)

    avg_wait = _round1(statistics.fmean(all_waits)) if all_waits else None
    median_wait = _round1(statistics.median(all_waits)) if all_waits else None
    avg_actual_consult = _round1(statistics.fmean(all_consults)) if all_consults else None
    avg_configured_consult = _round1(statistics.fmean(all_configured)) if all_configured else None
    pace_variance = (
        round(avg_actual_consult - avg_configured_consult, 1)
        if avg_actual_consult is not None and avg_configured_consult is not None
        else None
    )

    by_doctor: list[dict] = []
    for doc in ctx.scoped_doctors:
        waits = doc_waits.get(doc.id, [])
        consults = doc_consults.get(doc.id, [])
        doc_avg_wait = _round1(statistics.fmean(waits)) if waits else None
        doc_avg_consult = _round1(statistics.fmean(consults)) if consults else None
        cfg_min = int(doc.avg_consultation_minutes or 15)
        variance = round(doc_avg_consult - cfg_min, 1) if doc_avg_consult is not None else None
        by_doctor.append(
            {
                "doctorId": str(doc.id),
                "doctorName": format_doctor(doc),
                "specialization": doc.specialization,
                "totalTokens": doc_total.get(doc.id, 0),
                "completedTokens": doc_completed.get(doc.id, 0),
                "waitSamples": len(waits),
                "avgWaitMinutes": doc_avg_wait,
                "consultSamples": len(consults),
                "avgActualConsultMinutes": doc_avg_consult,
                "configuredConsultMinutes": cfg_min,
                "varianceMinutes": variance,
            }
        )
    by_doctor.sort(key=lambda r: (-r["completedTokens"], -r["totalTokens"], r["doctorName"]))

    by_slot: list[dict] = []
    for sg in slot_groups.values():
        w_avg = _round1(statistics.fmean(sg["waits"])) if sg["waits"] else None
        c_avg = _round1(statistics.fmean(sg["consults"])) if sg["consults"] else None
        by_slot.append(
            {
                "doctorId": sg["doctorId"],
                "doctorName": sg["doctorName"],
                "slotLabel": sg["slotLabel"],
                "slotStartTime": sg["slotStartTime"],
                "slotEndTime": sg["slotEndTime"],
                "slotWindow": sg["slotWindow"],
                "totalTokens": sg["totalTokens"],
                "completedTokens": sg["completedTokens"],
                "avgWaitMinutes": w_avg,
                "avgActualConsultMinutes": c_avg,
                "configuredConsultMinutes": sg["configured"],
                "varianceMinutes": round(c_avg - sg["configured"], 1) if c_avg is not None else None,
            }
        )
    by_slot.sort(key=lambda r: (-r["totalTokens"], r["doctorName"], r["slotStartTime"]))

    peak_hours = [
        {
            "hour": h,
            "label": hs["label"],
            "rangeLabel": _format_hour_range(h),
            "tokenCount": hs["tokenCount"],
            "completedCount": hs["completedCount"],
            "avgWaitMinutes": _round1(statistics.fmean(hs["waits"])) if hs["waits"] else None,
        }
        for h, hs in sorted(hour_stats.items())
    ]

    busiest_days = [
        {
            "day": day,
            "tokenCount": day_stats[day]["tokenCount"],
            "completedCount": day_stats[day]["completedCount"],
            "avgWaitMinutes": (
                _round1(statistics.fmean(day_stats[day]["waits"]))
                if day_stats[day]["waits"]
                else None
            ),
        }
        for day in VALID_DAYS
    ]

    top_hour = max(peak_hours, key=lambda x: x["tokenCount"], default=None)
    top_day = max(busiest_days, key=lambda x: x["tokenCount"], default=None)

    return {
        "filters": ctx.filters_payload(),
        "summary": {
            "totalTokens": len(ctx.bookings),
            "avgWaitMinutes": avg_wait,
            "medianWaitMinutes": median_wait,
            "avgActualConsultMinutes": avg_actual_consult,
            "avgConfiguredConsultMinutes": avg_configured_consult,
            "paceVarianceMinutes": pace_variance,
            "waitSamplesCount": len(all_waits),
            "consultSamplesCount": len(all_consults),
            "peakHourLabel": top_hour["rangeLabel"] if top_hour and top_hour["tokenCount"] > 0 else None,
            "busiestDay": top_day["day"] if top_day and top_day["tokenCount"] > 0 else None,
        },
        "byDoctor": by_doctor,
        "bySlot": by_slot,
        "peakHours": peak_hours,
        "busiestDays": busiest_days,
    }


def export_wait_time_report_csv(report: dict) -> str:
    headers = [
        "Doctor",
        "Specialization",
        "Total Tokens",
        "Completed Tokens",
        "Avg Wait (min)",
        "Wait Samples",
        "Avg Actual Consultation (min)",
        "Configured Consultation (min)",
        "Pace Variance (min)",
    ]
    rows = [
        [
            r["doctorName"],
            r["specialization"],
            r["totalTokens"],
            r["completedTokens"],
            r["avgWaitMinutes"] if r["avgWaitMinutes"] is not None else "",
            r["waitSamples"],
            r["avgActualConsultMinutes"] if r["avgActualConsultMinutes"] is not None else "",
            r["configuredConsultMinutes"],
            r["varianceMinutes"] if r["varianceMinutes"] is not None else "",
        ]
        for r in report["byDoctor"]
    ]
    return _build_csv(headers, rows)


# ---------------------------------------------------------------------------
# 3. Doctor Performance & Slot Utilization Report
# ---------------------------------------------------------------------------


def get_doctor_performance_report(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    preset: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    booking_source_raw: str | None = None,
) -> dict:
    ctx = _load_report_context(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        preset=preset,
        start_date_raw=start_date_raw,
        end_date_raw=end_date_raw,
        branch_id_raw=branch_id_raw,
        doctor_id_raw=doctor_id_raw,
        booking_source_raw=booking_source_raw,
    )

    bookings_by_doc: dict[uuid.UUID, list[QueueBooking]] = defaultdict(list)
    for b in ctx.bookings:
        bookings_by_doc[b.doctor_id].append(b)

    doctor_rows: list[dict] = []
    tot_sched_cap = 0
    tot_eff_cap = 0
    tot_unavail_cap = 0
    tot_leave_days = 0
    tot_booked = 0
    tot_active_booked = 0
    tot_completed = 0
    tot_fee_value = 0

    for doc in ctx.scoped_doctors:
        cap_info = _compute_doctor_capacity_in_range(
            doc,
            start_date=ctx.start_date,
            end_date=ctx.end_date,
            is_group=ctx.is_group,
            filter_branch_id=ctx.filter_branch_id,
            valid_branch_ids=ctx.valid_branch_ids,
        )
        doc_bookings = bookings_by_doc.get(doc.id, [])
        booked = len(doc_bookings)
        active_booked = sum(
            1 for b in doc_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES
        )
        completed = sum(1 for b in doc_bookings if b.status == "completed")
        cancelled = sum(1 for b in doc_bookings if b.status == "cancelled")
        no_show = sum(1 for b in doc_bookings if b.status == "no_show")
        missed = sum(1 for b in doc_bookings if b.status == "missed")
        overbooked = sum(1 for b in doc_bookings if b.is_overbooked)

        fee = doc.consultation_fee
        est_fee_val = (fee or 0) * completed

        doc_room_names: set[str] = set()
        for slot in _slots_for_doctor_in_scope(
            doc,
            is_group=ctx.is_group,
            filter_branch_id=ctx.filter_branch_id,
            valid_branch_ids=ctx.valid_branch_ids,
        ):
            if slot.room_id is not None and slot.room_id in ctx.rooms_by_id:
                doc_room_names.add(ctx.rooms_by_id[slot.room_id].room_name)
        for b in doc_bookings:
            _, _, r_name, is_unassigned = _resolve_booking_room(b, ctx.rooms_by_id)
            if not is_unassigned:
                doc_room_names.add(r_name)

        tot_sched_cap += cap_info["scheduledCapacity"]
        tot_eff_cap += cap_info["effectiveCapacity"]
        tot_unavail_cap += cap_info["unavailableCapacity"]
        tot_leave_days += cap_info["leaveDays"]
        tot_booked += booked
        tot_active_booked += active_booked
        tot_completed += completed
        tot_fee_value += est_fee_val

        doctor_rows.append(
            {
                "doctorId": str(doc.id),
                "doctorName": format_doctor(doc),
                "specialization": doc.specialization,
                "status": doc.status,
                "opdRooms": sorted(doc_room_names),
                "scheduledSlots": cap_info["scheduledSlots"],
                "scheduledCapacity": cap_info["scheduledCapacity"],
                "unavailableSlots": cap_info["unavailableSlots"],
                "unavailableCapacity": cap_info["unavailableCapacity"],
                "effectiveCapacity": cap_info["effectiveCapacity"],
                "leaveDays": cap_info["leaveDays"],
                "bookedTokens": booked,
                "activeBookedTokens": active_booked,
                "completedTokens": completed,
                "cancelledTokens": cancelled,
                "noShowTokens": no_show,
                "missedTokens": missed,
                "overbookedTokens": overbooked,
                "utilizationPct": _pct(active_booked, cap_info["effectiveCapacity"]),
                "completionRatePct": _pct(completed, booked),
                "consultationFee": fee,
                "estimatedFeeValue": est_fee_val,
            }
        )

    doctor_rows.sort(key=lambda r: (-r["completedTokens"], -r["bookedTokens"], r["doctorName"]))

    return {
        "filters": ctx.filters_payload(),
        "summary": {
            "doctorCount": len(doctor_rows),
            "totalScheduledCapacity": tot_sched_cap,
            "totalEffectiveCapacity": tot_eff_cap,
            "totalUnavailableCapacity": tot_unavail_cap,
            "totalLeaveDays": tot_leave_days,
            "totalBookedTokens": tot_booked,
            "totalCompletedTokens": tot_completed,
            "overallUtilizationPct": _pct(tot_active_booked, tot_eff_cap),
            "overallCompletionRatePct": _pct(tot_completed, tot_booked),
            "totalEstimatedFeeValue": tot_fee_value,
        },
        "doctors": doctor_rows,
    }


def export_doctor_performance_csv(report: dict) -> str:
    headers = [
        "Doctor",
        "Specialization",
        "Status",
        "OPD Rooms",
        "Scheduled Capacity",
        "Unavailable Capacity",
        "Effective Capacity",
        "Leave Days",
        "Booked Tokens",
        "Completed Tokens",
        "Cancelled Tokens",
        "No-Show Tokens",
        "Overbooked Tokens",
        "Slot Utilization (%)",
        "Completion Rate (%)",
        "Consultation Fee (INR)",
        "Estimated Fee Value (INR)",
    ]
    rows = [
        [
            r["doctorName"],
            r["specialization"],
            r["status"],
            ", ".join(r.get("opdRooms") or []) or "Unassigned",
            r["scheduledCapacity"],
            r["unavailableCapacity"],
            r["effectiveCapacity"],
            r["leaveDays"],
            r["bookedTokens"],
            r["completedTokens"],
            r["cancelledTokens"],
            r["noShowTokens"],
            r["overbookedTokens"],
            r["utilizationPct"],
            r["completionRatePct"],
            r["consultationFee"] if r["consultationFee"] is not None else "",
            r["estimatedFeeValue"],
        ]
        for r in report["doctors"]
    ]
    return _build_csv(headers, rows)


# ---------------------------------------------------------------------------
# 4. Branch Comparison Report (Group Clinics Only)
# ---------------------------------------------------------------------------


def get_branch_comparison_report(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    preset: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    booking_source_raw: str | None = None,
) -> dict:
    ctx = _load_report_context(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        preset=preset,
        start_date_raw=start_date_raw,
        end_date_raw=end_date_raw,
        branch_id_raw=branch_id_raw,
        doctor_id_raw=doctor_id_raw,
        booking_source_raw=booking_source_raw,
    )

    if not ctx.is_group or ctx.is_branch_session:
        return {
            "filters": ctx.filters_payload(),
            "available": False,
            "summary": {
                "branchCount": 0,
                "totalTokens": 0,
                "topVolumeBranch": None,
                "highestUtilizationBranch": None,
                "bestCompletionBranch": None,
                "lowestWaitBranch": None,
            },
            "branches": [],
        }

    target_branches = [ctx.filter_branch] if ctx.filter_branch is not None else ctx.all_branches

    bookings_by_branch: dict[uuid.UUID, list[QueueBooking]] = defaultdict(list)
    for b in ctx.bookings:
        if b.branch_id is not None:
            bookings_by_branch[b.branch_id].append(b)

    branch_rows: list[dict] = []
    for br in target_branches:
        br_doctors = [d for d in ctx.scoped_doctors if _doctor_in_branch(d, br.id)]
        sched_cap = 0
        eff_cap = 0
        for doc in br_doctors:
            c = _compute_doctor_capacity_in_range(
                doc,
                start_date=ctx.start_date,
                end_date=ctx.end_date,
                is_group=True,
                filter_branch_id=br.id,
                valid_branch_ids=ctx.valid_branch_ids,
            )
            sched_cap += c["scheduledCapacity"]
            eff_cap += c["effectiveCapacity"]

        br_bookings = bookings_by_branch.get(br.id, [])
        total = len(br_bookings)
        active_booked = sum(
            1 for b in br_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES
        )
        completed = sum(1 for b in br_bookings if b.status == "completed")
        cancelled = sum(1 for b in br_bookings if b.status == "cancelled")
        no_show = sum(1 for b in br_bookings if b.status == "no_show")
        overbooked = sum(1 for b in br_bookings if b.is_overbooked)

        waits = [w for b in br_bookings if (w := _booking_wait_minutes(b)) is not None]
        avg_wait = _round1(statistics.fmean(waits)) if waits else None

        est_fee = 0
        for b in br_bookings:
            if b.status == "completed":
                doc = ctx.doctors_by_id.get(b.doctor_id)
                if doc and doc.consultation_fee:
                    est_fee += doc.consultation_fee

        branch_rows.append(
            {
                "branchId": str(br.id),
                "branchName": br.branch_name,
                "branchCode": br.branch_code,
                "city": br.city,
                "status": br.status,
                "isPrimary": br.is_primary,
                "doctorCount": len(br_doctors),
                "scheduledCapacity": sched_cap,
                "effectiveCapacity": eff_cap,
                "totalTokens": total,
                "completedTokens": completed,
                "cancelledTokens": cancelled,
                "noShowTokens": no_show,
                "overbookedTokens": overbooked,
                "slotUtilizationPct": _pct(active_booked, eff_cap),
                "completionRatePct": _pct(completed, total),
                "avgWaitMinutes": avg_wait,
                "estimatedFeeValue": est_fee,
            }
        )

    branch_rows.sort(key=lambda r: (-r["totalTokens"], -r["slotUtilizationPct"], r["branchName"]))

    top_vol = max(branch_rows, key=lambda r: r["totalTokens"], default=None)
    top_util = max(branch_rows, key=lambda r: r["slotUtilizationPct"], default=None)
    top_comp = max(
        [r for r in branch_rows if r["totalTokens"] > 0],
        key=lambda r: r["completionRatePct"],
        default=None,
    )
    low_wait = min(
        [r for r in branch_rows if r["avgWaitMinutes"] is not None],
        key=lambda r: r["avgWaitMinutes"],
        default=None,
    )

    return {
        "filters": ctx.filters_payload(),
        "available": True,
        "summary": {
            "branchCount": len(branch_rows),
            "totalTokens": sum(r["totalTokens"] for r in branch_rows),
            "topVolumeBranch": top_vol["branchName"] if top_vol and top_vol["totalTokens"] > 0 else None,
            "highestUtilizationBranch": (
                top_util["branchName"] if top_util and top_util["slotUtilizationPct"] > 0 else None
            ),
            "bestCompletionBranch": top_comp["branchName"] if top_comp else None,
            "lowestWaitBranch": low_wait["branchName"] if low_wait else None,
        },
        "branches": branch_rows,
    }


def export_branch_comparison_csv(report: dict) -> str:
    if not report.get("available"):
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Branch comparison is only available to Group Clinic administrators.",
                "code": "GROUP_ONLY_REPORT",
            },
        )
    headers = [
        "Branch",
        "City",
        "Status",
        "Doctors",
        "Effective Capacity",
        "Total Tokens",
        "Completed Tokens",
        "Cancelled Tokens",
        "No-Show Tokens",
        "Slot Utilization (%)",
        "Completion Rate (%)",
        "Avg Wait (min)",
        "Estimated Fee Value (INR)",
    ]
    rows = [
        [
            r["branchName"],
            r["city"] or "",
            r["status"],
            r["doctorCount"],
            r["effectiveCapacity"],
            r["totalTokens"],
            r["completedTokens"],
            r["cancelledTokens"],
            r["noShowTokens"],
            r["slotUtilizationPct"],
            r["completionRatePct"],
            r["avgWaitMinutes"] if r["avgWaitMinutes"] is not None else "",
            r["estimatedFeeValue"],
        ]
        for r in report["branches"]
    ]
    return _build_csv(headers, rows)


# ---------------------------------------------------------------------------
# 5. Patient Insights Report
# ---------------------------------------------------------------------------


def get_patient_insights_report(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    preset: str | None = None,
    start_date_raw: str | None = None,
    end_date_raw: str | None = None,
    branch_id_raw: str | None = None,
    doctor_id_raw: str | None = None,
    booking_source_raw: str | None = None,
) -> dict:
    ctx = _load_report_context(
        db,
        clinic=clinic,
        scoped_branch=scoped_branch,
        preset=preset,
        start_date_raw=start_date_raw,
        end_date_raw=end_date_raw,
        branch_id_raw=branch_id_raw,
        doctor_id_raw=doctor_id_raw,
        booking_source_raw=booking_source_raw,
        load_patients=True,
    )

    # Determine which patients visited this clinic (within branch scope) before start_date
    prior_stmt = select(QueueBooking.patient_phone, QueueBooking.patient_id).where(
        QueueBooking.clinic_id == clinic.id,
        QueueBooking.booking_date < ctx.start_date,
    )
    if ctx.filter_branch_id is not None:
        prior_stmt = prior_stmt.where(QueueBooking.branch_id == ctx.filter_branch_id)
    prior_rows = db.execute(prior_stmt).all()
    prior_patient_keys: set[str] = set()
    for phone, pid in prior_rows:
        p_clean = (phone or "").strip()
        if p_clean:
            prior_patient_keys.add(f"phone:{p_clean}")
        elif pid is not None:
            prior_patient_keys.add(f"id:{pid}")

    visits_in_period: Counter = Counter()
    patient_age_map: dict[str, int | None] = {}
    patient_gender_map: dict[str, str | None] = {}
    source_tokens: Counter = Counter()
    source_patients: dict[str, set[str]] = defaultdict(set)

    for b in ctx.bookings:
        pkey = _patient_key(b)
        visits_in_period[pkey] += 1

        age_val = b.patient_age if b.patient_age is not None else (b.patient.age if b.patient else None)
        if age_val is not None:
            patient_age_map[pkey] = age_val
        elif pkey not in patient_age_map:
            patient_age_map[pkey] = None

        gender_val = (
            b.patient_gender
            if b.patient_gender
            else (b.patient.gender if b.patient else None)
        )
        if gender_val:
            patient_gender_map[pkey] = gender_val
        elif pkey not in patient_gender_map:
            patient_gender_map[pkey] = None

        source_tokens[b.booking_source] += 1
        source_patients[b.booking_source].add(pkey)

    unique_patients = len(visits_in_period)
    returning_from_prior = 0
    multi_visit_new = 0
    new_patients = 0
    repeat_patients = 0

    for pkey, count in visits_in_period.items():
        if pkey in prior_patient_keys:
            returning_from_prior += 1
            repeat_patients += 1
        elif count > 1:
            multi_visit_new += 1
            repeat_patients += 1
        else:
            new_patients += 1

    total_tokens = len(ctx.bookings)
    digital_tokens = sum(source_tokens.get(s, 0) for s in QR_ONLINE_SOURCES)

    channel_adoption = [
        {
            "source": src,
            "label": BOOKING_SOURCE_DISPLAY.get(src, src),
            "tokens": source_tokens.get(src, 0),
            "uniquePatients": len(source_patients.get(src, set())),
            "percentage": _pct(source_tokens.get(src, 0), total_tokens),
        }
        for src in ("qr_guest", "qr_patient", "portal_guest", "walk_in", "phone")
    ]

    age_counter = Counter(_age_bucket(patient_age_map.get(pk)) for pk in visits_in_period)
    age_captured = unique_patients - age_counter.get("Not captured", 0)
    age_breakdown = [
        {
            "bucket": bucket_label,
            "count": age_counter.get(bucket_label, 0),
            "percentage": _pct(age_counter.get(bucket_label, 0), unique_patients),
        }
        for bucket_label in [b[0] for b in AGE_BUCKETS] + ["Not captured"]
    ]

    gender_counter = Counter(_normalize_gender(patient_gender_map.get(pk)) for pk in visits_in_period)
    gender_captured = unique_patients - gender_counter.get("Not captured", 0)
    gender_order = ["Female", "Male", "Other", "Not captured"]
    extra_genders = sorted(g for g in gender_counter if g not in gender_order)
    gender_breakdown = [
        {
            "gender": g,
            "count": gender_counter.get(g, 0),
            "percentage": _pct(gender_counter.get(g, 0), unique_patients),
        }
        for g in gender_order + extra_genders
        if g in {"Female", "Male", "Other", "Not captured"} or gender_counter.get(g, 0) > 0
    ]

    return {
        "filters": ctx.filters_payload(),
        "summary": {
            "totalTokens": total_tokens,
            "uniquePatients": unique_patients,
            "newPatients": new_patients,
            "repeatPatients": repeat_patients,
            "returningFromPriorPeriod": returning_from_prior,
            "multiVisitInPeriod": multi_visit_new,
            "repeatRatePct": _pct(repeat_patients, unique_patients),
            "avgVisitsPerPatient": round(total_tokens / unique_patients, 2) if unique_patients else 0.0,
            "digitalSharePct": _pct(digital_tokens, total_tokens),
            "ageCapturedCount": age_captured,
            "ageCaptureRatePct": _pct(age_captured, unique_patients),
            "genderCapturedCount": gender_captured,
            "genderCaptureRatePct": _pct(gender_captured, unique_patients),
        },
        "patientMix": [
            {
                "segment": "New Patients",
                "count": new_patients,
                "percentage": _pct(new_patients, unique_patients),
            },
            {
                "segment": "Repeat Patients",
                "count": repeat_patients,
                "percentage": _pct(repeat_patients, unique_patients),
            },
        ],
        "channelAdoption": channel_adoption,
        "ageBreakdown": age_breakdown,
        "genderBreakdown": gender_breakdown,
    }


def export_patient_insights_csv(report: dict) -> str:
    headers = ["Section", "Category", "Count", "Unique Patients", "Percentage (%)"]
    rows: list[list[object]] = []
    for item in report["patientMix"]:
        rows.append(["Patient Mix", item["segment"], item["count"], item["count"], item["percentage"]])
    for item in report["channelAdoption"]:
        rows.append([
            "Booking Channel",
            item["label"],
            item["tokens"],
            item["uniquePatients"],
            item["percentage"],
        ])
    for item in report["ageBreakdown"]:
        rows.append(["Age Group", item["bucket"], item["count"], item["count"], item["percentage"]])
    for item in report["genderBreakdown"]:
        rows.append(["Gender", item["gender"], item["count"], item["count"], item["percentage"]])
    return _build_csv(headers, rows)
