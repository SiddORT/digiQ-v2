import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.routers.clinic_portal import ClinicAuthContext, require_clinic_session
from app.routers.patient_booking import PatientAuthContext, require_patient_session
from app.services.notification_service import (
    SCOPE_CLINIC,
    SCOPE_PATIENT,
    SCOPE_SUPER_ADMIN,
    get_unread_count,
    list_notifications,
    mark_all_notifications_read,
    serialize_notification,
    set_notification_read_state,
)

router = APIRouter(tags=["notifications"])


class NotificationReadStatePayload(BaseModel):
    isRead: bool


def _parse_notification_uuid(raw_id: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid notification identifier.", "code": "INVALID_NOTIFICATION_ID"},
        ) from exc


# ---------------------------------------------------------------------------
# Super Admin Notifications API
# ---------------------------------------------------------------------------

@router.get("/admin/notifications")
def admin_list_notifications(
    status: Literal["all", "unread", "read"] = Query(default="all"),
    eventType: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=20, ge=1, le=100),
    _ctx: AuthContext = Depends(require_permission("notifications", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return list_notifications(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        status_filter=status,
        event_type=eventType,
        search=search,
        page=page,
        page_size=pageSize,
    )


@router.get("/admin/notifications/unread-count")
def admin_unread_count(
    _ctx: AuthContext = Depends(require_permission("notifications", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return {
        "unreadCount": get_unread_count(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
        )
    }


@router.patch("/admin/notifications/{notification_id}/read")
def admin_set_notification_read(
    notification_id: str,
    payload: NotificationReadStatePayload,
    _ctx: AuthContext = Depends(require_permission("notifications", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_notification_uuid(notification_id)
    updated = set_notification_read_state(
        db,
        notification_id=parsed_id,
        is_read=payload.isRead,
        recipient_scope=SCOPE_SUPER_ADMIN,
    )
    if updated is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Notification not found.", "code": "NOTIFICATION_NOT_FOUND"},
        )
    return {
        "notification": serialize_notification(updated),
        "unreadCount": get_unread_count(db, recipient_scope=SCOPE_SUPER_ADMIN),
    }


@router.post("/admin/notifications/mark-all-read")
def admin_mark_all_read(
    _ctx: AuthContext = Depends(require_permission("notifications", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    updated_count = mark_all_notifications_read(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
    )
    return {
        "updatedCount": updated_count,
        "unreadCount": 0,
    }


# ---------------------------------------------------------------------------
# Clinic Portal Notifications API (branch-scoped for branch sessions)
# ---------------------------------------------------------------------------

@router.get("/clinic-portal/notifications")
def clinic_list_notifications(
    status: Literal["all", "unread", "read"] = Query(default="all"),
    eventType: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=20, ge=1, le=100),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_notifications(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=ctx.clinic.id,
        branch_id=ctx.branch.id if ctx.branch else None,
        status_filter=status,
        event_type=eventType,
        search=search,
        page=page,
        page_size=pageSize,
    )


@router.get("/clinic-portal/notifications/unread-count")
def clinic_unread_count(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return {
        "unreadCount": get_unread_count(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ctx.clinic.id,
            branch_id=ctx.branch.id if ctx.branch else None,
        )
    }


@router.patch("/clinic-portal/notifications/{notification_id}/read")
def clinic_set_notification_read(
    notification_id: str,
    payload: NotificationReadStatePayload,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_notification_uuid(notification_id)
    updated = set_notification_read_state(
        db,
        notification_id=parsed_id,
        is_read=payload.isRead,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=ctx.clinic.id,
        branch_id=ctx.branch.id if ctx.branch else None,
    )
    if updated is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Notification not found.", "code": "NOTIFICATION_NOT_FOUND"},
        )
    return {
        "notification": serialize_notification(updated),
        "unreadCount": get_unread_count(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ctx.clinic.id,
            branch_id=ctx.branch.id if ctx.branch else None,
        ),
    }


@router.post("/clinic-portal/notifications/mark-all-read")
def clinic_mark_all_read(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    updated_count = mark_all_notifications_read(
        db,
        recipient_scope=SCOPE_CLINIC,
        clinic_id=ctx.clinic.id,
        branch_id=ctx.branch.id if ctx.branch else None,
    )
    return {
        "updatedCount": updated_count,
        "unreadCount": 0,
    }


# ---------------------------------------------------------------------------
# Patient Notifications API
# ---------------------------------------------------------------------------

@router.get("/patient/notifications")
def patient_list_notifications(
    status: Literal["all", "unread", "read"] = Query(default="all"),
    eventType: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=20, ge=1, le=100),
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_notifications(
        db,
        recipient_scope=SCOPE_PATIENT,
        patient_id=ctx.patient.id,
        status_filter=status,
        event_type=eventType,
        search=search,
        page=page,
        page_size=pageSize,
    )


@router.get("/patient/notifications/unread-count")
def patient_unread_count(
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    return {
        "unreadCount": get_unread_count(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ctx.patient.id,
        )
    }


@router.patch("/patient/notifications/{notification_id}/read")
def patient_set_notification_read(
    notification_id: str,
    payload: NotificationReadStatePayload,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_notification_uuid(notification_id)
    updated = set_notification_read_state(
        db,
        notification_id=parsed_id,
        is_read=payload.isRead,
        recipient_scope=SCOPE_PATIENT,
        patient_id=ctx.patient.id,
    )
    if updated is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Notification not found.", "code": "NOTIFICATION_NOT_FOUND"},
        )
    return {
        "notification": serialize_notification(updated),
        "unreadCount": get_unread_count(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ctx.patient.id,
        ),
    }


@router.post("/patient/notifications/mark-all-read")
def patient_mark_all_read(
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    updated_count = mark_all_notifications_read(
        db,
        recipient_scope=SCOPE_PATIENT,
        patient_id=ctx.patient.id,
    )
    return {
        "updatedCount": updated_count,
        "unreadCount": 0,
    }
