import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.csv_utils import build_csv_response
from app.database import get_db
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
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
from app.services.clinic_quota_service import compute_clinic_booking_lock
from app.services.clinic_trial_service import compute_clinic_trial_info
from app.services.clinic_queue_service import (
    ACTIVE_QUEUE_STATUSES,
    STAFF_MAX_ADVANCE_BOOKING_DAYS,
    WAITING_STATUSES,
    ClinicQueueError,
    create_manual_queue_token,
    get_clinic_doctor_availability_calendar,
    get_clinic_slot_queue,
    list_queue_tokens,
    lookup_doctor_patient_by_phone,
    select_next_up_waiting_token,
    update_queue_session_online_booking,
    update_queue_session_room,
    update_queue_session_status,
    update_queue_token_action,
)
from app.services.doctor_auth_service import serialize_doctor_account, try_normalize_doctor_phone
from app.services.doctor_name_service import (
    format_doctor,
    split_and_normalize_doctor_name,
)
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
    priorityOverride: bool = False


class DoctorQueueSessionStatusInput(BaseModel):
    clinicDoctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    action: Literal["start", "pause", "resume", "stop", "end"]
    reason: str | None = Field(default=None, max_length=500)
    cancelMode: Literal["none", "all", "selected"] = "none"
    cancelBookingIds: list[str] | None = Field(default=None, max_length=500)


class DoctorPreferencesUpdateInput(BaseModel):
    dailySummaryEnabled: bool | None = None
    dailySummaryHourIst: int | None = Field(default=None, ge=0, le=23)


class DoctorProfileUpdateInput(BaseModel):
    salutation: str | None = Field(default=None, max_length=24)
    fullName: str = Field(..., min_length=2, max_length=160)


class DoctorQueueSessionRoomInput(BaseModel):
    clinicDoctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    roomId: str | None = Field(default=None, max_length=64)
    notifyWaitingPatients: bool = False


class DoctorQueueSessionOnlineBookingInput(BaseModel):
    clinicDoctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    enabled: bool
    reason: str | None = Field(default=None, max_length=500)


class DoctorManualTokenCreateInput(BaseModel):
    clinicDoctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    bookingSource: Literal["phone", "walk_in"] = "phone"
    patientName: str = Field(..., min_length=2, max_length=160)
    patientPhone: str = Field(..., min_length=10, max_length=24)
    patientEmail: str | None = Field(default=None, max_length=255)
    patientAge: int | None = Field(default=None, ge=0, le=120)
    patientGender: str | None = Field(default=None, max_length=24)
    notes: str | None = Field(default=None, max_length=500)
    markArrived: bool = False
    confirmOverbook: bool = False
    overbookReason: str | None = Field(default=None, max_length=255)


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
        selectinload(ClinicDoctor.slots).joinedload(ClinicDoctorSlot.room),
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


def _ensure_active_doctor_booking_scope(
    doctor: ClinicDoctor,
    branch_id_raw: str | None = None,
) -> str | None:
    """Validate that the doctor, clinic, and (for group clinics) branch mapping are active for booking."""
    clinic = doctor.clinic
    assert clinic is not None
    if clinic.status != "active":
        raise HTTPException(
            status_code=403,
            detail={
                "error": "This clinic is currently inactive and cannot accept new bookings.",
                "code": "CLINIC_INACTIVE",
            },
        )
    if doctor.status != "active":
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Your doctor profile is currently inactive at this clinic.",
                "code": "DOCTOR_INACTIVE",
            },
        )

    if clinic.clinic_type == "group":
        mappings = [m for m in (doctor.branch_mappings or []) if m.branch is not None]
        if mappings:
            if branch_id_raw and branch_id_raw.strip():
                b_uuid = _parse_uuid(branch_id_raw, "branch")
                mapping = next((m for m in mappings if m.branch_id == b_uuid), None)
                if mapping is None:
                    raise HTTPException(
                        status_code=400,
                        detail={
                            "error": "You are not mapped to the selected clinic branch.",
                            "code": "BRANCH_NOT_MAPPED",
                        },
                    )
                if mapping.status != "active":
                    raise HTTPException(
                        status_code=403,
                        detail={
                            "error": "Your mapping to this clinic branch is currently inactive.",
                            "code": "BRANCH_MAPPING_INACTIVE",
                        },
                    )
                if mapping.branch is not None and mapping.branch.status != "active":
                    raise HTTPException(
                        status_code=403,
                        detail={
                            "error": "The selected clinic branch is currently inactive.",
                            "code": "BRANCH_INACTIVE",
                        },
                    )
                return str(mapping.branch_id)

            active_mappings = [
                m
                for m in mappings
                if m.status == "active" and (m.branch is None or m.branch.status == "active")
            ]
            if not active_mappings:
                raise HTTPException(
                    status_code=403,
                    detail={
                        "error": "You do not have an active branch mapping at this clinic.",
                        "code": "BRANCH_MAPPING_INACTIVE",
                    },
                )
            preferred = next(
                (m for m in active_mappings if m.branch is not None and m.branch.is_primary),
                active_mappings[0],
            )
            return str(preferred.branch_id)

        # Legacy single-branch assignments are valid only for that exact branch.
        branch = doctor.branch
        if branch is None or branch.clinic_id != clinic.id:
            raise HTTPException(
                status_code=403,
                detail={"error": "You do not have an active branch assignment.", "code": "BRANCH_NOT_MAPPED"},
            )
        if branch_id_raw and _parse_uuid(branch_id_raw, "branch") != branch.id:
            raise HTTPException(
                status_code=403,
                detail={"error": "You are not assigned to this branch.", "code": "BRANCH_NOT_MAPPED"},
            )
        if branch.status != "active":
            raise HTTPException(
                status_code=403,
                detail={"error": "This clinic branch is inactive.", "code": "BRANCH_INACTIVE"},
            )
        return str(branch.id)

    if branch_id_raw and branch_id_raw.strip():
        raise HTTPException(
            status_code=400,
            detail={"error": "Individual clinics do not accept a branch selection.", "code": "BRANCH_NOT_MAPPED"},
        )
    return None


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
    next_waiting = select_next_up_waiting_token(waiting)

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
                        "branchStatus": b.status,
                        "slots": [_serialize_slot(s) for s in b_slots],
                        "upcomingUnavailabilities": [_serialize_unavailability(u) for u in b_unavails],
                        "todayAvailability": _compute_today_availability(
                            d,
                            today_local,
                            branch_id=b.id,
                            filter_by_branch=True,
                            fallback_clinic_days=list(m.clinic_days or []),
                            fallback_end_time=m.clinic_end_time,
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
                        fallback_end_time=d.clinic_end_time,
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
                "clinicTrial": compute_clinic_trial_info(clinic),
                "clinicBookingLock": compute_clinic_booking_lock(db, clinic),
                "doctorSalutation": d.salutation,
                "doctorFullName": d.full_name,
                "doctorName": format_doctor(d),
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
                    d,
                    today_local,
                    filter_by_branch=False,
                    fallback_end_time=d.clinic_end_time,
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


@router.get("/preferences")
def get_doctor_preferences(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
) -> dict:
    return {
        "doctor": serialize_doctor_account(ctx.account),
    }


@router.patch("/preferences")
@router.put("/preferences")
def update_doctor_preferences(
    payload: DoctorPreferencesUpdateInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    fields_set = payload.model_fields_set
    if "dailySummaryEnabled" in fields_set and payload.dailySummaryEnabled is not None:
        ctx.account.daily_summary_enabled = bool(payload.dailySummaryEnabled)
    if "dailySummaryHourIst" in fields_set:
        ctx.account.daily_summary_hour_ist = payload.dailySummaryHourIst
    ctx.account.updated_at = utcnow()
    db.commit()
    db.refresh(ctx.account)
    return {
        "doctor": serialize_doctor_account(ctx.account),
        "message": "Daily summary preferences updated.",
    }


@router.get("/profile")
def get_doctor_profile(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
) -> dict:
    return {
        "doctor": serialize_doctor_account(ctx.account),
    }


@router.patch("/profile")
@router.put("/profile")
def update_doctor_profile(
    payload: DoctorProfileUpdateInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    try:
        salutation, full_name = split_and_normalize_doctor_name(
            payload.fullName,
            payload.salutation,
            salutation_provided="salutation" in payload.model_fields_set,
            fallback_salutation=ctx.account.salutation,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_SALUTATION"},
        )
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    now = utcnow()
    ctx.account.salutation = salutation
    ctx.account.full_name = full_name
    ctx.account.updated_at = now

    linked_doctors = db.scalars(
        select(ClinicDoctor).where(
            ClinicDoctor.doctor_account_id == ctx.account.id,
            ClinicDoctor.portal_link_status == "accepted",
        )
    ).all()
    for linked in linked_doctors:
        linked.salutation = salutation
        linked.full_name = full_name
        linked.updated_at = now

    db.commit()
    db.refresh(ctx.account)
    return {
        "doctor": serialize_doctor_account(ctx.account),
        "syncedClinicCount": len(linked_doctors),
        "message": "Profile updated.",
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


@router.get("/queue/availability")
def doctor_get_availability_calendar(
    clinicDoctorId: str = Query(..., min_length=1, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    days: int = Query(default=STAFF_MAX_ADVANCE_BOOKING_DAYS, ge=1, le=STAFF_MAX_ADVANCE_BOOKING_DAYS),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=clinicDoctorId
    )
    resolved_branch_id = _ensure_active_doctor_booking_scope(doctor, branchId)
    assert doctor.clinic is not None
    try:
        return get_clinic_doctor_availability_calendar(
            db,
            clinic=doctor.clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=resolved_branch_id,
            days=days,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.get("/queue/patient-lookup")
def doctor_lookup_patient_by_phone(
    phone: str = Query(..., min_length=1, max_length=24),
    clinicDoctorId: str | None = Query(default=None, max_length=64),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    if clinicDoctorId and clinicDoctorId.strip():
        doctor = _load_accepted_clinic_doctor(
            db, account_id=ctx.account.id, clinic_doctor_id_raw=clinicDoctorId
        )
        _ensure_active_doctor_booking_scope(doctor)
    accepted_ids = list(
        db.scalars(
            select(ClinicDoctor.id).join(ClinicRegistration).where(
                ClinicDoctor.doctor_account_id == ctx.account.id,
                ClinicDoctor.portal_link_status == "accepted",
                ClinicDoctor.status == "active",
                ClinicRegistration.status == "active",
            )
        ).all()
    )
    try:
        return lookup_doctor_patient_by_phone(
            db,
            allowed_doctor_ids=accepted_ids,
            phone_raw=phone,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.post("/queue/tokens", status_code=201)
def doctor_create_manual_token(
    payload: DoctorManualTokenCreateInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=payload.clinicDoctorId
    )
    resolved_branch_id = _ensure_active_doctor_booking_scope(doctor, payload.branchId)
    assert doctor.clinic is not None
    try:
        token = create_manual_queue_token(
            db,
            clinic=doctor.clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=resolved_branch_id,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            booking_source=payload.bookingSource,
            patient_name_raw=payload.patientName,
            patient_phone_raw=payload.patientPhone,
            patient_email_raw=payload.patientEmail,
            patient_age=payload.patientAge,
            patient_gender=payload.patientGender,
            notes=payload.notes,
            mark_arrived=payload.markArrived,
            confirm_overbook=payload.confirmOverbook,
            overbook_reason=payload.overbookReason,
        )
        return {
            "token": token,
            "message": f"Token {token['tokenCode']} issued for {token['patientName']}.",
        }
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.get("/queue/tokens")
def doctor_list_tokens(
    clinicDoctorId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    slotId: str | None = Query(default=None, max_length=64),
    timeFrom: str | None = Query(default=None, max_length=5),
    timeTo: str | None = Query(default=None, max_length=5),
    status: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    accepted_ids = list(
        db.scalars(
            select(ClinicDoctor.id).where(
                ClinicDoctor.doctor_account_id == ctx.account.id,
                ClinicDoctor.portal_link_status == "accepted",
            )
        ).all()
    )
    try:
        return list_queue_tokens(
            db,
            allowed_clinic_doctor_ids=accepted_ids,
            clinic_doctor_id_raw=clinicDoctorId,
            branch_id_raw=branchId,
            start_date_raw=startDate,
            end_date_raw=endDate,
            slot_id_raw=slotId,
            time_from_raw=timeFrom,
            time_to_raw=timeTo,
            status_raw=status,
            booking_source_raw=bookingSource,
            search_raw=search,
            page=page,
            page_size=pageSize,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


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
    actor_label = f"{format_doctor(booking.doctor)} (Doctor Portal)"
    try:
        return update_queue_token_action(
            db,
            clinic=booking.clinic,
            scoped_branch=None,
            booking_id=booking_id,
            action=payload.action,
            target_position=payload.targetPosition,
            reason=payload.reason,
            priority_override=payload.priorityOverride,
            actor_label=actor_label,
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
            cancel_mode=payload.cancelMode,
            cancel_booking_ids=payload.cancelBookingIds,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.post("/queue/session/room")
def doctor_update_session_room(
    payload: DoctorQueueSessionRoomInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=payload.clinicDoctorId
    )
    assert doctor.clinic is not None
    try:
        return update_queue_session_room(
            db,
            clinic=doctor.clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            room_id_raw=payload.roomId,
            notify_waiting_patients=payload.notifyWaitingPatients,
        )
    except ClinicQueueError as exc:
        return _queue_error_response(exc)


@router.post("/queue/session/online-booking")
def doctor_update_session_online_booking(
    payload: DoctorQueueSessionOnlineBookingInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    doctor = _load_accepted_clinic_doctor(
        db, account_id=ctx.account.id, clinic_doctor_id_raw=payload.clinicDoctorId
    )
    assert doctor.clinic is not None
    try:
        return update_queue_session_online_booking(
            db,
            clinic=doctor.clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            enabled=payload.enabled,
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
        display_email = next(
            (b.patient_email.strip() for b in p_bookings if b.patient_email and b.patient_email.strip()),
            None,
        )
        if display_email is None and linked_patient is not None and linked_patient.email and linked_patient.email.strip():
            display_email = linked_patient.email.strip()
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
                "branchId": str(top.branch_id) if top.branch_id else None,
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
                "branchId": str(b.branch_id) if b.branch_id else None,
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
                "patientEmail": display_email,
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


AnalyticsPreset = Literal["today", "last_7_days", "last_30_days", "this_month", "custom"]
AnalyticsGranularity = Literal["day", "week", "month"]
MAX_ANALYTICS_RANGE_DAYS = 366
MAX_VALID_CONSULTATION_MINUTES = 240.0


def _parse_analytics_date(raw: str | None, field_name: str) -> date:
    if not raw or not DATE_ISO_RE.match(raw.strip()):
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Invalid {field_name}. Expected YYYY-MM-DD.",
                "code": "INVALID_DATE_RANGE",
            },
        )
    try:
        return date.fromisoformat(raw.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Invalid {field_name}. Expected YYYY-MM-DD.",
                "code": "INVALID_DATE_RANGE",
            },
        )


def _resolve_analytics_window(
    preset: AnalyticsPreset,
    start_date_raw: str | None,
    end_date_raw: str | None,
    granularity_raw: AnalyticsGranularity | None,
) -> tuple[date, date, AnalyticsGranularity]:
    today = today_ist()
    if preset == "today":
        start_d, end_d = today, today
    elif preset == "last_7_days":
        start_d, end_d = today - timedelta(days=6), today
    elif preset == "last_30_days":
        start_d, end_d = today - timedelta(days=29), today
    elif preset == "this_month":
        start_d, end_d = today.replace(day=1), today
    else:
        start_d = _parse_analytics_date(start_date_raw, "startDate")
        end_d = _parse_analytics_date(end_date_raw, "endDate")

    if start_d > end_d:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Start date must be on or before end date.",
                "code": "INVALID_DATE_RANGE",
            },
        )
    span_days = (end_d - start_d).days + 1
    if span_days > MAX_ANALYTICS_RANGE_DAYS:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Date range cannot exceed {MAX_ANALYTICS_RANGE_DAYS} days.",
                "code": "DATE_RANGE_TOO_LARGE",
            },
        )

    if granularity_raw is not None:
        granularity: AnalyticsGranularity = granularity_raw
    elif span_days <= 31:
        granularity = "day"
    elif span_days <= 120:
        granularity = "week"
    else:
        granularity = "month"

    return start_d, end_d, granularity


def _consultation_duration_minutes(
    started_at: datetime | None,
    completed_at: datetime | None,
) -> float | None:
    if started_at is None or completed_at is None:
        return None
    s = started_at if started_at.tzinfo is not None else started_at.replace(tzinfo=timezone.utc)
    e = completed_at if completed_at.tzinfo is not None else completed_at.replace(tzinfo=timezone.utc)
    mins = (e - s).total_seconds() / 60.0
    if mins <= 0 or mins > MAX_VALID_CONSULTATION_MINUTES:
        return None
    return mins


def _pct(numerator: int, denominator: int) -> float:
    if denominator <= 0:
        return 0.0
    return round((numerator / denominator) * 100.0, 1)


def _classify_session_period(slot_start_time: str, slot_label: str | None) -> Literal["morning", "afternoon", "evening"]:
    m = re.match(r"^(\d{1,2}):(\d{2})", (slot_start_time or "").strip())
    if m:
        hour = int(m.group(1))
        if hour < 12:
            return "morning"
        if hour < 17:
            return "afternoon"
        return "evening"
    lbl = (slot_label or "").strip().lower()
    if "morning" in lbl:
        return "morning"
    if "afternoon" in lbl:
        return "afternoon"
    if "evening" in lbl or "night" in lbl:
        return "evening"
    return "morning"


def _resolve_slot_label(slot_label: str | None, slot_start_time: str) -> str:
    cleaned = (slot_label or "").strip()
    if cleaned:
        return cleaned
    period = _classify_session_period(slot_start_time, None)
    if period == "morning":
        return "Morning OPD"
    if period == "afternoon":
        return "Afternoon OPD"
    return "Evening OPD"


def _iter_trend_buckets(
    start_d: date,
    end_d: date,
    granularity: AnalyticsGranularity,
) -> list[tuple[str, str]]:
    buckets: list[tuple[str, str]] = []
    if granularity == "day":
        cur = start_d
        while cur <= end_d:
            buckets.append((cur.isoformat(), cur.strftime("%d %b")))
            cur += timedelta(days=1)
    elif granularity == "week":
        cur = start_d - timedelta(days=start_d.weekday())
        while cur <= end_d:
            buckets.append((cur.isoformat(), f"Wk {cur.strftime('%d %b')}"))
            cur += timedelta(days=7)
    else:
        cur = start_d.replace(day=1)
        while cur <= end_d:
            key = cur.strftime("%Y-%m")
            buckets.append((key, cur.strftime("%b %Y")))
            if cur.month == 12:
                cur = date(cur.year + 1, 1, 1)
            else:
                cur = date(cur.year, cur.month + 1, 1)
    return buckets


def _bucket_key_for_date(d: date, granularity: AnalyticsGranularity) -> str:
    if granularity == "day":
        return d.isoformat()
    if granularity == "week":
        week_start = d - timedelta(days=d.weekday())
        return week_start.isoformat()
    return d.strftime("%Y-%m")


def _compute_doctor_opd_summary(
    db: Session,
    *,
    account_id: uuid.UUID,
    preset: AnalyticsPreset,
    start_date_raw: str | None,
    end_date_raw: str | None,
    granularity_raw: AnalyticsGranularity | None,
    clinic_doctor_id_raw: str | None,
) -> dict:
    start_d, end_d, granularity = _resolve_analytics_window(
        preset, start_date_raw, end_date_raw, granularity_raw
    )

    all_accepted_docs = db.scalars(
        select(ClinicDoctor)
        .options(joinedload(ClinicDoctor.clinic))
        .where(
            ClinicDoctor.doctor_account_id == account_id,
            ClinicDoctor.portal_link_status == "accepted",
        )
        .order_by(ClinicDoctor.created_at.desc())
    ).all()
    all_accepted_docs = [d for d in all_accepted_docs if d.clinic is not None]

    clinics_list = [
        {
            "clinicDoctorId": str(d.id),
            "clinicId": str(d.clinic_id),
            "clinicName": d.clinic.clinic_name if d.clinic else "",
            "clinicCity": d.clinic.city if d.clinic else None,
        }
        for d in all_accepted_docs
    ]

    selected_clinic_name: str | None = None
    scoped_docs = all_accepted_docs
    selected_cd_id: str | None = None
    if clinic_doctor_id_raw and clinic_doctor_id_raw.strip() and clinic_doctor_id_raw.strip().lower() != "all":
        target_id = _parse_uuid(clinic_doctor_id_raw, "clinic doctor")
        scoped_docs = [d for d in all_accepted_docs if d.id == target_id]
        if not scoped_docs:
            raise HTTPException(
                status_code=404,
                detail={"error": "Accepted clinic link not found.", "code": "CLINIC_LINK_NOT_FOUND"},
            )
        selected_cd_id = str(target_id)
        selected_clinic_name = scoped_docs[0].clinic.clinic_name if scoped_docs[0].clinic else None

    doc_ids = [d.id for d in scoped_docs]
    doc_by_id = {d.id: d for d in scoped_docs}

    # Fetch lightweight booking history up to end_d for the scoped accepted doctor links
    # so we can accurately determine prior visits (new vs. repeat patients).
    history_rows = (
        db.execute(
            select(
                QueueBooking.id,
                QueueBooking.doctor_id,
                QueueBooking.patient_id,
                QueueBooking.patient_phone,
                QueueBooking.booking_date,
                QueueBooking.status,
                QueueBooking.avg_consultation_minutes,
                QueueBooking.consultation_started_at,
                QueueBooking.completed_at,
                QueueBooking.slot_start_time,
                QueueBooking.slot_end_time,
                QueueBooking.slot_label,
            )
            .where(
                QueueBooking.doctor_id.in_(doc_ids),
                QueueBooking.booking_date <= end_d,
            )
            .order_by(QueueBooking.booking_date.asc(), QueueBooking.created_at.asc())
        ).all()
        if doc_ids
        else []
    )

    # Canonical patient key resolver (consistent with /patients)
    phone_to_key: dict[str, str] = {}
    patient_id_to_key: dict[str, str] = {}

    def resolve_patient_key(booking_id: uuid.UUID, patient_id: uuid.UUID | None, phone: str | None) -> str:
        norm_phone = try_normalize_doctor_phone(phone) or (phone or "").strip()
        pid_str = str(patient_id) if patient_id else None
        if pid_str and pid_str in patient_id_to_key:
            key = patient_id_to_key[pid_str]
        elif norm_phone and norm_phone in phone_to_key:
            key = phone_to_key[norm_phone]
        else:
            key = f"phone:{norm_phone}" if norm_phone else f"patient:{pid_str or booking_id}"
        if pid_str:
            patient_id_to_key[pid_str] = key
        if norm_phone:
            phone_to_key[norm_phone] = key
        return key

    # Overall patient history tracking (across scoped clinics) and per-clinic tracking
    prior_non_cancelled_overall: set[str] = set()
    in_range_patients_overall: set[str] = set()
    in_range_non_cancelled_count_overall: dict[str, int] = {}

    prior_non_cancelled_by_doc: dict[uuid.UUID, set[str]] = {d.id: set() for d in scoped_docs}
    in_range_patients_by_doc: dict[uuid.UUID, set[str]] = {d.id: set() for d in scoped_docs}
    in_range_non_cancelled_by_doc: dict[uuid.UUID, dict[str, int]] = {d.id: {} for d in scoped_docs}

    # Initialize trend buckets
    bucket_defs = _iter_trend_buckets(start_d, end_d, granularity)
    bucket_map: dict[str, dict] = {}
    for b_key, b_label in bucket_defs:
        bucket_map[b_key] = {
            "bucketKey": b_key,
            "label": b_label,
            "totalBookings": 0,
            "completed": 0,
            "cancelled": 0,
            "noShow": 0,
            "missed": 0,
            "pending": 0,
            "_patients": set(),
            "_durations": [],
        }

    # Per-clinic accumulators
    clinic_acc: dict[uuid.UUID, dict] = {}
    for d in scoped_docs:
        clinic_acc[d.id] = {
            "totalBookings": 0,
            "completed": 0,
            "cancelled": 0,
            "noShow": 0,
            "missed": 0,
            "pending": 0,
            "durations": [],
            "configuredSlotSum": 0,
        }

    # Per-clinic, per-slot accumulators keyed by (doctor_id, slot_label, slot_start, slot_end)
    slot_acc: dict[tuple[uuid.UUID, str, str, str], dict] = {}

    # Overall accumulators
    total_bookings = 0
    completed_count = 0
    cancelled_count = 0
    no_show_count = 0
    missed_count = 0
    pending_count = 0
    all_durations: list[float] = []
    configured_slot_sum = 0

    for row in history_rows:
        (
            b_id,
            b_doc_id,
            b_patient_id,
            b_phone,
            b_date,
            b_status,
            b_avg_mins,
            b_started,
            b_completed,
            b_slot_start,
            b_slot_end,
            b_slot_label,
        ) = row
        pkey = resolve_patient_key(b_id, b_patient_id, b_phone)

        if b_date < start_d:
            if b_status != "cancelled":
                prior_non_cancelled_overall.add(pkey)
                if b_doc_id in prior_non_cancelled_by_doc:
                    prior_non_cancelled_by_doc[b_doc_id].add(pkey)
            continue

        # Inside [start_d, end_d]
        total_bookings += 1
        in_range_patients_overall.add(pkey)
        if b_status != "cancelled":
            in_range_non_cancelled_count_overall[pkey] = in_range_non_cancelled_count_overall.get(pkey, 0) + 1

        doc_obj = doc_by_id.get(b_doc_id)
        slot_mins = int(b_avg_mins or (doc_obj.avg_consultation_minutes if doc_obj else None) or 15)
        configured_slot_sum += slot_mins

        c_acc = clinic_acc.get(b_doc_id)
        if c_acc is not None:
            c_acc["totalBookings"] += 1
            c_acc["configuredSlotSum"] += slot_mins
            in_range_patients_by_doc[b_doc_id].add(pkey)
            if b_status != "cancelled":
                in_range_non_cancelled_by_doc[b_doc_id][pkey] = (
                    in_range_non_cancelled_by_doc[b_doc_id].get(pkey, 0) + 1
                )

        norm_start = (b_slot_start or "").strip()
        norm_end = (b_slot_end or "").strip()
        resolved_label = _resolve_slot_label(b_slot_label, norm_start)
        s_key = (b_doc_id, resolved_label, norm_start, norm_end)
        s_acc = slot_acc.get(s_key)
        if s_acc is None:
            s_acc = {
                "doctorId": b_doc_id,
                "slotLabel": resolved_label,
                "slotStartTime": norm_start,
                "slotEndTime": norm_end,
                "sessionPeriod": _classify_session_period(norm_start, resolved_label),
                "totalBookings": 0,
                "completed": 0,
                "cancelled": 0,
                "noShow": 0,
                "missed": 0,
                "pending": 0,
                "durations": [],
                "configuredSlotSum": 0,
            }
            slot_acc[s_key] = s_acc
        s_acc["totalBookings"] += 1
        s_acc["configuredSlotSum"] += slot_mins

        b_key = _bucket_key_for_date(b_date, granularity)
        t_bucket = bucket_map.get(b_key)
        if t_bucket is not None:
            t_bucket["totalBookings"] += 1
            t_bucket["_patients"].add(pkey)

        if b_status == "completed":
            completed_count += 1
            if c_acc is not None:
                c_acc["completed"] += 1
            s_acc["completed"] += 1
            if t_bucket is not None:
                t_bucket["completed"] += 1
            dur = _consultation_duration_minutes(b_started, b_completed)
            if dur is not None:
                all_durations.append(dur)
                if c_acc is not None:
                    c_acc["durations"].append(dur)
                s_acc["durations"].append(dur)
                if t_bucket is not None:
                    t_bucket["_durations"].append(dur)
        elif b_status == "cancelled":
            cancelled_count += 1
            if c_acc is not None:
                c_acc["cancelled"] += 1
            s_acc["cancelled"] += 1
            if t_bucket is not None:
                t_bucket["cancelled"] += 1
        elif b_status == "no_show":
            no_show_count += 1
            if c_acc is not None:
                c_acc["noShow"] += 1
            s_acc["noShow"] += 1
            if t_bucket is not None:
                t_bucket["noShow"] += 1
        elif b_status == "missed":
            missed_count += 1
            if c_acc is not None:
                c_acc["missed"] += 1
            s_acc["missed"] += 1
            if t_bucket is not None:
                t_bucket["missed"] += 1
        else:
            pending_count += 1
            if c_acc is not None:
                c_acc["pending"] += 1
            s_acc["pending"] += 1
            if t_bucket is not None:
                t_bucket["pending"] += 1

    # Compute overall new vs repeat
    unique_patients = len(in_range_patients_overall)
    repeat_patients = sum(
        1
        for pk in in_range_patients_overall
        if pk in prior_non_cancelled_overall or in_range_non_cancelled_count_overall.get(pk, 0) >= 2
    )
    new_patients = unique_patients - repeat_patients

    # Configured vs actual consultation pace
    if total_bookings > 0:
        configured_slot_avg = round(configured_slot_sum / total_bookings, 1)
    elif scoped_docs:
        configured_slot_avg = round(
            sum(int(d.avg_consultation_minutes or 15) for d in scoped_docs) / len(scoped_docs), 1
        )
    else:
        configured_slot_avg = 15.0

    avg_actual_mins = (
        round(sum(all_durations) / len(all_durations), 1) if all_durations else None
    )
    pace_delta = (
        round(avg_actual_mins - configured_slot_avg, 1) if avg_actual_mins is not None else None
    )

    dropoff_count = cancelled_count + no_show_count + missed_count

    trend_out = []
    for b_key, _ in bucket_defs:
        b = bucket_map[b_key]
        durs = b["_durations"]
        trend_out.append(
            {
                "bucketKey": b["bucketKey"],
                "label": b["label"],
                "totalBookings": b["totalBookings"],
                "completed": b["completed"],
                "cancelled": b["cancelled"],
                "noShow": b["noShow"],
                "missed": b["missed"],
                "pending": b["pending"],
                "uniquePatients": len(b["_patients"]),
                "avgActualMinutes": round(sum(durs) / len(durs), 1) if durs else None,
            }
        )

    clinic_breakdown = []
    for d in scoped_docs:
        acc = clinic_acc[d.id]
        c_total = acc["totalBookings"]
        c_dropoff = acc["cancelled"] + acc["noShow"] + acc["missed"]
        c_patients = in_range_patients_by_doc[d.id]
        c_unique = len(c_patients)
        c_repeat = sum(
            1
            for pk in c_patients
            if pk in prior_non_cancelled_by_doc[d.id]
            or in_range_non_cancelled_by_doc[d.id].get(pk, 0) >= 2
        )
        c_new = c_unique - c_repeat
        c_durs = acc["durations"]
        c_configured = int(d.avg_consultation_minutes or 15)
        clinic_breakdown.append(
            {
                "clinicDoctorId": str(d.id),
                "clinicId": str(d.clinic_id),
                "clinicName": d.clinic.clinic_name if d.clinic else "",
                "clinicCity": d.clinic.city if d.clinic else None,
                "specialization": d.specialization,
                "totalBookings": c_total,
                "completed": acc["completed"],
                "cancelled": acc["cancelled"],
                "noShow": acc["noShow"],
                "missed": acc["missed"],
                "pending": acc["pending"],
                "completionRatePct": _pct(acc["completed"], c_total),
                "dropoffRatePct": _pct(c_dropoff, c_total),
                "configuredSlotMinutes": c_configured,
                "avgActualConsultationMinutes": round(sum(c_durs) / len(c_durs), 1) if c_durs else None,
                "measuredConsultations": len(c_durs),
                "uniquePatients": c_unique,
                "newPatients": c_new,
                "repeatPatients": c_repeat,
                "repeatRatePct": _pct(c_repeat, c_unique),
            }
        )

    clinic_breakdown.sort(key=lambda r: (-r["totalBookings"], r["clinicName"].lower()))

    slot_breakdown = []
    for s_acc in slot_acc.values():
        d = doc_by_id.get(s_acc["doctorId"])
        if d is None:
            continue
        s_total = s_acc["totalBookings"]
        s_dropoff = s_acc["cancelled"] + s_acc["noShow"] + s_acc["missed"]
        s_durs = s_acc["durations"]
        s_configured = (
            round(s_acc["configuredSlotSum"] / s_total, 1)
            if s_total > 0
            else float(int(d.avg_consultation_minutes or 15))
        )
        s_avg_actual = round(sum(s_durs) / len(s_durs), 1) if s_durs else None
        s_pace_delta = (
            round(s_avg_actual - s_configured, 1) if s_avg_actual is not None else None
        )
        s_start = s_acc["slotStartTime"]
        s_end = s_acc["slotEndTime"]
        time_window = f"{s_start} - {s_end}" if s_start and s_end else (s_start or s_end or "—")
        slot_breakdown.append(
            {
                "slotKey": f"{d.id}:{s_start}-{s_end}:{s_acc['slotLabel'].lower()}",
                "clinicDoctorId": str(d.id),
                "clinicId": str(d.clinic_id),
                "clinicName": d.clinic.clinic_name if d.clinic else "",
                "clinicCity": d.clinic.city if d.clinic else None,
                "slotLabel": s_acc["slotLabel"],
                "slotStartTime": s_start,
                "slotEndTime": s_end,
                "timeWindow": time_window,
                "sessionPeriod": s_acc["sessionPeriod"],
                "totalBookings": s_total,
                "completed": s_acc["completed"],
                "cancelled": s_acc["cancelled"],
                "noShow": s_acc["noShow"],
                "missed": s_acc["missed"],
                "pending": s_acc["pending"],
                "dropoffCount": s_dropoff,
                "completionRatePct": _pct(s_acc["completed"], s_total),
                "dropoffRatePct": _pct(s_dropoff, s_total),
                "configuredSlotMinutes": s_configured,
                "avgActualConsultationMinutes": s_avg_actual,
                "measuredConsultations": len(s_durs),
                "paceDeltaMinutes": s_pace_delta,
            }
        )

    slot_breakdown.sort(
        key=lambda r: (
            r["clinicName"].lower(),
            r["slotStartTime"],
            r["slotEndTime"],
            r["slotLabel"].lower(),
        )
    )

    outcomes = [
        {
            "key": "completed",
            "label": "Completed",
            "count": completed_count,
            "ratePct": _pct(completed_count, total_bookings),
        },
        {
            "key": "cancelled",
            "label": "Cancelled",
            "count": cancelled_count,
            "ratePct": _pct(cancelled_count, total_bookings),
        },
        {
            "key": "no_show",
            "label": "No Show",
            "count": no_show_count,
            "ratePct": _pct(no_show_count, total_bookings),
        },
        {
            "key": "missed",
            "label": "Missed",
            "count": missed_count,
            "ratePct": _pct(missed_count, total_bookings),
        },
        {
            "key": "pending",
            "label": "Active / Pending",
            "count": pending_count,
            "ratePct": _pct(pending_count, total_bookings),
        },
    ]

    return {
        "filters": {
            "preset": preset,
            "startDate": start_d.isoformat(),
            "endDate": end_d.isoformat(),
            "granularity": granularity,
            "clinicDoctorId": selected_cd_id,
            "selectedClinicName": selected_clinic_name,
        },
        "clinics": clinics_list,
        "summary": {
            "totalBookings": total_bookings,
            "completedCount": completed_count,
            "cancelledCount": cancelled_count,
            "noShowCount": no_show_count,
            "missedCount": missed_count,
            "pendingCount": pending_count,
            "dropoffCount": dropoff_count,
            "completionRatePct": _pct(completed_count, total_bookings),
            "cancellationRatePct": _pct(cancelled_count, total_bookings),
            "noShowRatePct": _pct(no_show_count, total_bookings),
            "missedRatePct": _pct(missed_count, total_bookings),
            "dropoffRatePct": _pct(dropoff_count, total_bookings),
            "configuredSlotMinutes": configured_slot_avg,
            "avgActualConsultationMinutes": avg_actual_mins,
            "measuredConsultationCount": len(all_durations),
            "paceDeltaMinutes": pace_delta,
            "uniquePatients": unique_patients,
            "newPatients": new_patients,
            "repeatPatients": repeat_patients,
            "repeatRatePct": _pct(repeat_patients, unique_patients),
        },
        "outcomes": outcomes,
        "trend": trend_out,
        "clinicBreakdown": clinic_breakdown,
        "slotBreakdown": slot_breakdown,
    }


@router.get("/analytics/opd-summary")
def get_doctor_opd_summary(
    preset: AnalyticsPreset = Query(default="last_30_days"),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    granularity: AnalyticsGranularity | None = Query(default=None),
    clinicDoctorId: str | None = Query(default=None, max_length=64),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    return _compute_doctor_opd_summary(
        db,
        account_id=ctx.account.id,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        granularity_raw=granularity,
        clinic_doctor_id_raw=clinicDoctorId,
    )


@router.get("/analytics/opd-summary/export")
def export_doctor_opd_summary_csv(
    preset: AnalyticsPreset = Query(default="last_30_days"),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    granularity: AnalyticsGranularity | None = Query(default=None),
    clinicDoctorId: str | None = Query(default=None, max_length=64),
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> Response:
    data = _compute_doctor_opd_summary(
        db,
        account_id=ctx.account.id,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        granularity_raw=granularity,
        clinic_doctor_id_raw=clinicDoctorId,
    )
    filters = data["filters"]
    summary = data["summary"]
    breakdown = data["clinicBreakdown"]

    headers = [
        "Clinic Name",
        "City",
        "Specialization",
        "Date Range",
        "Total Tokens",
        "Completed",
        "Completion Rate (%)",
        "Cancelled",
        "No Show",
        "Missed",
        "Active / Pending",
        "Drop-off Rate (%)",
        "Configured Slot (min)",
        "Avg Actual Consultation (min)",
        "Measured Consultations",
        "Unique Patients",
        "New Patients",
        "Repeat Patients",
        "Repeat Rate (%)",
    ]

    date_range_label = f"{filters['startDate']} to {filters['endDate']}"
    rows: list[list[object]] = []
    for row in breakdown:
        rows.append(
            [
                row["clinicName"],
                row["clinicCity"] or "",
                row["specialization"],
                date_range_label,
                row["totalBookings"],
                row["completed"],
                row["completionRatePct"],
                row["cancelled"],
                row["noShow"],
                row["missed"],
                row["pending"],
                row["dropoffRatePct"],
                row["configuredSlotMinutes"],
                "" if row["avgActualConsultationMinutes"] is None else row["avgActualConsultationMinutes"],
                row["measuredConsultations"],
                row["uniquePatients"],
                row["newPatients"],
                row["repeatPatients"],
                row["repeatRatePct"],
            ]
        )

    if len(breakdown) > 1:
        rows.append(
            [
                "All Linked Clinics (Overall)",
                "",
                "",
                date_range_label,
                summary["totalBookings"],
                summary["completedCount"],
                summary["completionRatePct"],
                summary["cancelledCount"],
                summary["noShowCount"],
                summary["missedCount"],
                summary["pendingCount"],
                summary["dropoffRatePct"],
                summary["configuredSlotMinutes"],
                "" if summary["avgActualConsultationMinutes"] is None else summary["avgActualConsultationMinutes"],
                summary["measuredConsultationCount"],
                summary["uniquePatients"],
                summary["newPatients"],
                summary["repeatPatients"],
                summary["repeatRatePct"],
            ]
        )

    filename = f"my-opd-summary-{filters['startDate']}-to-{filters['endDate']}.csv"
    return build_csv_response(headers, rows, filename)

