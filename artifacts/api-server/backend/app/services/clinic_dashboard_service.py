import calendar
import uuid
from collections import defaultdict
from datetime import date, timedelta

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    QueueBooking,
    QueueSession,
)
from app.services.clinic_queue_service import (
    WAITING_STATUSES,
    resolve_early_start_buffer_minutes,
    select_next_up_waiting_token,
    serialize_clinic_queue_token,
    serialize_queue_session,
)
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import (
    ACTIVE_CAPACITY_EXCLUDED_STATUSES,
    DAY_INDEX,
    VALID_DAYS,
    compute_slot_capacity,
    format_hhmm_12h,
    now_ist_hhmm,
    today_ist,
)

QR_ONLINE_SOURCES = {"qr_guest", "qr_patient", "portal_guest"}
PHONE_WALKIN_SOURCES = {"phone", "walk_in"}
VALID_CAPACITY_PERIODS = {"week", "month", "custom"}
MAX_CUSTOM_CAPACITY_DAYS = 366


def _resolve_capacity_period(
    *,
    today: date,
    period_raw: str | None,
    start_date_raw: str | None,
    end_date_raw: str | None,
) -> tuple[dict, dict[str, int]]:
    period = (period_raw or "week").strip().lower()
    if period not in VALID_CAPACITY_PERIODS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Invalid capacityPeriod parameter. Expected 'week', 'month', or 'custom'.",
                "code": "INVALID_CAPACITY_PERIOD",
            },
        )

    if period == "week":
        start_date = today - timedelta(days=today.weekday())
        end_date = start_date + timedelta(days=6)
        label = "This Week"
        unit_label = "week"
    elif period == "month":
        start_date = date(today.year, today.month, 1)
        last_day = calendar.monthrange(today.year, today.month)[1]
        end_date = date(today.year, today.month, last_day)
        label = today.strftime("%B %Y")
        unit_label = "month"
    else:
        if not start_date_raw or not start_date_raw.strip() or not end_date_raw or not end_date_raw.strip():
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Both start date and end date are required for a custom date range.",
                    "code": "CAPACITY_DATE_RANGE_REQUIRED",
                },
            )
        try:
            start_date = date.fromisoformat(start_date_raw.strip())
            end_date = date.fromisoformat(end_date_raw.strip())
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Invalid date format. Use YYYY-MM-DD.",
                    "code": "INVALID_CAPACITY_DATE",
                },
            ) from exc

        if end_date < start_date:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "End date must be on or after start date.",
                    "code": "INVALID_CAPACITY_DATE_RANGE",
                },
            )

        day_count = (end_date - start_date).days + 1
        if day_count > MAX_CUSTOM_CAPACITY_DAYS:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"Custom date range cannot exceed {MAX_CUSTOM_CAPACITY_DAYS} days.",
                    "code": "CAPACITY_DATE_RANGE_TOO_LARGE",
                },
            )

        if start_date == end_date:
            label = start_date.strftime("%d %b %Y")
        else:
            label = f"{start_date.strftime('%d %b %Y')} – {end_date.strftime('%d %b %Y')}"
        unit_label = "1 day" if day_count == 1 else f"{day_count} days"

    total_days = (end_date - start_date).days + 1
    full_weeks, remainder = divmod(total_days, 7)
    weekday_counts: dict[str, int] = {day: full_weeks for day in VALID_DAYS}
    start_wd = start_date.weekday()
    for offset in range(remainder):
        weekday_counts[VALID_DAYS[(start_wd + offset) % 7]] += 1

    meta = {
        "period": period,
        "startDate": start_date.isoformat(),
        "endDate": end_date.isoformat(),
        "days": total_days,
        "label": label,
        "unitLabel": unit_label,
    }
    return meta, weekday_counts


def _parse_optional_uuid(raw: str | None) -> uuid.UUID | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    try:
        return uuid.UUID(raw.strip())
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid branchId parameter.", "code": "INVALID_BRANCH_ID"},
        ) from exc


def _slot_is_unavailable_on_date(
    doctor: ClinicDoctor,
    slot: ClinicDoctorSlot,
    target_date: date,
    scope_branch_id: uuid.UUID | None,
) -> tuple[bool, str | None]:
    for unavail in doctor.unavailabilities or []:
        if unavail.unavailable_date != target_date:
            continue
        if scope_branch_id is not None:
            if unavail.branch_id is not None and unavail.branch_id != scope_branch_id:
                continue
        else:
            if unavail.branch_id is not None:
                continue
        if unavail.is_full_day:
            return True, unavail.reason or "Doctor unavailable for the day"
        if unavail.slot_id and unavail.slot_id == slot.id:
            return True, unavail.reason or "Slot marked unavailable"
        if (
            unavail.slot_start_time == slot.start_time
            and unavail.slot_end_time == slot.end_time
        ):
            return True, unavail.reason or "Slot marked unavailable"
    return False, None


def _slot_window_state(start_time: str, end_time: str, current_hhmm: str) -> str:
    if current_hhmm < start_time:
        return "upcoming"
    if current_hhmm <= end_time:
        return "live"
    return "ended"


def _doctor_in_branch(doctor: ClinicDoctor, branch_id: uuid.UUID) -> bool:
    if any(m.branch_id == branch_id for m in (doctor.branch_mappings or [])):
        return True
    return doctor.branch_id == branch_id


def _slots_for_doctor_in_scope(
    doctor: ClinicDoctor,
    *,
    is_group: bool,
    filter_branch_id: uuid.UUID | None,
    valid_branch_ids: set[uuid.UUID],
) -> list[ClinicDoctorSlot]:
    slots = list(doctor.slots or [])
    if filter_branch_id is not None:
        return [s for s in slots if s.branch_id == filter_branch_id]
    if is_group:
        if valid_branch_ids:
            branch_slots = [s for s in slots if s.branch_id in valid_branch_ids]
            if branch_slots:
                return branch_slots
        return slots
    return [s for s in slots if s.branch_id is None]


def get_clinic_dashboard(
    db: Session,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    branch_id_raw: str | None = None,
    capacity_period_raw: str | None = "week",
    capacity_start_date_raw: str | None = None,
    capacity_end_date_raw: str | None = None,
) -> dict:
    is_group = clinic.clinic_type == "group"
    is_branch_session = scoped_branch is not None
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    current_hhmm = now_ist_hhmm()

    capacity_period_meta, weekday_counts = _resolve_capacity_period(
        today=today,
        period_raw=capacity_period_raw,
        start_date_raw=capacity_start_date_raw,
        end_date_raw=capacity_end_date_raw,
    )

    # Load all branches for the clinic
    all_branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.branch_name.asc())
        ).all()
    )
    branches_by_id = {b.id: b for b in all_branches}
    valid_branch_ids = set(branches_by_id.keys())

    # Resolve active branch filter
    filter_branch: ClinicBranch | None = None
    if is_branch_session:
        filter_branch = scoped_branch
    elif is_group:
        requested_branch_id = _parse_optional_uuid(branch_id_raw)
        if requested_branch_id is not None:
            filter_branch = branches_by_id.get(requested_branch_id)
            if filter_branch is None:
                raise HTTPException(
                    status_code=404,
                    detail={"error": "Selected clinic branch was not found.", "code": "BRANCH_NOT_FOUND"},
                )

    filter_branch_id = filter_branch.id if filter_branch is not None else None

    # Load all doctors with slots, mappings, and unavailabilities
    all_doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(
                joinedload(ClinicDoctor.branch),
                selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
                selectinload(ClinicDoctor.slots).joinedload(ClinicDoctorSlot.room),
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

    # Compute KPIs: Doctors, Weekly Slots, Weekly & Today Capacity, Mon-Sun distribution
    total_doctors = len(scoped_doctors)
    active_doctors = sum(1 for d in scoped_doctors if d.status == "active")

    weekly_slots_by_day: dict[str, int] = {day: 0 for day in VALID_DAYS}
    weekly_capacity_by_day: dict[str, int] = {day: 0 for day in VALID_DAYS}

    total_weekly_slots = 0
    weekly_patients_capacity = 0
    today_slots_count = 0
    today_patients_capacity = 0

    for doc in scoped_doctors:
        doc_slots = _slots_for_doctor_in_scope(
            doc,
            is_group=is_group,
            filter_branch_id=filter_branch_id,
            valid_branch_ids=valid_branch_ids,
        )
        for slot in doc_slots:
            cap = compute_slot_capacity(slot.start_time, slot.end_time, doc.avg_consultation_minutes)
            total_weekly_slots += 1
            weekly_patients_capacity += cap
            if slot.day_of_week in weekly_slots_by_day:
                weekly_slots_by_day[slot.day_of_week] += 1
                weekly_capacity_by_day[slot.day_of_week] += cap
            if slot.day_of_week == today_dow:
                today_slots_count += 1
                today_patients_capacity += cap

    period_slots_by_day = {
        day: weekly_slots_by_day[day] * weekday_counts[day] for day in VALID_DAYS
    }
    period_capacity_by_day = {
        day: weekly_capacity_by_day[day] * weekday_counts[day] for day in VALID_DAYS
    }
    period_slots_total = sum(period_slots_by_day.values())
    period_patients_capacity = sum(period_capacity_by_day.values())
    total_patients_capacity = period_patients_capacity

    weekly_capacity_series = [
        {
            "day": day,
            "slots": period_slots_by_day[day],
            "capacity": period_capacity_by_day[day],
            "weeklySlots": weekly_slots_by_day[day],
            "weeklyCapacity": weekly_capacity_by_day[day],
            "occurrences": weekday_counts[day],
            "isToday": day == today_dow,
        }
        for day in VALID_DAYS
    ]

    # Load all bookings for this clinic (used for KPIs, 7-day trend, group breakdown, and live queues)
    all_bookings = list(
        db.scalars(
            select(QueueBooking)
            .where(QueueBooking.clinic_id == clinic.id)
            .order_by(QueueBooking.queue_position.asc(), QueueBooking.token_number.asc())
        ).all()
    )

    if filter_branch_id is not None:
        scoped_bookings = [b for b in all_bookings if b.branch_id == filter_branch_id]
    else:
        scoped_bookings = all_bookings

    today_scoped_bookings = [b for b in scoped_bookings if b.booking_date == today]
    total_tokens_generated = len(scoped_bookings)
    today_tokens_generated = len(today_scoped_bookings)
    today_completed_tokens = sum(1 for b in today_scoped_bookings if b.status == "completed")
    today_waiting_tokens = sum(1 for b in today_scoped_bookings if b.status in WAITING_STATUSES)
    today_in_consultation_tokens = sum(
        1 for b in today_scoped_bookings if b.status == "in_consultation"
    )

    # 7-day token generation trend (today - 6 days .. today)
    trend_dates = [today - timedelta(days=offset) for offset in range(6, -1, -1)]
    trend_map: dict[date, dict] = {
        dt: {
            "date": dt.isoformat(),
            "label": f"{VALID_DAYS[dt.weekday()]} {dt.strftime('%d')}",
            "shortDay": VALID_DAYS[dt.weekday()],
            "total": 0,
            "qrOnline": 0,
            "phoneWalkIn": 0,
            "completed": 0,
        }
        for dt in trend_dates
    }
    for booking in scoped_bookings:
        bucket = trend_map.get(booking.booking_date)
        if bucket is None:
            continue
        bucket["total"] += 1
        if booking.booking_source in QR_ONLINE_SOURCES:
            bucket["qrOnline"] += 1
        elif booking.booking_source in PHONE_WALKIN_SOURCES:
            bucket["phoneWalkIn"] += 1
        if booking.status == "completed":
            bucket["completed"] += 1

    token_trends = [trend_map[dt] for dt in trend_dates]

    # Load today's queue sessions for this clinic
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
    sessions_by_key: dict[tuple[uuid.UUID, uuid.UUID | None, str, str], QueueSession] = {
        (s.doctor_id, s.branch_id, s.slot_start_time, s.slot_end_time): s
        for s in today_sessions
    }

    # Index today's bookings by (doctor_id, branch_id, start_time, end_time)
    today_bookings_by_slot: dict[tuple[uuid.UUID, uuid.UUID | None, str, str], list[QueueBooking]] = defaultdict(list)
    for b in all_bookings:
        if b.booking_date == today:
            today_bookings_by_slot[(b.doctor_id, b.branch_id, b.slot_start_time, b.slot_end_time)].append(b)

    # Build Live Queue Access items for ALL scheduled OPDs today (within current scope)
    live_queues: list[dict] = []

    def _build_live_entries(
        doc: ClinicDoctor,
        branch_obj: ClinicBranch | None,
        doc_today_slots: list[ClinicDoctorSlot],
    ) -> list[dict]:
        if not doc_today_slots:
            return []
        b_id = branch_obj.id if branch_obj is not None else None
        sorted_slots = sorted(
            doc_today_slots,
            key=lambda s: (s.start_time, s.display_order),
        )
        entries: list[dict] = []
        for slot in sorted_slots:
            slot_bookings = today_bookings_by_slot.get(
                (doc.id, b_id, slot.start_time, slot.end_time), []
            )
            sess = sessions_by_key.get(
                (doc.id, b_id, slot.start_time, slot.end_time)
            )
            is_unavail, unavail_reason = _slot_is_unavailable_on_date(doc, slot, today, b_id)
            total_spots = compute_slot_capacity(
                slot.start_time, slot.end_time, doc.avg_consultation_minutes
            )

            in_consult = [b for b in slot_bookings if b.status == "in_consultation"]
            waiting = sorted(
                [b for b in slot_bookings if b.status in WAITING_STATUSES],
                key=lambda b: (b.queue_position, b.token_number),
            )
            active_capacity_used = sum(
                1 for b in slot_bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES
            )
            arrived_count = sum(1 for b in waiting if b.status == "checked_in")
            completed_count = sum(1 for b in slot_bookings if b.status == "completed")

            waiting_pos_map = {b.id: idx for idx, b in enumerate(waiting, start=1)}
            current_token = serialize_clinic_queue_token(in_consult[0], waiting_position=None) if in_consult else None
            next_token_booking = select_next_up_waiting_token(waiting)
            next_token = (
                serialize_clinic_queue_token(
                    next_token_booking,
                    waiting_position=waiting_pos_map.get(next_token_booking.id),
                )
                if next_token_booking is not None
                else None
            )
            win_state = _slot_window_state(slot.start_time, slot.end_time, current_hhmm)
            room_obj = sess.room if sess is not None else slot.room
            room_brief = (
                {
                    "id": str(room_obj.id),
                    "roomName": room_obj.room_name,
                    "roomCode": room_obj.room_code,
                    "floorOrWing": room_obj.floor_or_wing,
                    "status": room_obj.status,
                }
                if room_obj
                else None
            )

            entries.append(
                {
                    "key": f"{doc.id}:{b_id or 'main'}:{slot.id}",
                    "doctorId": str(doc.id),
                    "doctorName": format_doctor(doc),
                    "specialization": doc.specialization,
                    "avgConsultationMinutes": doc.avg_consultation_minutes or 15,
                    "branchId": str(branch_obj.id) if branch_obj else None,
                    "branchName": branch_obj.branch_name if branch_obj else None,
                    "bookingDate": today.isoformat(),
                    "todaySlotsCount": len(sorted_slots),
                    "room": room_brief,
                    "slot": {
                        "id": str(slot.id),
                        "dayOfWeek": slot.day_of_week,
                        "startTime": slot.start_time,
                        "endTime": slot.end_time,
                        "timeRangeDisplay": f"{format_hhmm_12h(slot.start_time)} – {format_hhmm_12h(slot.end_time)}",
                        "label": slot.label,
                        "roomId": str(slot.room_id) if slot.room_id else None,
                        "roomName": room_obj.room_name if room_obj else None,
                        "roomCode": room_obj.room_code if room_obj else None,
                        "totalSpots": total_spots,
                        "isUnavailable": is_unavail,
                        "unavailabilityReason": unavail_reason,
                        "windowState": win_state,
                    },
                    "session": serialize_queue_session(
                        sess,
                        queue_date=today,
                        slot_start_time=slot.start_time,
                        early_start_buffer_minutes=resolve_early_start_buffer_minutes(clinic),
                    ),
                    "currentToken": current_token,
                    "nextToken": next_token,
                    "waitingCount": len(waiting),
                    "arrivedCount": arrived_count,
                    "completedCount": completed_count,
                    "bookedCount": active_capacity_used,
                    "remainingSpots": max(0, total_spots - active_capacity_used),
                    "_sortScore": (
                        1 if current_token else 0,
                        1 if win_state == "live" and not is_unavail else 0,
                        len(waiting),
                        1 if win_state == "upcoming" and not is_unavail else 0,
                    ),
                }
            )
        return entries

    active_scoped_doctors = [d for d in scoped_doctors if d.status == "active"]
    for doc in active_scoped_doctors:
        if is_group:
            if filter_branch is not None:
                target_branches = [filter_branch]
            else:
                mapped_branch_ids = {m.branch_id for m in (doc.branch_mappings or [])}
                if doc.branch_id:
                    mapped_branch_ids.add(doc.branch_id)
                target_branches = [
                    branches_by_id[bid]
                    for bid in mapped_branch_ids
                    if bid in branches_by_id and branches_by_id[bid].status == "active"
                ]
                target_branches.sort(key=lambda b: (not b.is_primary, b.branch_name))
            for br in target_branches:
                doc_today_slots = [
                    s
                    for s in (doc.slots or [])
                    if s.branch_id == br.id and s.day_of_week == today_dow
                ]
                live_queues.extend(_build_live_entries(doc, br, doc_today_slots))
        else:
            doc_today_slots = [
                s
                for s in (doc.slots or [])
                if s.branch_id is None and s.day_of_week == today_dow
            ]
            live_queues.extend(_build_live_entries(doc, None, doc_today_slots))

    live_queues.sort(
        key=lambda item: (item["_sortScore"], item["doctorName"]),
        reverse=True,
    )
    for item in live_queues:
        item.pop("_sortScore", None)

    # Group Clinic Comparison Breakdown (only for clinic group admins, not branch logins)
    group_clinics: list[dict] = []
    if is_group and not is_branch_session:
        sessions_by_branch: dict[uuid.UUID, list[QueueSession]] = defaultdict(list)
        for sess in today_sessions:
            if sess.branch_id is not None:
                sessions_by_branch[sess.branch_id].append(sess)

        bookings_by_branch: dict[uuid.UUID, list[QueueBooking]] = defaultdict(list)
        for b in all_bookings:
            if b.branch_id is not None:
                bookings_by_branch[b.branch_id].append(b)

        for br in all_branches:
            br_doctors = [d for d in all_doctors if _doctor_in_branch(d, br.id)]
            br_active_doctors = sum(1 for d in br_doctors if d.status == "active")

            br_weekly_slots = 0
            br_weekly_capacity = 0
            br_period_slots = 0
            br_period_capacity = 0
            br_today_slots = 0
            br_today_capacity = 0
            for doc in br_doctors:
                for slot in doc.slots or []:
                    if slot.branch_id != br.id:
                        continue
                    cap = compute_slot_capacity(
                        slot.start_time, slot.end_time, doc.avg_consultation_minutes
                    )
                    br_weekly_slots += 1
                    br_weekly_capacity += cap
                    occ = weekday_counts.get(slot.day_of_week, 0)
                    br_period_slots += occ
                    br_period_capacity += cap * occ
                    if slot.day_of_week == today_dow:
                        br_today_slots += 1
                        br_today_capacity += cap

            br_bookings = bookings_by_branch.get(br.id, [])
            br_today_bookings = [b for b in br_bookings if b.booking_date == today]
            br_in_consult = sum(1 for b in br_today_bookings if b.status == "in_consultation")
            br_waiting = sum(1 for b in br_today_bookings if b.status in WAITING_STATUSES)
            br_completed_today = sum(1 for b in br_today_bookings if b.status == "completed")
            br_sessions = sessions_by_branch.get(br.id, [])

            if br_in_consult > 0:
                live_status = "in_consultation"
                live_status_label = f"{br_in_consult} In Consultation"
            elif any(s.status == "paused" for s in br_sessions):
                live_status = "paused"
                live_status_label = "Queue Paused"
            elif any(s.status == "stopped" for s in br_sessions):
                live_status = "stopped"
                live_status_label = "Queue Stopped"
            elif br_waiting > 0:
                live_status = "waiting"
                live_status_label = f"{br_waiting} Waiting"
            else:
                live_status = "idle"
                live_status_label = "Idle"

            group_clinics.append(
                {
                    "branchId": str(br.id),
                    "branchName": br.branch_name,
                    "branchCode": br.branch_code,
                    "city": br.city,
                    "status": br.status,
                    "isPrimary": bool(br.is_primary),
                    "doctorCount": len(br_doctors),
                    "activeDoctorCount": br_active_doctors,
                    "weeklySlots": br_weekly_slots,
                    "weeklyCapacity": br_weekly_capacity,
                    "periodSlots": br_period_slots,
                    "periodCapacity": br_period_capacity,
                    "todaySlots": br_today_slots,
                    "todayCapacity": br_today_capacity,
                    "totalTokens": len(br_bookings),
                    "todayTokens": len(br_today_bookings),
                    "waitingCount": br_waiting,
                    "inConsultationCount": br_in_consult,
                    "completedTodayCount": br_completed_today,
                    "liveStatus": live_status,
                    "liveStatusLabel": live_status_label,
                }
            )

    total_clinics = len(all_branches) if (is_group and not is_branch_session) else 1
    active_clinics = (
        sum(1 for b in all_branches if b.status == "active")
        if (is_group and not is_branch_session)
        else (1 if (scoped_branch is None or scoped_branch.status == "active") else 0)
    )

    return {
        "scope": {
            "clinicType": clinic.clinic_type,
            "sessionScope": "branch" if is_branch_session else "clinic",
            "selectedBranchId": str(filter_branch.id) if filter_branch else None,
            "selectedBranchName": filter_branch.branch_name if filter_branch else None,
            "todayDate": today.isoformat(),
            "todayDayOfWeek": today_dow,
            "currentTimeIst": current_hhmm,
            "currentTimeDisplay": format_hhmm_12h(current_hhmm),
            "capacityPeriod": capacity_period_meta,
        },
        "kpis": {
            "totalDoctors": total_doctors,
            "activeDoctors": active_doctors,
            "totalWeeklySlots": total_weekly_slots,
            "todaySlots": today_slots_count,
            "totalPatientsCapacity": total_patients_capacity,
            "weeklyPatientsCapacity": weekly_patients_capacity,
            "periodPatientsCapacity": period_patients_capacity,
            "periodSlots": period_slots_total,
            "todayPatientsCapacity": today_patients_capacity,
            "totalTokensGenerated": total_tokens_generated,
            "todayTokensGenerated": today_tokens_generated,
            "todayCompletedTokens": today_completed_tokens,
            "todayWaitingTokens": today_waiting_tokens,
            "todayInConsultationTokens": today_in_consultation_tokens,
            "totalClinics": total_clinics,
            "activeClinics": active_clinics,
        },
        "liveQueues": live_queues,
        "tokenTrends": token_trends,
        "weeklyCapacity": weekly_capacity_series,
        "groupClinics": group_clinics,
    }
