import logging
import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload, object_session, selectinload

from app.config import settings
from app.database import get_db
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicOpdRoom,
    ClinicRegistration,
    ClinicSession,
    CommunicationLog,
    utcnow,
)
from app.routers.clinic_registration import PINCODE_RE, normalize_email, normalize_phone
from app.routers.doctor_auth import build_doctor_portal_urls
from app.services.clinic_quota_service import (
    IST as QUOTA_IST,
    compute_clinic_booking_lock,
    compute_clinic_plan_expiry_info,
    create_clinic_topup_request,
    get_clinic_quota_usage,
    parse_usage_month,
)
from app.services.clinic_trial_service import (
    assert_trial_allows_new_branch,
    assert_trial_allows_new_doctor,
    compute_clinic_trial_info,
)
from app.services.doctor_auth_service import (
    DoctorAuthError,
    auto_link_doctor_if_active_account,
    invite_doctor_to_portal,
)
from app.services.doctor_name_service import (
    format_doctor,
    split_and_normalize_doctor_name,
)
from app.security import (
    ClientMetadata,
    SlidingWindowRateLimiter,
    constant_time_equals,
    extract_client_metadata,
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    is_secure_request,
    verify_password,
)
from app.services.arrival_scan_service import (
    DEFAULT_KIOSK_ERROR_RESET_SECONDS,
    DEFAULT_KIOSK_SUCCESS_RESET_SECONDS,
    MAX_KIOSK_RESET_SECONDS,
    MIN_KIOSK_RESET_SECONDS,
    resolve_kiosk_reset_seconds,
)
from app.services.clinic_auth_service import (
    ClinicAuthError,
    authenticate_clinic,
)
from app.services.clinic_dashboard_service import get_clinic_dashboard
from app.services.clinic_patients_service import (
    build_clinic_patients_csv_response,
    get_clinic_patient_detail,
    query_clinic_patients,
)
from app.services.clinic_queue_service import (
    EARLY_QUEUE_START_BUFFER_MINUTES,
    ClinicQueueError,
    get_public_waiting_room_display,
    resolve_early_start_buffer_minutes,
)
from app.services.clinic_reports_service import (
    export_branch_comparison_csv,
    export_doctor_performance_csv,
    export_opd_report_csv,
    export_patient_insights_csv,
    export_room_utilization_csv,
    export_wait_time_report_csv,
    get_branch_comparison_report,
    get_doctor_performance_report,
    get_opd_report,
    get_patient_insights_report,
    get_wait_time_report,
)
from app.services.communication_log_service import record_communication_log
from app.services.messaging_service import check_template_email_ready
from app.services.notification_jobs import (
    enqueue_direct_template_deliveries,
    enqueue_template_notifications,
)
from app.services.notification_service import (
    build_portal_url,
    notify_super_admin_branch_added,
    notify_super_admin_doctor_added,
)
from app.services.token_code_service import (
    MAX_AUTO_ROOM_CODE_LEN,
    derive_base_room_code,
    derive_clinic_token_prefix,
    generate_unique_branch_code,
    generate_unique_branch_token_prefix,
    generate_unique_doctor_token_prefix,
    normalize_room_code,
    normalize_token_prefix,
    pick_unique_room_code,
    resolve_clinic_doctor_prefixes,
)

logger = logging.getLogger("digiq.clinic_portal")

router = APIRouter(prefix="/clinic-portal", tags=["clinic-portal"])

CLINIC_SESSION_COOKIE = "digiq_clinic_session"
CLINIC_CSRF_COOKIE = "digiq_clinic_csrf_token"
MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

clinic_login_rate_limiter = SlidingWindowRateLimiter(max_requests=15, window_seconds=60)


@dataclass
class ClinicAuthContext:
    clinic: ClinicRegistration
    session: ClinicSession
    metadata: ClientMetadata
    branch: ClinicBranch | None = None

    @property
    def is_branch_scoped(self) -> bool:
        return self.branch is not None


class ClinicLoginPayload(BaseModel):
    identifier: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = False


VALID_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
DAY_INDEX = {day: idx for idx, day in enumerate(VALID_DAYS)}
TIME_24H_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
DATE_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
IST = timezone(timedelta(hours=5, minutes=30))


def _today_local() -> date:
    return datetime.now(IST).date()


def _now_local_hhmm() -> str:
    return datetime.now(IST).strftime("%H:%M")


class DoctorSlotInput(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    dayOfWeek: Literal["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    startTime: str = Field(..., min_length=5, max_length=10)
    endTime: str = Field(..., min_length=5, max_length=10)
    label: str | None = Field(default=None, max_length=80)
    roomId: str | None = Field(default=None, max_length=64)
    onlineBookingEnabled: bool = True


class DoctorBranchMappingInput(BaseModel):
    branchId: str = Field(..., min_length=1, max_length=64)
    status: Literal["active", "inactive"] = "active"
    clinicDays: list[Literal["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]] | None = None
    clinicStartTime: str | None = Field(default=None, max_length=10)
    clinicEndTime: str | None = Field(default=None, max_length=10)
    slots: list[DoctorSlotInput] = Field(default_factory=list)
    confirmOverlaps: bool = False


class DoctorInput(BaseModel):
    salutation: str | None = Field(default=None, max_length=24)
    fullName: str = Field(..., min_length=2, max_length=160)
    tokenPrefix: str | None = Field(default=None, max_length=12)
    specialization: str = Field(..., min_length=2, max_length=120)
    qualification: str | None = Field(default=None, max_length=160)
    registrationNumber: str | None = Field(default=None, max_length=80)
    phone: str | None = Field(default=None, max_length=24)
    email: str | None = Field(default=None, max_length=255)
    experienceYears: int | None = Field(default=None, ge=0, le=80)
    consultationFee: int | None = Field(default=None, ge=0, le=100000)
    avgConsultationMinutes: int | None = Field(default=15, ge=5, le=180)
    bio: str | None = Field(default=None, max_length=1000)
    branchId: str | None = Field(default=None, max_length=64)
    status: Literal["active", "inactive"] = "active"
    clinicDays: list[Literal["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]] | None = None
    clinicStartTime: str | None = Field(default=None, max_length=10)
    clinicEndTime: str | None = Field(default=None, max_length=10)
    slots: list[DoctorSlotInput] | None = None
    branchMappings: list[DoctorBranchMappingInput] | None = None
    confirmOverlaps: bool = False


class DoctorStatusInput(BaseModel):
    status: Literal["active", "inactive"]


MAX_UNAVAILABILITY_RANGE_DAYS = 90




class DoctorUnavailabilityInput(BaseModel):
    date: str = Field(..., min_length=10, max_length=10)
    endDate: str | None = Field(default=None, min_length=10, max_length=10)
    isFullDay: bool = True
    slotIds: list[str] = Field(default_factory=list)
    reason: str | None = Field(default=None, max_length=255)
    branchId: str | None = Field(default=None, max_length=64)


class DoctorUnavailabilityBulkDeleteInput(BaseModel):
    ids: list[str] | None = None
    startDate: str | None = Field(default=None, min_length=10, max_length=10)
    endDate: str | None = Field(default=None, min_length=10, max_length=10)
    branchId: str | None = Field(default=None, max_length=64)


class BranchInput(BaseModel):
    branchName: str = Field(..., min_length=2, max_length=160)
    branchCode: str | None = Field(default=None, max_length=64)
    tokenPrefix: str | None = Field(default=None, max_length=12)
    phone: str | None = Field(default=None, max_length=24)
    email: str | None = Field(default=None, max_length=255)
    pincode: str = Field(..., min_length=6, max_length=12)
    country: str = Field(..., min_length=2, max_length=80)
    state: str = Field(..., min_length=2, max_length=120)
    city: str = Field(..., min_length=2, max_length=120)
    addressLine1: str = Field(..., min_length=2, max_length=255)
    addressLine2: str | None = Field(default=None, max_length=255)
    isPrimary: bool = False
    status: Literal["active", "inactive"] = "active"
    dailySummaryEnabled: bool | None = None
    dailySummaryHourIst: int | None = Field(default=None, ge=0, le=23)


class ClinicProfileUpdateInput(BaseModel):
    tokenPrefix: str | None = Field(default=None, max_length=12)
    dailySummaryEnabled: bool | None = None
    dailySummaryHourIst: int | None = Field(default=None, ge=0, le=23)
    earlyQueueStartBufferMinutes: int | None = Field(default=None, ge=0, le=120)
    kioskSuccessResetSeconds: int | None = Field(
        default=None, ge=MIN_KIOSK_RESET_SECONDS, le=MAX_KIOSK_RESET_SECONDS
    )
    kioskErrorResetSeconds: int | None = Field(
        default=None, ge=MIN_KIOSK_RESET_SECONDS, le=MAX_KIOSK_RESET_SECONDS
    )


class BranchDailySummaryPreferencesInput(BaseModel):
    dailySummaryEnabled: bool | None = None
    dailySummaryHourIst: int | None = Field(default=None, ge=0, le=23)
    kioskSuccessResetSeconds: int | None = Field(
        default=None, ge=MIN_KIOSK_RESET_SECONDS, le=MAX_KIOSK_RESET_SECONDS
    )
    kioskErrorResetSeconds: int | None = Field(
        default=None, ge=MIN_KIOSK_RESET_SECONDS, le=MAX_KIOSK_RESET_SECONDS
    )


class OpdRoomInput(BaseModel):
    roomName: str = Field(..., min_length=1, max_length=80)
    roomCode: str | None = Field(default=None, max_length=24)
    floorOrWing: str | None = Field(default=None, max_length=80)
    notes: str | None = Field(default=None, max_length=255)
    branchId: str | None = Field(default=None, max_length=64)
    status: Literal["active", "inactive"] = "active"


class OpdRoomStatusInput(BaseModel):
    status: Literal["active", "inactive"]


class BranchCredentialsInput(BaseModel):
    loginId: str = Field(..., min_length=3, max_length=64)
    password: str | None = Field(default=None, min_length=8, max_length=128)
    loginEnabled: bool = True
    sendEmail: bool = False
    recipientEmail: str | None = Field(default=None, max_length=255)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _ensure_tz(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _build_public_origin(request: Request) -> str:
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    if origin:
        return origin
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "app.digi-q.in"
    return f"{proto}://{host}"


def _build_share_url(request: Request, slug: str, branch_id: str | None = None) -> str:
    base = f"{_build_public_origin(request)}/c/{slug}"
    if branch_id:
        return f"{base}?branch={branch_id}"
    return base


def _build_doctor_share_path(slug: str, doctor_id: str, branch_id: str | None = None) -> str:
    base = f"/c/{slug}/doctors/{doctor_id}"
    if branch_id:
        return f"{base}?branch={branch_id}"
    return base


def _build_doctor_share_url(
    request: Request, slug: str, doctor_id: str, branch_id: str | None = None
) -> str:
    return f"{_build_public_origin(request)}{_build_doctor_share_path(slug, doctor_id, branch_id)}"


def _serialize_opd_room(room: ClinicOpdRoom) -> dict:
    return {
        "id": str(room.id),
        "clinicId": str(room.clinic_id),
        "branchId": str(room.branch_id) if room.branch_id else None,
        "branchName": room.branch.branch_name if room.branch else None,
        "roomName": room.room_name,
        "roomCode": room.room_code,
        "floorOrWing": room.floor_or_wing,
        "notes": room.notes,
        "status": room.status,
        "createdAt": _iso(room.created_at),
        "updatedAt": _iso(room.updated_at),
    }


def _serialize_slot(slot: ClinicDoctorSlot) -> dict:
    room = slot.room
    return {
        "id": str(slot.id),
        "branchId": str(slot.branch_id) if slot.branch_id else None,
        "roomId": str(slot.room_id) if slot.room_id else None,
        "roomName": room.room_name if room else None,
        "roomCode": room.room_code if room else None,
        "room": {
            "id": str(room.id),
            "roomName": room.room_name,
            "roomCode": room.room_code,
            "floorOrWing": room.floor_or_wing,
            "status": room.status,
        }
        if room
        else None,
        "dayOfWeek": slot.day_of_week,
        "startTime": slot.start_time,
        "endTime": slot.end_time,
        "label": slot.label,
        "displayOrder": slot.display_order,
        "onlineBookingEnabled": bool(slot.online_booking_enabled),
    }


def _serialize_unavailability(entry: ClinicDoctorUnavailability) -> dict:
    return {
        "id": str(entry.id),
        "doctorId": str(entry.doctor_id),
        "branchId": str(entry.branch_id) if entry.branch_id else None,
        "date": entry.unavailable_date.isoformat(),
        "isFullDay": entry.is_full_day,
        "slotId": str(entry.slot_id) if entry.slot_id else None,
        "slotStartTime": entry.slot_start_time,
        "slotEndTime": entry.slot_end_time,
        "slotLabel": entry.slot_label,
        "reason": entry.reason,
        "createdAt": _iso(entry.created_at),
    }


def _sorted_doctor_slots(
    doctor: ClinicDoctor,
    *,
    branch_id: uuid.UUID | None = None,
    filter_by_branch: bool = False,
) -> list[ClinicDoctorSlot]:
    raw = list(doctor.slots or [])
    if filter_by_branch:
        raw = [s for s in raw if s.branch_id == branch_id]
    return sorted(
        raw,
        key=lambda s: (DAY_INDEX.get(s.day_of_week, 99), s.start_time, s.display_order),
    )


def _filter_doctor_unavailabilities(
    doctor: ClinicDoctor,
    *,
    branch_id: uuid.UUID | None = None,
    filter_by_branch: bool = False,
) -> list[ClinicDoctorUnavailability]:
    raw = list(doctor.unavailabilities or [])
    if filter_by_branch:
        raw = [u for u in raw if u.branch_id == branch_id]
    return raw


def _compute_today_availability(
    doctor: ClinicDoctor,
    today: date,
    *,
    branch_id: uuid.UUID | None = None,
    filter_by_branch: bool = False,
    fallback_clinic_days: list[str] | None = None,
    fallback_end_time: str | None = None,
    current_hhmm: str | None = None,
) -> dict:
    today_dow = VALID_DAYS[today.weekday()]
    slots = _sorted_doctor_slots(
        doctor, branch_id=branch_id, filter_by_branch=filter_by_branch
    )
    days_fallback = (
        fallback_clinic_days if fallback_clinic_days is not None else (doctor.clinic_days or [])
    )
    today_slots = [s for s in slots if s.day_of_week == today_dow]
    has_schedule_today = bool(today_slots) or (not slots and today_dow in days_fallback)
    unavails = _filter_doctor_unavailabilities(
        doctor, branch_id=branch_id, filter_by_branch=filter_by_branch
    )
    today_unavails = [u for u in unavails if u.unavailable_date == today]
    full_day_entry = next((u for u in today_unavails if u.is_full_day), None)
    if full_day_entry:
        return {
            "status": "unavailable_today",
            "label": "Unavailable Today",
            "reason": full_day_entry.reason,
        }
    if not has_schedule_today:
        return {
            "status": "off_today",
            "label": "Off Today",
            "reason": None,
        }
    now_hhmm = current_hhmm if current_hhmm is not None else _now_local_hhmm()
    if today_slots:
        unavail_slot_ids = {u.slot_id for u in today_unavails if u.slot_id}
        blocked_count = sum(1 for s in today_slots if s.id in unavail_slot_ids)
        if blocked_count >= len(today_slots):
            first_reason = next((u.reason for u in today_unavails if u.reason), None)
            return {
                "status": "unavailable_today",
                "label": "Unavailable Today",
                "reason": first_reason,
            }
        non_past_slots = [
            s for s in today_slots if not (s.end_time and s.end_time <= now_hhmm)
        ]
        if not non_past_slots:
            return {
                "status": "unavailable_today",
                "label": "Sessions Ended Today",
                "reason": None,
            }
        remaining_slots = [s for s in non_past_slots if s.id not in unavail_slot_ids]
        if not remaining_slots:
            non_past_ids = {s.id for s in non_past_slots}
            remaining_unavail_reasons = [
                u.reason for u in today_unavails if u.reason and u.slot_id in non_past_ids
            ]
            first_reason = (
                remaining_unavail_reasons[0]
                if remaining_unavail_reasons
                else next((u.reason for u in today_unavails if u.reason), None)
            )
            return {
                "status": "unavailable_today",
                "label": "Unavailable Today",
                "reason": first_reason,
            }
        if blocked_count > 0:
            return {
                "status": "partial_unavailable",
                "label": f"{len(remaining_slots)} of {len(today_slots)} slots available today",
                "reason": None,
            }
        return {
            "status": "available",
            "label": "Available Today",
            "reason": None,
        }

    effective_end_time = fallback_end_time
    if effective_end_time is None:
        if filter_by_branch and branch_id is not None:
            mapping = next(
                (m for m in (doctor.branch_mappings or []) if m.branch_id == branch_id),
                None,
            )
            effective_end_time = (
                mapping.clinic_end_time if mapping is not None else doctor.clinic_end_time
            )
        else:
            effective_end_time = doctor.clinic_end_time
    if (
        effective_end_time
        and TIME_24H_RE.match(effective_end_time.strip())
        and effective_end_time.strip() <= now_hhmm
    ):
        return {
            "status": "unavailable_today",
            "label": "Sessions Ended Today",
            "reason": None,
        }
    return {
        "status": "available",
        "label": "Available Today",
        "reason": None,
    }


def _compute_today_remaining_slots(
    doctor: ClinicDoctor,
    today: date,
    *,
    branch_id: uuid.UUID | None = None,
    filter_by_branch: bool = False,
    current_hhmm: str | None = None,
) -> list[ClinicDoctorSlot]:
    today_dow = VALID_DAYS[today.weekday()]
    slots = _sorted_doctor_slots(
        doctor, branch_id=branch_id, filter_by_branch=filter_by_branch
    )
    today_slots = [s for s in slots if s.day_of_week == today_dow]
    if not today_slots:
        return []
    unavails = _filter_doctor_unavailabilities(
        doctor, branch_id=branch_id, filter_by_branch=filter_by_branch
    )
    today_unavails = [u for u in unavails if u.unavailable_date == today]
    if any(u.is_full_day for u in today_unavails):
        return []
    unavail_slot_ids = {u.slot_id for u in today_unavails if u.slot_id}
    now_hhmm = current_hhmm if current_hhmm is not None else _now_local_hhmm()
    return [
        s
        for s in today_slots
        if s.id not in unavail_slot_ids and not (s.end_time and s.end_time <= now_hhmm)
    ]


def _build_upcoming_days(
    doctor: ClinicDoctor,
    start_date: date,
    num_days: int = 14,
    *,
    branch_id: uuid.UUID | None = None,
    filter_by_branch: bool = False,
    fallback_clinic_days: list[str] | None = None,
) -> list[dict]:
    slots = _sorted_doctor_slots(
        doctor, branch_id=branch_id, filter_by_branch=filter_by_branch
    )
    days_fallback = (
        fallback_clinic_days if fallback_clinic_days is not None else (doctor.clinic_days or [])
    )
    unavails = _filter_doctor_unavailabilities(
        doctor, branch_id=branch_id, filter_by_branch=filter_by_branch
    )
    unavails_by_date: dict[date, list[ClinicDoctorUnavailability]] = {}
    for u in unavails:
        unavails_by_date.setdefault(u.unavailable_date, []).append(u)

    days_out: list[dict] = []
    for offset in range(num_days):
        d = start_date + timedelta(days=offset)
        dow = VALID_DAYS[d.weekday()]
        day_slots = [s for s in slots if s.day_of_week == dow]
        day_unavails = unavails_by_date.get(d, [])
        full_day_entry = next((u for u in day_unavails if u.is_full_day), None)
        slot_unavail_map = {
            u.slot_id: u for u in day_unavails if not u.is_full_day and u.slot_id
        }
        is_working = bool(day_slots) or (not slots and dow in days_fallback)
        serialized_day_slots = []
        for s in day_slots:
            slot_u = slot_unavail_map.get(s.id)
            serialized_day_slots.append(
                {
                    "id": str(s.id),
                    "dayOfWeek": s.day_of_week,
                    "startTime": s.start_time,
                    "endTime": s.end_time,
                    "label": s.label,
                    "roomId": str(s.room_id) if s.room_id else None,
                    "roomName": s.room.room_name if s.room else None,
                    "roomCode": s.room.room_code if s.room else None,
                    "onlineBookingEnabled": bool(s.online_booking_enabled),
                    "isUnavailable": bool(full_day_entry or slot_u),
                    "unavailabilityReason": (
                        full_day_entry.reason
                        if full_day_entry
                        else (slot_u.reason if slot_u else None)
                    ),
                }
            )
        days_out.append(
            {
                "date": d.isoformat(),
                "dayOfWeek": dow,
                "isToday": offset == 0,
                "isWorkingDay": is_working,
                "isFullDayUnavailable": bool(full_day_entry),
                "unavailabilityReason": full_day_entry.reason if full_day_entry else None,
                "slots": serialized_day_slots,
            }
        )
    return days_out


def _validate_slots_input(raw_slots: list[DoctorSlotInput]) -> list[dict]:
    normalized: list[dict] = []
    by_day: dict[str, list[dict]] = {}
    for idx, slot in enumerate(raw_slots):
        start_clean = slot.startTime.strip()
        end_clean = slot.endTime.strip()
        if not TIME_24H_RE.match(start_clean) or not TIME_24H_RE.match(end_clean):
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"Slot time on {slot.dayOfWeek} must use 24-hour HH:MM format.",
                    "code": "INVALID_SLOT_TIME",
                },
            )
        if end_clean <= start_clean:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"Slot end time must be later than start time on {slot.dayOfWeek}.",
                    "code": "INVALID_SLOT_RANGE",
                },
            )
        label_clean = _clean_optional_str(slot.label)
        room_uuid: uuid.UUID | None = None
        if slot.roomId and slot.roomId.strip():
            room_uuid = _parse_uuid(slot.roomId, "room")
        item = {
            "id": slot.id.strip() if slot.id and slot.id.strip() else None,
            "day_of_week": slot.dayOfWeek,
            "start_time": start_clean,
            "end_time": end_clean,
            "label": label_clean,
            "room_id": room_uuid,
            "online_booking_enabled": bool(slot.onlineBookingEnabled),
            "input_order": idx,
        }
        by_day.setdefault(slot.dayOfWeek, []).append(item)

    for day in VALID_DAYS:
        day_items = sorted(by_day.get(day, []), key=lambda x: (x["start_time"], x["end_time"]))
        for i, item in enumerate(day_items):
            if i > 0 and day_items[i - 1]["end_time"] > item["start_time"]:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Time slots on {day} cannot overlap ({day_items[i - 1]['start_time']}-{day_items[i - 1]['end_time']} overlaps {item['start_time']}-{item['end_time']}).",
                        "code": "OVERLAPPING_SLOTS",
                    },
                )
            item["display_order"] = i
            normalized.append(item)
    return normalized


def _validate_slot_rooms_and_conflicts(
    db: Session,
    *,
    doctor: ClinicDoctor,
    branch_id: uuid.UUID | None,
    normalized_slots: list[dict],
    existing_slots: list[ClinicDoctorSlot],
) -> None:
    assigned_room_ids = {item["room_id"] for item in normalized_slots if item["room_id"] is not None}
    if not assigned_room_ids:
        return

    rooms = list(
        db.scalars(
            select(ClinicOpdRoom).where(
                ClinicOpdRoom.id.in_(assigned_room_ids),
                ClinicOpdRoom.clinic_id == doctor.clinic_id,
            )
        ).all()
    )
    rooms_by_id = {r.id: r for r in rooms}
    existing_room_ids_on_doctor = {s.room_id for s in existing_slots if s.room_id is not None}

    for r_id in assigned_room_ids:
        room = rooms_by_id.get(r_id)
        if room is None:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "One or more selected OPD rooms were not found for this clinic.",
                    "code": "ROOM_NOT_FOUND",
                },
            )
        if branch_id is not None:
            if room.branch_id != branch_id:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"OPD room '{room.room_name}' does not belong to the selected clinic branch.",
                        "code": "ROOM_BRANCH_MISMATCH",
                    },
                )
        elif room.branch_id is not None:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"OPD room '{room.room_name}' belongs to a specific branch.",
                    "code": "ROOM_BRANCH_MISMATCH",
                },
            )
        if room.status != "active" and room.id not in existing_room_ids_on_doctor:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"OPD room '{room.room_name}' is inactive. Activate it or choose another room.",
                    "code": "ROOM_INACTIVE",
                },
            )

    # Check overlapping slots in the same room across other active doctors in this clinic/branch
    stmt = (
        select(ClinicDoctorSlot)
        .options(joinedload(ClinicDoctorSlot.doctor), joinedload(ClinicDoctorSlot.room))
        .join(ClinicDoctor, ClinicDoctor.id == ClinicDoctorSlot.doctor_id)
        .where(
            ClinicDoctor.clinic_id == doctor.clinic_id,
            ClinicDoctor.id != doctor.id,
            ClinicDoctor.status == "active",
            ClinicDoctorSlot.room_id.in_(assigned_room_ids),
        )
    )
    if branch_id is not None:
        stmt = stmt.where(ClinicDoctorSlot.branch_id == branch_id)
    else:
        stmt = stmt.where(ClinicDoctorSlot.branch_id.is_(None))

    other_slots = list(db.scalars(stmt).all())
    for item in normalized_slots:
        r_id = item["room_id"]
        if r_id is None:
            continue
        room = rooms_by_id[r_id]
        for other in other_slots:
            if other.room_id != r_id or other.day_of_week != item["day_of_week"]:
                continue
            if other.start_time < item["end_time"] and item["start_time"] < other.end_time:
                other_doc_name = format_doctor(other.doctor, fallback="another doctor")
                raise HTTPException(
                    status_code=409,
                    detail={
                        "error": (
                            f"{room.room_name} is already booked on {item['day_of_week']} "
                            f"from {other.start_time} to {other.end_time} by {other_doc_name}. "
                            "Assign a different room or choose a non-overlapping time window."
                        ),
                        "code": "ROOM_SLOT_CONFLICT",
                        "conflict": {
                            "roomId": str(room.id),
                            "roomName": room.room_name,
                            "dayOfWeek": item["day_of_week"],
                            "startTime": item["start_time"],
                            "endTime": item["end_time"],
                            "conflictingDoctorName": other_doc_name,
                            "conflictingStartTime": other.start_time,
                            "conflictingEndTime": other.end_time,
                        },
                    },
                )


def _sync_doctor_schedule(
    db: Session,
    doctor: ClinicDoctor,
    slots_input: list[DoctorSlotInput] | None,
    clinic_days_input: list[str] | None,
    start_time_input: str | None,
    end_time_input: str | None,
    *,
    branch_id: uuid.UUID | None = None,
    mapping: ClinicDoctorBranchMapping | None = None,
) -> None:
    target = mapping if mapping is not None else doctor
    if slots_input is not None:
        normalized = _validate_slots_input(slots_input)
        existing_slots = [s for s in (doctor.slots or []) if s.branch_id == branch_id]
        _validate_slot_rooms_and_conflicts(
            db,
            doctor=doctor,
            branch_id=branch_id,
            normalized_slots=normalized,
            existing_slots=existing_slots,
        )
        existing_by_id = {str(s.id): s for s in existing_slots}
        existing_by_key = {
            (s.day_of_week, s.start_time, s.end_time): s for s in existing_slots
        }
        kept_ids: set[uuid.UUID] = set()

        for item in normalized:
            matched: ClinicDoctorSlot | None = None
            if item["id"] and item["id"] in existing_by_id:
                cand = existing_by_id[item["id"]]
                if cand.id not in kept_ids:
                    matched = cand
            if matched is None:
                cand = existing_by_key.get(
                    (item["day_of_week"], item["start_time"], item["end_time"])
                )
                if cand is not None and cand.id not in kept_ids:
                    matched = cand

            if matched is not None:
                matched.day_of_week = item["day_of_week"]
                matched.start_time = item["start_time"]
                matched.end_time = item["end_time"]
                matched.label = item["label"]
                matched.room_id = item["room_id"]
                matched.display_order = item["display_order"]
                matched.online_booking_enabled = item["online_booking_enabled"]
                matched.updated_at = utcnow()
                kept_ids.add(matched.id)
            else:
                new_slot = ClinicDoctorSlot(
                    doctor_id=doctor.id,
                    branch_id=branch_id,
                    room_id=item["room_id"],
                    day_of_week=item["day_of_week"],
                    start_time=item["start_time"],
                    end_time=item["end_time"],
                    label=item["label"],
                    display_order=item["display_order"],
                    online_booking_enabled=item["online_booking_enabled"],
                )
                db.add(new_slot)

        for existing in existing_slots:
            if existing.id not in kept_ids:
                db.delete(existing)

        if normalized:
            days_sorted = sorted(
                {item["day_of_week"] for item in normalized},
                key=lambda d: DAY_INDEX[d],
            )
            target.clinic_days = days_sorted
            target.clinic_start_time = min(item["start_time"] for item in normalized)
            target.clinic_end_time = max(item["end_time"] for item in normalized)
        else:
            target.clinic_days = (
                sorted(set(clinic_days_input), key=lambda d: DAY_INDEX[d])
                if clinic_days_input
                else None
            )
            target.clinic_start_time = _clean_optional_str(start_time_input)
            target.clinic_end_time = _clean_optional_str(end_time_input)
    elif clinic_days_input is not None:
        target.clinic_days = (
            sorted(set(clinic_days_input), key=lambda d: DAY_INDEX[d])
            if clinic_days_input
            else None
        )
        if start_time_input is not None:
            target.clinic_start_time = _clean_optional_str(start_time_input)
        if end_time_input is not None:
            target.clinic_end_time = _clean_optional_str(end_time_input)


def _sync_doctor_branch_mappings(
    db: Session,
    *,
    doctor: ClinicDoctor,
    clinic: ClinicRegistration,
    mappings_input: list[DoctorBranchMappingInput],
) -> None:
    clinic_branches = {
        b.id: b
        for b in db.scalars(
            select(ClinicBranch).where(ClinicBranch.clinic_id == clinic.id)
        ).all()
    }
    seen_branch_ids: set[uuid.UUID] = set()
    parsed_items: list[tuple[uuid.UUID, DoctorBranchMappingInput]] = []
    for item in mappings_input:
        b_uuid = _parse_uuid(item.branchId, "branch")
        if b_uuid not in clinic_branches:
            raise HTTPException(
                status_code=400,
                detail={"error": "One or more selected clinics do not belong to this group.", "code": "BRANCH_NOT_FOUND"},
            )
        if b_uuid in seen_branch_ids:
            continue
        seen_branch_ids.add(b_uuid)
        parsed_items.append((b_uuid, item))

    existing_mappings = {m.branch_id: m for m in (doctor.branch_mappings or [])}

    # Remove dropped branch mappings and their branch-scoped slots/unavailabilities
    for existing_bid, existing_mapping in existing_mappings.items():
        if existing_bid not in seen_branch_ids:
            for slot in list(doctor.slots or []):
                if slot.branch_id == existing_bid:
                    db.delete(slot)
            for unavail in list(doctor.unavailabilities or []):
                if unavail.branch_id == existing_bid:
                    db.delete(unavail)
            db.delete(existing_mapping)

    all_days: set[str] = set()
    all_starts: list[str] = []
    all_ends: list[str] = []

    for b_uuid, item in parsed_items:
        mapping = existing_mappings.get(b_uuid)
        if mapping is None:
            mapping = ClinicDoctorBranchMapping(
                doctor_id=doctor.id,
                branch_id=b_uuid,
                status=item.status,
            )
            db.add(mapping)
            db.flush()
        else:
            mapping.status = item.status
            mapping.updated_at = utcnow()

        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=item.slots,
            clinic_days_input=item.clinicDays,
            start_time_input=item.clinicStartTime,
            end_time_input=item.clinicEndTime,
            branch_id=b_uuid,
            mapping=mapping,
        )
        if mapping.clinic_days:
            all_days.update(mapping.clinic_days)
        if mapping.clinic_start_time:
            all_starts.append(mapping.clinic_start_time)
        if mapping.clinic_end_time:
            all_ends.append(mapping.clinic_end_time)

    # Keep legacy doctor.branch_id / summary fields in sync
    doctor.branch_id = parsed_items[0][0] if parsed_items else None
    doctor.clinic_days = sorted(all_days, key=lambda d: DAY_INDEX[d]) if all_days else None
    doctor.clinic_start_time = min(all_starts) if all_starts else None
    doctor.clinic_end_time = max(all_ends) if all_ends else None


def _detect_cross_clinic_overlaps(
    branch_entries: list[tuple[str, str, list[tuple[str, str, str]]]],
) -> list[dict]:
    """
    Compare active branch schedules pairwise by weekday and detect strict time overlaps
    across different branches. Adjacent slots (e.g. 09:00-13:00 and 13:00-17:00) do not overlap.
    """
    overlaps: list[dict] = []
    sorted_entries = sorted(branch_entries, key=lambda e: (e[1].lower(), e[0]))
    n = len(sorted_entries)
    for i in range(n):
        b1_id, b1_name, b1_slots = sorted_entries[i]
        for j in range(i + 1, n):
            b2_id, b2_name, b2_slots = sorted_entries[j]
            if b1_id == b2_id:
                continue
            for day1, start1, end1 in b1_slots:
                for day2, start2, end2 in b2_slots:
                    if day1 != day2:
                        continue
                    if start1 < end2 and start2 < end1:
                        overlaps.append(
                            {
                                "dayOfWeek": day1,
                                "overlapStartTime": max(start1, start2),
                                "overlapEndTime": min(end1, end2),
                                "clinicA": {
                                    "branchId": b1_id,
                                    "branchName": b1_name,
                                    "startTime": start1,
                                    "endTime": end1,
                                },
                                "clinicB": {
                                    "branchId": b2_id,
                                    "branchName": b2_name,
                                    "startTime": start2,
                                    "endTime": end2,
                                },
                            }
                        )
    overlaps.sort(
        key=lambda o: (
            DAY_INDEX.get(o["dayOfWeek"], 99),
            o["overlapStartTime"],
            o["overlapEndTime"],
            o["clinicA"]["branchName"].lower(),
            o["clinicB"]["branchName"].lower(),
        )
    )
    return overlaps


def _compute_doctor_cross_clinic_overlaps(
    doctor: ClinicDoctor,
    *,
    scope_branch_id: uuid.UUID | None = None,
) -> list[dict]:
    active_mappings = [m for m in (doctor.branch_mappings or []) if m.status == "active"]
    if len(active_mappings) < 2:
        return []
    branch_names = {
        m.branch_id: (m.branch.branch_name if m.branch else "Clinic")
        for m in active_mappings
    }
    slots_by_branch: dict[uuid.UUID, list[tuple[str, str, str]]] = {}
    for s in doctor.slots or []:
        if s.branch_id in branch_names:
            slots_by_branch.setdefault(s.branch_id, []).append(
                (s.day_of_week, s.start_time, s.end_time)
            )
    branch_entries = [
        (str(bid), bname, slots_by_branch.get(bid, []))
        for bid, bname in branch_names.items()
        if slots_by_branch.get(bid)
    ]
    if len(branch_entries) < 2:
        return []
    overlaps = _detect_cross_clinic_overlaps(branch_entries)
    if scope_branch_id is not None:
        scope_str = str(scope_branch_id)
        overlaps = [
            o
            for o in overlaps
            if o["clinicA"]["branchId"] == scope_str or o["clinicB"]["branchId"] == scope_str
        ]
    return overlaps


def _check_doctor_cross_clinic_overlaps(
    db: Session,
    *,
    doctor: ClinicDoctor,
    clinic: ClinicRegistration,
    confirm_overlaps: bool,
    focus_branch_id: uuid.UUID | None = None,
) -> None:
    if confirm_overlaps or clinic.clinic_type != "group":
        return
    db.flush()
    active_mappings = db.scalars(
        select(ClinicDoctorBranchMapping)
        .options(selectinload(ClinicDoctorBranchMapping.branch))
        .where(
            ClinicDoctorBranchMapping.doctor_id == doctor.id,
            ClinicDoctorBranchMapping.status == "active",
        )
    ).all()
    if len(active_mappings) < 2:
        return
    active_branch_names = {
        m.branch_id: (m.branch.branch_name if m.branch else "Clinic")
        for m in active_mappings
    }
    slots = db.scalars(
        select(ClinicDoctorSlot).where(
            ClinicDoctorSlot.doctor_id == doctor.id,
            ClinicDoctorSlot.branch_id.in_(list(active_branch_names.keys())),
        )
    ).all()
    slots_by_branch: dict[uuid.UUID, list[tuple[str, str, str]]] = {}
    for s in slots:
        if s.branch_id is not None:
            slots_by_branch.setdefault(s.branch_id, []).append(
                (s.day_of_week, s.start_time, s.end_time)
            )
    branch_entries = [
        (str(bid), bname, slots_by_branch.get(bid, []))
        for bid, bname in active_branch_names.items()
        if slots_by_branch.get(bid)
    ]
    if len(branch_entries) < 2:
        return
    overlaps = _detect_cross_clinic_overlaps(branch_entries)
    if focus_branch_id is not None:
        focus_str = str(focus_branch_id)
        overlaps = [
            o
            for o in overlaps
            if o["clinicA"]["branchId"] == focus_str or o["clinicB"]["branchId"] == focus_str
        ]
    if overlaps:
        db.rollback()
        count = len(overlaps)
        raise HTTPException(
            status_code=409,
            detail={
                "error": (
                    f"This doctor has {count} overlapping schedule slot{'s' if count != 1 else ''} "
                    "across multiple clinics. Please review and confirm to save anyway."
                ),
                "code": "CROSS_CLINIC_SCHEDULE_OVERLAP",
                "overlaps": overlaps,
            },
        )


def _serialize_clinic(clinic: ClinicRegistration) -> dict:
    kiosk_success_reset_seconds, kiosk_error_reset_seconds = resolve_kiosk_reset_seconds(clinic)
    return {
        "id": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "slug": clinic.slug,
        "tokenPrefix": clinic.token_prefix,
        "effectiveTokenPrefix": derive_clinic_token_prefix(clinic, None),
        "clinicType": clinic.clinic_type,
        "phone": clinic.phone,
        "email": clinic.email,
        "pincode": clinic.pincode,
        "country": clinic.country,
        "state": clinic.state,
        "city": clinic.city,
        "addressLine1": clinic.address_line_1,
        "addressLine2": clinic.address_line_2,
        "status": clinic.status,
        "dailySummaryEnabled": bool(clinic.daily_summary_enabled),
        "dailySummaryHourIst": clinic.daily_summary_hour_ist,
        "effectiveDailySummaryHourIst": (
            clinic.daily_summary_hour_ist
            if clinic.daily_summary_hour_ist is not None
            else settings.daily_summary_hour_ist
        ),
        "defaultDailySummaryHourIst": settings.daily_summary_hour_ist,
        "earlyQueueStartBufferMinutes": resolve_early_start_buffer_minutes(clinic),
        "defaultEarlyQueueStartBufferMinutes": EARLY_QUEUE_START_BUFFER_MINUTES,
        "kioskSuccessResetSeconds": kiosk_success_reset_seconds,
        "kioskErrorResetSeconds": kiosk_error_reset_seconds,
        "defaultKioskSuccessResetSeconds": DEFAULT_KIOSK_SUCCESS_RESET_SECONDS,
        "defaultKioskErrorResetSeconds": DEFAULT_KIOSK_ERROR_RESET_SECONDS,
        "createdAt": _iso(clinic.created_at),
        "subscriptionPlanId": str(clinic.subscription_plan_id) if clinic.subscription_plan_id else None,
        "planStartedAt": _iso(clinic.plan_started_at),
        "planExpiresAt": _iso(clinic.plan_expires_at),
        "planExpiry": compute_clinic_plan_expiry_info(
            clinic, clinic.subscription_plan if clinic.subscription_plan_id else None
        ),
        "bookingLock": compute_clinic_booking_lock(object_session(clinic), clinic),
        "trial": compute_clinic_trial_info(clinic),
    }


def _serialize_branch(
    branch: ClinicBranch,
    doctor_count: int = 0,
    clinic: ClinicRegistration | None = None,
) -> dict:
    resolved_clinic = clinic if clinic is not None else getattr(branch, "clinic", None)
    eff_prefix = (
        derive_clinic_token_prefix(resolved_clinic, branch)
        if resolved_clinic is not None
        else (branch.token_prefix or branch.branch_code or "BRN")
    )
    eff_kiosk_success, eff_kiosk_error = resolve_kiosk_reset_seconds(resolved_clinic, branch)
    return {
        "id": str(branch.id),
        "clinicId": str(branch.clinic_id),
        "branchName": branch.branch_name,
        "branchCode": branch.branch_code,
        "tokenPrefix": branch.token_prefix,
        "effectiveTokenPrefix": eff_prefix,
        "loginId": branch.login_id,
        "loginEnabled": branch.login_enabled,
        "hasPassword": bool(branch.password_hash),
        "lastLoginAt": _iso(branch.last_login_at),
        "credentialsSentAt": _iso(branch.credentials_sent_at),
        "phone": branch.phone,
        "email": branch.email,
        "pincode": branch.pincode,
        "country": branch.country,
        "state": branch.state,
        "city": branch.city,
        "addressLine1": branch.address_line_1,
        "addressLine2": branch.address_line_2,
        "isPrimary": branch.is_primary,
        "status": branch.status,
        "dailySummaryEnabled": bool(branch.daily_summary_enabled),
        "dailySummaryHourIst": branch.daily_summary_hour_ist,
        "effectiveDailySummaryHourIst": (
            branch.daily_summary_hour_ist
            if branch.daily_summary_hour_ist is not None
            else settings.daily_summary_hour_ist
        ),
        "defaultDailySummaryHourIst": settings.daily_summary_hour_ist,
        "kioskSuccessResetSeconds": branch.kiosk_success_reset_seconds,
        "kioskErrorResetSeconds": branch.kiosk_error_reset_seconds,
        "effectiveKioskSuccessResetSeconds": eff_kiosk_success,
        "effectiveKioskErrorResetSeconds": eff_kiosk_error,
        "doctorCount": doctor_count,
        "createdAt": _iso(branch.created_at),
        "updatedAt": _iso(branch.updated_at),
    }


def _serialize_doctor_mapping(
    doctor: ClinicDoctor,
    mapping: ClinicDoctorBranchMapping,
    *,
    clinic_slug: str | None = None,
    request: Request | None = None,
) -> dict:
    today = _today_local()
    b_id = mapping.branch_id
    sorted_slots = _sorted_doctor_slots(doctor, branch_id=b_id, filter_by_branch=True)
    derived_days = (
        sorted({s.day_of_week for s in sorted_slots}, key=lambda d: DAY_INDEX[d])
        if sorted_slots
        else list(mapping.clinic_days or [])
    )
    upcoming_unavails = sorted(
        [
            u
            for u in _filter_doctor_unavailabilities(doctor, branch_id=b_id, filter_by_branch=True)
            if u.unavailable_date >= today
        ],
        key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
    )
    share_path = (
        _build_doctor_share_path(clinic_slug, str(doctor.id), str(b_id)) if clinic_slug else None
    )
    share_url = (
        _build_doctor_share_url(request, clinic_slug, str(doctor.id), str(b_id))
        if (clinic_slug and request is not None)
        else None
    )
    branch = mapping.branch
    return {
        "id": str(mapping.id),
        "branchId": str(b_id),
        "branchName": branch.branch_name if branch else "",
        "branchCode": branch.branch_code if branch else None,
        "city": branch.city if branch else None,
        "status": mapping.status,
        "clinicDays": derived_days,
        "clinicStartTime": mapping.clinic_start_time,
        "clinicEndTime": mapping.clinic_end_time,
        "slots": [_serialize_slot(s) for s in sorted_slots],
        "upcomingUnavailabilities": [_serialize_unavailability(u) for u in upcoming_unavails],
        "todayAvailability": _compute_today_availability(
            doctor,
            today,
            branch_id=b_id,
            filter_by_branch=True,
            fallback_clinic_days=derived_days,
            fallback_end_time=mapping.clinic_end_time,
        ),
        "doctorSharePath": share_path,
        "doctorShareUrl": share_url,
    }


def _serialize_doctor(
    doctor: ClinicDoctor,
    clinic_slug: str | None = None,
    request: Request | None = None,
    scope_branch_id: uuid.UUID | None = None,
    effective_token_prefix: str | None = None,
) -> dict:
    today = _today_local()
    all_mappings = list(doctor.branch_mappings or [])
    if scope_branch_id is not None:
        visible_mappings = [m for m in all_mappings if m.branch_id == scope_branch_id]
        active_mapping = visible_mappings[0] if visible_mappings else None
        sorted_slots = _sorted_doctor_slots(
            doctor, branch_id=scope_branch_id, filter_by_branch=True
        )
        fallback_days = list(active_mapping.clinic_days or []) if active_mapping else []
        derived_days = (
            sorted({s.day_of_week for s in sorted_slots}, key=lambda d: DAY_INDEX[d])
            if sorted_slots
            else fallback_days
        )
        upcoming_unavails = sorted(
            [
                u
                for u in _filter_doctor_unavailabilities(
                    doctor, branch_id=scope_branch_id, filter_by_branch=True
                )
                if u.unavailable_date >= today
            ],
            key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
        )
        start_time = active_mapping.clinic_start_time if active_mapping else doctor.clinic_start_time
        end_time = active_mapping.clinic_end_time if active_mapping else doctor.clinic_end_time
        today_avail = _compute_today_availability(
            doctor,
            today,
            branch_id=scope_branch_id,
            filter_by_branch=True,
            fallback_clinic_days=derived_days,
            fallback_end_time=end_time,
        )
        resolved_branch_id = str(scope_branch_id)
        resolved_branch_name = (
            active_mapping.branch.branch_name
            if (active_mapping and active_mapping.branch)
            else (doctor.branch.branch_name if doctor.branch_id == scope_branch_id and doctor.branch else None)
        )
        share_path = (
            _build_doctor_share_path(clinic_slug, str(doctor.id), resolved_branch_id)
            if clinic_slug
            else None
        )
        share_url = (
            _build_doctor_share_url(request, clinic_slug, str(doctor.id), resolved_branch_id)
            if (clinic_slug and request is not None)
            else None
        )
    else:
        visible_mappings = all_mappings
        sorted_slots = _sorted_doctor_slots(doctor, filter_by_branch=False)
        derived_days = (
            sorted({s.day_of_week for s in sorted_slots}, key=lambda d: DAY_INDEX[d])
            if sorted_slots
            else list(doctor.clinic_days or [])
        )
        upcoming_unavails = sorted(
            [u for u in (doctor.unavailabilities or []) if u.unavailable_date >= today],
            key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
        )
        today_avail = _compute_today_availability(
            doctor,
            today,
            filter_by_branch=False,
            fallback_clinic_days=derived_days,
            fallback_end_time=doctor.clinic_end_time,
        )
        first_branch = (
            visible_mappings[0].branch
            if (visible_mappings and visible_mappings[0].branch)
            else doctor.branch
        )
        resolved_branch_id = (
            str(visible_mappings[0].branch_id)
            if visible_mappings
            else (str(doctor.branch_id) if doctor.branch_id else None)
        )
        resolved_branch_name = first_branch.branch_name if first_branch else None
        start_time = doctor.clinic_start_time
        end_time = doctor.clinic_end_time
        share_path = (
            _build_doctor_share_path(clinic_slug, str(doctor.id), resolved_branch_id)
            if clinic_slug
            else None
        )
        share_url = (
            _build_doctor_share_url(request, clinic_slug, str(doctor.id), resolved_branch_id)
            if (clinic_slug and request is not None)
            else None
        )

    serialized_mappings = [
        _serialize_doctor_mapping(doctor, m, clinic_slug=clinic_slug, request=request)
        for m in visible_mappings
    ]
    schedule_overlaps = _compute_doctor_cross_clinic_overlaps(
        doctor, scope_branch_id=scope_branch_id
    )

    return {
        "id": str(doctor.id),
        "clinicId": str(doctor.clinic_id),
        "branchId": resolved_branch_id,
        "branchName": resolved_branch_name,
        "branchMappings": serialized_mappings,
        "scheduleOverlaps": schedule_overlaps,
        "salutation": doctor.salutation,
        "fullName": doctor.full_name,
        "displayName": format_doctor(doctor),
        "tokenPrefix": doctor.token_prefix,
        "effectiveTokenPrefix": effective_token_prefix or doctor.token_prefix,
        "specialization": doctor.specialization,
        "qualification": doctor.qualification,
        "registrationNumber": doctor.registration_number,
        "phone": doctor.phone,
        "email": doctor.email,
        "experienceYears": doctor.experience_years,
        "consultationFee": doctor.consultation_fee,
        "avgConsultationMinutes": doctor.avg_consultation_minutes,
        "bio": doctor.bio,
        "status": doctor.status,
        "clinicDays": derived_days,
        "clinicStartTime": start_time,
        "clinicEndTime": end_time,
        "slots": [_serialize_slot(s) for s in sorted_slots],
        "upcomingUnavailabilities": [
            _serialize_unavailability(u) for u in upcoming_unavails
        ],
        "todayAvailability": today_avail,
        "doctorSharePath": share_path,
        "doctorShareUrl": share_url,
        "doctorAccountId": str(doctor.doctor_account_id) if doctor.doctor_account_id else None,
        "portalLinkStatus": doctor.portal_link_status or "not_invited",
        "portalAccountStatus": doctor.doctor_account.status if doctor.doctor_account else None,
        "invitedAt": _iso(doctor.invited_at),
        "inviteRespondedAt": _iso(doctor.invite_responded_at),
        "createdAt": _iso(doctor.created_at),
        "updatedAt": _iso(doctor.updated_at),
    }


def _set_clinic_cookies(
    response: Response,
    *,
    request: Request,
    raw_token: str,
    csrf_token: str,
    remember_me: bool,
) -> None:
    secure = is_secure_request(request)
    max_age = (
        settings.session_remember_me_days * 86400
        if remember_me
        else settings.session_absolute_timeout_hours * 3600
    )
    response.set_cookie(
        key=CLINIC_SESSION_COOKIE,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=CLINIC_CSRF_COOKIE,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_clinic_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=CLINIC_SESSION_COOKIE,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=CLINIC_CSRF_COOKIE,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


def require_clinic_session(
    request: Request,
    db: Session = Depends(get_db),
) -> ClinicAuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(CLINIC_SESSION_COOKIE)
    if not raw_token:
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic authentication required.", "code": "CLINIC_UNAUTHENTICATED"},
        )

    token_hash = hash_session_token(raw_token)
    session = db.scalar(
        select(ClinicSession)
        .options(joinedload(ClinicSession.clinic), joinedload(ClinicSession.branch))
        .where(ClinicSession.session_token_hash == token_hash)
    )
    if session is None or session.status != "active" or session.revoked_at is not None:
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic session is invalid or expired.", "code": "CLINIC_SESSION_INVALID"},
        )

    now = utcnow()
    if _ensure_tz(session.expires_at) <= now:
        session.status = "expired"
        db.commit()
        raise HTTPException(
            status_code=401,
            detail={"error": "Clinic session has expired. Please sign in again.", "code": "CLINIC_SESSION_EXPIRED"},
        )

    clinic = session.clinic
    if clinic is None or clinic.status != "active":
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic account is not active.", "code": "CLINIC_INACTIVE"},
        )

    branch: ClinicBranch | None = None
    if session.branch_id is not None:
        branch = session.branch
        if branch is None or branch.status != "active" or not branch.login_enabled:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "This individual clinic login is inactive or disabled.",
                    "code": "BRANCH_LOGIN_DISABLED",
                },
            )

    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(CLINIC_CSRF_COOKIE)
        if (
            not constant_time_equals(csrf_header, session.csrf_token)
            or not constant_time_equals(csrf_cookie, session.csrf_token)
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )

    session.last_activity_at = now
    db.commit()
    return ClinicAuthContext(clinic=clinic, session=session, metadata=metadata, branch=branch)


def _require_group_admin(ctx: ClinicAuthContext) -> None:
    if ctx.clinic.clinic_type != "group":
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Multi-branch management is only available for Group clinic accounts.",
                "code": "GROUP_CLINIC_REQUIRED",
            },
        )
    if ctx.is_branch_scoped:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Only the Group Clinic administrator can perform this action.",
                "code": "GROUP_ADMIN_REQUIRED",
            },
        )


def _clean_optional_str(val: str | None) -> str | None:
    if val is None:
        return None
    trimmed = val.strip()
    return trimmed or None


def _clean_optional_phone(raw: str | None) -> str | None:
    val = _clean_optional_str(raw)
    if not val:
        return None
    return normalize_phone(val)


def _clean_branch_code(raw: str | None) -> str | None:
    val = _clean_optional_str(raw)
    if not val:
        return None
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", val).strip("-").upper()
    return cleaned[:64] or None


def _validate_branch_code(raw: str | None) -> str | None:
    val = _clean_optional_str(raw)
    if not val:
        return None
    cleaned = _clean_branch_code(val)
    if not cleaned or len(cleaned) < 2:
        raise ValueError(
            "Branch code must contain at least 2 letters or numbers (e.g., BEN-IND)."
        )
    return cleaned


def _parse_uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} identifier.", "code": "INVALID_ID"},
        )


def _resolve_branch_for_clinic(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch_id_raw: str | None,
) -> uuid.UUID | None:
    cleaned = _clean_optional_str(branch_id_raw)
    if not cleaned:
        return None
    branch_uuid = _parse_uuid(cleaned, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(
            ClinicBranch.id == branch_uuid,
            ClinicBranch.clinic_id == clinic.id,
        )
    )
    if branch is None:
        raise HTTPException(
            status_code=400,
            detail={"error": "Selected branch does not belong to this clinic.", "code": "BRANCH_NOT_FOUND"},
        )
    return branch.id


# ---------------------------------------------------------------------------
# Clinic Portal Authentication
# ---------------------------------------------------------------------------


@router.post("/auth/login")
def clinic_login(
    payload: ClinicLoginPayload,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> dict:
    metadata = extract_client_metadata(request)
    try:
        result = authenticate_clinic(
            db,
            identifier=payload.identifier,
            password=payload.password,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except ClinicAuthError as exc:
        detail: dict = {"error": exc.message, "code": exc.code}
        if exc.locked_until:
            detail["lockedUntil"] = exc.locked_until
        if exc.retry_after_seconds is not None:
            detail["retryAfterSeconds"] = exc.retry_after_seconds
        raise HTTPException(status_code=exc.status_code, detail=detail)

    _set_clinic_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )

    branch_id_str = str(result.branch.id) if result.branch is not None else None
    return {
        "clinic": _serialize_clinic(result.clinic),
        "sessionScope": "branch" if result.branch is not None else "clinic",
        "branch": _serialize_branch(result.branch) if result.branch is not None else None,
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "sessionExpiresAt": _iso(result.session.expires_at),
        "shareUrl": _build_share_url(request, result.clinic.slug, branch_id_str),
        "message": "Signed in to Clinic Portal.",
    }


@router.get("/auth/me")
def get_clinic_me(
    request: Request,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.branch is not None:
        branch_id = ctx.branch.id
        doctor_total = db.scalar(
            select(func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id)))
            .join(ClinicDoctor, ClinicDoctor.id == ClinicDoctorBranchMapping.doctor_id)
            .where(
                ClinicDoctor.clinic_id == ctx.clinic.id,
                ClinicDoctorBranchMapping.branch_id == branch_id,
            )
        ) or 0
        doctor_active = db.scalar(
            select(func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id)))
            .join(ClinicDoctor, ClinicDoctor.id == ClinicDoctorBranchMapping.doctor_id)
            .where(
                ClinicDoctor.clinic_id == ctx.clinic.id,
                ClinicDoctor.status == "active",
                ClinicDoctorBranchMapping.branch_id == branch_id,
                ClinicDoctorBranchMapping.status == "active",
            )
        ) or 0
        branch_total = 1
        branch_active = 1 if ctx.branch.status == "active" else 0
        share_url = _build_share_url(request, ctx.clinic.slug, str(branch_id))
        branch_payload = _serialize_branch(
            ctx.branch, doctor_count=int(doctor_total), clinic=ctx.clinic
        )
    else:
        doctor_total = db.scalar(
            select(func.count(ClinicDoctor.id)).where(ClinicDoctor.clinic_id == ctx.clinic.id)
        ) or 0
        doctor_active = db.scalar(
            select(func.count(ClinicDoctor.id)).where(
                ClinicDoctor.clinic_id == ctx.clinic.id,
                ClinicDoctor.status == "active",
            )
        ) or 0
        branch_total = db.scalar(
            select(func.count(ClinicBranch.id)).where(ClinicBranch.clinic_id == ctx.clinic.id)
        ) or 0
        branch_active = db.scalar(
            select(func.count(ClinicBranch.id)).where(
                ClinicBranch.clinic_id == ctx.clinic.id,
                ClinicBranch.status == "active",
            )
        ) or 0
        share_url = _build_share_url(request, ctx.clinic.slug)
        branch_payload = None

    return {
        "clinic": _serialize_clinic(ctx.clinic),
        "sessionScope": "branch" if ctx.branch is not None else "clinic",
        "branch": branch_payload,
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": _iso(ctx.session.expires_at),
        "shareUrl": share_url,
        "quotaUsage": get_clinic_quota_usage(db, ctx.clinic),
        "stats": {
            "doctorCount": int(doctor_total),
            "activeDoctorCount": int(doctor_active),
            "branchCount": int(branch_total),
            "activeBranchCount": int(branch_active),
        },
    }


class ClinicTopupRequestInput(BaseModel):
    channel: Literal["sms", "email"]
    topupPackId: str | None = Field(default=None, max_length=64)
    quantity: int | None = Field(default=None, ge=1, le=10000000)
    usageMonth: str | None = Field(default=None, max_length=7)
    note: str | None = Field(default=None, max_length=1000)


@router.get("/quota-usage")
def get_clinic_portal_quota_usage(
    month: str | None = Query(default=None, max_length=7),
    topupStatus: str | None = Query(default=None, max_length=16),
    topupChannel: str | None = Query(default=None, max_length=16),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_clinic_quota_usage(
        db,
        ctx.clinic,
        usage_month=month,
        topup_status=topupStatus,
        topup_channel=topupChannel,
    )


@router.post("/quota-usage/topup-request", status_code=201)
def request_clinic_portal_quota_topup(
    payload: ClinicTopupRequestInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.branch is not None:
        raise HTTPException(
            status_code=403,
            detail={
                "error": (
                    "Messaging quota is shared across the clinic group. "
                    "Please sign in with the main clinic login to request SMS or Email top-ups."
                ),
                "code": "MAIN_CLINIC_LOGIN_REQUIRED",
            },
        )
    return create_clinic_topup_request(
        db,
        clinic=ctx.clinic,
        branch=ctx.branch,
        channel=payload.channel,
        usage_month=payload.usageMonth,
        topup_pack_id=payload.topupPackId,
        quantity=payload.quantity,
        note=payload.note,
    )


def _format_comm_event_label(template_key: str | None) -> str:
    if not template_key or not template_key.strip():
        return "Notification"
    cleaned = template_key.strip().replace("_", " ").replace("-", " ")
    return " ".join(word.capitalize() for word in cleaned.split())


def _parse_clinic_log_dt(raw: str | None, field_name: str, *, end_of_day: bool = False) -> datetime | None:
    if not raw or not raw.strip():
        return None
    cleaned = raw.strip()
    try:
        if len(cleaned) == 10 and cleaned[4] == "-" and cleaned[7] == "-":
            y, m, d = (int(p) for p in cleaned.split("-"))
            dt_ist = datetime(
                y,
                m,
                d,
                23 if end_of_day else 0,
                59 if end_of_day else 0,
                59 if end_of_day else 0,
                tzinfo=QUOTA_IST,
            )
            return dt_ist.astimezone(timezone.utc)
        if cleaned.endswith("Z"):
            cleaned = cleaned[:-1] + "+00:00"
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid datetime for {field_name}.", "code": "VALIDATION_ERROR"},
        )


def _serialize_clinic_comm_log(row: CommunicationLog) -> dict:
    return {
        "id": str(row.id),
        "channel": row.channel,
        "recipient": row.recipient,
        "ownerName": row.owner_name,
        "ownerType": row.owner_type,
        "templateKey": row.template_key or "",
        "eventLabel": _format_comm_event_label(row.template_key),
        "subject": row.subject or "",
        "messagePreview": row.message_preview or "",
        "status": row.status,
        "errorMessage": row.error_message or "",
        "createdAt": _iso(row.created_at),
    }


@router.get("/communication-logs")
def list_clinic_portal_communication_logs(
    channel: Literal["all", "sms", "email"] = Query(default="all"),
    status: Literal["all", "sent", "failed", "queued"] = Query(default="all"),
    month: str | None = Query(default=None, max_length=7),
    dateFrom: str | None = Query(default=None),
    dateTo: str | None = Query(default=None),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=20, ge=1, le=100),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    dt_from = _parse_clinic_log_dt(dateFrom, "dateFrom", end_of_day=False)
    dt_to = _parse_clinic_log_dt(dateTo, "dateTo", end_of_day=True)

    if month and month.strip() and dt_from is None and dt_to is None:
        parsed_month = parse_usage_month(month)
        y_str, m_str = parsed_month.split("-", 1)
        year_i, month_i = int(y_str), int(m_str)
        start_ist = datetime(year_i, month_i, 1, 0, 0, 0, tzinfo=QUOTA_IST)
        if month_i == 12:
            end_ist = datetime(year_i + 1, 1, 1, 0, 0, 0, tzinfo=QUOTA_IST)
        else:
            end_ist = datetime(year_i, month_i + 1, 1, 0, 0, 0, tzinfo=QUOTA_IST)
        dt_from = start_ist.astimezone(timezone.utc)
        dt_to = end_ist.astimezone(timezone.utc) - timedelta(microseconds=1)

    base_query = db.query(CommunicationLog).filter(CommunicationLog.clinic_id == ctx.clinic.id)
    if dt_from is not None:
        base_query = base_query.filter(CommunicationLog.created_at >= dt_from)
    if dt_to is not None:
        base_query = base_query.filter(CommunicationLog.created_at <= dt_to)

    total_sms = base_query.filter(CommunicationLog.channel == "sms").count()
    total_email = base_query.filter(CommunicationLog.channel == "email").count()
    total_sent = base_query.filter(CommunicationLog.status == "sent").count()
    total_failed = base_query.filter(CommunicationLog.status == "failed").count()

    query = base_query
    if channel != "all":
        query = query.filter(CommunicationLog.channel == channel)
    if status != "all":
        query = query.filter(CommunicationLog.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.filter(
            or_(
                CommunicationLog.recipient.ilike(like),
                CommunicationLog.owner_name.ilike(like),
                CommunicationLog.template_key.ilike(like),
                CommunicationLog.subject.ilike(like),
                CommunicationLog.message_preview.ilike(like),
            )
        )

    total = query.count()
    items = (
        query.order_by(CommunicationLog.created_at.desc())
        .offset((page - 1) * pageSize)
        .limit(pageSize)
        .all()
    )

    return {
        "items": [_serialize_clinic_comm_log(row) for row in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": total_sms + total_email,
            "totalSent": total_sent,
            "totalFailed": total_failed,
            "totalSms": total_sms,
            "totalEmail": total_email,
        },
    }


@router.post("/auth/logout")
def clinic_logout(
    request: Request,
    response: Response,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    ctx.session.status = "revoked"
    ctx.session.revoked_at = utcnow()
    db.commit()
    _clear_clinic_cookies(response, request)
    return {"message": "Signed out from Clinic Portal."}


@router.get("/dashboard")
def get_clinic_portal_dashboard(
    branchId: str | None = Query(default=None, max_length=64),
    capacityPeriod: str = Query(default="week", max_length=16),
    capacityStartDate: str | None = Query(default=None, max_length=16),
    capacityEndDate: str | None = Query(default=None, max_length=16),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_clinic_dashboard(
        db,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        branch_id_raw=branchId,
        capacity_period_raw=capacityPeriod,
        capacity_start_date_raw=capacityStartDate,
        capacity_end_date_raw=capacityEndDate,
    )


@router.patch("/profile")
@router.put("/profile")
def update_clinic_profile(
    payload: ClinicProfileUpdateInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    fields_set = payload.model_fields_set
    updated_prefix = False
    updated_summary = False
    updated_early_buffer = False
    updated_kiosk_reset = False

    clean_prefix: str | None = None
    if "tokenPrefix" in fields_set:
        try:
            clean_prefix = normalize_token_prefix(
                payload.tokenPrefix,
                field_label="Branch token prefix" if ctx.branch is not None else "Clinic token prefix",
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail={"error": str(exc), "code": "INVALID_TOKEN_PREFIX"},
            )
        updated_prefix = True

    if "dailySummaryEnabled" in fields_set and payload.dailySummaryEnabled is not None:
        updated_summary = True
    if "dailySummaryHourIst" in fields_set:
        updated_summary = True
    if "earlyQueueStartBufferMinutes" in fields_set:
        if ctx.branch is not None:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "Only clinic administrators can update the early queue start buffer.",
                    "code": "CLINIC_ADMIN_ONLY",
                },
            )
        updated_early_buffer = True
    if "kioskSuccessResetSeconds" in fields_set or "kioskErrorResetSeconds" in fields_set:
        updated_kiosk_reset = True

    if ctx.branch is not None:
        if updated_prefix:
            ctx.branch.token_prefix = clean_prefix
        if "dailySummaryEnabled" in fields_set and payload.dailySummaryEnabled is not None:
            ctx.branch.daily_summary_enabled = bool(payload.dailySummaryEnabled)
        if "dailySummaryHourIst" in fields_set:
            ctx.branch.daily_summary_hour_ist = payload.dailySummaryHourIst
        if "kioskSuccessResetSeconds" in fields_set:
            ctx.branch.kiosk_success_reset_seconds = (
                None
                if payload.kioskSuccessResetSeconds is None
                else int(payload.kioskSuccessResetSeconds)
            )
        if "kioskErrorResetSeconds" in fields_set:
            ctx.branch.kiosk_error_reset_seconds = (
                None
                if payload.kioskErrorResetSeconds is None
                else int(payload.kioskErrorResetSeconds)
            )
        ctx.branch.updated_at = utcnow()
        db.commit()
        db.refresh(ctx.branch)
        branch_updated_count = sum([updated_prefix, updated_summary, updated_kiosk_reset])
        if branch_updated_count == 1 and updated_kiosk_reset:
            if (
                ctx.branch.kiosk_success_reset_seconds is None
                and ctx.branch.kiosk_error_reset_seconds is None
            ):
                msg = "Branch Check-In Kiosk wait times reset to clinic default."
            else:
                msg = "Branch Check-In Kiosk auto-reset wait times updated."
        elif branch_updated_count == 1 and updated_summary:
            msg = "Daily summary preferences updated."
        elif branch_updated_count == 1 and updated_prefix:
            msg = "Branch token prefix updated."
        else:
            msg = "Branch settings updated."
        return {
            "clinic": _serialize_clinic(ctx.clinic),
            "branch": _serialize_branch(ctx.branch, clinic=ctx.clinic),
            "message": msg,
        }

    if updated_prefix:
        ctx.clinic.token_prefix = clean_prefix
    if "dailySummaryEnabled" in fields_set and payload.dailySummaryEnabled is not None:
        ctx.clinic.daily_summary_enabled = bool(payload.dailySummaryEnabled)
    if "dailySummaryHourIst" in fields_set:
        ctx.clinic.daily_summary_hour_ist = payload.dailySummaryHourIst
    if updated_early_buffer:
        ctx.clinic.early_queue_start_buffer_minutes = (
            EARLY_QUEUE_START_BUFFER_MINUTES
            if payload.earlyQueueStartBufferMinutes is None
            else int(payload.earlyQueueStartBufferMinutes)
        )
    if "kioskSuccessResetSeconds" in fields_set:
        ctx.clinic.kiosk_success_reset_seconds = (
            DEFAULT_KIOSK_SUCCESS_RESET_SECONDS
            if payload.kioskSuccessResetSeconds is None
            else int(payload.kioskSuccessResetSeconds)
        )
    if "kioskErrorResetSeconds" in fields_set:
        ctx.clinic.kiosk_error_reset_seconds = (
            DEFAULT_KIOSK_ERROR_RESET_SECONDS
            if payload.kioskErrorResetSeconds is None
            else int(payload.kioskErrorResetSeconds)
        )
    ctx.clinic.updated_at = utcnow()
    db.commit()
    db.refresh(ctx.clinic)
    updated_count = sum([updated_prefix, updated_summary, updated_early_buffer, updated_kiosk_reset])
    if updated_count == 1 and updated_kiosk_reset:
        msg = "Check-In Kiosk auto-reset wait times updated."
    elif updated_count == 1 and updated_early_buffer:
        msg = "Early queue start buffer updated."
    elif updated_count == 1 and updated_summary:
        msg = "Daily summary preferences updated."
    elif updated_count == 1 and updated_prefix:
        msg = "Clinic token prefix updated."
    else:
        msg = "Clinic settings updated."
    return {
        "clinic": _serialize_clinic(ctx.clinic),
        "branch": None,
        "message": msg,
    }


# ---------------------------------------------------------------------------
# OPD Rooms Management (Clinic & Branch Scoped)
# ---------------------------------------------------------------------------


def _resolve_room_branch_id(
    db: Session,
    *,
    ctx: ClinicAuthContext,
    branch_id_raw: str | None,
) -> uuid.UUID | None:
    if ctx.branch is not None:
        return ctx.branch.id
    if ctx.clinic.clinic_type == "group":
        if branch_id_raw and branch_id_raw.strip():
            b_uuid = _parse_uuid(branch_id_raw, "branch")
            branch = db.scalar(
                select(ClinicBranch).where(
                    ClinicBranch.id == b_uuid,
                    ClinicBranch.clinic_id == ctx.clinic.id,
                )
            )
            if branch is None:
                raise HTTPException(
                    status_code=404,
                    detail={"error": "Selected clinic branch was not found.", "code": "BRANCH_NOT_FOUND"},
                )
            return branch.id
        primary = db.scalar(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == ctx.clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
        )
        if primary is None:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Add a clinic branch before creating OPD rooms for a Group clinic.",
                    "code": "BRANCH_REQUIRED",
                },
            )
        return primary.id
    return None


def _derive_base_room_code(room_name: str) -> str:
    return derive_base_room_code(room_name)


def _generate_unique_room_code(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    room_name: str,
    exclude_room_id: uuid.UUID | None = None,
) -> str:
    stmt = select(ClinicOpdRoom.room_code).where(
        ClinicOpdRoom.clinic_id == clinic_id,
        ClinicOpdRoom.room_code.is_not(None),
    )
    if branch_id is not None:
        stmt = stmt.where(ClinicOpdRoom.branch_id == branch_id)
    else:
        stmt = stmt.where(ClinicOpdRoom.branch_id.is_(None))
    if exclude_room_id is not None:
        stmt = stmt.where(ClinicOpdRoom.id != exclude_room_id)

    existing_codes = {
        code.strip().upper()
        for code in db.scalars(stmt).all()
        if code and code.strip()
    }
    return pick_unique_room_code(room_name, existing_codes)


def _check_duplicate_room_name(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    room_name: str,
    exclude_room_id: uuid.UUID | None = None,
) -> None:
    stmt = select(ClinicOpdRoom).where(
        ClinicOpdRoom.clinic_id == clinic_id,
        func.lower(ClinicOpdRoom.room_name) == room_name.strip().lower(),
    )
    if branch_id is not None:
        stmt = stmt.where(ClinicOpdRoom.branch_id == branch_id)
    else:
        stmt = stmt.where(ClinicOpdRoom.branch_id.is_(None))
    if exclude_room_id is not None:
        stmt = stmt.where(ClinicOpdRoom.id != exclude_room_id)
    if db.scalar(stmt) is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"An OPD room named '{room_name.strip()}' already exists in this clinic.",
                "code": "DUPLICATE_ROOM_NAME",
            },
        )


def _check_duplicate_room_code(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    room_code: str,
    exclude_room_id: uuid.UUID | None = None,
) -> None:
    normalized = room_code.strip().upper()
    stmt = select(ClinicOpdRoom).where(
        ClinicOpdRoom.clinic_id == clinic_id,
        func.upper(func.trim(ClinicOpdRoom.room_code)) == normalized,
    )
    if branch_id is not None:
        stmt = stmt.where(ClinicOpdRoom.branch_id == branch_id)
    else:
        stmt = stmt.where(ClinicOpdRoom.branch_id.is_(None))
    if exclude_room_id is not None:
        stmt = stmt.where(ClinicOpdRoom.id != exclude_room_id)
    if db.scalar(stmt) is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"Room prefix '{normalized}' is already used by another OPD room in this clinic.",
                "code": "DUPLICATE_ROOM_CODE",
            },
        )


@router.get("/rooms")
def list_clinic_opd_rooms(
    branchId: str | None = Query(default=None, max_length=64),
    status: Literal["active", "inactive"] | None = Query(default=None),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    stmt = (
        select(ClinicOpdRoom)
        .options(joinedload(ClinicOpdRoom.branch))
        .where(ClinicOpdRoom.clinic_id == ctx.clinic.id)
        .order_by(ClinicOpdRoom.status.asc(), ClinicOpdRoom.room_name.asc())
    )
    if ctx.branch is not None:
        stmt = stmt.where(ClinicOpdRoom.branch_id == ctx.branch.id)
    elif branchId and branchId.strip() and branchId.strip().lower() != "all":
        b_uuid = _parse_uuid(branchId, "branch")
        stmt = stmt.where(ClinicOpdRoom.branch_id == b_uuid)

    all_rooms = list(db.scalars(stmt).all())
    total_count = len(all_rooms)
    active_count = sum(1 for r in all_rooms if r.status == "active")
    filtered = [r for r in all_rooms if r.status == status] if status else all_rooms
    return {
        "rooms": [_serialize_opd_room(r) for r in filtered],
        "totalCount": total_count,
        "activeCount": active_count,
    }


@router.post("/rooms", status_code=201)
def create_clinic_opd_room(
    payload: OpdRoomInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    room_name = payload.roomName.strip()
    if len(room_name) < 1:
        raise HTTPException(
            status_code=400,
            detail={"error": "Room name is required.", "code": "VALIDATION_ERROR"},
        )
    branch_id = _resolve_room_branch_id(db, ctx=ctx, branch_id_raw=payload.branchId)
    _check_duplicate_room_name(
        db,
        clinic_id=ctx.clinic.id,
        branch_id=branch_id,
        room_name=room_name,
    )
    try:
        room_code = normalize_room_code(payload.roomCode)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_ROOM_CODE"},
        ) from exc

    if room_code:
        _check_duplicate_room_code(
            db,
            clinic_id=ctx.clinic.id,
            branch_id=branch_id,
            room_code=room_code,
        )
    else:
        room_code = _generate_unique_room_code(
            db,
            clinic_id=ctx.clinic.id,
            branch_id=branch_id,
            room_name=room_name,
        )

    room = ClinicOpdRoom(
        clinic_id=ctx.clinic.id,
        branch_id=branch_id,
        room_name=room_name[:80],
        room_code=room_code,
        floor_or_wing=_clean_optional_str(payload.floorOrWing),
        notes=_clean_optional_str(payload.notes),
        status=payload.status,
    )
    db.add(room)
    db.commit()
    created = db.scalar(
        select(ClinicOpdRoom)
        .options(joinedload(ClinicOpdRoom.branch))
        .where(ClinicOpdRoom.id == room.id)
    )
    return {"room": _serialize_opd_room(created or room)}


@router.put("/rooms/{room_id}")
@router.patch("/rooms/{room_id}")
def update_clinic_opd_room(
    room_id: str,
    payload: OpdRoomInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    r_uuid = _parse_uuid(room_id, "room")
    room = db.scalar(
        select(ClinicOpdRoom)
        .options(joinedload(ClinicOpdRoom.branch))
        .where(ClinicOpdRoom.id == r_uuid, ClinicOpdRoom.clinic_id == ctx.clinic.id)
    )
    if room is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "OPD room not found.", "code": "ROOM_NOT_FOUND"},
        )
    if ctx.branch is not None and room.branch_id != ctx.branch.id:
        raise HTTPException(
            status_code=403,
            detail={"error": "You can only manage OPD rooms for your own clinic branch.", "code": "BRANCH_SCOPE_FORBIDDEN"},
        )

    room_name = payload.roomName.strip()
    if len(room_name) < 1:
        raise HTTPException(
            status_code=400,
            detail={"error": "Room name is required.", "code": "VALIDATION_ERROR"},
        )

    target_branch_id = room.branch_id
    if ctx.branch is None and ctx.clinic.clinic_type == "group" and payload.branchId:
        target_branch_id = _resolve_room_branch_id(db, ctx=ctx, branch_id_raw=payload.branchId)

    _check_duplicate_room_name(
        db,
        clinic_id=ctx.clinic.id,
        branch_id=target_branch_id,
        room_name=room_name,
        exclude_room_id=room.id,
    )
    try:
        room_code = normalize_room_code(payload.roomCode)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_ROOM_CODE"},
        ) from exc

    if room_code:
        _check_duplicate_room_code(
            db,
            clinic_id=ctx.clinic.id,
            branch_id=target_branch_id,
            room_code=room_code,
            exclude_room_id=room.id,
        )
    else:
        room_code = _generate_unique_room_code(
            db,
            clinic_id=ctx.clinic.id,
            branch_id=target_branch_id,
            room_name=room_name,
            exclude_room_id=room.id,
        )

    room.room_name = room_name[:80]
    room.room_code = room_code
    room.floor_or_wing = _clean_optional_str(payload.floorOrWing)
    room.notes = _clean_optional_str(payload.notes)
    room.branch_id = target_branch_id
    room.status = payload.status
    room.updated_at = utcnow()
    db.commit()
    updated = db.scalar(
        select(ClinicOpdRoom)
        .options(joinedload(ClinicOpdRoom.branch))
        .where(ClinicOpdRoom.id == room.id)
        .execution_options(populate_existing=True)
    )
    return {"room": _serialize_opd_room(updated or room)}


@router.patch("/rooms/{room_id}/status")
def update_clinic_opd_room_status(
    room_id: str,
    payload: OpdRoomStatusInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    r_uuid = _parse_uuid(room_id, "room")
    room = db.scalar(
        select(ClinicOpdRoom)
        .options(joinedload(ClinicOpdRoom.branch))
        .where(ClinicOpdRoom.id == r_uuid, ClinicOpdRoom.clinic_id == ctx.clinic.id)
    )
    if room is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "OPD room not found.", "code": "ROOM_NOT_FOUND"},
        )
    if ctx.branch is not None and room.branch_id != ctx.branch.id:
        raise HTTPException(
            status_code=403,
            detail={"error": "You can only manage OPD rooms for your own clinic branch.", "code": "BRANCH_SCOPE_FORBIDDEN"},
        )
    room.status = payload.status
    room.updated_at = utcnow()
    db.commit()
    db.refresh(room)
    return {"room": _serialize_opd_room(room)}


# ---------------------------------------------------------------------------
# Reports & Analytics
# ---------------------------------------------------------------------------


@router.get("/reports/opd")
def get_clinic_opd_report(
    preset: str | None = Query(default=None, max_length=32),
    startDate: str | None = Query(default=None, max_length=16),
    endDate: str | None = Query(default=None, max_length=16),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_opd_report(
        db,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        branch_id_raw=branchId,
        doctor_id_raw=doctorId,
        booking_source_raw=bookingSource,
    )


@router.get("/reports/wait-time")
def get_clinic_wait_time_report(
    preset: str | None = Query(default=None, max_length=32),
    startDate: str | None = Query(default=None, max_length=16),
    endDate: str | None = Query(default=None, max_length=16),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_wait_time_report(
        db,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        branch_id_raw=branchId,
        doctor_id_raw=doctorId,
        booking_source_raw=bookingSource,
    )


@router.get("/reports/doctors")
def get_clinic_doctor_performance_report(
    preset: str | None = Query(default=None, max_length=32),
    startDate: str | None = Query(default=None, max_length=16),
    endDate: str | None = Query(default=None, max_length=16),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_doctor_performance_report(
        db,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        branch_id_raw=branchId,
        doctor_id_raw=doctorId,
        booking_source_raw=bookingSource,
    )


@router.get("/reports/branches")
def get_clinic_branch_comparison_report(
    preset: str | None = Query(default=None, max_length=32),
    startDate: str | None = Query(default=None, max_length=16),
    endDate: str | None = Query(default=None, max_length=16),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_branch_comparison_report(
        db,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        branch_id_raw=branchId,
        doctor_id_raw=doctorId,
        booking_source_raw=bookingSource,
    )


@router.get("/reports/patients")
def get_clinic_patient_insights_report(
    preset: str | None = Query(default=None, max_length=32),
    startDate: str | None = Query(default=None, max_length=16),
    endDate: str | None = Query(default=None, max_length=16),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_patient_insights_report(
        db,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        preset=preset,
        start_date_raw=startDate,
        end_date_raw=endDate,
        branch_id_raw=branchId,
        doctor_id_raw=doctorId,
        booking_source_raw=bookingSource,
    )


@router.get("/reports/{report_type}/export.csv")
def export_clinic_report_csv(
    report_type: Literal["opd", "wait-time", "doctors", "branches", "patients", "rooms"],
    preset: str | None = Query(default=None, max_length=32),
    startDate: str | None = Query(default=None, max_length=16),
    endDate: str | None = Query(default=None, max_length=16),
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> Response:
    common_kwargs = {
        "clinic": ctx.clinic,
        "scoped_branch": ctx.branch,
        "preset": preset,
        "start_date_raw": startDate,
        "end_date_raw": endDate,
        "branch_id_raw": branchId,
        "doctor_id_raw": doctorId,
        "booking_source_raw": bookingSource,
    }
    if report_type == "opd":
        report = get_opd_report(db, **common_kwargs)
        csv_body = export_opd_report_csv(report)
    elif report_type == "rooms":
        report = get_opd_report(db, **common_kwargs)
        csv_body = export_room_utilization_csv(report)
    elif report_type == "wait-time":
        report = get_wait_time_report(db, **common_kwargs)
        csv_body = export_wait_time_report_csv(report)
    elif report_type == "doctors":
        report = get_doctor_performance_report(db, **common_kwargs)
        csv_body = export_doctor_performance_csv(report)
    elif report_type == "branches":
        report = get_branch_comparison_report(db, **common_kwargs)
        csv_body = export_branch_comparison_csv(report)
    else:
        report = get_patient_insights_report(db, **common_kwargs)
        csv_body = export_patient_insights_csv(report)

    f = report["filters"]
    filename = f"digiq-clinic-{report_type}-{f['startDate']}-to-{f['endDate']}.csv"
    return Response(
        content=csv_body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


# ---------------------------------------------------------------------------
# Patient Records
# ---------------------------------------------------------------------------


@router.get("/patients")
def list_clinic_portal_patients(
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    items = query_clinic_patients(
        db,
        clinic=ctx.clinic,
        branch_id=branchId,
        scoped_branch=ctx.branch,
        doctor_id=doctorId,
        search=search,
        include_admin_fields=False,
    )
    total = len(items)
    offset = (page - 1) * pageSize
    return {
        "items": items[offset : offset + pageSize],
        "total": total,
        "page": page,
        "pageSize": pageSize,
    }


@router.get("/patients/export")
def export_clinic_portal_patients_csv(
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> Response:
    items = query_clinic_patients(
        db,
        clinic=ctx.clinic,
        branch_id=branchId,
        scoped_branch=ctx.branch,
        doctor_id=doctorId,
        search=search,
        include_admin_fields=False,
    )
    return build_clinic_patients_csv_response(
        clinic=ctx.clinic,
        items=items,
        include_admin_fields=False,
    )


@router.get("/patients/{patient_key}")
def get_clinic_portal_patient_detail(
    patient_key: str,
    branchId: str | None = Query(default=None, max_length=64),
    doctorId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_clinic_patient_detail(
        db,
        clinic=ctx.clinic,
        patient_key=patient_key,
        branch_id=branchId,
        scoped_branch=ctx.branch,
        doctor_id=doctorId,
        include_sessions=False,
    )


# ---------------------------------------------------------------------------
# Doctors CRUD
# ---------------------------------------------------------------------------


def _doctor_eager_options():
    return (
        joinedload(ClinicDoctor.branch),
        joinedload(ClinicDoctor.clinic),
        joinedload(ClinicDoctor.doctor_account),
        selectinload(ClinicDoctor.branch_mappings).joinedload(ClinicDoctorBranchMapping.branch),
        selectinload(ClinicDoctor.slots).joinedload(ClinicDoctorSlot.room),
        selectinload(ClinicDoctor.unavailabilities),
    )


def _doctor_mapped_to_branch(doctor: ClinicDoctor, branch_id: uuid.UUID) -> bool:
    return any(m.branch_id == branch_id for m in (doctor.branch_mappings or []))


@router.get("/doctors")
def list_clinic_doctors(
    request: Request,
    search: str | None = Query(default=None, max_length=120),
    status: Literal["active", "inactive"] | None = Query(default=None),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    all_doctors = db.scalars(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.clinic_id == ctx.clinic.id)
        .order_by(ClinicDoctor.created_at.desc())
    ).unique().all()

    scope_branch_id: uuid.UUID | None = ctx.branch.id if ctx.branch is not None else None
    if scope_branch_id is not None:
        all_doctors = [d for d in all_doctors if _doctor_mapped_to_branch(d, scope_branch_id)]

    total_count = len(all_doctors)
    active_count = sum(1 for d in all_doctors if d.status == "active")

    filtered = list(all_doctors)
    if status:
        filtered = [d for d in filtered if d.status == status]

    selected_filter_branch_id: uuid.UUID | None = scope_branch_id
    if scope_branch_id is None and branchId:
        if branchId == "unassigned":
            filtered = [d for d in filtered if not (d.branch_mappings or [])]
        else:
            b_uuid = _parse_uuid(branchId, "branch")
            selected_filter_branch_id = b_uuid
            filtered = [d for d in filtered if _doctor_mapped_to_branch(d, b_uuid)]

    if search and search.strip():
        q = search.strip().lower()
        filtered = [
            d
            for d in filtered
            if q in d.full_name.lower()
            or q in format_doctor(d).lower()
            or q in d.specialization.lower()
            or (d.qualification and q in d.qualification.lower())
            or (d.registration_number and q in d.registration_number.lower())
            or (d.branch and q in d.branch.branch_name.lower())
            or any(m.branch and q in m.branch.branch_name.lower() for m in (d.branch_mappings or []))
        ]

    doctor_prefixes = resolve_clinic_doctor_prefixes(db, clinic_id=ctx.clinic.id)
    return {
        "doctors": [
            _serialize_doctor(
                d,
                clinic_slug=ctx.clinic.slug,
                request=request,
                scope_branch_id=selected_filter_branch_id,
                effective_token_prefix=doctor_prefixes.get(d.id),
            )
            for d in filtered
        ],
        "totalCount": total_count,
        "activeCount": active_count,
    }


@router.post("/doctors", status_code=201)
def create_clinic_doctor(
    request: Request,
    payload: DoctorInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.is_branch_scoped:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Only the Group Clinic admin or clinic owner can add doctors.",
                "code": "GROUP_ADMIN_REQUIRED",
            },
        )
    assert_trial_allows_new_doctor(db, ctx.clinic)
    try:
        salutation, full_name = split_and_normalize_doctor_name(
            payload.fullName,
            payload.salutation,
            salutation_provided="salutation" in payload.model_fields_set,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_SALUTATION"},
        )
    specialization = payload.specialization.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor full name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )
    if len(specialization) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Specialization must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    phone = _clean_optional_phone(payload.phone)
    email = normalize_email(payload.email)
    try:
        token_prefix = normalize_token_prefix(payload.tokenPrefix, field_label="Doctor token prefix")
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_TOKEN_PREFIX"},
        )
    if token_prefix:
        dup_doc = db.scalar(
            select(ClinicDoctor).where(
                ClinicDoctor.clinic_id == ctx.clinic.id,
                func.upper(ClinicDoctor.token_prefix) == token_prefix,
            )
        )
        if dup_doc is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Token prefix '{token_prefix}' is already assigned to {format_doctor(dup_doc)}. Choose a different short code.",
                    "code": "DUPLICATE_DOCTOR_TOKEN_PREFIX",
                },
            )
    else:
        existing_prefixes = set(
            resolve_clinic_doctor_prefixes(db, clinic_id=ctx.clinic.id).values()
        )
        token_prefix = generate_unique_doctor_token_prefix(full_name, existing_prefixes)
    scope_branch_id = ctx.branch.id if ctx.branch is not None else None
    branch_id = (
        scope_branch_id
        if scope_branch_id is not None
        else _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)
    )

    doctor = ClinicDoctor(
        clinic_id=ctx.clinic.id,
        branch_id=branch_id,
        salutation=salutation,
        full_name=full_name,
        token_prefix=token_prefix,
        specialization=specialization,
        qualification=_clean_optional_str(payload.qualification),
        registration_number=_clean_optional_str(payload.registrationNumber),
        phone=phone,
        email=email,
        experience_years=payload.experienceYears,
        consultation_fee=payload.consultationFee,
        avg_consultation_minutes=payload.avgConsultationMinutes or 15,
        bio=_clean_optional_str(payload.bio),
        status=payload.status,
    )
    db.add(doctor)
    db.flush()

    if scope_branch_id is not None:
        # Branch-scoped session: map strictly to ctx.branch
        mapping = ClinicDoctorBranchMapping(
            doctor_id=doctor.id,
            branch_id=scope_branch_id,
            status="active",
        )
        db.add(mapping)
        db.flush()
        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=payload.slots if payload.slots is not None else [],
            clinic_days_input=payload.clinicDays,
            start_time_input=payload.clinicStartTime,
            end_time_input=payload.clinicEndTime,
            branch_id=scope_branch_id,
            mapping=mapping,
        )
        doctor.clinic_days = mapping.clinic_days
        doctor.clinic_start_time = mapping.clinic_start_time
        doctor.clinic_end_time = mapping.clinic_end_time
    elif ctx.clinic.clinic_type == "group" and payload.branchMappings is not None:
        _sync_doctor_branch_mappings(
            db,
            doctor=doctor,
            clinic=ctx.clinic,
            mappings_input=payload.branchMappings,
        )
    elif ctx.clinic.clinic_type == "group" and branch_id is not None:
        mapping = ClinicDoctorBranchMapping(
            doctor_id=doctor.id,
            branch_id=branch_id,
            status="active",
        )
        db.add(mapping)
        db.flush()
        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=payload.slots if payload.slots is not None else [],
            clinic_days_input=payload.clinicDays,
            start_time_input=payload.clinicStartTime,
            end_time_input=payload.clinicEndTime,
            branch_id=branch_id,
            mapping=mapping,
        )
        doctor.clinic_days = mapping.clinic_days
        doctor.clinic_start_time = mapping.clinic_start_time
        doctor.clinic_end_time = mapping.clinic_end_time
    else:
        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=payload.slots,
            clinic_days_input=payload.clinicDays,
            start_time_input=payload.clinicStartTime,
            end_time_input=payload.clinicEndTime,
            branch_id=None,
        )
    _check_doctor_cross_clinic_overlaps(
        db,
        doctor=doctor,
        clinic=ctx.clinic,
        confirm_overlaps=payload.confirmOverlaps,
        focus_branch_id=scope_branch_id,
    )
    branch_obj = db.get(ClinicBranch, branch_id) if branch_id else None
    auto_link_doctor_if_active_account(db, clinic_doctor=doctor)
    notify_super_admin_doctor_added(
        db,
        ctx.clinic,
        doctor,
        branch_name=branch_obj.branch_name if branch_obj else None,
    )
    db.commit()

    created = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    doctor_prefixes = resolve_clinic_doctor_prefixes(db, clinic_id=ctx.clinic.id)
    return {
        "doctor": _serialize_doctor(
            created or doctor,
            clinic_slug=ctx.clinic.slug,
            request=request,
            scope_branch_id=scope_branch_id,
            effective_token_prefix=doctor_prefixes.get(doctor.id),
        )
    }


@router.put("/doctors/{doctor_id}")
@router.patch("/doctors/{doctor_id}")
def update_clinic_doctor(
    request: Request,
    doctor_id: str,
    payload: DoctorInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.is_branch_scoped:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Individual clinic logins can only update their own clinic's slots and unavailability.",
                "code": "GROUP_ADMIN_REQUIRED",
            },
        )
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    scope_branch_id = ctx.branch.id if ctx.branch is not None else None
    if scope_branch_id is not None and not _doctor_mapped_to_branch(doctor, scope_branch_id):
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor is not mapped to this clinic.", "code": "DOCTOR_NOT_FOUND"},
        )

    try:
        salutation, full_name = split_and_normalize_doctor_name(
            payload.fullName,
            payload.salutation,
            salutation_provided="salutation" in payload.model_fields_set,
            fallback_salutation=doctor.salutation,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_SALUTATION"},
        )
    specialization = payload.specialization.strip()
    if len(full_name) < 2 or len(specialization) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name and specialization are required.", "code": "VALIDATION_ERROR"},
        )

    try:
        token_prefix = normalize_token_prefix(payload.tokenPrefix, field_label="Doctor token prefix")
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_TOKEN_PREFIX"},
        )
    if token_prefix:
        dup_doc = db.scalar(
            select(ClinicDoctor).where(
                ClinicDoctor.clinic_id == ctx.clinic.id,
                ClinicDoctor.id != doctor.id,
                func.upper(ClinicDoctor.token_prefix) == token_prefix,
            )
        )
        if dup_doc is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Token prefix '{token_prefix}' is already assigned to {format_doctor(dup_doc)}. Choose a different short code.",
                    "code": "DUPLICATE_DOCTOR_TOKEN_PREFIX",
                },
            )
    else:
        existing_prefixes = {
            code
            for doc_id, code in resolve_clinic_doctor_prefixes(db, clinic_id=ctx.clinic.id).items()
            if doc_id != doctor.id
        }
        token_prefix = generate_unique_doctor_token_prefix(full_name, existing_prefixes)

    doctor.salutation = salutation
    doctor.full_name = full_name
    doctor.token_prefix = token_prefix
    doctor.specialization = specialization
    doctor.qualification = _clean_optional_str(payload.qualification)
    doctor.registration_number = _clean_optional_str(payload.registrationNumber)
    doctor.phone = _clean_optional_phone(payload.phone)
    doctor.email = normalize_email(payload.email)
    doctor.experience_years = payload.experienceYears
    doctor.consultation_fee = payload.consultationFee
    doctor.avg_consultation_minutes = payload.avgConsultationMinutes or 15
    doctor.bio = _clean_optional_str(payload.bio)
    doctor.status = payload.status
    doctor.updated_at = utcnow()

    if scope_branch_id is not None:
        # Branch-scoped session only updates its own branch mapping & slots
        mapping = next((m for m in (doctor.branch_mappings or []) if m.branch_id == scope_branch_id), None)
        if mapping is None:
            mapping = ClinicDoctorBranchMapping(
                doctor_id=doctor.id,
                branch_id=scope_branch_id,
                status="active",
            )
            db.add(mapping)
            db.flush()
        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=payload.slots,
            clinic_days_input=payload.clinicDays,
            start_time_input=payload.clinicStartTime,
            end_time_input=payload.clinicEndTime,
            branch_id=scope_branch_id,
            mapping=mapping,
        )
    elif ctx.clinic.clinic_type == "group" and payload.branchMappings is not None:
        _sync_doctor_branch_mappings(
            db,
            doctor=doctor,
            clinic=ctx.clinic,
            mappings_input=payload.branchMappings,
        )
    elif ctx.clinic.clinic_type == "group" and payload.branchId is not None:
        b_uuid = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)
        if b_uuid is not None:
            _sync_doctor_branch_mappings(
                db,
                doctor=doctor,
                clinic=ctx.clinic,
                mappings_input=[
                    DoctorBranchMappingInput(
                        branchId=str(b_uuid),
                        status="active",
                        clinicDays=payload.clinicDays,
                        clinicStartTime=payload.clinicStartTime,
                        clinicEndTime=payload.clinicEndTime,
                        slots=payload.slots or [],
                    )
                ],
            )
    else:
        doctor.branch_id = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)
        _sync_doctor_schedule(
            db,
            doctor=doctor,
            slots_input=payload.slots,
            clinic_days_input=payload.clinicDays,
            start_time_input=payload.clinicStartTime,
            end_time_input=payload.clinicEndTime,
            branch_id=None,
        )
    _check_doctor_cross_clinic_overlaps(
        db,
        doctor=doctor,
        clinic=ctx.clinic,
        confirm_overlaps=payload.confirmOverlaps,
        focus_branch_id=scope_branch_id,
    )
    auto_link_doctor_if_active_account(db, clinic_doctor=doctor)
    db.commit()

    updated = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    doctor_prefixes = resolve_clinic_doctor_prefixes(db, clinic_id=ctx.clinic.id)
    return {
        "doctor": _serialize_doctor(
            updated or doctor,
            clinic_slug=ctx.clinic.slug,
            request=request,
            scope_branch_id=scope_branch_id,
            effective_token_prefix=doctor_prefixes.get(doctor.id),
        )
    }


@router.put("/doctors/{doctor_id}/branches/{branch_id}")
def upsert_doctor_branch_mapping(
    request: Request,
    doctor_id: str,
    branch_id: str,
    payload: DoctorBranchMappingInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    b_uuid = _parse_uuid(branch_id, "branch")
    if ctx.branch is not None and ctx.branch.id != b_uuid:
        raise HTTPException(
            status_code=403,
            detail={"error": "You can only update schedules for your own clinic.", "code": "BRANCH_SCOPE_FORBIDDEN"},
        )
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic branch not found.", "code": "BRANCH_NOT_FOUND"},
        )
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    mapping = next((m for m in (doctor.branch_mappings or []) if m.branch_id == b_uuid), None)
    if mapping is None:
        if ctx.is_branch_scoped:
            raise HTTPException(
                status_code=403,
                detail={"error": "Only the Group Clinic administrator can map doctors to clinics.", "code": "GROUP_ADMIN_REQUIRED"},
            )
        mapping = ClinicDoctorBranchMapping(
            doctor_id=doctor.id,
            branch_id=b_uuid,
            status=payload.status,
        )
        db.add(mapping)
        db.flush()
    else:
        mapping.status = payload.status
        mapping.updated_at = utcnow()

    _sync_doctor_schedule(
        db,
        doctor=doctor,
        slots_input=payload.slots,
        clinic_days_input=payload.clinicDays,
        start_time_input=payload.clinicStartTime,
        end_time_input=payload.clinicEndTime,
        branch_id=b_uuid,
        mapping=mapping,
    )
    _check_doctor_cross_clinic_overlaps(
        db,
        doctor=doctor,
        clinic=ctx.clinic,
        confirm_overlaps=payload.confirmOverlaps,
        focus_branch_id=b_uuid,
    )
    if doctor.branch_id is None:
        doctor.branch_id = b_uuid
    doctor.updated_at = utcnow()
    db.commit()

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "doctor": _serialize_doctor(
            refreshed or doctor,
            clinic_slug=ctx.clinic.slug,
            request=request,
            scope_branch_id=ctx.branch.id if ctx.branch is not None else None,
        )
    }


@router.delete("/doctors/{doctor_id}/branches/{branch_id}")
def remove_doctor_branch_mapping(
    request: Request,
    doctor_id: str,
    branch_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_admin(ctx)
    d_uuid = _parse_uuid(doctor_id, "doctor")
    b_uuid = _parse_uuid(branch_id, "branch")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    mapping = next((m for m in (doctor.branch_mappings or []) if m.branch_id == b_uuid), None)
    if mapping is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor mapping for this clinic was not found.", "code": "MAPPING_NOT_FOUND"},
        )
    for slot in list(doctor.slots or []):
        if slot.branch_id == b_uuid:
            db.delete(slot)
    for unavail in list(doctor.unavailabilities or []):
        if unavail.branch_id == b_uuid:
            db.delete(unavail)
    db.delete(mapping)
    remaining = [m.branch_id for m in (doctor.branch_mappings or []) if m.branch_id != b_uuid]
    doctor.branch_id = remaining[0] if remaining else None
    doctor.updated_at = utcnow()
    db.commit()

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "deleted": True,
        "doctor": _serialize_doctor(refreshed or doctor, clinic_slug=ctx.clinic.slug, request=request),
    }


@router.post("/doctors/{doctor_id}/invite")
def invite_clinic_doctor_portal(
    request: Request,
    doctor_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.is_branch_scoped:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Only the clinic administrator can invite doctors to the Doctor Portal.",
                "code": "GROUP_ADMIN_REQUIRED",
            },
        )
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    setup_url_base, login_url_base = build_doctor_portal_urls(request)
    try:
        invite_result = invite_doctor_to_portal(
            db,
            clinic_doctor=doctor,
            setup_url_base=setup_url_base,
            login_url_base=login_url_base,
            inviter_name=ctx.clinic.clinic_name,
        )
    except DoctorAuthError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"error": exc.message, "code": exc.code},
        )

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "doctor": _serialize_doctor(refreshed or doctor, clinic_slug=ctx.clinic.slug, request=request),
        **invite_result,
    }


@router.patch("/doctors/{doctor_id}/status")
def update_clinic_doctor_status(
    request: Request,
    doctor_id: str,
    payload: DoctorStatusInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.is_branch_scoped:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Only the clinic administrator can change a doctor's active status.",
                "code": "GROUP_ADMIN_REQUIRED",
            },
        )
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    prev_status = doctor.status
    doctor.status = payload.status
    doctor.updated_at = utcnow()
    db.commit()

    if prev_status != payload.status:
        display_name = format_doctor(doctor)
        enqueue_template_notifications(
            [
                {
                    "template_key": "doctor_status_changed",
                    "owner_type": "doctor",
                    "owner_name": display_name,
                    "to_email": doctor.email,
                    "to_phone": doctor.phone,
                    "variables": {
                        "doctor_name": display_name,
                        "clinic_name": ctx.clinic.clinic_name,
                        "status_label": "Active" if doctor.status == "active" else "Inactive",
                        "login_url": build_portal_url("/doctor-login"),
                    },
                }
            ]
        )

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "doctor": _serialize_doctor(refreshed or doctor, clinic_slug=ctx.clinic.slug, request=request),
    }


@router.delete("/doctors/{doctor_id}")
def delete_clinic_doctor(
    doctor_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
) -> dict:
    raise HTTPException(
        status_code=405,
        detail={
            "error": "Doctors cannot be permanently deleted. Mark the doctor as inactive instead to preserve historical schedules and booking records.",
            "code": "DOCTOR_DELETE_DISABLED",
        },
    )


@router.get("/doctors/{doctor_id}/unavailabilities")
def list_doctor_unavailabilities(
    doctor_id: str,
    includePast: bool = Query(default=False),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    scope_branch_id = ctx.branch.id if ctx.branch is not None else None
    if scope_branch_id is not None and not _doctor_mapped_to_branch(doctor, scope_branch_id):
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor is not mapped to this clinic.", "code": "DOCTOR_NOT_FOUND"},
        )

    target_branch_id: uuid.UUID | None = scope_branch_id
    filter_by_branch = scope_branch_id is not None
    if scope_branch_id is None and branchId:
        target_branch_id = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=branchId)
        filter_by_branch = True

    today = _today_local()
    entries = _filter_doctor_unavailabilities(
        doctor, branch_id=target_branch_id, filter_by_branch=filter_by_branch
    )
    if not includePast:
        entries = [u for u in entries if u.unavailable_date >= today]
    entries.sort(key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""))
    return {
        "doctorId": str(doctor.id),
        "branchId": str(target_branch_id) if target_branch_id else None,
        "unavailabilities": [_serialize_unavailability(u) for u in entries],
    }


def create_doctor_unavailability_for_clinic(
    request: Request,
    doctor_id: str,
    payload: DoctorUnavailabilityInput,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    db: Session,
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    scope_branch_id = scoped_branch.id if scoped_branch is not None else None
    if scope_branch_id is not None and not _doctor_mapped_to_branch(doctor, scope_branch_id):
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor is not mapped to this clinic.", "code": "DOCTOR_NOT_FOUND"},
        )

    target_branch_id: uuid.UUID | None = scope_branch_id
    if scope_branch_id is None and payload.branchId:
        target_branch_id = _resolve_branch_for_clinic(
            db, clinic=clinic, branch_id_raw=payload.branchId
        )
        if target_branch_id is not None and not _doctor_mapped_to_branch(doctor, target_branch_id):
            raise HTTPException(
                status_code=400,
                detail={"error": "Doctor is not mapped to the selected clinic.", "code": "BRANCH_NOT_MAPPED"},
            )
    elif scope_branch_id is None and clinic.clinic_type == "group" and (doctor.branch_mappings or []):
        if len(doctor.branch_mappings) == 1:
            target_branch_id = doctor.branch_mappings[0].branch_id
        else:
            raise HTTPException(
                status_code=400,
                detail={"error": "Select a clinic branch for this unavailability.", "code": "BRANCH_REQUIRED"},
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
        raw_end_date = payload.endDate.strip()
        if not DATE_ISO_RE.match(raw_end_date):
            raise HTTPException(
                status_code=400,
                detail={"error": "End date must be in YYYY-MM-DD format.", "code": "INVALID_END_DATE"},
            )
        try:
            end_date = date.fromisoformat(raw_end_date)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid calendar end date.", "code": "INVALID_END_DATE"},
            )
        if end_date < target_date:
            raise HTTPException(
                status_code=400,
                detail={"error": "End date must be on or after the start date.", "code": "INVALID_DATE_RANGE"},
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

    is_multi_day = end_date > target_date
    if is_multi_day and (not payload.isFullDay or payload.slotIds):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Multi-day date ranges apply to full days only and cannot be combined with specific slots.",
                "code": "RANGE_SLOTS_NOT_SUPPORTED",
            },
        )

    reason = _clean_optional_str(payload.reason)
    branch_unavailabilities = _filter_doctor_unavailabilities(
        doctor, branch_id=target_branch_id, filter_by_branch=True
    )
    created_entries: list[ClinicDoctorUnavailability] = []

    if payload.isFullDay:
        target_dates = [target_date + timedelta(days=offset) for offset in range(range_days)]
        target_date_set = set(target_dates)
        existing_in_range = [
            u for u in branch_unavailabilities if u.unavailable_date in target_date_set
        ]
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
        existing_for_date = [
            u for u in branch_unavailabilities if u.unavailable_date == target_date
        ]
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
                    "error": "This date is already marked unavailable for the full day. Remove the full-day entry first to mark individual slots.",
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
        for raw_slot_id in payload.slotIds:
            sid = raw_slot_id.strip()
            if sid in seen_ids:
                continue
            seen_ids.add(sid)
            slot = slots_by_id.get(sid)
            if slot is None:
                raise HTTPException(
                    status_code=400,
                    detail={"error": "One or more selected slots do not belong to this doctor at the selected clinic.", "code": "INVALID_SLOT"},
                )
            if slot.day_of_week != target_dow:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Selected slot ({slot.day_of_week} {slot.start_time}-{slot.end_time}) does not match {target_date.isoformat()} ({target_dow}).",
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

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "created": [_serialize_unavailability(u) for u in created_entries],
        "doctor": _serialize_doctor(
            refreshed or doctor,
            clinic_slug=clinic.slug,
            request=request,
            scope_branch_id=scope_branch_id,
        ),
    }


@router.post("/doctors/{doctor_id}/unavailabilities", status_code=201)
def create_doctor_unavailability(
    request: Request,
    doctor_id: str,
    payload: DoctorUnavailabilityInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return create_doctor_unavailability_for_clinic(
        request,
        doctor_id,
        payload,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        db=db,
    )


def delete_doctor_unavailability_for_clinic(
    request: Request,
    doctor_id: str,
    unavailability_id: str,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    db: Session,
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    u_uuid = _parse_uuid(unavailability_id, "unavailability")
    doctor = db.scalar(
        select(ClinicDoctor).where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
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
    if scoped_branch is not None and entry.branch_id != scoped_branch.id:
        raise HTTPException(
            status_code=403,
            detail={"error": "You can only manage unavailability for your own clinic.", "code": "BRANCH_SCOPE_FORBIDDEN"},
        )
    db.delete(entry)
    db.commit()

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "deleted": True,
        "id": unavailability_id,
        "doctor": _serialize_doctor(
            refreshed or doctor,
            clinic_slug=clinic.slug,
            request=request,
            scope_branch_id=scoped_branch.id if scoped_branch is not None else None,
        ),
    }


@router.delete("/doctors/{doctor_id}/unavailabilities/{unavailability_id}")
def delete_doctor_unavailability(
    request: Request,
    doctor_id: str,
    unavailability_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return delete_doctor_unavailability_for_clinic(
        request,
        doctor_id,
        unavailability_id,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        db=db,
    )


def bulk_delete_doctor_unavailabilities_for_clinic(
    request: Request,
    doctor_id: str,
    payload: DoctorUnavailabilityBulkDeleteInput,
    *,
    clinic: ClinicRegistration,
    scoped_branch: ClinicBranch | None,
    db: Session,
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    scope_branch_id = scoped_branch.id if scoped_branch is not None else None
    if scope_branch_id is not None and not _doctor_mapped_to_branch(doctor, scope_branch_id):
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor is not mapped to this clinic.", "code": "DOCTOR_NOT_FOUND"},
        )

    raw_ids = [item.strip() for item in (payload.ids or []) if item and item.strip()]
    entries_to_delete: list[ClinicDoctorUnavailability] = []

    if raw_ids:
        if len(raw_ids) > 366:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Cannot remove more than 366 unavailability entries in a single request.",
                    "code": "TOO_MANY_IDS",
                },
            )
        seen_uuids: list[uuid.UUID] = []
        seen_set: set[uuid.UUID] = set()
        for raw_id in raw_ids:
            u_uuid = _parse_uuid(raw_id, "unavailability")
            if u_uuid not in seen_set:
                seen_set.add(u_uuid)
                seen_uuids.append(u_uuid)

        matched = list(
            db.scalars(
                select(ClinicDoctorUnavailability).where(
                    ClinicDoctorUnavailability.doctor_id == doctor.id,
                    ClinicDoctorUnavailability.id.in_(seen_uuids),
                )
            ).all()
        )
        if not matched:
            raise HTTPException(
                status_code=404,
                detail={"error": "No matching unavailability entries found.", "code": "UNAVAILABILITY_NOT_FOUND"},
            )
        if scope_branch_id is not None and any(u.branch_id != scope_branch_id for u in matched):
            raise HTTPException(
                status_code=403,
                detail={"error": "You can only manage unavailability for your own clinic.", "code": "BRANCH_SCOPE_FORBIDDEN"},
            )
        if scope_branch_id is None and payload.branchId:
            target_branch_id = _resolve_branch_for_clinic(
                db, clinic=clinic, branch_id_raw=payload.branchId
            )
            matched = [u for u in matched if u.branch_id == target_branch_id]
            if not matched:
                raise HTTPException(
                    status_code=404,
                    detail={"error": "No matching unavailability entries found for this clinic.", "code": "UNAVAILABILITY_NOT_FOUND"},
                )
        entries_to_delete = matched
    elif payload.startDate is not None:
        raw_start = payload.startDate.strip()
        if not DATE_ISO_RE.match(raw_start):
            raise HTTPException(
                status_code=400,
                detail={"error": "Start date must be in YYYY-MM-DD format.", "code": "INVALID_DATE"},
            )
        try:
            start_date = date.fromisoformat(raw_start)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid calendar start date.", "code": "INVALID_DATE"},
            )

        end_date = start_date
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
            if end_date < start_date:
                raise HTTPException(
                    status_code=400,
                    detail={"error": "End date must be on or after the start date.", "code": "INVALID_DATE_RANGE"},
                )

        if (end_date - start_date).days + 1 > 366:
            raise HTTPException(
                status_code=400,
                detail={"error": "Date range cannot exceed 366 days.", "code": "DATE_RANGE_TOO_LONG"},
            )

        target_branch_id: uuid.UUID | None = scope_branch_id
        if scope_branch_id is None and payload.branchId:
            target_branch_id = _resolve_branch_for_clinic(
                db, clinic=clinic, branch_id_raw=payload.branchId
            )
            if target_branch_id is not None and not _doctor_mapped_to_branch(doctor, target_branch_id):
                raise HTTPException(
                    status_code=400,
                    detail={"error": "Doctor is not mapped to the selected clinic.", "code": "BRANCH_NOT_MAPPED"},
                )
        elif scope_branch_id is None and clinic.clinic_type == "group" and (doctor.branch_mappings or []):
            if len(doctor.branch_mappings) == 1:
                target_branch_id = doctor.branch_mappings[0].branch_id
            else:
                raise HTTPException(
                    status_code=400,
                    detail={"error": "Select a clinic branch for this unavailability.", "code": "BRANCH_REQUIRED"},
                )

        query = select(ClinicDoctorUnavailability).where(
            ClinicDoctorUnavailability.doctor_id == doctor.id,
            ClinicDoctorUnavailability.unavailable_date >= start_date,
            ClinicDoctorUnavailability.unavailable_date <= end_date,
        )
        if target_branch_id is not None:
            query = query.where(ClinicDoctorUnavailability.branch_id == target_branch_id)
        else:
            query = query.where(ClinicDoctorUnavailability.branch_id.is_(None))

        entries_to_delete = list(db.scalars(query).all())
        if not entries_to_delete:
            raise HTTPException(
                status_code=404,
                detail={"error": "No unavailability entries found in the selected date range.", "code": "UNAVAILABILITY_NOT_FOUND"},
            )
    else:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Provide unavailability IDs or a date range to remove.",
                "code": "BULK_DELETE_TARGET_REQUIRED",
            },
        )

    deleted_ids = [str(u.id) for u in entries_to_delete]
    for entry in entries_to_delete:
        db.delete(entry)
    db.commit()

    refreshed = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "deleted": True,
        "deletedIds": deleted_ids,
        "deletedCount": len(deleted_ids),
        "doctor": _serialize_doctor(
            refreshed or doctor,
            clinic_slug=clinic.slug,
            request=request,
            scope_branch_id=scope_branch_id,
        ),
    }


@router.post("/doctors/{doctor_id}/unavailabilities/bulk-delete")
def bulk_delete_doctor_unavailabilities(
    request: Request,
    doctor_id: str,
    payload: DoctorUnavailabilityBulkDeleteInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return bulk_delete_doctor_unavailabilities_for_clinic(
        request,
        doctor_id,
        payload,
        clinic=ctx.clinic,
        scoped_branch=ctx.branch,
        db=db,
    )


@router.get("/doctors/{doctor_id}/qr")
def get_doctor_qr_info(
    request: Request,
    doctor_id: str,
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )

    selected_branch: ClinicBranch | None = None
    if ctx.branch is not None:
        if not _doctor_mapped_to_branch(doctor, ctx.branch.id):
            raise HTTPException(
                status_code=404,
                detail={"error": "Doctor is not mapped to this clinic.", "code": "DOCTOR_NOT_FOUND"},
            )
        selected_branch = ctx.branch
    elif branchId:
        b_uuid = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=branchId)
        mapping = next((m for m in (doctor.branch_mappings or []) if m.branch_id == b_uuid), None)
        if mapping is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "Doctor is not mapped to the selected clinic.", "code": "BRANCH_NOT_MAPPED"},
            )
        selected_branch = mapping.branch
    elif doctor.branch_mappings:
        selected_branch = doctor.branch_mappings[0].branch
    elif doctor.branch:
        selected_branch = doctor.branch

    scope_branch_id = selected_branch.id if selected_branch is not None else None
    return {
        "clinicName": ctx.clinic.clinic_name,
        "slug": ctx.clinic.slug,
        "clinicType": ctx.clinic.clinic_type,
        "doctor": _serialize_doctor(
            doctor,
            clinic_slug=ctx.clinic.slug,
            request=request,
            scope_branch_id=scope_branch_id,
        ),
        "branch": _serialize_branch(selected_branch) if selected_branch else None,
        "shareUrl": _build_doctor_share_url(
            request,
            ctx.clinic.slug,
            str(doctor.id),
            str(scope_branch_id) if scope_branch_id else None,
        ),
        "tagline": "Know. Plan. Arrive. Consult.",
    }


# ---------------------------------------------------------------------------
# Branches & Addresses CRUD (Group Clinics)
# ---------------------------------------------------------------------------


def _require_group_clinic(clinic: ClinicRegistration) -> None:
    if clinic.clinic_type != "group":
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Multi-branch management is only available for Group clinic accounts.",
                "code": "GROUP_CLINIC_REQUIRED",
            },
        )


@router.get("/branches")
def list_clinic_branches(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    if ctx.branch is not None:
        branches = [ctx.branch]
    else:
        branches = db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == ctx.clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
        ).all()

    counts_rows = db.execute(
        select(
            ClinicDoctorBranchMapping.branch_id,
            func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id)),
        )
        .join(ClinicDoctor, ClinicDoctor.id == ClinicDoctorBranchMapping.doctor_id)
        .where(ClinicDoctor.clinic_id == ctx.clinic.id)
        .group_by(ClinicDoctorBranchMapping.branch_id)
    ).all()
    counts_by_branch = {row[0]: int(row[1]) for row in counts_rows}

    return {
        "clinicType": ctx.clinic.clinic_type,
        "branches": [
            _serialize_branch(b, counts_by_branch.get(b.id, 0), clinic=ctx.clinic)
            for b in branches
        ],
        "totalCount": len(branches),
        "activeCount": sum(1 for b in branches if b.status == "active"),
    }


@router.post("/branches", status_code=201)
def create_clinic_branch(
    payload: BranchInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_admin(ctx)
    assert_trial_allows_new_branch(db, ctx.clinic)

    pincode = payload.pincode.strip()
    if not PINCODE_RE.match(pincode):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid 6-digit Indian pincode.", "code": "INVALID_PINCODE"},
        )

    existing_branches = list(
        db.scalars(
            select(ClinicBranch).where(ClinicBranch.clinic_id == ctx.clinic.id)
        ).all()
    )
    should_be_primary = payload.isPrimary or len(existing_branches) == 0

    if should_be_primary:
        for b in existing_branches:
            if b.is_primary:
                b.is_primary = False

    try:
        branch_code = _validate_branch_code(payload.branchCode)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_BRANCH_CODE"},
        )

    try:
        branch_token_prefix = normalize_token_prefix(payload.tokenPrefix, field_label="Branch token prefix")
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_TOKEN_PREFIX"},
        )

    branch_name = payload.branchName.strip()
    city_name = payload.city.strip()

    if branch_code is not None:
        dup_code_branch = next(
            (b for b in existing_branches if b.branch_code and b.branch_code.upper() == branch_code),
            None,
        )
        if dup_code_branch is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Branch code '{branch_code}' is already assigned to {dup_code_branch.branch_name}. Choose a different code.",
                    "code": "DUPLICATE_BRANCH_CODE",
                },
            )
    else:
        used_branch_codes = {b.branch_code.upper() for b in existing_branches if b.branch_code}
        branch_code = generate_unique_branch_code(branch_name, city_name, used_branch_codes)

    if branch_token_prefix is not None:
        dup_prefix_branch = next(
            (b for b in existing_branches if b.token_prefix and b.token_prefix.upper() == branch_token_prefix),
            None,
        )
        if dup_prefix_branch is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Branch token short code '{branch_token_prefix}' is already assigned to {dup_prefix_branch.branch_name}. Choose a different short code.",
                    "code": "DUPLICATE_TOKEN_PREFIX",
                },
            )
    else:
        used_token_prefixes = {
            (b.token_prefix.upper() if b.token_prefix else derive_clinic_token_prefix(ctx.clinic, b))
            for b in existing_branches
        }
        branch_token_prefix = generate_unique_branch_token_prefix(branch_name, used_token_prefixes)

    branch = ClinicBranch(
        clinic_id=ctx.clinic.id,
        branch_name=branch_name,
        branch_code=branch_code,
        token_prefix=branch_token_prefix,
        phone=_clean_optional_phone(payload.phone),
        email=normalize_email(payload.email),
        pincode=pincode,
        country=payload.country.strip(),
        state=payload.state.strip(),
        city=city_name,
        address_line_1=payload.addressLine1.strip(),
        address_line_2=_clean_optional_str(payload.addressLine2),
        is_primary=should_be_primary,
        status=payload.status,
        daily_summary_enabled=True if payload.dailySummaryEnabled is None else bool(payload.dailySummaryEnabled),
        daily_summary_hour_ist=payload.dailySummaryHourIst,
    )
    db.add(branch)
    db.flush()
    notify_super_admin_branch_added(db, ctx.clinic, branch)
    db.commit()
    db.refresh(branch)
    return {"branch": _serialize_branch(branch, doctor_count=0, clinic=ctx.clinic)}


@router.put("/branches/{branch_id}")
@router.patch("/branches/{branch_id}")
def update_clinic_branch(
    branch_id: str,
    payload: BranchInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_admin(ctx)
    b_uuid = _parse_uuid(branch_id, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
        )

    pincode = payload.pincode.strip()
    if not PINCODE_RE.match(pincode):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid 6-digit Indian pincode.", "code": "INVALID_PINCODE"},
        )

    other_branches = list(
        db.scalars(
            select(ClinicBranch).where(
                ClinicBranch.clinic_id == ctx.clinic.id,
                ClinicBranch.id != branch.id,
            )
        ).all()
    )

    if payload.isPrimary and not branch.is_primary:
        for other in other_branches:
            if other.is_primary:
                other.is_primary = False

    try:
        branch_code = _validate_branch_code(payload.branchCode)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_BRANCH_CODE"},
        )

    try:
        branch_token_prefix = normalize_token_prefix(payload.tokenPrefix, field_label="Branch token prefix")
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": str(exc), "code": "INVALID_TOKEN_PREFIX"},
        )

    if branch_code is not None:
        dup_code_branch = next(
            (b for b in other_branches if b.branch_code and b.branch_code.upper() == branch_code),
            None,
        )
        if dup_code_branch is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Branch code '{branch_code}' is already assigned to {dup_code_branch.branch_name}. Choose a different code.",
                    "code": "DUPLICATE_BRANCH_CODE",
                },
            )

    if branch_token_prefix is not None:
        dup_prefix_branch = next(
            (b for b in other_branches if b.token_prefix and b.token_prefix.upper() == branch_token_prefix),
            None,
        )
        if dup_prefix_branch is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Branch token short code '{branch_token_prefix}' is already assigned to {dup_prefix_branch.branch_name}. Choose a different short code.",
                    "code": "DUPLICATE_TOKEN_PREFIX",
                },
            )

    branch.branch_name = payload.branchName.strip()
    branch.branch_code = branch_code
    branch.token_prefix = branch_token_prefix
    branch.phone = _clean_optional_phone(payload.phone)
    branch.email = normalize_email(payload.email)
    branch.pincode = pincode
    branch.country = payload.country.strip()
    branch.state = payload.state.strip()
    branch.city = payload.city.strip()
    branch.address_line_1 = payload.addressLine1.strip()
    branch.address_line_2 = _clean_optional_str(payload.addressLine2)
    branch.is_primary = payload.isPrimary
    branch.status = payload.status
    if "dailySummaryEnabled" in payload.model_fields_set and payload.dailySummaryEnabled is not None:
        branch.daily_summary_enabled = bool(payload.dailySummaryEnabled)
    if "dailySummaryHourIst" in payload.model_fields_set:
        branch.daily_summary_hour_ist = payload.dailySummaryHourIst
    branch.updated_at = utcnow()
    db.commit()
    db.refresh(branch)

    doc_count = db.scalar(
        select(func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id))).where(
            ClinicDoctorBranchMapping.branch_id == branch.id,
        )
    ) or 0
    return {"branch": _serialize_branch(branch, doctor_count=int(doc_count), clinic=ctx.clinic)}


@router.patch("/branches/{branch_id}/preferences")
@router.put("/branches/{branch_id}/preferences")
def update_clinic_branch_preferences(
    branch_id: str,
    payload: BranchDailySummaryPreferencesInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_admin(ctx)
    b_uuid = _parse_uuid(branch_id, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
        )
    fields_set = payload.model_fields_set
    updated_summary = False
    updated_kiosk_reset = False
    if "dailySummaryEnabled" in fields_set and payload.dailySummaryEnabled is not None:
        branch.daily_summary_enabled = bool(payload.dailySummaryEnabled)
        updated_summary = True
    if "dailySummaryHourIst" in fields_set:
        branch.daily_summary_hour_ist = payload.dailySummaryHourIst
        updated_summary = True
    if "kioskSuccessResetSeconds" in fields_set:
        branch.kiosk_success_reset_seconds = (
            None
            if payload.kioskSuccessResetSeconds is None
            else int(payload.kioskSuccessResetSeconds)
        )
        updated_kiosk_reset = True
    if "kioskErrorResetSeconds" in fields_set:
        branch.kiosk_error_reset_seconds = (
            None
            if payload.kioskErrorResetSeconds is None
            else int(payload.kioskErrorResetSeconds)
        )
        updated_kiosk_reset = True
    branch.updated_at = utcnow()
    db.commit()
    db.refresh(branch)

    doc_count = db.scalar(
        select(func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id))).where(
            ClinicDoctorBranchMapping.branch_id == branch.id,
        )
    ) or 0
    if updated_kiosk_reset and not updated_summary:
        if (
            branch.kiosk_success_reset_seconds is None
            and branch.kiosk_error_reset_seconds is None
        ):
            msg = f"Check-In Kiosk auto-reset wait times reset to clinic default for {branch.branch_name}."
        else:
            msg = f"Check-In Kiosk auto-reset wait times updated for {branch.branch_name}."
    elif updated_summary and not updated_kiosk_reset:
        msg = f"Daily summary preferences updated for {branch.branch_name}."
    else:
        msg = f"Preferences updated for {branch.branch_name}."
    return {
        "branch": _serialize_branch(branch, doctor_count=int(doc_count), clinic=ctx.clinic),
        "message": msg,
    }


@router.delete("/branches/{branch_id}")
def delete_clinic_branch(
    branch_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_admin(ctx)
    b_uuid = _parse_uuid(branch_id, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
        )

    was_primary = branch.is_primary
    db.delete(branch)
    db.flush()

    if was_primary:
        replacement = db.scalar(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == ctx.clinic.id)
            .order_by(ClinicBranch.created_at.asc())
        )
        if replacement is not None:
            replacement.is_primary = True

    db.commit()
    return {"deleted": True, "id": branch_id}


@router.post("/branches/{branch_id}/credentials")
def configure_branch_credentials(
    request: Request,
    branch_id: str,
    payload: BranchCredentialsInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_admin(ctx)
    b_uuid = _parse_uuid(branch_id, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(ClinicBranch.id == b_uuid, ClinicBranch.clinic_id == ctx.clinic.id)
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic branch not found.", "code": "BRANCH_NOT_FOUND"},
        )

    raw_login_id = re.sub(r"[^A-Za-z0-9._-]+", "", payload.loginId.strip()).upper()
    if len(raw_login_id) < 3 or len(raw_login_id) > 64:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Clinic ID must be 3–64 characters using letters, numbers, dots, underscores, or hyphens.",
                "code": "INVALID_LOGIN_ID",
            },
        )
    if "@" in raw_login_id:
        raise HTTPException(
            status_code=400,
            detail={"error": "Clinic ID cannot contain '@'.", "code": "INVALID_LOGIN_ID"},
        )

    conflict = db.scalar(
        select(ClinicBranch).where(
            func.upper(ClinicBranch.login_id) == raw_login_id,
            ClinicBranch.id != branch.id,
        )
    )
    if conflict is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"Clinic ID '{raw_login_id}' is already in use. Please choose a unique Clinic ID.",
                "code": "LOGIN_ID_CONFLICT",
            },
        )

    plain_password = payload.password.strip() if payload.password else None
    if not branch.password_hash and not plain_password:
        raise HTTPException(
            status_code=400,
            detail={"error": "A predefined password is required when creating a clinic login.", "code": "PASSWORD_REQUIRED"},
        )
    if payload.sendEmail and not plain_password:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Enter a password to include in the credentials email.",
                "code": "PASSWORD_REQUIRED_FOR_EMAIL",
            },
        )

    now = utcnow()
    branch.login_id = raw_login_id
    branch.login_enabled = payload.loginEnabled
    branch.updated_at = now

    if plain_password:
        branch.password_hash = hash_password(plain_password)
        branch.failed_login_count = 0
        branch.locked_until = None
        # Revoke active sessions for this branch on password reset
        active_sessions = db.scalars(
            select(ClinicSession).where(
                ClinicSession.branch_id == branch.id,
                ClinicSession.status == "active",
            )
        ).all()
        for sess in active_sessions:
            sess.status = "revoked"
            sess.revoked_at = now
    elif not payload.loginEnabled:
        active_sessions = db.scalars(
            select(ClinicSession).where(
                ClinicSession.branch_id == branch.id,
                ClinicSession.status == "active",
            )
        ).all()
        for sess in active_sessions:
            sess.status = "revoked"
            sess.revoked_at = now

    email_sent = False
    email_error: str | None = None
    recipient_email: str | None = None
    queued_credential_email: dict | None = None

    if payload.sendEmail:
        recipient_email = normalize_email(payload.recipientEmail) or branch.email or ctx.clinic.email
        if not recipient_email:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Provide a recipient email address to send login credentials.",
                    "code": "RECIPIENT_EMAIL_REQUIRED",
                },
            )
        login_url = f"{_build_public_origin(request)}/clinic-login"
        log_subject = f"Your DigiQ Clinic Portal Login Credentials — {branch.branch_name}"
        redacted_preview = (
            f"Individual clinic login credentials for {branch.branch_name} "
            f"(Clinic ID: {raw_login_id}). Password redacted."
        )
        owner_label = f"{ctx.clinic.clinic_name} — {branch.branch_name}"
        email_readiness = check_template_email_ready(
            db, template_key="clinic_branch_login_credentials"
        )
        if email_readiness.ready:
            branch.credentials_sent_at = now
            email_sent = True
            queued_credential_email = {
                "channel": "email",
                "template_key": "clinic_branch_login_credentials",
                "recipient": recipient_email,
                "variables": {
                    "group_name": ctx.clinic.clinic_name,
                    "branch_name": branch.branch_name,
                    "clinic_login_id": raw_login_id,
                    "password": plain_password or "",
                    "login_url": login_url,
                },
                "log": {
                    "owner_name": owner_label,
                    "owner_type": "clinic",
                    "subject": log_subject,
                    "message_preview": redacted_preview,
                    "provider": "smtp",
                    "default_error": "Email delivery failed.",
                },
            }
        else:
            email_error = email_readiness.reason or "Email delivery failed."
            record_communication_log(
                db,
                channel="email",
                recipient=recipient_email,
                owner_name=owner_label,
                owner_type="clinic",
                status="failed",
                template_key="clinic_branch_login_credentials",
                subject=log_subject,
                message_preview=redacted_preview,
                provider="smtp",
                error_message=email_error,
            )

    db.commit()
    db.refresh(branch)

    if queued_credential_email is not None:
        if not enqueue_direct_template_deliveries([queued_credential_email]):
            email_sent = False
            email_error = "Notification queue is full."

    if plain_password and branch.phone:
        login_url = f"{_build_public_origin(request)}/clinic-login"
        enqueue_template_notifications(
            [
                {
                    "template_key": "clinic_branch_login_credentials",
                    "owner_type": "clinic",
                    "owner_name": f"{ctx.clinic.clinic_name} — {branch.branch_name}",
                    "to_phone": branch.phone,
                    "send_email": False,
                    "redacted_preview": (
                        f"Individual clinic login credentials SMS for {branch.branch_name} "
                        f"(Clinic ID: {raw_login_id}). Password redacted."
                    ),
                    "variables": {
                        "group_name": ctx.clinic.clinic_name,
                        "branch_name": branch.branch_name,
                        "clinic_login_id": raw_login_id,
                        "password": plain_password,
                        "login_url": login_url,
                    },
                }
            ]
        )

    doc_count = db.scalar(
        select(func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id))).where(
            ClinicDoctorBranchMapping.branch_id == branch.id,
        )
    ) or 0
    return {
        "branch": _serialize_branch(branch, doctor_count=int(doc_count)),
        "emailSent": email_sent,
        "recipientEmail": recipient_email,
        "emailError": email_error,
    }


# ---------------------------------------------------------------------------
# Branded QR Metadata & Public Clinic Page
# ---------------------------------------------------------------------------


@router.get("/qr")
def get_clinic_qr_info(
    request: Request,
    branchId: str | None = Query(default=None, max_length=64),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    branch_obj: ClinicBranch | None = None
    if ctx.branch is not None:
        branch_obj = ctx.branch
    elif branchId:
        b_uuid = _parse_uuid(branchId, "branch")
        branch_obj = db.scalar(
            select(ClinicBranch).where(
                ClinicBranch.id == b_uuid,
                ClinicBranch.clinic_id == ctx.clinic.id,
            )
        )
        if branch_obj is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "Branch not found.", "code": "BRANCH_NOT_FOUND"},
            )

    if branch_obj is not None:
        active_doctor_count = int(
            db.scalar(
                select(func.count(func.distinct(ClinicDoctorBranchMapping.doctor_id)))
                .join(ClinicDoctor, ClinicDoctor.id == ClinicDoctorBranchMapping.doctor_id)
                .where(
                    ClinicDoctor.clinic_id == ctx.clinic.id,
                    ClinicDoctor.status == "active",
                    ClinicDoctorBranchMapping.branch_id == branch_obj.id,
                    ClinicDoctorBranchMapping.status == "active",
                )
            )
            or 0
        )
    else:
        active_doctor_count = int(
            db.scalar(
                select(func.count(ClinicDoctor.id)).where(
                    ClinicDoctor.clinic_id == ctx.clinic.id,
                    ClinicDoctor.status == "active",
                )
            )
            or 0
        )

    return {
        "clinicName": ctx.clinic.clinic_name,
        "slug": ctx.clinic.slug,
        "clinicType": ctx.clinic.clinic_type,
        "shareUrl": _build_share_url(request, ctx.clinic.slug, str(branch_obj.id) if branch_obj else None),
        "branch": _serialize_branch(branch_obj, active_doctor_count) if branch_obj else None,
        "activeDoctorCount": active_doctor_count,
        "tagline": "Know. Plan. Arrive. Consult.",
    }


@router.get("/public/{slug}")
def get_public_clinic_profile(
    slug: str,
    branch: str | None = Query(default=None, max_length=64),
    db: Session = Depends(get_db),
) -> dict:
    clinic = db.scalar(
        select(ClinicRegistration).where(
            ClinicRegistration.slug == slug.strip().lower(),
            ClinicRegistration.status == "active",
        )
    )
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic not found.", "code": "CLINIC_NOT_FOUND"},
        )

    branches = db.scalars(
        select(ClinicBranch)
        .where(ClinicBranch.clinic_id == clinic.id, ClinicBranch.status == "active")
        .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
    ).all()
    active_branch_ids = {b.id for b in branches}

    selected_branch_id: uuid.UUID | None = None
    if branch:
        try:
            b_uuid = uuid.UUID(branch)
            if b_uuid in active_branch_ids:
                selected_branch_id = b_uuid
        except ValueError:
            pass

    doctor_stmt = (
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.clinic_id == clinic.id, ClinicDoctor.status == "active")
        .order_by(ClinicDoctor.full_name.asc())
    )
    all_doctors = db.scalars(doctor_stmt).unique().all()

    if selected_branch_id is not None:
        doctors = [
            d
            for d in all_doctors
            if any(
                m.branch_id == selected_branch_id and m.status == "active"
                for m in (d.branch_mappings or [])
            )
        ]
    else:
        doctors = list(all_doctors)

    today = _today_local()
    current_hhmm = _now_local_hhmm()

    def _serialize_public_doctor(d: ClinicDoctor) -> dict:
        if selected_branch_id is not None:
            active_mapping = next(
                (m for m in (d.branch_mappings or []) if m.branch_id == selected_branch_id),
                None,
            )
            sorted_slots = _sorted_doctor_slots(
                d, branch_id=selected_branch_id, filter_by_branch=True
            )
            fallback_days = list(active_mapping.clinic_days or []) if active_mapping else []
            derived_days = (
                sorted({s.day_of_week for s in sorted_slots}, key=lambda day: DAY_INDEX[day])
                if sorted_slots
                else fallback_days
            )
            upcoming_unavails = sorted(
                [
                    u
                    for u in _filter_doctor_unavailabilities(
                        d, branch_id=selected_branch_id, filter_by_branch=True
                    )
                    if u.unavailable_date >= today
                ],
                key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
            )
            start_time = active_mapping.clinic_start_time if active_mapping else d.clinic_start_time
            end_time = active_mapping.clinic_end_time if active_mapping else d.clinic_end_time
            today_avail = _compute_today_availability(
                d,
                today,
                branch_id=selected_branch_id,
                filter_by_branch=True,
                fallback_clinic_days=derived_days,
                fallback_end_time=end_time,
                current_hhmm=current_hhmm,
            )
            today_remaining_slots = _compute_today_remaining_slots(
                d,
                today,
                branch_id=selected_branch_id,
                filter_by_branch=True,
                current_hhmm=current_hhmm,
            )
            b_name = (
                active_mapping.branch.branch_name
                if (active_mapping and active_mapping.branch)
                else None
            )
            share_path = _build_doctor_share_path(clinic.slug, str(d.id), str(selected_branch_id))
            visible_mappings = [active_mapping] if active_mapping else []
        else:
            visible_mappings = [
                m
                for m in (d.branch_mappings or [])
                if m.status == "active" and m.branch_id in active_branch_ids
            ]
            sorted_slots = _sorted_doctor_slots(d, filter_by_branch=False)
            derived_days = (
                sorted({s.day_of_week for s in sorted_slots}, key=lambda day: DAY_INDEX[day])
                if sorted_slots
                else list(d.clinic_days or [])
            )
            upcoming_unavails = sorted(
                [u for u in (d.unavailabilities or []) if u.unavailable_date >= today],
                key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
            )
            start_time = d.clinic_start_time
            end_time = d.clinic_end_time
            today_avail = _compute_today_availability(
                d,
                today,
                filter_by_branch=False,
                fallback_clinic_days=derived_days,
                fallback_end_time=end_time,
                current_hhmm=current_hhmm,
            )
            today_remaining_slots = _compute_today_remaining_slots(
                d,
                today,
                filter_by_branch=False,
                current_hhmm=current_hhmm,
            )
            first_branch = (
                visible_mappings[0].branch
                if (visible_mappings and visible_mappings[0].branch)
                else d.branch
            )
            b_name = first_branch.branch_name if first_branch else None
            default_bid = str(visible_mappings[0].branch_id) if visible_mappings else None
            share_path = _build_doctor_share_path(clinic.slug, str(d.id), default_bid)

        return {
            "id": str(d.id),
            "salutation": d.salutation,
            "fullName": d.full_name,
            "displayName": format_doctor(d),
            "specialization": d.specialization,
            "qualification": d.qualification,
            "experienceYears": d.experience_years,
            "consultationFee": d.consultation_fee,
            "avgConsultationMinutes": d.avg_consultation_minutes,
            "bio": d.bio,
            "branchId": str(selected_branch_id) if selected_branch_id else (str(d.branch_id) if d.branch_id else None),
            "branchName": b_name,
            "branchMappings": [
                _serialize_doctor_mapping(d, m, clinic_slug=clinic.slug)
                for m in visible_mappings
            ],
            "clinicDays": derived_days,
            "clinicStartTime": start_time,
            "clinicEndTime": end_time,
            "slots": [_serialize_slot(s) for s in sorted_slots],
            "todayRemainingSlots": [_serialize_slot(s) for s in today_remaining_slots],
            "upcomingUnavailabilities": [
                _serialize_unavailability(u) for u in upcoming_unavails
            ],
            "todayAvailability": today_avail,
            "doctorSharePath": share_path,
        }

    return {
        "clinic": {
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "pincode": clinic.pincode,
            "country": clinic.country,
            "state": clinic.state,
            "city": clinic.city,
            "addressLine1": clinic.address_line_1,
            "addressLine2": clinic.address_line_2,
        },
        "selectedBranchId": str(selected_branch_id) if selected_branch_id else None,
        "branches": [_serialize_branch(b) for b in branches],
        "doctors": [_serialize_public_doctor(d) for d in doctors],
    }


@router.get("/public/{slug}/display")
def get_public_clinic_waiting_room_display(
    slug: str,
    branch: str | None = Query(default=None, max_length=64),
    slot: str | None = Query(default=None, max_length=64),
    db: Session = Depends(get_db),
) -> dict:
    try:
        return get_public_waiting_room_display(
            db,
            slug=slug,
            branch_id_raw=branch,
            slot_id_raw=slot,
        )
    except ClinicQueueError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"error": exc.message, "code": exc.code, **exc.extra},
        )


@router.get("/public/{slug}/doctors/{doctor_id}")
def get_public_doctor_profile(
    slug: str,
    doctor_id: str,
    branch: str | None = Query(default=None, max_length=64),
    db: Session = Depends(get_db),
) -> dict:
    clinic = db.scalar(
        select(ClinicRegistration).where(
            ClinicRegistration.slug == slug.strip().lower(),
            ClinicRegistration.status == "active",
        )
    )
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic not found.", "code": "CLINIC_NOT_FOUND"},
        )

    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(
            ClinicDoctor.id == d_uuid,
            ClinicDoctor.clinic_id == clinic.id,
            ClinicDoctor.status == "active",
        )
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found at this clinic.", "code": "DOCTOR_NOT_FOUND"},
        )

    active_mappings = [
        m
        for m in (doctor.branch_mappings or [])
        if m.status == "active" and m.branch is not None and m.branch.status == "active"
    ]
    selected_mapping: ClinicDoctorBranchMapping | None = None
    if branch:
        try:
            b_uuid = uuid.UUID(branch)
            selected_mapping = next((m for m in active_mappings if m.branch_id == b_uuid), None)
        except ValueError:
            selected_mapping = None
    if selected_mapping is None and active_mappings:
        selected_mapping = next((m for m in active_mappings if m.branch and m.branch.is_primary), active_mappings[0])

    selected_branch = selected_mapping.branch if selected_mapping else doctor.branch
    scope_branch_id = selected_mapping.branch_id if selected_mapping else None
    filter_by_branch = scope_branch_id is not None

    today = _today_local()
    sorted_slots = _sorted_doctor_slots(
        doctor, branch_id=scope_branch_id, filter_by_branch=filter_by_branch
    )
    fallback_days = (
        list(selected_mapping.clinic_days or [])
        if selected_mapping is not None
        else list(doctor.clinic_days or [])
    )
    derived_days = (
        sorted({s.day_of_week for s in sorted_slots}, key=lambda day: DAY_INDEX[day])
        if sorted_slots
        else fallback_days
    )
    upcoming_unavails = sorted(
        [
            u
            for u in _filter_doctor_unavailabilities(
                doctor, branch_id=scope_branch_id, filter_by_branch=filter_by_branch
            )
            if u.unavailable_date >= today
        ],
        key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
    )

    return {
        "clinic": {
            "clinicName": clinic.clinic_name,
            "slug": clinic.slug,
            "clinicType": clinic.clinic_type,
            "phone": clinic.phone,
            "pincode": clinic.pincode,
            "country": clinic.country,
            "state": clinic.state,
            "city": clinic.city,
            "addressLine1": clinic.address_line_1,
            "addressLine2": clinic.address_line_2,
        },
        "branch": _serialize_branch(selected_branch) if selected_branch else None,
        "mappedBranches": [
            _serialize_branch(m.branch) for m in active_mappings if m.branch is not None
        ],
        "doctor": {
            "id": str(doctor.id),
            "salutation": doctor.salutation,
            "fullName": doctor.full_name,
            "displayName": format_doctor(doctor),
            "specialization": doctor.specialization,
            "qualification": doctor.qualification,
            "experienceYears": doctor.experience_years,
            "consultationFee": doctor.consultation_fee,
            "avgConsultationMinutes": doctor.avg_consultation_minutes,
            "bio": doctor.bio,
            "branchId": str(scope_branch_id) if scope_branch_id else None,
            "branchName": selected_branch.branch_name if selected_branch else None,
            "clinicDays": derived_days,
            "clinicStartTime": selected_mapping.clinic_start_time if selected_mapping else doctor.clinic_start_time,
            "clinicEndTime": selected_mapping.clinic_end_time if selected_mapping else doctor.clinic_end_time,
            "slots": [_serialize_slot(s) for s in sorted_slots],
            "upcomingUnavailabilities": [
                _serialize_unavailability(u) for u in upcoming_unavails
            ],
            "todayAvailability": _compute_today_availability(
                doctor,
                today,
                branch_id=scope_branch_id,
                filter_by_branch=filter_by_branch,
                fallback_clinic_days=derived_days,
                fallback_end_time=selected_mapping.clinic_end_time if selected_mapping else doctor.clinic_end_time,
            ),
            "doctorSharePath": _build_doctor_share_path(
                clinic.slug,
                str(doctor.id),
                str(scope_branch_id) if scope_branch_id else None,
            ),
        },
        "upcomingDays": _build_upcoming_days(
            doctor,
            today,
            num_days=14,
            branch_id=scope_branch_id,
            filter_by_branch=filter_by_branch,
            fallback_clinic_days=derived_days,
        ),
    }
