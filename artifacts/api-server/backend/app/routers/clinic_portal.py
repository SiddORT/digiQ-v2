import logging
import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.config import settings
from app.database import get_db
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    ClinicSession,
    utcnow,
)
from app.routers.clinic_registration import PINCODE_RE, normalize_email, normalize_phone
from app.security import (
    ClientMetadata,
    SlidingWindowRateLimiter,
    constant_time_equals,
    extract_client_metadata,
    generate_csrf_token,
    generate_session_token,
    hash_session_token,
    is_secure_request,
    verify_password,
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


class DoctorSlotInput(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    dayOfWeek: Literal["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    startTime: str = Field(..., min_length=5, max_length=10)
    endTime: str = Field(..., min_length=5, max_length=10)
    label: str | None = Field(default=None, max_length=80)


class DoctorInput(BaseModel):
    fullName: str = Field(..., min_length=2, max_length=160)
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


class DoctorUnavailabilityInput(BaseModel):
    date: str = Field(..., min_length=10, max_length=10)
    isFullDay: bool = True
    slotIds: list[str] = Field(default_factory=list)
    reason: str | None = Field(default=None, max_length=255)


class BranchInput(BaseModel):
    branchName: str = Field(..., min_length=2, max_length=160)
    branchCode: str | None = Field(default=None, max_length=64)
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


def _build_doctor_share_url(request: Request, slug: str, doctor_id: str) -> str:
    return f"{_build_public_origin(request)}/c/{slug}/doctors/{doctor_id}"


def _serialize_slot(slot: ClinicDoctorSlot) -> dict:
    return {
        "id": str(slot.id),
        "dayOfWeek": slot.day_of_week,
        "startTime": slot.start_time,
        "endTime": slot.end_time,
        "label": slot.label,
        "displayOrder": slot.display_order,
    }


def _serialize_unavailability(entry: ClinicDoctorUnavailability) -> dict:
    return {
        "id": str(entry.id),
        "doctorId": str(entry.doctor_id),
        "date": entry.unavailable_date.isoformat(),
        "isFullDay": entry.is_full_day,
        "slotId": str(entry.slot_id) if entry.slot_id else None,
        "slotStartTime": entry.slot_start_time,
        "slotEndTime": entry.slot_end_time,
        "slotLabel": entry.slot_label,
        "reason": entry.reason,
        "createdAt": _iso(entry.created_at),
    }


def _sorted_doctor_slots(doctor: ClinicDoctor) -> list[ClinicDoctorSlot]:
    return sorted(
        doctor.slots or [],
        key=lambda s: (DAY_INDEX.get(s.day_of_week, 99), s.start_time, s.display_order),
    )


def _compute_today_availability(doctor: ClinicDoctor, today: date) -> dict:
    today_dow = VALID_DAYS[today.weekday()]
    slots = _sorted_doctor_slots(doctor)
    today_slots = [s for s in slots if s.day_of_week == today_dow]
    has_schedule_today = bool(today_slots) or (
        not slots and today_dow in (doctor.clinic_days or [])
    )
    today_unavails = [
        u for u in (doctor.unavailabilities or []) if u.unavailable_date == today
    ]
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
    if today_slots and today_unavails:
        unavail_slot_ids = {u.slot_id for u in today_unavails if u.slot_id}
        blocked_count = sum(1 for s in today_slots if s.id in unavail_slot_ids)
        if blocked_count >= len(today_slots):
            first_reason = next((u.reason for u in today_unavails if u.reason), None)
            return {
                "status": "unavailable_today",
                "label": "Unavailable Today",
                "reason": first_reason,
            }
        if blocked_count > 0:
            return {
                "status": "partial_unavailable",
                "label": f"{len(today_slots) - blocked_count} of {len(today_slots)} slots available today",
                "reason": None,
            }
    return {
        "status": "available",
        "label": "Available Today",
        "reason": None,
    }


def _build_upcoming_days(
    doctor: ClinicDoctor, start_date: date, num_days: int = 14
) -> list[dict]:
    slots = _sorted_doctor_slots(doctor)
    unavails_by_date: dict[date, list[ClinicDoctorUnavailability]] = {}
    for u in doctor.unavailabilities or []:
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
        is_working = bool(day_slots) or (
            not slots and dow in (doctor.clinic_days or [])
        )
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
        item = {
            "id": slot.id.strip() if slot.id and slot.id.strip() else None,
            "day_of_week": slot.dayOfWeek,
            "start_time": start_clean,
            "end_time": end_clean,
            "label": label_clean,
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


def _sync_doctor_schedule(
    db: Session,
    doctor: ClinicDoctor,
    slots_input: list[DoctorSlotInput] | None,
    clinic_days_input: list[str] | None,
    start_time_input: str | None,
    end_time_input: str | None,
) -> None:
    if slots_input is not None:
        normalized = _validate_slots_input(slots_input)
        existing_slots = list(doctor.slots or [])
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
                matched.display_order = item["display_order"]
                matched.updated_at = utcnow()
                kept_ids.add(matched.id)
            else:
                new_slot = ClinicDoctorSlot(
                    doctor_id=doctor.id,
                    day_of_week=item["day_of_week"],
                    start_time=item["start_time"],
                    end_time=item["end_time"],
                    label=item["label"],
                    display_order=item["display_order"],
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
            doctor.clinic_days = days_sorted
            doctor.clinic_start_time = min(item["start_time"] for item in normalized)
            doctor.clinic_end_time = max(item["end_time"] for item in normalized)
        else:
            doctor.clinic_days = (
                sorted(set(clinic_days_input), key=lambda d: DAY_INDEX[d])
                if clinic_days_input
                else None
            )
            doctor.clinic_start_time = _clean_optional_str(start_time_input)
            doctor.clinic_end_time = _clean_optional_str(end_time_input)
    elif clinic_days_input is not None:
        doctor.clinic_days = (
            sorted(set(clinic_days_input), key=lambda d: DAY_INDEX[d])
            if clinic_days_input
            else None
        )
        if start_time_input is not None:
            doctor.clinic_start_time = _clean_optional_str(start_time_input)
        if end_time_input is not None:
            doctor.clinic_end_time = _clean_optional_str(end_time_input)


def _serialize_clinic(clinic: ClinicRegistration) -> dict:
    return {
        "id": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "slug": clinic.slug,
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
        "createdAt": _iso(clinic.created_at),
    }


def _serialize_branch(branch: ClinicBranch, doctor_count: int = 0) -> dict:
    return {
        "id": str(branch.id),
        "clinicId": str(branch.clinic_id),
        "branchName": branch.branch_name,
        "branchCode": branch.branch_code,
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
        "doctorCount": doctor_count,
        "createdAt": _iso(branch.created_at),
        "updatedAt": _iso(branch.updated_at),
    }


def _serialize_doctor(
    doctor: ClinicDoctor,
    clinic_slug: str | None = None,
    request: Request | None = None,
) -> dict:
    today = _today_local()
    sorted_slots = _sorted_doctor_slots(doctor)
    derived_days = (
        sorted({s.day_of_week for s in sorted_slots}, key=lambda d: DAY_INDEX[d])
        if sorted_slots
        else list(doctor.clinic_days or [])
    )
    upcoming_unavails = sorted(
        [u for u in (doctor.unavailabilities or []) if u.unavailable_date >= today],
        key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
    )
    share_path = f"/c/{clinic_slug}/doctors/{doctor.id}" if clinic_slug else None
    share_url = (
        _build_doctor_share_url(request, clinic_slug, str(doctor.id))
        if (clinic_slug and request is not None)
        else None
    )
    return {
        "id": str(doctor.id),
        "clinicId": str(doctor.clinic_id),
        "branchId": str(doctor.branch_id) if doctor.branch_id else None,
        "branchName": doctor.branch.branch_name if doctor.branch else None,
        "fullName": doctor.full_name,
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
        "clinicStartTime": doctor.clinic_start_time,
        "clinicEndTime": doctor.clinic_end_time,
        "slots": [_serialize_slot(s) for s in sorted_slots],
        "upcomingUnavailabilities": [
            _serialize_unavailability(u) for u in upcoming_unavails
        ],
        "todayAvailability": _compute_today_availability(doctor, today),
        "doctorSharePath": share_path,
        "doctorShareUrl": share_url,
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
        .options(joinedload(ClinicSession.clinic))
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
    return ClinicAuthContext(clinic=clinic, session=session, metadata=metadata)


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
    allowed, retry_after = clinic_login_rate_limiter.check_and_record(f"clinic-login:{metadata.ip_address}")
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail={
                "error": f"Too many sign-in attempts. Please try again in {retry_after} seconds.",
                "code": "RATE_LIMITED",
                "retryAfterSeconds": retry_after,
            },
        )

    identifier = payload.identifier.strip()
    clinic: ClinicRegistration | None = None

    if "@" in identifier:
        email = identifier.lower()
        clinic = db.scalar(select(ClinicRegistration).where(func.lower(ClinicRegistration.email) == email))
    else:
        try:
            normalized = normalize_phone(identifier)
        except HTTPException:
            normalized = identifier
        clinic = db.scalar(select(ClinicRegistration).where(ClinicRegistration.phone == normalized))

    if clinic is None or not verify_password(clinic.password_hash, payload.password):
        raise HTTPException(
            status_code=401,
            detail={"error": "Invalid mobile/email or password.", "code": "INVALID_CREDENTIALS"},
        )

    if clinic.status != "active":
        raise HTTPException(
            status_code=403,
            detail={
                "error": f"This clinic account is currently {clinic.status}. Please contact DigiQ support.",
                "code": "CLINIC_INACTIVE",
            },
        )

    now = utcnow()
    raw_token = generate_session_token()
    csrf_token = generate_csrf_token()
    expires_at = (
        now + timedelta(days=settings.session_remember_me_days)
        if payload.rememberMe
        else now + timedelta(hours=settings.session_absolute_timeout_hours)
    )

    session = ClinicSession(
        clinic_id=clinic.id,
        session_token_hash=hash_session_token(raw_token),
        csrf_token=csrf_token,
        device_name=metadata.device_name,
        browser=metadata.browser,
        operating_system=metadata.operating_system,
        ip_address=metadata.ip_address,
        created_at=now,
        last_activity_at=now,
        expires_at=expires_at,
        status="active",
    )
    db.add(session)
    db.commit()
    db.refresh(session)

    _set_clinic_cookies(
        response,
        request=request,
        raw_token=raw_token,
        csrf_token=csrf_token,
        remember_me=payload.rememberMe,
    )

    return {
        "clinic": _serialize_clinic(clinic),
        "sessionId": str(session.id),
        "csrfToken": csrf_token,
        "sessionExpiresAt": _iso(session.expires_at),
        "shareUrl": _build_share_url(request, clinic.slug),
        "message": "Signed in to Clinic Portal.",
    }


@router.get("/auth/me")
def get_clinic_me(
    request: Request,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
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

    return {
        "clinic": _serialize_clinic(ctx.clinic),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": _iso(ctx.session.expires_at),
        "shareUrl": _build_share_url(request, ctx.clinic.slug),
        "stats": {
            "doctorCount": int(doctor_total),
            "activeDoctorCount": int(doctor_active),
            "branchCount": int(branch_total),
            "activeBranchCount": int(branch_active),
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


# ---------------------------------------------------------------------------
# Doctors CRUD
# ---------------------------------------------------------------------------


def _doctor_eager_options():
    return (
        joinedload(ClinicDoctor.branch),
        selectinload(ClinicDoctor.slots),
        selectinload(ClinicDoctor.unavailabilities),
    )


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

    total_count = len(all_doctors)
    active_count = sum(1 for d in all_doctors if d.status == "active")

    filtered = list(all_doctors)
    if status:
        filtered = [d for d in filtered if d.status == status]
    if branchId:
        if branchId == "unassigned":
            filtered = [d for d in filtered if d.branch_id is None]
        else:
            b_uuid = _parse_uuid(branchId, "branch")
            filtered = [d for d in filtered if d.branch_id == b_uuid]
    if search and search.strip():
        q = search.strip().lower()
        filtered = [
            d
            for d in filtered
            if q in d.full_name.lower()
            or q in d.specialization.lower()
            or (d.qualification and q in d.qualification.lower())
            or (d.registration_number and q in d.registration_number.lower())
            or (d.branch and q in d.branch.branch_name.lower())
        ]

    return {
        "doctors": [
            _serialize_doctor(d, clinic_slug=ctx.clinic.slug, request=request)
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
    full_name = payload.fullName.strip()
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
    branch_id = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)

    doctor = ClinicDoctor(
        clinic_id=ctx.clinic.id,
        branch_id=branch_id,
        full_name=full_name,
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

    _sync_doctor_schedule(
        db,
        doctor=doctor,
        slots_input=payload.slots,
        clinic_days_input=payload.clinicDays,
        start_time_input=payload.clinicStartTime,
        end_time_input=payload.clinicEndTime,
    )
    db.commit()

    created = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "doctor": _serialize_doctor(
            created or doctor, clinic_slug=ctx.clinic.slug, request=request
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

    full_name = payload.fullName.strip()
    specialization = payload.specialization.strip()
    if len(full_name) < 2 or len(specialization) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Doctor name and specialization are required.", "code": "VALIDATION_ERROR"},
        )

    doctor.full_name = full_name
    doctor.specialization = specialization
    doctor.qualification = _clean_optional_str(payload.qualification)
    doctor.registration_number = _clean_optional_str(payload.registrationNumber)
    doctor.phone = _clean_optional_phone(payload.phone)
    doctor.email = normalize_email(payload.email)
    doctor.experience_years = payload.experienceYears
    doctor.consultation_fee = payload.consultationFee
    doctor.avg_consultation_minutes = payload.avgConsultationMinutes or 15
    doctor.bio = _clean_optional_str(payload.bio)
    doctor.branch_id = _resolve_branch_for_clinic(db, clinic=ctx.clinic, branch_id_raw=payload.branchId)
    doctor.status = payload.status
    doctor.updated_at = utcnow()

    _sync_doctor_schedule(
        db,
        doctor=doctor,
        slots_input=payload.slots,
        clinic_days_input=payload.clinicDays,
        start_time_input=payload.clinicStartTime,
        end_time_input=payload.clinicEndTime,
    )
    db.commit()

    updated = db.scalar(
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.id == doctor.id)
        .execution_options(populate_existing=True)
    )
    return {
        "doctor": _serialize_doctor(
            updated or doctor, clinic_slug=ctx.clinic.slug, request=request
        )
    }


@router.delete("/doctors/{doctor_id}")
def delete_clinic_doctor(
    doctor_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    d_uuid = _parse_uuid(doctor_id, "doctor")
    doctor = db.scalar(
        select(ClinicDoctor).where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
    )
    if doctor is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Doctor not found.", "code": "DOCTOR_NOT_FOUND"},
        )
    db.delete(doctor)
    db.commit()
    return {"deleted": True, "id": doctor_id}


@router.get("/doctors/{doctor_id}/unavailabilities")
def list_doctor_unavailabilities(
    doctor_id: str,
    includePast: bool = Query(default=False),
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
    today = _today_local()
    entries = list(doctor.unavailabilities or [])
    if not includePast:
        entries = [u for u in entries if u.unavailable_date >= today]
    entries.sort(key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""))
    return {
        "doctorId": str(doctor.id),
        "unavailabilities": [_serialize_unavailability(u) for u in entries],
    }


@router.post("/doctors/{doctor_id}/unavailabilities", status_code=201)
def create_doctor_unavailability(
    request: Request,
    doctor_id: str,
    payload: DoctorUnavailabilityInput,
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

    reason = _clean_optional_str(payload.reason)
    existing_for_date = [
        u for u in (doctor.unavailabilities or []) if u.unavailable_date == target_date
    ]
    created_entries: list[ClinicDoctorUnavailability] = []

    if payload.isFullDay:
        for existing in existing_for_date:
            db.delete(existing)
        entry = ClinicDoctorUnavailability(
            doctor_id=doctor.id,
            unavailable_date=target_date,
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
        slots_by_id = {str(s.id): s for s in (doctor.slots or [])}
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
                    detail={"error": "One or more selected slots do not belong to this doctor.", "code": "INVALID_SLOT"},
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
            refreshed or doctor, clinic_slug=ctx.clinic.slug, request=request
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
    d_uuid = _parse_uuid(doctor_id, "doctor")
    u_uuid = _parse_uuid(unavailability_id, "unavailability")
    doctor = db.scalar(
        select(ClinicDoctor).where(ClinicDoctor.id == d_uuid, ClinicDoctor.clinic_id == ctx.clinic.id)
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
            refreshed or doctor, clinic_slug=ctx.clinic.slug, request=request
        ),
    }


@router.get("/doctors/{doctor_id}/qr")
def get_doctor_qr_info(
    request: Request,
    doctor_id: str,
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
    return {
        "clinicName": ctx.clinic.clinic_name,
        "slug": ctx.clinic.slug,
        "clinicType": ctx.clinic.clinic_type,
        "doctor": _serialize_doctor(doctor, clinic_slug=ctx.clinic.slug, request=request),
        "branch": _serialize_branch(doctor.branch) if doctor.branch else None,
        "shareUrl": _build_doctor_share_url(request, ctx.clinic.slug, str(doctor.id)),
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
    branches = db.scalars(
        select(ClinicBranch)
        .where(ClinicBranch.clinic_id == ctx.clinic.id)
        .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
    ).all()

    counts_rows = db.execute(
        select(ClinicDoctor.branch_id, func.count(ClinicDoctor.id))
        .where(ClinicDoctor.clinic_id == ctx.clinic.id, ClinicDoctor.branch_id.isnot(None))
        .group_by(ClinicDoctor.branch_id)
    ).all()
    counts_by_branch = {row[0]: int(row[1]) for row in counts_rows}

    return {
        "clinicType": ctx.clinic.clinic_type,
        "branches": [_serialize_branch(b, counts_by_branch.get(b.id, 0)) for b in branches],
        "totalCount": len(branches),
        "activeCount": sum(1 for b in branches if b.status == "active"),
    }


@router.post("/branches", status_code=201)
def create_clinic_branch(
    payload: BranchInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_clinic(ctx.clinic)

    pincode = payload.pincode.strip()
    if not PINCODE_RE.match(pincode):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid 6-digit Indian pincode.", "code": "INVALID_PINCODE"},
        )

    existing_count = db.scalar(
        select(func.count(ClinicBranch.id)).where(ClinicBranch.clinic_id == ctx.clinic.id)
    ) or 0
    should_be_primary = payload.isPrimary or existing_count == 0

    if should_be_primary:
        existing_primaries = db.scalars(
            select(ClinicBranch).where(
                ClinicBranch.clinic_id == ctx.clinic.id,
                ClinicBranch.is_primary.is_(True),
            )
        ).all()
        for b in existing_primaries:
            b.is_primary = False

    branch = ClinicBranch(
        clinic_id=ctx.clinic.id,
        branch_name=payload.branchName.strip(),
        branch_code=_clean_branch_code(payload.branchCode),
        phone=_clean_optional_phone(payload.phone),
        email=normalize_email(payload.email),
        pincode=pincode,
        country=payload.country.strip(),
        state=payload.state.strip(),
        city=payload.city.strip(),
        address_line_1=payload.addressLine1.strip(),
        address_line_2=_clean_optional_str(payload.addressLine2),
        is_primary=should_be_primary,
        status=payload.status,
    )
    db.add(branch)
    db.commit()
    db.refresh(branch)
    return {"branch": _serialize_branch(branch, doctor_count=0)}


@router.put("/branches/{branch_id}")
@router.patch("/branches/{branch_id}")
def update_clinic_branch(
    branch_id: str,
    payload: BranchInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_clinic(ctx.clinic)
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

    if payload.isPrimary and not branch.is_primary:
        other_primaries = db.scalars(
            select(ClinicBranch).where(
                ClinicBranch.clinic_id == ctx.clinic.id,
                ClinicBranch.id != branch.id,
                ClinicBranch.is_primary.is_(True),
            )
        ).all()
        for other in other_primaries:
            other.is_primary = False

    branch.branch_name = payload.branchName.strip()
    branch.branch_code = _clean_branch_code(payload.branchCode)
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
    branch.updated_at = utcnow()
    db.commit()
    db.refresh(branch)

    doc_count = db.scalar(
        select(func.count(ClinicDoctor.id)).where(
            ClinicDoctor.clinic_id == ctx.clinic.id,
            ClinicDoctor.branch_id == branch.id,
        )
    ) or 0
    return {"branch": _serialize_branch(branch, doctor_count=int(doc_count))}


@router.delete("/branches/{branch_id}")
def delete_clinic_branch(
    branch_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    _require_group_clinic(ctx.clinic)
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
    if branchId:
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

    doctor_query = select(func.count(ClinicDoctor.id)).where(
        ClinicDoctor.clinic_id == ctx.clinic.id,
        ClinicDoctor.status == "active",
    )
    if branch_obj is not None:
        doctor_query = doctor_query.where(ClinicDoctor.branch_id == branch_obj.id)
    active_doctor_count = int(db.scalar(doctor_query) or 0)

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

    selected_branch_id: uuid.UUID | None = None
    if branch:
        try:
            b_uuid = uuid.UUID(branch)
            if any(b.id == b_uuid for b in branches):
                selected_branch_id = b_uuid
        except ValueError:
            pass

    doctor_stmt = (
        select(ClinicDoctor)
        .options(*_doctor_eager_options())
        .where(ClinicDoctor.clinic_id == clinic.id, ClinicDoctor.status == "active")
        .order_by(ClinicDoctor.full_name.asc())
    )
    if selected_branch_id is not None:
        doctor_stmt = doctor_stmt.where(ClinicDoctor.branch_id == selected_branch_id)

    doctors = db.scalars(doctor_stmt).unique().all()
    today = _today_local()

    def _serialize_public_doctor(d: ClinicDoctor) -> dict:
        sorted_slots = _sorted_doctor_slots(d)
        derived_days = (
            sorted({s.day_of_week for s in sorted_slots}, key=lambda day: DAY_INDEX[day])
            if sorted_slots
            else list(d.clinic_days or [])
        )
        upcoming_unavails = sorted(
            [u for u in (d.unavailabilities or []) if u.unavailable_date >= today],
            key=lambda u: (u.unavailable_date, not u.is_full_day, u.slot_start_time or ""),
        )
        return {
            "id": str(d.id),
            "fullName": d.full_name,
            "specialization": d.specialization,
            "qualification": d.qualification,
            "experienceYears": d.experience_years,
            "consultationFee": d.consultation_fee,
            "avgConsultationMinutes": d.avg_consultation_minutes,
            "bio": d.bio,
            "branchId": str(d.branch_id) if d.branch_id else None,
            "branchName": d.branch.branch_name if d.branch else None,
            "clinicDays": derived_days,
            "clinicStartTime": d.clinic_start_time,
            "clinicEndTime": d.clinic_end_time,
            "slots": [_serialize_slot(s) for s in sorted_slots],
            "upcomingUnavailabilities": [
                _serialize_unavailability(u) for u in upcoming_unavails
            ],
            "todayAvailability": _compute_today_availability(d, today),
            "doctorSharePath": f"/c/{clinic.slug}/doctors/{d.id}",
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


@router.get("/public/{slug}/doctors/{doctor_id}")
def get_public_doctor_profile(
    slug: str,
    doctor_id: str,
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

    today = _today_local()
    sorted_slots = _sorted_doctor_slots(doctor)
    derived_days = (
        sorted({s.day_of_week for s in sorted_slots}, key=lambda day: DAY_INDEX[day])
        if sorted_slots
        else list(doctor.clinic_days or [])
    )
    upcoming_unavails = sorted(
        [u for u in (doctor.unavailabilities or []) if u.unavailable_date >= today],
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
        "branch": _serialize_branch(doctor.branch) if doctor.branch else None,
        "doctor": {
            "id": str(doctor.id),
            "fullName": doctor.full_name,
            "specialization": doctor.specialization,
            "qualification": doctor.qualification,
            "experienceYears": doctor.experience_years,
            "consultationFee": doctor.consultation_fee,
            "avgConsultationMinutes": doctor.avg_consultation_minutes,
            "bio": doctor.bio,
            "branchId": str(doctor.branch_id) if doctor.branch_id else None,
            "branchName": doctor.branch.branch_name if doctor.branch else None,
            "clinicDays": derived_days,
            "clinicStartTime": doctor.clinic_start_time,
            "clinicEndTime": doctor.clinic_end_time,
            "slots": [_serialize_slot(s) for s in sorted_slots],
            "upcomingUnavailabilities": [
                _serialize_unavailability(u) for u in upcoming_unavails
            ],
            "todayAvailability": _compute_today_availability(doctor, today),
            "doctorSharePath": f"/c/{clinic.slug}/doctors/{doctor.id}",
        },
        "upcomingDays": _build_upcoming_days(doctor, today, num_days=14),
    }
