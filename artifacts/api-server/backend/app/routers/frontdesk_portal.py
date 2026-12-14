import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import QueueBooking
from app.routers.clinic_queue import (
    ManualTokenCreateInput,
    QueueSessionOnlineBookingInput,
    QueueSessionRoomInput,
    QueueSessionStatusInput,
    RescheduleTokenInput,
    TokenActionInput,
    ScanTokenInput,
)
from app.routers.frontdesk_auth import FrontDeskAuthContext, require_front_desk_session
from app.services.clinic_queue_service import (
    ClinicQueueError,
    STAFF_MAX_ADVANCE_BOOKING_DAYS,
    create_manual_queue_token,
    get_clinic_doctor_availability_calendar,
    get_clinic_slot_queue,
    list_clinic_active_opds,
    lookup_clinic_patient_by_phone,
    reschedule_queue_token,
    update_queue_session_online_booking,
    update_queue_session_room,
    update_queue_session_status,
    update_queue_token_action,
)

router = APIRouter(prefix="/frontdesk-portal/queue", tags=["frontdesk-queue"])


@router.post("/scan")
def front_desk_scan_token(
    payload: ScanTokenInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    from app.services.arrival_scan_service import scan_arrival
    try:
        return scan_arrival(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            raw_code=payload.code,
            allowed_doctor_ids=ctx.assigned_doctor_ids,
            selected_branch_id=payload.branchId,
            phone_last4=payload.phoneLast4,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


def _error_response(exc: ClinicQueueError) -> JSONResponse:
    body = {
        "error": exc.message,
        "code": exc.code,
        **exc.extra,
    }
    return JSONResponse(status_code=exc.status_code, content=body)


def _parse_uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} ID.", "code": f"INVALID_{label.upper()}_ID"},
        )


def _assert_doctor_assigned(ctx: FrontDeskAuthContext, doctor_id_raw: str) -> uuid.UUID:
    d_uuid = _parse_uuid(doctor_id_raw, "doctor")
    if d_uuid not in ctx.assigned_doctor_ids:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "You are not assigned to manage this doctor's queue.",
                "code": "DOCTOR_NOT_ASSIGNED",
            },
        )
    return d_uuid


def _assert_booking_doctor_assigned(
    db: Session,
    *,
    ctx: FrontDeskAuthContext,
    booking_id_raw: str,
) -> QueueBooking:
    b_uuid = _parse_uuid(booking_id_raw, "booking")
    booking = db.scalar(
        select(QueueBooking).where(
            QueueBooking.id == b_uuid,
            QueueBooking.clinic_id == ctx.clinic.id,
        )
    )
    if booking is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Queue token not found in your clinic.", "code": "BOOKING_NOT_FOUND"},
        )
    if booking.doctor_id not in ctx.assigned_doctor_ids:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "You are not assigned to manage this doctor's queue.",
                "code": "DOCTOR_NOT_ASSIGNED",
            },
        )
    return booking


@router.get("/active-opds")
def front_desk_list_active_opds(
    date: str | None = Query(default=None, max_length=10),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    try:
        return list_clinic_active_opds(
            db,
            clinic=ctx.clinic,
            scoped_branch=ctx.branch,
            date_raw=date,
            branch_id_raw=branchId,
            allowed_doctor_ids=ctx.assigned_doctor_ids,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/availability")
def front_desk_get_doctor_availability(
    doctorId: str = Query(..., min_length=1, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    days: int = Query(default=STAFF_MAX_ADVANCE_BOOKING_DAYS, ge=1, le=STAFF_MAX_ADVANCE_BOOKING_DAYS),
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_doctor_assigned(ctx, doctorId)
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
def front_desk_get_slot_queue(
    doctorId: str = Query(..., min_length=1, max_length=64),
    date: str | None = Query(default=None, max_length=10),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_doctor_assigned(ctx, doctorId)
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
def front_desk_lookup_patient_by_phone(
    phone: str = Query(..., min_length=1, max_length=24),
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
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


@router.post("/tokens", status_code=201)
def front_desk_create_manual_token(
    payload: ManualTokenCreateInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_doctor_assigned(ctx, payload.doctorId)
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
def front_desk_token_action(
    booking_id: str,
    payload: TokenActionInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_booking_doctor_assigned(db, ctx=ctx, booking_id_raw=booking_id)
    actor_label = f"{ctx.user.display_name} (Front Desk)"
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
def front_desk_reschedule_token(
    booking_id: str,
    payload: RescheduleTokenInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_booking_doctor_assigned(db, ctx=ctx, booking_id_raw=booking_id)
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
def front_desk_update_session_status(
    payload: QueueSessionStatusInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_doctor_assigned(ctx, payload.doctorId)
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
def front_desk_update_session_room(
    payload: QueueSessionRoomInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_doctor_assigned(ctx, payload.doctorId)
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
def front_desk_update_session_online_booking(
    payload: QueueSessionOnlineBookingInput,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    _assert_doctor_assigned(ctx, payload.doctorId)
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
