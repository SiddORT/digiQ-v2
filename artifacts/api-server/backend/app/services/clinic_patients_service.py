import uuid
from datetime import datetime, timezone

from fastapi import HTTPException, Response
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, joinedload

from app.csv_utils import (
    build_csv_response,
    format_csv_iso_ist,
    safe_filename_slug,
)
from app.models import (
    ClinicBranch,
    ClinicRegistration,
    PatientAccount,
    PatientSession,
    QueueBooking,
)
from app.routers.clinic_registration import normalize_phone
from app.services.clinic_queue_service import BOOKING_SOURCE_LABELS
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import format_hhmm_12h, today_ist
from sqlalchemy import func


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def parse_optional_uuid(raw: str | None, label: str) -> uuid.UUID | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Invalid {label} ID format.",
                "code": f"INVALID_{label.upper()}_ID",
            },
        )


def safe_norm_phone(raw: str | None) -> str:
    if not raw:
        return ""
    try:
        return normalize_phone(raw)
    except Exception:
        return "".join(ch for ch in raw if ch.isdigit())


def serialize_booking_record(booking: QueueBooking) -> dict:
    doctor = booking.doctor
    branch = booking.branch
    return {
        "id": str(booking.id),
        "tokenNumber": booking.token_number,
        "tokenCode": booking.token_code,
        "queuePosition": booking.queue_position,
        "bookingDate": booking.booking_date.isoformat(),
        "slotId": str(booking.slot_id) if booking.slot_id else None,
        "slotStartTime": booking.slot_start_time,
        "slotEndTime": booking.slot_end_time,
        "slotLabel": booking.slot_label,
        "doctorId": str(booking.doctor_id),
        "doctorName": format_doctor(doctor),
        "doctorSpecialization": doctor.specialization if doctor else None,
        "branchId": str(booking.branch_id) if booking.branch_id else None,
        "branchName": branch.branch_name if branch else None,
        "patientId": str(booking.patient_id) if booking.patient_id else None,
        "patientName": booking.patient_name,
        "patientPhone": booking.patient_phone,
        "patientEmail": booking.patient_email,
        "patientAge": booking.patient_age,
        "patientGender": booking.patient_gender,
        "notes": booking.notes,
        "bookingSource": booking.booking_source,
        "bookingSourceLabel": BOOKING_SOURCE_LABELS.get(
            booking.booking_source, booking.booking_source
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
        "tentativeTime": booking.tentative_time,
        "tentativeTimeDisplay": format_hhmm_12h(booking.tentative_time),
        "recommendedArrivalTime": booking.recommended_arrival_time,
        "recommendedArrivalTimeDisplay": format_hhmm_12h(
            booking.recommended_arrival_time
        ),
        "checkedInAt": _iso(booking.checked_in_at),
        "consultationStartedAt": _iso(booking.consultation_started_at),
        "completedAt": _iso(booking.completed_at),
        "cancelledAt": _iso(booking.cancelled_at),
        "cancelReason": booking.cancel_reason,
        "createdAt": _iso(booking.created_at),
    }


def _resolve_effective_branch_uuid(
    branch_id: str | None,
    scoped_branch: ClinicBranch | None,
) -> uuid.UUID | None:
    if scoped_branch is not None:
        return scoped_branch.id
    return parse_optional_uuid(branch_id, "branch")


def query_clinic_patients(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch_id: str | None = None,
    scoped_branch: ClinicBranch | None = None,
    doctor_id: str | None = None,
    search: str | None = None,
    include_admin_fields: bool = True,
) -> list[dict]:
    branch_uuid = _resolve_effective_branch_uuid(branch_id, scoped_branch)
    doctor_uuid = parse_optional_uuid(doctor_id, "doctor")

    query = (
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.doctor),
            joinedload(QueueBooking.branch),
            joinedload(QueueBooking.patient),
        )
        .where(QueueBooking.clinic_id == clinic.id)
    )
    if branch_uuid is not None:
        query = query.where(QueueBooking.branch_id == branch_uuid)
    if doctor_uuid is not None:
        query = query.where(QueueBooking.doctor_id == doctor_uuid)

    bookings = list(
        db.scalars(query.order_by(QueueBooking.created_at.desc())).all()
    )

    phones = {b.patient_phone for b in bookings if b.patient_phone}
    norm_phones = {safe_norm_phone(p) for p in phones if p}
    candidate_phones = phones | norm_phones
    accounts_by_phone: dict[str, PatientAccount] = {}
    if candidate_phones:
        accounts = list(
            db.scalars(
                select(PatientAccount).where(PatientAccount.phone.in_(candidate_phones))
            ).all()
        )
        for acc in accounts:
            accounts_by_phone[acc.phone] = acc
            accounts_by_phone[safe_norm_phone(acc.phone)] = acc

    grouped: dict[str, dict] = {}
    for b in bookings:
        account = (
            b.patient
            or accounts_by_phone.get(b.patient_phone)
            or accounts_by_phone.get(safe_norm_phone(b.patient_phone))
        )
        norm_p = safe_norm_phone(b.patient_phone)
        key = str(account.id) if account else f"phone:{norm_p or b.patient_phone}"

        entry = grouped.get(key)
        if entry is None:
            entry = {
                "patientKey": key,
                "patientId": str(account.id) if account else None,
                "fullName": account.full_name if account else b.patient_name,
                "phone": account.phone if account else b.patient_phone,
                "email": account.email if account else None,
                "age": account.age
                if (account and account.age is not None)
                else b.patient_age,
                "gender": account.gender
                if (account and account.gender)
                else b.patient_gender,
                "hasAccount": account is not None,
                "accountStatus": account.status if account else "guest",
                "accountCreatedAt": _iso(account.created_at) if account else None,
                "lastLoginAt": _iso(account.last_login_at) if account else None,
                "firstBookedAt": b.created_at,
                "lastBookedAt": b.created_at,
                "lastBookingDate": b.booking_date,
                "totalBookings": 0,
                "completedBookings": 0,
                "activeBookings": 0,
                "missedBookings": 0,
                "cancelledBookings": 0,
                "_doctors": set(),
                "_branches": set(),
            }
            grouped[key] = entry

        entry["totalBookings"] += 1
        if b.status == "completed":
            entry["completedBookings"] += 1
        elif b.status in ("booked", "checked_in", "in_consultation"):
            entry["activeBookings"] += 1
        elif b.status == "missed":
            entry["missedBookings"] += 1
        elif b.status in ("cancelled", "no_show"):
            entry["cancelledBookings"] += 1

        if b.created_at and (
            entry["firstBookedAt"] is None or b.created_at < entry["firstBookedAt"]
        ):
            entry["firstBookedAt"] = b.created_at
        if b.created_at and (
            entry["lastBookedAt"] is None or b.created_at > entry["lastBookedAt"]
        ):
            entry["lastBookedAt"] = b.created_at
        if b.booking_date and (
            entry["lastBookingDate"] is None or b.booking_date > entry["lastBookingDate"]
        ):
            entry["lastBookingDate"] = b.booking_date
        if b.doctor:
            entry["_doctors"].add(format_doctor(b.doctor))
        if b.branch:
            entry["_branches"].add(b.branch.branch_name)

    items = []
    search_term = (search or "").strip().lower()
    for entry in grouped.values():
        if search_term:
            haystack = " ".join(
                filter(
                    None,
                    [
                        entry["fullName"],
                        entry["phone"],
                        entry["email"] or "",
                    ],
                )
            ).lower()
            if search_term not in haystack:
                continue
        item = {
            "patientKey": entry["patientKey"],
            "patientId": entry["patientId"],
            "fullName": entry["fullName"],
            "phone": entry["phone"],
            "email": entry["email"],
            "age": entry["age"],
            "gender": entry["gender"],
            "hasAccount": entry["hasAccount"],
            "accountStatus": entry["accountStatus"],
            "firstBookedAt": _iso(entry["firstBookedAt"]),
            "lastBookedAt": _iso(entry["lastBookedAt"]),
            "lastBookingDate": entry["lastBookingDate"].isoformat()
            if entry["lastBookingDate"]
            else None,
            "totalBookings": entry["totalBookings"],
            "completedBookings": entry["completedBookings"],
            "activeBookings": entry["activeBookings"],
            "missedBookings": entry["missedBookings"],
            "cancelledBookings": entry["cancelledBookings"],
            "doctorsVisited": sorted(entry["_doctors"]),
            "branchesVisited": sorted(entry["_branches"]),
        }
        if include_admin_fields:
            item["accountCreatedAt"] = entry["accountCreatedAt"]
            item["lastLoginAt"] = entry["lastLoginAt"]
        items.append(item)

    items.sort(key=lambda x: x["lastBookedAt"] or "", reverse=True)
    return items


def build_clinic_patients_csv_response(
    *,
    clinic: ClinicRegistration,
    items: list[dict],
    include_admin_fields: bool = True,
) -> Response:
    if include_admin_fields:
        headers = [
            "Patient Name",
            "Phone",
            "Email",
            "Age",
            "Gender",
            "Account Type",
            "Account Status",
            "First Booked (IST)",
            "Last Booked (IST)",
            "Last Booking Date",
            "Last Login (IST)",
            "Total Tokens",
            "Completed Tokens",
            "Active Tokens",
            "Missed Tokens",
            "Cancelled Tokens",
            "Doctors Visited",
            "Branches Visited",
        ]
    else:
        headers = [
            "Patient Name",
            "Phone",
            "Email",
            "Age",
            "Gender",
            "Account Type",
            "Account Status",
            "First Booked (IST)",
            "Last Booked (IST)",
            "Last Booking Date",
            "Total Tokens",
            "Completed Tokens",
            "Active Tokens",
            "Missed Tokens",
            "Cancelled Tokens",
            "Doctors Visited",
            "Branches Visited",
        ]

    rows: list[list[object]] = []
    for p in items:
        row: list[object] = [
            p["fullName"],
            p["phone"],
            p["email"] or "",
            p["age"] if p["age"] is not None else "",
            p["gender"] or "",
            "Registered" if p["hasAccount"] else "Guest",
            p["accountStatus"] or "",
            format_csv_iso_ist(p["firstBookedAt"]),
            format_csv_iso_ist(p["lastBookedAt"]),
            p["lastBookingDate"] or "",
        ]
        if include_admin_fields:
            row.append(format_csv_iso_ist(p.get("lastLoginAt")))
        row.extend(
            [
                p["totalBookings"],
                p["completedBookings"],
                p["activeBookings"],
                p["missedBookings"],
                p["cancelledBookings"],
                "; ".join(p["doctorsVisited"]),
                "; ".join(p["branchesVisited"]),
            ]
        )
        rows.append(row)

    filename = f"{safe_filename_slug(clinic.slug, default='clinic')}-patients-{today_ist().isoformat()}.csv"
    return build_csv_response(headers, rows, filename)


def get_clinic_patient_detail(
    db: Session,
    *,
    clinic: ClinicRegistration,
    patient_key: str,
    branch_id: str | None = None,
    scoped_branch: ClinicBranch | None = None,
    doctor_id: str | None = None,
    include_sessions: bool = True,
) -> dict:
    branch_uuid = _resolve_effective_branch_uuid(branch_id, scoped_branch)
    doctor_uuid = parse_optional_uuid(doctor_id, "doctor")

    account: PatientAccount | None = None
    phone_candidates: set[str] = set()

    if patient_key.startswith("phone:"):
        raw_phone = patient_key[len("phone:") :].strip()
        if not raw_phone:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Invalid patient identifier.",
                    "code": "INVALID_PATIENT_KEY",
                },
            )
        norm_p = safe_norm_phone(raw_phone)
        phone_candidates = {raw_phone, norm_p} - {""}
        account = db.scalar(
            select(PatientAccount).where(PatientAccount.phone.in_(phone_candidates))
        )
    else:
        try:
            patient_uuid = uuid.UUID(patient_key.strip())
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Invalid patient identifier.",
                    "code": "INVALID_PATIENT_KEY",
                },
            )
        account = db.get(PatientAccount, patient_uuid)
        if account is None:
            raise HTTPException(
                status_code=404,
                detail={
                    "error": "Patient account not found.",
                    "code": "PATIENT_NOT_FOUND",
                },
            )
        phone_candidates = {account.phone, safe_norm_phone(account.phone)} - {""}

    conditions = []
    if account is not None:
        conditions.append(QueueBooking.patient_id == account.id)
    if phone_candidates:
        conditions.append(QueueBooking.patient_phone.in_(phone_candidates))

    query = (
        select(QueueBooking)
        .options(joinedload(QueueBooking.doctor), joinedload(QueueBooking.branch))
        .where(
            QueueBooking.clinic_id == clinic.id,
            or_(*conditions),
        )
    )
    if branch_uuid is not None:
        query = query.where(QueueBooking.branch_id == branch_uuid)
    if doctor_uuid is not None:
        query = query.where(QueueBooking.doctor_id == doctor_uuid)

    bookings = list(
        db.scalars(
            query.order_by(
                QueueBooking.booking_date.desc(),
                QueueBooking.created_at.desc(),
            )
        ).all()
    )

    # For Clinic Portal (include_sessions=False), require at least one booking in scope
    # so a clinic/branch cannot inspect arbitrary global patient accounts.
    if not bookings and (not include_sessions or account is None):
        raise HTTPException(
            status_code=404,
            detail={
                "error": "No appointments found for this patient at this clinic.",
                "code": "PATIENT_NOT_FOUND",
            },
        )

    latest_booking = bookings[0] if bookings else None
    first_booked_at = min(
        (b.created_at for b in bookings if b.created_at), default=None
    )
    last_booked_at = max((b.created_at for b in bookings if b.created_at), default=None)

    patient_payload: dict = {
        "patientKey": str(account.id) if account else patient_key,
        "patientId": str(account.id) if account else None,
        "fullName": account.full_name
        if account
        else (latest_booking.patient_name if latest_booking else "Patient"),
        "phone": account.phone
        if account
        else (latest_booking.patient_phone if latest_booking else ""),
        "email": account.email if account else None,
        "age": account.age
        if (account and account.age is not None)
        else (latest_booking.patient_age if latest_booking else None),
        "gender": account.gender
        if (account and account.gender)
        else (latest_booking.patient_gender if latest_booking else None),
        "hasAccount": account is not None,
        "accountStatus": account.status if account else "guest",
        "firstBookedAt": _iso(first_booked_at),
        "lastBookedAt": _iso(last_booked_at),
    }

    if include_sessions:
        sessions: list[PatientSession] = []
        first_login_at: datetime | None = None
        if account is not None:
            sessions = list(
                db.scalars(
                    select(PatientSession)
                    .where(PatientSession.patient_id == account.id)
                    .order_by(PatientSession.created_at.desc())
                    .limit(10)
                ).all()
            )
            first_login_at = db.scalar(
                select(func.min(PatientSession.created_at)).where(
                    PatientSession.patient_id == account.id
                )
            )
            session_count = (
                db.scalar(
                    select(func.count(PatientSession.id)).where(
                        PatientSession.patient_id == account.id
                    )
                )
                or 0
            )
        else:
            session_count = 0

        patient_payload.update(
            {
                "accountCreatedAt": _iso(account.created_at) if account else None,
                "firstLoginAt": _iso(first_login_at),
                "lastLoginAt": _iso(account.last_login_at) if account else None,
                "sessionCount": int(session_count),
                "recentSessions": [
                    {
                        "id": str(s.id),
                        "deviceName": s.device_name,
                        "browser": s.browser,
                        "operatingSystem": s.operating_system,
                        "ipAddress": s.ip_address,
                        "createdAt": _iso(s.created_at),
                        "lastSeenAt": _iso(s.last_seen_at),
                        "revokedAt": _iso(s.revoked_at),
                    }
                    for s in sessions
                ],
            }
        )

    return {
        "patient": patient_payload,
        "summary": {
            "totalBookings": len(bookings),
            "completed": sum(1 for b in bookings if b.status == "completed"),
            "active": sum(
                1
                for b in bookings
                if b.status in ("booked", "checked_in", "in_consultation")
            ),
            "missed": sum(1 for b in bookings if b.status == "missed"),
            "cancelled": sum(
                1 for b in bookings if b.status in ("cancelled", "no_show")
            ),
            "uniqueDoctors": len({str(b.doctor_id) for b in bookings}),
            "uniqueBranches": len({str(b.branch_id) for b in bookings if b.branch_id}),
        },
        "appointments": [serialize_booking_record(b) for b in bookings],
    }
