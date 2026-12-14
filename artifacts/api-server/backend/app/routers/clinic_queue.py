from typing import Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.routers.clinic_portal import ClinicAuthContext, require_clinic_session
from app.services.clinic_queue_service import (
    ClinicQueueError,
    STAFF_MAX_ADVANCE_BOOKING_DAYS,
    create_manual_queue_token,
    get_clinic_doctor_availability_calendar,
    get_clinic_slot_queue,
    list_clinic_active_opds,
    list_queue_tokens,
    lookup_clinic_patient_by_phone,
    reschedule_queue_token,
    update_queue_session_online_booking,
    update_queue_session_room,
    update_queue_session_status,
    update_queue_token_action,
)

router = APIRouter(prefix="/clinic-portal/queue", tags=["clinic-queue"])


class ScanTokenInput(BaseModel):
    code: str = Field(..., min_length=1, max_length=256)
    branchId: str | None = Field(default=None, max_length=64)
    phoneLast4: str | None = Field(default=None, max_length=16)


@router.post("/scan")
def clinic_scan_token(
    payload: ScanTokenInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    from app.services.arrival_scan_service import scan_arrival
    try:
        return scan_arrival(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            raw_code=payload.code,
            selected_branch_id=payload.branchId,
            phone_last4=payload.phoneLast4,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


class ManualTokenCreateInput(BaseModel):
    doctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    bookingSource: Literal["phone", "walk_in"] = "walk_in"
    patientName: str = Field(..., min_length=2, max_length=160)
    patientPhone: str = Field(..., min_length=10, max_length=24)
    patientEmail: str | None = Field(default=None, max_length=255)
    patientAge: int | None = Field(default=None, ge=0, le=120)
    patientGender: str | None = Field(default=None, max_length=24)
    notes: str | None = Field(default=None, max_length=500)
    markArrived: bool = False
    confirmOverbook: bool = False
    overbookReason: str | None = Field(default=None, max_length=255)


class TokenActionInput(BaseModel):
    action: Literal["arrived", "start_consultation", "complete", "missed", "late_insert", "cancel"]
    targetPosition: int | None = Field(default=None, ge=1, le=500)
    reason: str | None = Field(default=None, max_length=255)
    priorityOverride: bool = False


class RescheduleTokenInput(BaseModel):
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    reason: str | None = Field(default=None, max_length=255)
    confirmOverbook: bool = False
    overbookReason: str | None = Field(default=None, max_length=255)


class QueueSessionStatusInput(BaseModel):
    doctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    action: Literal["start", "pause", "resume", "stop", "end"]
    reason: str | None = Field(default=None, max_length=500)
    cancelMode: Literal["none", "all", "selected"] = "none"
    cancelBookingIds: list[str] | None = Field(default=None, max_length=500)


class QueueSessionRoomInput(BaseModel):
    doctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    roomId: str | None = Field(default=None, max_length=64)
    notifyWaitingPatients: bool = False


class QueueSessionOnlineBookingInput(BaseModel):
    doctorId: str = Field(..., min_length=1, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingDate: str = Field(..., min_length=10, max_length=10)
    slotId: str = Field(..., min_length=1, max_length=64)
    enabled: bool
    reason: str | None = Field(default=None, max_length=500)


def _error_response(exc: ClinicQueueError) -> JSONResponse:
    body = {
        "error": exc.message,
        "code": exc.code,
        **exc.extra,
    }
    return JSONResponse(status_code=exc.status_code, content=body)


@router.get("/active-opds")
def clinic_list_active_opds(
    date: str | None = Query(default=None, max_length=10),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return list_clinic_active_opds(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            date_raw=date,
            branch_id_raw=branchId,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/availability")
def clinic_get_doctor_availability(
    doctorId: str = Query(..., min_length=1, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    days: int = Query(default=STAFF_MAX_ADVANCE_BOOKING_DAYS, ge=1, le=STAFF_MAX_ADVANCE_BOOKING_DAYS),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return get_clinic_doctor_availability_calendar(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            doctor_id=doctorId,
            branch_id_raw=branchId,
            days=days,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/slot")
def clinic_get_slot_queue(
    doctorId: str = Query(..., min_length=1, max_length=64),
    date: str | None = Query(default=None, max_length=10),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return get_clinic_slot_queue(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            doctor_id=doctorId,
            date_raw=date,
            slot_id_raw=slotId,
            branch_id_raw=branchId,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/patient-lookup")
def clinic_lookup_patient_by_phone(
    phone: str = Query(..., min_length=1, max_length=24),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return lookup_clinic_patient_by_phone(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            phone_raw=phone,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/tokens")
def clinic_list_tokens(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    slotId: str | None = Query(default=None, max_length=64),
    timeFrom: str | None = Query(default=None, max_length=5),
    timeTo: str | None = Query(default=None, max_length=5),
    status: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return list_queue_tokens(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            start_date_raw=startDate,
            end_date_raw=endDate,
            branch_id_raw=branchId,
            doctor_id_raw=doctorId,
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
        return _error_response(exc)


@router.post("/tokens", status_code=201)
def clinic_create_manual_token(
    payload: ManualTokenCreateInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        token = create_manual_queue_token(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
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
        return _error_response(exc)


@router.post("/tokens/{booking_id}/action")
def clinic_token_action(
    booking_id: str,
    payload: TokenActionInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    actor_label = (
        f"{ctx.branch.branch_name} (Clinic Portal)"
        if ctx.branch is not None
        else f"{ctx.clinic.clinic_name} (Clinic Portal)"
    )
    try:
        return update_queue_token_action(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            booking_id=booking_id,
            action=payload.action,
            target_position=payload.targetPosition,
            reason=payload.reason,
            priority_override=payload.priorityOverride,
            actor_label=actor_label,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/tokens/{booking_id}/reschedule")
def clinic_reschedule_token(
    booking_id: str,
    payload: RescheduleTokenInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return reschedule_queue_token(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            booking_id=booking_id,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            reason=payload.reason,
            confirm_overbook=payload.confirmOverbook,
            overbook_reason=payload.overbookReason,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/session/status")
def clinic_update_session_status(
    payload: QueueSessionStatusInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return update_queue_session_status(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            action=payload.action,
            reason=payload.reason,
            cancel_mode=payload.cancelMode,
            cancel_booking_ids=payload.cancelBookingIds,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/session/room")
def clinic_update_session_room(
    payload: QueueSessionRoomInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return update_queue_session_room(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            room_id_raw=payload.roomId,
            notify_waiting_patients=payload.notifyWaitingPatients,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/session/online-booking")
def clinic_update_session_online_booking(
    payload: QueueSessionOnlineBookingInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        return update_queue_session_online_booking(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            enabled=payload.enabled,
            reason=payload.reason,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)
