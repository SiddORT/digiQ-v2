import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.database import get_db
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.routers.clinic_portal import (
    DATE_ISO_RE,
    DAY_INDEX,
    MAX_UNAVAILABILITY_RANGE_DAYS,
    VALID_DAYS,
    DoctorSlotInput,
    _clean_optional_str,
    _compute_today_availability,
    _filter_doctor_unavailabilities,
    _serialize_slot,
    _serialize_unavailability,
    _sorted_doctor_slots,
    _sync_doctor_schedule,
    _today_local,
)
from app.routers.doctor_auth import DoctorAuthContext, require_doctor_session
from app.services.clinic_queue_service import (
    ACTIVE_QUEUE_STATUSES,
    WAITING_STATUSES,
    ClinicQueueError,
    get_clinic_slot_queue,
    update_queue_session_status,
    update_queue_token_action,
)
from app.services.doctor_auth_service import serialize_doctor_account, try_normalize_doctor_phone
from app.services.patient_booking_service import today_ist

router = APIRouter(prefix="/doctor-portal", tags=["doctor-portal"])


class InvitationRespondInput(BaseModel):
    action: Literal["accept", "decline"]


class DoctorScheduleUpdateInput(BaseModel):
    branchId: str | None = Field(default=None, max_length=64)
    avgConsultationMinutes: int | None = Field(default=None, ge=5, le=120)
    slots: list[DoctorSlotInput] = Field(default_factory=list)


class DoctorUnavailabilityCreateInput(BaseModel):
    date: str = Field(..., min_length=10, max_length=10)
    endDate: str | None = Field(default=None, min_length=10, max_length=10)
    isFullDay: bool = True
    slotIds: list[str] = Field(default_factory=list)
    reason: str | None = Field(default=None, max_length=255)
    branchId: str | None = Field(default=None, max_length=64)


class DoctorTokenActionInput(BaseModel):
    action: Literal["arrived", "start_consultation", "complete", "missed", "late_insert", "cancel"]
    targetPosition: int | None = Field(default=None, ge=1, le=500)
    reason: str | None = Field(default=None, max_length=255)


class DoctorQueueSessionStatusInput(BaseModel):
    clinicDoctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    action: Literal["pause", "resume", "stop", "end"]
    reason: str | None = Field(default=None, max_length=500)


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
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} ID.", "code": f"INVALID_{label.upper()}_ID"},
        )


def _queue_error_response(exc: ClinicQueueError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.message, "code": exc.code, **exc.extra},
    )


def _doctor_record_eager_options():
    return (
        joinedload(ClinicDoctor.clinic),
        joinedload(ClinicDoctor.branch),
        selectinload(ClinicDoctor.slots),
        selectinload(ClinicDoctor.unavailabilities),
        selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
    )


def _load_accepted_clinic_doctor(
    db: Session,
    *,
    account_id: uuid.UUID,
    clinic_doctor_id_raw: str,
) -> ClinicDoctor:
    cd_uuid = _parse_uuid(clinic_doctor_id_raw, "clinic doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_record_eager_options())
        .where(
            ClinicDoctor.id == cd_uuid,
            ClinicDoctor.doctor_account_id == account_id,
            ClinicDoctor.portal_link_status == "accepted",
        )
        .execution_options(populate_existing=True)
    )
    if doctor is None or doctor.clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Accepted clinic link not found.", "code": "CLINIC_LINK_NOT_FOUND"},
        )
    return doctor


def _compute_live_opd_summary(
    *,
    today: date,
    bookings: list[QueueBooking],
    sessions: list[QueueSession],
) -> dict:
    in_consult = sorted(
        [b for b in bookings if b.status == "in_consultation"],
        key=lambda b: (b.queue_position, b.token_number),
    )
    waiting = [b for b in bookings if b.status in WAITING_STATUSES]
    checked_in = [b for b in bookings if b.status == "checked_in"]
    completed = [b for b in bookings if b.status == "completed"]
    active_booked = [b for b in bookings if b.status not in ("cancelled", "no_show")]

    # Determine overall OPD status from today's queue sessions
    opd_status = "active"
    opd_reason: str | None = None
    if sessions:
        # Prioritize any active session, then paused, then stopped, then ended
        statuses = {s.status for s in sessions}
        if "active" in statuses:
            opd_status = "active"
        elif "paused" in statuses:
            s_obj = next(s for s in sessions if s.status == "paused")
            opd_status = "paused"
            opd_reason = s_obj.status_reason
        elif "stopped" in statuses:
            s_obj = next(s for s in sessions if s.status == "stopped")
            opd_status = "stopped"
            opd_reason = s_obj.status_reason
        elif "ended" in statuses:
            s_obj = next(s for s in sessions if s.status == "ended")
            opd_status = "ended"
            opd_reason = s_obj.status_reason

    current_token = in_consult[0] if in_consult else None
    next_waiting = (
        sorted(waiting, key=lambda b: (b.queue_position, b.token_number))[0]
        if waiting
        else None
    )

    return {
        "date": today.isoformat(),
        "currentTokenCode": current_token.token_code if current_token else None,
        "currentPatientName": current_token.patient_name if current_token else None,
        "nextTokenCode": next_waiting.token_code if next_waiting else None,
        "waitingCount": len(waiting),
        "checkedInCount": len(checked_in),
        "completedCount": len(completed),
        "totalBookedCount": len(active_booked),
        "opdStatus": opd_status,
        "opdStatusReason": opd_reason,
    }


@router.get("/overview")
def get_doctor_portal_overview(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    linked_records = (
        db.scalars(
            select(ClinicDoctor)
            .options(*_doctor_record_eager_options())
            .where(ClinicDoctor.doctor_account_id == ctx.account.id)
            .order_by(ClinicDoctor.created_at.desc())
        )
        .unique()
        .all()
    )

    today = today_ist()
    today_local = _today_local()

    accepted_records = [
        d for d in linked_records if d.portal_link_status == "accepted" and d.clinic is not None
    ]
    pending_records = [
        d
        for d in linked_records
        if d.portal_link_status in ("pending_acceptance", "invite_sent") and d.clinic is not None
    ]

    accepted_ids = [d.id for d in accepted_records]
    today_bookings: list[QueueBooking] = []
    today_sessions: list[QueueSession] = []
    all_patient_phones: set[str] = set()

    if accepted_ids:
        today_bookings = list(
            db.scalars(
                select(QueueBooking).where(
                    QueueBooking.doctor_id.in_(accepted_ids),
                    QueueBooking.booking_date == today,
                )
            ).all()
        )
        today_sessions = list(
            db.scalars(
                select(QueueSession).where(
                    QueueSession.doctor_id.in_(accepted_ids),
                    QueueSession.queue_date == today,
                )
            ).all()
        )
        # Distinct patient count across all accepted clinics
        patient_rows = db.execute(
            select(QueueBooking.patient_id, QueueBooking.patient_phone).where(
                QueueBooking.doctor_id.in_(accepted_ids)
            )
        ).all()
        for pid, pphone in patient_rows:
            norm = try_normalize_doctor_phone(pphone) or (pphone or "").strip()
            all_patient_phones.add(norm or str(pid))

    bookings_by_doc: dict[uuid.UUID, list[QueueBooking]] = {}
    for b in today_bookings:
        bookings_by_doc.setdefault(b.doctor_id, []).append(b)

    sessions_by_doc: dict[uuid.UUID, list[QueueSession]] = {}
    for s in today_sessions:
        sessions_by_doc.setdefault(s.doctor_id, []).append(s)

    clinics_out: list[dict] = []
    total_waiting_today = 0
    total_completed_today = 0
    total_booked_today = 0

    for d in accepted_records:
        clinic = d.clinic
        assert clinic is not None
        doc_bookings = bookings_by_doc.get(d.id, [])
        doc_sessions = sessions_by_doc.get(d.id, [])
        live_opd = _compute_live_opd_summary(
            today=today, bookings=doc_bookings, sessions=doc_sessions
        )
        total_waiting_today += live_opd["waitingCount"]
        total_completed_today += live_opd["completedCount"]
        total_booked_today += live_opd["totalBookedCount"]

        branches_out: list[dict] = []
        active_mappings = [m for m in (d.branch_mappings or []) if m.branch is not None]
        if clinic.clinic_type == "group" and active_mappings:
            for m in active_mappings:
                b = m.branch
                assert b is not None
                b_slots = _sorted_doctor_slots(d, branch_id=b.id, filter_by_branch=True)
                b_unavails = sorted(
                    [
                        u
                        for u in _filter_doctor_unavailabilities(d, branch_id=b.id, filter_by_branch=True)
                        if u.unavailable_date >= today_local
                    ],
                    key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
                )
                b_bookings = [bk for bk in doc_bookings if bk.branch_id == b.id]
                b_sessions = [qs for qs in doc_sessions if qs.branch_id == b.id]
                branches_out.append(
                    {
                        "branchId": str(b.id),
                        "branchName": b.branch_name,
                        "branchCode": b.branch_code,
                        "city": b.city,
                        "status": m.status,
                        "slots": [_serialize_slot(s) for s in b_slots],
                        "upcomingUnavailabilities": [_serialize_unavailability(u) for u in b_unavails],
                        "todayAvailability": _compute_today_availability(
                            d,
                            today_local,
                            branch_id=b.id,
                            filter_by_branch=True,
                            fallback_clinic_days=list(m.clinic_days or []),
                        ),
                        "liveOpd": _compute_live_opd_summary(
                            today=today, bookings=b_bookings, sessions=b_sessions
                        ),
                    }
                )
        else:
            ind_slots = _sorted_doctor_slots(d, branch_id=None, filter_by_branch=True)
            ind_unavails = sorted(
                [
                    u
                    for u in _filter_doctor_unavailabilities(d, branch_id=None, filter_by_branch=True)
                    if u.unavailable_date >= today_local
                ],
                key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
            )
            branches_out.append(
                {
                    "branchId": None,
                    "branchName": clinic.clinic_name,
                    "branchCode": None,
                    "city": clinic.city,
                    "status": d.status,
                    "slots": [_serialize_slot(s) for s in ind_slots],
                    "upcomingUnavailabilities": [_serialize_unavailability(u) for u in ind_unavails],
                    "todayAvailability": _compute_today_availability(
                        d,
                        today_local,
                        branch_id=None,
                        filter_by_branch=True,
                        fallback_clinic_days=list(d.clinic_days or []),
                    ),
                    "liveOpd": live_opd,
                }
            )

        all_slots = _sorted_doctor_slots(d, filter_by_branch=False)
        upcoming_unavails = sorted(
            [u for u in (d.unavailabilities or []) if u.unavailable_date >= today_local],
            key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
        )

        clinics_out.append(
            {
                "clinicDoctorId": str(d.id),
                "clinicId": str(clinic.id),
                "clinicName": clinic.clinic_name,
                "clinicSlug": clinic.slug,
                "clinicType": clinic.clinic_type,
                "clinicCity": clinic.city,
                "clinicState": clinic.state,
                "clinicPhone": clinic.phone,
                "clinicStatus": clinic.status,
                "doctorName": d.full_name,
                "specialization": d.specialization,
                "qualification": d.qualification,
                "consultationFee": d.consultation_fee,
                "avgConsultationMinutes": d.avg_consultation_minutes or 15,
                "doctorStatus": d.status,
                "portalLinkStatus": d.portal_link_status,
                "acceptedAt": _iso(d.invite_responded_at),
                "branches": branches_out,
                "slots": [_serialize_slot(s) for s in all_slots],
                "upcomingUnavailabilities": [_serialize_unavailability(u) for u in upcoming_unavails],
                "todayAvailability": _compute_today_availability(
                    d, today_local, filter_by_branch=False
                ),
                "liveOpd": live_opd,
            }
        )

    pending_out: list[dict] = []
    for d in pending_records:
        clinic = d.clinic
        assert clinic is not None
        branch_names = [
            m.branch.branch_name
            for m in (d.branch_mappings or [])
            if m.branch is not None
        ]
        pending_out.append(
            {
                "clinicDoctorId": str(d.id),
                "clinicId": str(clinic.id),
                "clinicName": clinic.clinic_name,
                "clinicType": clinic.clinic_type,
                "clinicCity": clinic.city,
                "clinicPhone": clinic.phone,
                "specialization": d.specialization,
                "branchNames": branch_names,
                "slotCount": len(d.slots or []),
                "portalLinkStatus": d.portal_link_status,
                "invitedAt": _iso(d.invited_at or d.created_at),
            }
        )

    return {
        "doctor": serialize_doctor_account(ctx.account),
        "clinics": clinics_out,
        "pendingInvitations": pending_out,
        "summary": {
            "acceptedClinicCount": len(clinics_out),
            "pendingInvitationCount": len(pending_out),
            "todayWaitingCount": total_waiting_today,
            "todayCompletedCount": total_completed_today,
            "todayTotalBookings": total_booked_today,
            "totalUniquePatients": len(all_patient_phones),
        },
    }


@router.post("/invitations/{clinic_doctor_id}/respond")
def respond_to_clinic_invitation(
    clinic_doctor_id: str,
    payload: InvitationRespondInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    cd_uuid = _parse_uuid(clinic_doctor_id, "invitation")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.clinic))
        .where(
            ClinicDoctor.id == cd_uuid,
            ClinicDoctor.doctor_account_id == ctx.account.id,
        )
    )
    if doctor is None or doctor.clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic invitation not found.", "code": "INVITATION_NOT_FOUND"},
        )
    if doctor.portal_link_status == "accepted" and payload.action == "accept":
        return {
            "clinicDoctorId": str(doctor.id),
            "portalLinkStatus": "accepted",
            "message": f"You are already linked to {doctor.clinic.clinic_name}.",
        }
    if doctor.portal_link_status not in ("pending_acceptance", "invite_sent", "declined"):
        raise HTTPException(
            status_code=400,
            detail={"error": "This invitation can no longer be updated.", "code": "INVALID_INVITATION_STATE"},
        )

    now = utcnow()
    if payload.action == "accept":
        doctor.portal_link_status = "accepted"
        doctor.invite_responded_at = now
        doctor.updated_at = now
        msg = f"Accepted invitation from {doctor.clinic.clinic_name}. You can now manage slots and OPD there."
    else:
        doctor.portal_link_status = "declined"
        doctor.invite_responded_at = now
        doctor.updated_at = now
        msg = f"Declined invitation from {doctor.clinic.clinic_name}."

    db.commit()
    return {
        "clinicDoctorId": str(doctor.id),
        "clinicId": str(doctor.clinic.id),
        "clinicName": doctor.clinic.clinic_name,
        "portalLinkStatus": doctor.portal_link_status,
        "respondedAt": _iso(doctor.invite_responded_at),
        "message": msg,
    }


@router.put("/clinics/{clinic_doctor_id}/schedule")
def update_doctor_clinic_schedule(
    clinic_doctor_id: str,
    payload: DoctorScheduleUpdateInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinic_doctor_id
    )
    clinic = doctor.clinic
    assert clinic is not None

    target_branch_id: uuid.UUID | None = None
    target_mapping: ClinicDoctorBranchMapping | None = None

    if clinic.clinic_type == "group" and (doctor.branch_mappings or []):
        if payload.branchId and payload.branchId.strip():
            b_uuid = _parse_uuid(payload.branchId, "branch")
            target_mapping = next(
                (m for m in doctor.branch_mappings if m.branch_id == b_uuid), None
            )
            if target_mapping is None:
                raise HTTPException(
                    status_code=400,
                    detail={"error": "You are not mapped to the selected branch.", "code": "BRANCH_NOT_MAPPED"},
                )
            target_branch_id = b_uuid
        elif len(doctor.branch_mappings) == 1:
            target_mapping = doctor.branch_mappings[0]
            target_branch_id = target_mapping.branch_id
        else:
            raise HTTPException(
                status_code=400,
                detail={"error": "Select a branch to update its weekly schedule.", "code": "BRANCH_REQUIRED"},
            )

    if payload.avgConsultationMinutes is not None:
        doctor.avg_consultation_minutes = payload.avgConsultationMinutes

    _sync_doctor_schedule(
        db,
        doctor=doctor,
        slots_input=payload.slots,
        clinic_days_input=None,
        start_time_input=None,
        end_time_input=None,
        branch_id=target_branch_id,
        mapping=target_mapping,
    )
    doctor.updated_at = utcnow()
    db.commit()

    refreshed = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinic_doctor_id
    )
    scoped_slots = _sorted_doctor_slots(
        refreshed, branch_id=target_branch_id, filter_by_branch=True
    )
    return {
        "clinicDoctorId": str(refreshed.id),
        "branchId": str(target_branch_id) if target_branch_id else None,
        "avgConsultationMinutes": refreshed.avg_consultation_minutes or 15,
        "slots": [_serialize_slot(s) for s in scoped_slots],
        "message": "Weekly schedule updated.",
    }


@router.get("/clinics/{clinic_doctor_id}/unavailabilities")
def list_doctor_portal_unavailabilities(
    clinic_doctor_id: str,
    branchId: str | None = Query(default=None, max_length=64),
    includePast: bool = Query(default=False),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinic_doctor_id
    )
    target_branch_id: uuid.UUID | None = None
    filter_by_branch = False
    if branchId and branchId.strip():
        target_branch_id = _parse_uuid(branchId, "branch")
        filter_by_branch = True

    today = _today_local()
    entries = _filter_doctor_unavailabilities(
        doctor, branch_id=target_branch_id, filter_by_branch=filter_by_branch
    )
    if not includePast:
        entries = [u for u in entries if u.unavailable_date >= today]
    entries.sort(key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""))
    return {
        "clinicDoctorId": str(doctor.id),
        "branchId": str(target_branch_id) if target_branch_id else None,
        "unavailabilities": [_serialize_unavailability(u) for u in entries],
    }


@router.post("/clinics/{clinic_doctor_id}/unavailabilities", status_code=201)
def create_doctor_portal_unavailability(
    clinic_doctor_id: str,
    payload: DoctorUnavailabilityCreateInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinic_doctor_id
    )
    clinic = doctor.clinic
    assert clinic is not None

    target_branch_id: uuid.UUID | None = None
    if clinic.clinic_type == "group" and (doctor.branch_mappings or []):
        if payload.branchId and payload.branchId.strip():
            b_uuid = _parse_uuid(payload.branchId, "branch")
            if not any(m.branch_id == b_uuid for m in doctor.branch_mappings):
                raise HTTPException(
                    status_code=400,
                    detail={"error": "You are not mapped to the selected branch.", "code": "BRANCH_NOT_MAPPED"},
                )
            target_branch_id = b_uuid
        elif len(doctor.branch_mappings) == 1:
            target_branch_id = doctor.branch_mappings[0].branch_id
        else:
            raise HTTPException(
                status_code=400,
                detail={"error": "Select a branch for this unavailability.", "code": "BRANCH_REQUIRED"},
            )

    raw_date = payload.date.strip()
    if not DATE_ISO_RE.match(raw_date):
        raise HTTPException(
            status_code=400,
            detail={"error": "Date must be in YYYY-MM-DD format.", "code": "INVALID_DATE"},
        )
    try:
        target_date = date.fromisoformat(raw_date)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid calendar date.", "code": "INVALID_DATE"},
        )

    end_date = target_date
    if payload.endDate is not None:
        raw_end = payload.endDate.strip()
        if not DATE_ISO_RE.match(raw_end):
            raise HTTPException(
                status_code=400,
                detail={"error": "End date must be in YYYY-MM-DD format.", "code": "INVALID_END_DATE"},
            )
        try:
            end_date = date.fromisoformat(raw_end)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid calendar end date.", "code": "INVALID_END_DATE"},
            )
        if end_date < target_date:
            raise HTTPException(
                status_code=400,
                detail={"error": "End date must be on or after start date.", "code": "INVALID_DATE_RANGE"},
            )

    range_days = (end_date - target_date).days + 1
    if range_days > MAX_UNAVAILABILITY_RANGE_DAYS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Date range cannot exceed {MAX_UNAVAILABILITY_RANGE_DAYS} days.",
                "code": "DATE_RANGE_TOO_LONG",
            },
        )

    if end_date > target_date and (not payload.isFullDay or payload.slotIds):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Multi-day date ranges apply to full days only.",
                "code": "RANGE_SLOTS_NOT_SUPPORTED",
            },
        )

    reason = _clean_optional_str(payload.reason)
    branch_unavails = _filter_doctor_unavailabilities(
        doctor, branch_id=target_branch_id, filter_by_branch=True
    )
    created_entries: list[ClinicDoctorUnavailability] = []

    if payload.isFullDay:
        target_dates = [target_date + timedelta(days=offset) for offset in range(range_days)]
        target_date_set = set(target_dates)
        existing_in_range = [u for u in branch_unavails if u.unavailable_date in target_date_set]
        for existing in existing_in_range:
            db.delete(existing)
        if existing_in_range:
            db.flush()
        for day_date in target_dates:
            entry = ClinicDoctorUnavailability(
                doctor_id=doctor.id,
                branch_id=target_branch_id,
                unavailable_date=day_date,
                slot_id=None,
                slot_start_time=None,
                slot_end_time=None,
                slot_label=None,
                is_full_day=True,
                reason=reason,
            )
            db.add(entry)
            created_entries.append(entry)
    else:
        existing_for_date = [u for u in branch_unavails if u.unavailable_date == target_date]
        if not payload.slotIds:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Select at least one time slot or mark the full day unavailable.",
                    "code": "SLOTS_REQUIRED",
                },
            )
        if any(u.is_full_day for u in existing_for_date):
            raise HTTPException(
                status_code=409,
                detail={
                    "error": "This date is already marked unavailable for the full day.",
                    "code": "FULL_DAY_ALREADY_UNAVAILABLE",
                },
            )
        target_dow = VALID_DAYS[target_date.weekday()]
        scoped_slots = _sorted_doctor_slots(
            doctor, branch_id=target_branch_id, filter_by_branch=True
        )
        slots_by_id = {str(s.id): s for s in scoped_slots}
        existing_slot_ids = {str(u.slot_id) for u in existing_for_date if u.slot_id}
        seen_ids: set[str] = set()
        for raw_sid in payload.slotIds:
            sid = raw_sid.strip()
            if sid in seen_ids:
                continue
            seen_ids.add(sid)
            slot = slots_by_id.get(sid)
            if slot is None:
                raise HTTPException(
                    status_code=400,
                    detail={"error": "Selected slot does not belong to this clinic schedule.", "code": "INVALID_SLOT"},
                )
            if slot.day_of_week != target_dow:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Slot ({slot.day_of_week} {slot.start_time}-{slot.end_time}) does not match {target_date.isoformat()} ({target_dow}).",
                        "code": "SLOT_DAY_MISMATCH",
                    },
                )
            if sid in existing_slot_ids:
                continue
            entry = ClinicDoctorUnavailability(
                doctor_id=doctor.id,
                branch_id=target_branch_id,
                unavailable_date=target_date,
                slot_id=slot.id,
                slot_start_time=slot.start_time,
                slot_end_time=slot.end_time,
                slot_label=slot.label,
                is_full_day=False,
                reason=reason,
            )
            db.add(entry)
            created_entries.append(entry)

    db.commit()
    for e in created_entries:
        db.refresh(e)

    return {
        "created": [_serialize_unavailability(e) for e in created_entries],
        "message": "Unavailability saved.",
    }


@router.delete("/clinics/{clinic_doctor_id}/unavailabilities/{unavailability_id}")
def delete_doctor_portal_unavailability(
    clinic_doctor_id: str,
    unavailability_id: str,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinic_doctor_id
    )
    u_uuid = _parse_uuid(unavailability_id, "unavailability")
    entry = db.scalar(
        select(ClinicDoctorUnavailability).where(
            ClinicDoctorUnavailability.id == u_uuid,
            ClinicDoctorUnavailability.doctor_id == doctor.id,
        )
    )
    if entry is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Unavailability entry not found.", "code": "UNAVAILABILITY_NOT_FOUND"},
        )
    db.delete(entry)
    db.commit()
    return {"deleted": True, "id": str(u_uuid), "message": "Unavailability removed."}


@router.get("/queue/slot")
def doctor_get_slot_queue(
    clinicDoctorId: str = Query(..., min_length=1, max_length=64),
    date: str | None = Query(default=None, max_length=10),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinicDoctorId
    )
    assert doctor.clinic is not None
    try:
        return get_clinic_slot_queue(
            db,
            clinic=doctor.clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            date_raw=date,
            slot_id_raw=slotId,
            branch_id_raw=branchId,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.post("/queue/tokens/{booking_id}/action")
def doctor_token_action(
    booking_id: str,
    payload: DoctorTokenActionInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    b_uuid = _parse_uuid(booking_id, "booking")
    booking = db.scalar(
        select(QueueBooking)
        .options(joinedload(QueueBooking.clinic), joinedload(QueueBooking.doctor))
        .where(QueueBooking.id == b_uuid)
    )
    if booking is None or booking.doctor is None or booking.clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Queue token not found.", "code": "TOKEN_NOT_FOUND"},
        )
    if (
        booking.doctor.doctor_account_id != ctx.account.id
        or booking.doctor.portal_link_status != "accepted"
    ):
        raise HTTPException(
            status_code=403,
            detail={"error": "You do not have permission to manage this token.", "code": "TOKEN_FORBIDDEN"},
        )
    try:
        return update_queue_token_action(
            db,
            clinic=booking.clinic,
            scoped_branch=None,
            booking_id=booking_id,
            action=payload.action,
            target_position=payload.targetPosition,
            reason=payload.reason,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.post("/queue/session/status")
def doctor_update_session_status(
    payload: DoctorQueueSessionStatusInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=payload.clinicDoctorId
    )
    assert doctor.clinic is not None
    try:
        return update_queue_session_status(
            db,
            clinic=doctor.clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            action=payload.action,
            reason=payload.reason,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.get("/patients")
def list_doctor_patients(
    clinicDoctorId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    activeOnly: bool = Query(default=False),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    accepted_docs = db.scalars(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.clinic))
        .where(
            ClinicDoctor.doctor_account_id == ctx.account.id,
            ClinicDoctor.portal_link_status == "accepted",
        )
    ).all()

    if clinicDoctorId and clinicDoctorId.strip():
        target_id = _parse_uuid(clinicDoctorId, "clinic doctor")
        accepted_docs = [d for d in accepted_docs if d.id == target_id]
        if not accepted_docs:
            raise HTTPException(
                status_code=404,
                detail={"error": "Accepted clinic not found.", "code": "CLINIC_LINK_NOT_FOUND"},
            )

    doc_ids = [d.id for d in accepted_docs]
    if not doc_ids:
        return {"patients": [], "totalPatients": 0, "activeTokenPatients": 0}

    bookings = db.scalars(
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.clinic),
            joinedload(QueueBooking.branch),
            joinedload(QueueBooking.patient),
        )
        .where(QueueBooking.doctor_id.in_(doc_ids))
        .order_by(QueueBooking.booking_date.desc(), QueueBooking.created_at.desc())
    ).all()

    # Group bookings cleanly per patient: prefer normalized phone so repeat visits
    # (whether guest, walk-in, phone, or logged-in patient account) merge cleanly.
    phone_to_key: dict[str, str] = {}
    patient_id_to_key: dict[str, str] = {}
    groups: dict[str, list[QueueBooking]] = {}

    for b in bookings:
        norm_phone = try_normalize_doctor_phone(b.patient_phone) or (b.patient_phone or "").strip()
        pid_str = str(b.patient_id) if b.patient_id else None

        group_key: str | None = None
        if pid_str and pid_str in patient_id_to_key:
            group_key = patient_id_to_key[pid_str]
        elif norm_phone and norm_phone in phone_to_key:
            group_key = phone_to_key[norm_phone]
        else:
            group_key = f"phone:{norm_phone}" if norm_phone else f"patient:{pid_str or b.id}"

        if pid_str:
            patient_id_to_key[pid_str] = group_key
        if norm_phone:
            phone_to_key[norm_phone] = group_key

        groups.setdefault(group_key, []).append(b)

    today = today_ist()
    patients_out: list[dict] = []

    for key, p_bookings in groups.items():
        # Bookings are already sorted newest-first by booking_date, created_at
        latest = p_bookings[0]
        linked_patient = next((b.patient for b in p_bookings if b.patient is not None), None)
        display_name = (linked_patient.full_name if linked_patient else None) or latest.patient_name
        display_phone = (linked_patient.phone if linked_patient else None) or latest.patient_phone
        display_age = next((b.patient_age for b in p_bookings if b.patient_age is not None), None)
        if display_age is None and linked_patient is not None:
            display_age = linked_patient.age
        display_gender = next((b.patient_gender for b in p_bookings if b.patient_gender), None)
        if display_gender is None and linked_patient is not None:
            display_gender = linked_patient.gender

        # Find current active token (prioritize today/upcoming, in_consultation > checked_in > booked > missed)
        active_tokens = [b for b in p_bookings if b.status in ACTIVE_QUEUE_STATUSES]
        active_priority = {"in_consultation": 0, "checked_in": 1, "booked": 2, "missed": 3}
        current_active = None
        if active_tokens:
            active_tokens.sort(
                key=lambda b: (
                    0 if b.booking_date == today else (1 if b.booking_date > today else 2),
                    active_priority.get(b.status, 9),
                    b.booking_date,
                    b.token_number,
                )
            )
            top = active_tokens[0]
            current_active = {
                "bookingId": str(top.id),
                "tokenCode": top.token_code,
                "tokenNumber": top.token_number,
                "status": top.status,
                "bookingDate": top.booking_date.isoformat(),
                "slotStartTime": top.slot_start_time,
                "slotEndTime": top.slot_end_time,
                "slotLabel": top.slot_label,
                "clinicDoctorId": str(top.doctor_id),
                "clinicName": top.clinic.clinic_name if top.clinic else "",
                "branchName": top.branch.branch_name if top.branch else None,
            }

        clinics_visited = list(
            dict.fromkeys(b.clinic.clinic_name for b in p_bookings if b.clinic is not None)
        )
        completed_count = sum(1 for b in p_bookings if b.status == "completed")
        cancelled_count = sum(1 for b in p_bookings if b.status in ("cancelled", "no_show"))

        visits_out = [
            {
                "bookingId": str(b.id),
                "bookingDate": b.booking_date.isoformat(),
                "tokenCode": b.token_code,
                "tokenNumber": b.token_number,
                "status": b.status,
                "slotStartTime": b.slot_start_time,
                "slotEndTime": b.slot_end_time,
                "slotLabel": b.slot_label,
                "clinicDoctorId": str(b.doctor_id),
                "clinicName": b.clinic.clinic_name if b.clinic else "",
                "branchName": b.branch.branch_name if b.branch else None,
                "bookingSource": b.booking_source,
                "notes": b.notes,
                "completedAt": _iso(b.completed_at),
                "createdAt": _iso(b.created_at),
            }
            for b in p_bookings
        ]

        patients_out.append(
            {
                "patientKey": key,
                "patientId": str(linked_patient.id) if linked_patient else None,
                "patientName": display_name,
                "patientPhone": display_phone,
                "patientAge": display_age,
                "patientGender": display_gender,
                "currentActiveToken": current_active,
                "visitCount": len(p_bookings),
                "completedVisits": completed_count,
                "cancelledVisits": cancelled_count,
                "lastVisitDate": latest.booking_date.isoformat(),
                "clinicsVisited": clinics_visited,
                "visits": visits_out,
            }
        )

    if search and search.strip():
        q = search.strip().lower()
        patients_out = [
            p
            for p in patients_out
            if q in p["patientName"].lower()
            or q in (p["patientPhone"] or "").lower()
            or (
                p["currentActiveToken"]
                and q in p["currentActiveToken"]["tokenCode"].lower()
            )
            or any(q in c.lower() for c in p["clinicsVisited"])
        ]

    if activeOnly:
        patients_out = [p for p in patients_out if p["currentActiveToken"] is not None]

    # Sort: patients with an active token first (in_consultation / today first), then most recent visit
    patients_out.sort(
        key=lambda p: (
            0 if p["currentActiveToken"] is not None else 1,
            -(int(p["lastVisitDate"].replace("-", "")) if p["lastVisitDate"] else 0),
            p["patientName"].lower(),
        )
    )

    active_token_patients = sum(1 for p in patients_out if p["currentActiveToken"] is not None)
    return {
        "patients": patients_out,
        "totalPatients": len(patients_out),
        "activeTokenPatients": active_token_patients,
    }
