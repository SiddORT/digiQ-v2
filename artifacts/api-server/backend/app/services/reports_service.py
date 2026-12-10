import csv
import io
import re
import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from statistics import median

from fastapi import HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.models import (
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    DoctorSpecialization,
    FeedbackEntry,
    QueueBooking,
    QueueSession,
)
from app.services.clinic_queue_service import BOOKING_SOURCE_LABELS
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import (
    ACTIVE_CAPACITY_EXCLUDED_STATUSES,
    DATE_ISO_RE,
    IST,
    VALID_DAYS,
    compute_slot_capacity,
    format_hhmm_12h,
    today_ist,
)
from app.services.rbac_service import get_scoped_clinic_ids

VALID_BOOKING_SOURCES = ("qr_guest", "qr_patient", "portal_guest", "walk_in", "phone")
_PHONE_OR_NUM_RE = re.compile(r"^[+-]?\d[\d\s\-().]*$")


def _to_ist_date(dt: datetime | None) -> date | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST).date()


def _fmt_ist_dt(dt: datetime | None) -> str:
    if dt is None:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST).strftime("%Y-%m-%d %H:%M")


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _pct(num: float, den: float) -> float:
    if den <= 0:
        return 0.0
    return round((num / den) * 100.0, 1)


def _round1(val: float | None) -> float | None:
    if val is None:
        return None
    return round(val, 1)


def parse_date_range(start_date: str | None, end_date: str | None) -> tuple[date, date]:
    today = today_ist()
    default_start = today - timedelta(days=29)

    def _parse(raw: str | None, fallback: date, label: str) -> date:
        if not raw or not raw.strip():
            return fallback
        clean = raw.strip()
        if not DATE_ISO_RE.match(clean):
            raise HTTPException(
                status_code=400,
                detail={"error": f"{label} must use YYYY-MM-DD format.", "code": "INVALID_DATE"},
            )
        try:
            return date.fromisoformat(clean)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={"error": f"Invalid {label}.", "code": "INVALID_DATE"},
            )

    start_dt = _parse(start_date, default_start, "Start date")
    end_dt = _parse(end_date, today, "End date")
    if end_dt < start_dt:
        raise HTTPException(
            status_code=400,
            detail={"error": "End date must be on or after the start date.", "code": "INVALID_DATE_RANGE"},
        )
    if (end_dt - start_dt).days > 366:
        raise HTTPException(
            status_code=400,
            detail={"error": "Date range cannot exceed 366 days.", "code": "DATE_RANGE_TOO_LONG"},
        )
    return start_dt, end_dt


def parse_optional_clinic_filter(
    db: Session,
    user: AdminUser,
    clinic_id: str | None,
) -> tuple[set[uuid.UUID] | None, uuid.UUID | None]:
    """
    Returns (effective_clinic_ids, parsed_clinic_uuid).
    effective_clinic_ids is None when unrestricted and no specific clinic filter was supplied.
    Raises 400 for invalid UUID and 403 if the requested clinic is outside the admin's scope.
    """
    scoped = get_scoped_clinic_ids(db, user)
    if not clinic_id or not clinic_id.strip() or clinic_id.strip().lower() == "all":
        return scoped, None

    try:
        parsed = uuid.UUID(clinic_id.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid clinic ID format.", "code": "INVALID_CLINIC_ID"},
        )

    if scoped is not None and parsed not in scoped:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "This clinic is outside your assigned clinic scope.",
                "code": "CLINIC_OUT_OF_SCOPE",
            },
        )
    return {parsed}, parsed


def normalize_booking_source(raw: str | None) -> str | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    clean = raw.strip().lower()
    if clean not in VALID_BOOKING_SOURCES:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid booking source '{raw}'.", "code": "INVALID_BOOKING_SOURCE"},
        )
    return clean


def normalize_specialization(raw: str | None) -> str | None:
    if not raw or not raw.strip() or raw.strip().lower() == "all":
        return None
    return raw.strip()


def resolve_granularity(start_dt: date, end_dt: date, granularity: str | None = "auto") -> str:
    clean = (granularity or "auto").strip().lower()
    if clean in ("daily", "weekly", "monthly"):
        return clean
    span = (end_dt - start_dt).days + 1
    if span <= 31:
        return "daily"
    if span <= 120:
        return "weekly"
    return "monthly"


def _bucket_key_and_label(d: date, gran: str) -> tuple[str, str]:
    if gran == "daily":
        return d.isoformat(), d.strftime("%d %b")
    if gran == "weekly":
        week_start = d - timedelta(days=d.weekday())
        return week_start.isoformat(), f"Wk {week_start.strftime('%d %b')}"
    month_start = d.replace(day=1)
    return month_start.strftime("%Y-%m"), month_start.strftime("%b %Y")


def _generate_buckets(start_dt: date, end_dt: date, gran: str) -> list[tuple[str, str]]:
    buckets: list[tuple[str, str]] = []
    seen: set[str] = set()
    cur = start_dt
    while cur <= end_dt:
        key, label = _bucket_key_and_label(cur, gran)
        if key not in seen:
            seen.add(key)
            buckets.append((key, label))
        cur += timedelta(days=1)
    return buckets


def _csv_safe(value: object) -> str:
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    first = text[0]
    if first in ("=", "@", "\t", "\r"):
        return f"'{text}"
    if first in ("+", "-") and not _PHONE_OR_NUM_RE.match(text):
        return f"'{text}"
    return text


def build_csv_response(headers: list[str], rows: list[list[object]], filename: str) -> Response:
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([_csv_safe(cell) for cell in row])
    return Response(
        content=buf.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


def get_report_filter_options(db: Session, user: AdminUser) -> dict:
    scoped = get_scoped_clinic_ids(db, user)

    clinics_q = select(ClinicRegistration).order_by(ClinicRegistration.clinic_name.asc())
    if scoped is not None:
        if not scoped:
            clinics = []
        else:
            clinics = list(db.scalars(clinics_q.where(ClinicRegistration.id.in_(scoped))).all())
    else:
        clinics = list(db.scalars(clinics_q).all())

    spec_names: set[str] = set()
    for s in db.scalars(
        select(DoctorSpecialization.name).where(DoctorSpecialization.status == "active")
    ).all():
        if s and s.strip():
            spec_names.add(s.strip())

    doc_spec_q = select(ClinicDoctor.specialization).distinct()
    if scoped is not None:
        if scoped:
            doc_spec_q = doc_spec_q.where(ClinicDoctor.clinic_id.in_(scoped))
            for s in db.scalars(doc_spec_q).all():
                if s and s.strip():
                    spec_names.add(s.strip())
    else:
        for s in db.scalars(doc_spec_q).all():
            if s and s.strip():
                spec_names.add(s.strip())

    today = today_ist()
    return {
        "clinics": [
            {
                "id": str(c.id),
                "clinicName": c.clinic_name,
                "clinicType": c.clinic_type,
                "city": c.city,
                "status": c.status,
            }
            for c in clinics
        ],
        "specializations": sorted(spec_names, key=lambda x: x.lower()),
        "bookingSources": [
            {"value": src, "label": BOOKING_SOURCE_LABELS.get(src, src)}
            for src in VALID_BOOKING_SOURCES
        ],
        "defaultStartDate": (today - timedelta(days=29)).isoformat(),
        "defaultEndDate": today.isoformat(),
    }


def _load_scoped_clinics(
    db: Session,
    effective_clinic_ids: set[uuid.UUID] | None,
) -> list[ClinicRegistration]:
    q = select(ClinicRegistration).order_by(ClinicRegistration.created_at.desc())
    if effective_clinic_ids is not None:
        if not effective_clinic_ids:
            return []
        q = q.where(ClinicRegistration.id.in_(effective_clinic_ids))
    return list(db.scalars(q).all())


def _load_scoped_doctors(
    db: Session,
    effective_clinic_ids: set[uuid.UUID] | None,
    specialization: str | None = None,
) -> list[ClinicDoctor]:
    q = select(ClinicDoctor)
    if effective_clinic_ids is not None:
        if not effective_clinic_ids:
            return []
        q = q.where(ClinicDoctor.clinic_id.in_(effective_clinic_ids))
    doctors = list(db.scalars(q).all())
    if specialization:
        spec_lower = specialization.lower()
        doctors = [d for d in doctors if (d.specialization or "").strip().lower() == spec_lower]
    return doctors


def _load_scoped_bookings(
    db: Session,
    effective_clinic_ids: set[uuid.UUID] | None,
    start_dt: date,
    end_dt: date,
    specialization: str | None = None,
    booking_source: str | None = None,
) -> list[QueueBooking]:
    if effective_clinic_ids is not None and not effective_clinic_ids:
        return []

    q = (
        select(QueueBooking)
        .options(
            joinedload(QueueBooking.clinic),
            joinedload(QueueBooking.doctor),
            joinedload(QueueBooking.branch),
        )
        .where(
            QueueBooking.booking_date >= start_dt,
            QueueBooking.booking_date <= end_dt,
        )
    )
    if effective_clinic_ids is not None:
        q = q.where(QueueBooking.clinic_id.in_(effective_clinic_ids))
    if booking_source:
        q = q.where(QueueBooking.booking_source == booking_source)

    bookings = list(db.scalars(q).all())
    if specialization:
        spec_lower = specialization.lower()
        bookings = [
            b
            for b in bookings
            if b.doctor is not None and (b.doctor.specialization or "").strip().lower() == spec_lower
        ]
    return bookings


# ---------------------------------------------------------------------------
# 1. Network & Clinic Growth Report
# ---------------------------------------------------------------------------


def build_growth_report(
    db: Session,
    *,
    user: AdminUser,
    start_date: str | None,
    end_date: str | None,
    clinic_id: str | None = None,
    specialization: str | None = None,
    granularity: str | None = "auto",
) -> dict:
    start_dt, end_dt = parse_date_range(start_date, end_date)
    effective_ids, _ = parse_optional_clinic_filter(db, user, clinic_id)
    spec = normalize_specialization(specialization)
    gran = resolve_granularity(start_dt, end_dt, granularity)

    clinics = _load_scoped_clinics(db, effective_ids)
    doctors = _load_scoped_doctors(db, effective_ids, specialization=spec)

    if spec:
        matching_clinic_ids = {d.clinic_id for d in doctors if d.clinic_id is not None}
        clinics = [c for c in clinics if c.id in matching_clinic_ids]

    clinic_ids = {c.id for c in clinics}
    if clinic_ids:
        branches = list(
            db.scalars(select(ClinicBranch).where(ClinicBranch.clinic_id.in_(clinic_ids))).all()
        )
    else:
        branches = []

    branches_by_clinic: dict[uuid.UUID, list[ClinicBranch]] = defaultdict(list)
    for b in branches:
        branches_by_clinic[b.clinic_id].append(b)

    doctors_by_clinic: dict[uuid.UUID, list[ClinicDoctor]] = defaultdict(list)
    for d in doctors:
        if d.clinic_id in clinic_ids:
            doctors_by_clinic[d.clinic_id].append(d)

    total_clinics = len(clinics)
    new_clinics_in_period = sum(
        1 for c in clinics if (cd := _to_ist_date(c.created_at)) is not None and start_dt <= cd <= end_dt
    )
    active_clinics = sum(1 for c in clinics if c.status == "active")
    pending_clinics = sum(1 for c in clinics if c.status == "pending")
    suspended_clinics = sum(1 for c in clinics if c.status == "suspended")
    individual_clinics = sum(1 for c in clinics if c.clinic_type == "individual")
    group_clinics = sum(1 for c in clinics if c.clinic_type == "group")

    total_branches = len(branches)
    active_branches = sum(1 for b in branches if b.status == "active")
    group_clinics_with_branches = sum(
        1 for c in clinics if c.clinic_type == "group" and len(branches_by_clinic.get(c.id, [])) > 0
    )
    branch_adoption_rate = _pct(group_clinics_with_branches, group_clinics)
    avg_branches_per_group = round(total_branches / group_clinics, 2) if group_clinics > 0 else 0.0

    total_doctors = len(doctors)
    active_doctors = sum(1 for d in doctors if d.status == "active")
    new_doctors_in_period = sum(
        1 for d in doctors if (dd := _to_ist_date(d.created_at)) is not None and start_dt <= dd <= end_dt
    )
    accepted_doctors = sum(1 for d in doctors if d.portal_link_status == "accepted")
    pending_invite_doctors = sum(
        1 for d in doctors if d.portal_link_status in ("invite_sent", "pending_acceptance")
    )
    declined_doctors = sum(1 for d in doctors if d.portal_link_status == "declined")
    not_invited_doctors = sum(1 for d in doctors if d.portal_link_status == "not_invited")
    invited_doctors = accepted_doctors + pending_invite_doctors + declined_doctors

    portal_acceptance_rate = _pct(accepted_doctors, invited_doctors)
    portal_onboarding_rate = _pct(accepted_doctors, total_doctors)

    # Trend buckets
    buckets = _generate_buckets(start_dt, end_dt, gran)
    new_clinics_bucket: dict[str, int] = defaultdict(int)
    new_doctors_bucket: dict[str, int] = defaultdict(int)
    new_branches_bucket: dict[str, int] = defaultdict(int)

    clinics_before_start = 0
    for c in clinics:
        cd = _to_ist_date(c.created_at)
        if cd is None:
            continue
        if cd < start_dt:
            clinics_before_start += 1
        elif cd <= end_dt:
            bkey, _ = _bucket_key_and_label(cd, gran)
            new_clinics_bucket[bkey] += 1

    for d in doctors:
        dd = _to_ist_date(d.created_at)
        if dd is not None and start_dt <= dd <= end_dt:
            bkey, _ = _bucket_key_and_label(dd, gran)
            new_doctors_bucket[bkey] += 1

    for b in branches:
        bd = _to_ist_date(b.created_at)
        if bd is not None and start_dt <= bd <= end_dt:
            bkey, _ = _bucket_key_and_label(bd, gran)
            new_branches_bucket[bkey] += 1

    trend = []
    running_clinics = clinics_before_start
    for bkey, label in buckets:
        nc = new_clinics_bucket.get(bkey, 0)
        running_clinics += nc
        trend.append(
            {
                "bucket": bkey,
                "label": label,
                "newClinics": nc,
                "cumulativeClinics": running_clinics,
                "newDoctors": new_doctors_bucket.get(bkey, 0),
                "newBranches": new_branches_bucket.get(bkey, 0),
            }
        )

    type_split = [
        {"key": "individual", "name": "Individual", "count": individual_clinics, "pct": _pct(individual_clinics, total_clinics)},
        {"key": "group", "name": "Group", "count": group_clinics, "pct": _pct(group_clinics, total_clinics)},
    ]
    status_split = [
        {"key": "active", "name": "Active", "count": active_clinics, "pct": _pct(active_clinics, total_clinics)},
        {"key": "pending", "name": "Pending", "count": pending_clinics, "pct": _pct(pending_clinics, total_clinics)},
        {"key": "suspended", "name": "Suspended", "count": suspended_clinics, "pct": _pct(suspended_clinics, total_clinics)},
    ]
    doctor_portal_split = [
        {"key": "accepted", "name": "Accepted", "count": accepted_doctors, "pct": _pct(accepted_doctors, total_doctors)},
        {"key": "pending", "name": "Invited / Pending", "count": pending_invite_doctors, "pct": _pct(pending_invite_doctors, total_doctors)},
        {"key": "not_invited", "name": "Not Invited", "count": not_invited_doctors, "pct": _pct(not_invited_doctors, total_doctors)},
        {"key": "declined", "name": "Declined", "count": declined_doctors, "pct": _pct(declined_doctors, total_doctors)},
    ]

    clinic_rows = []
    for c in clinics:
        c_branches = branches_by_clinic.get(c.id, [])
        c_doctors = doctors_by_clinic.get(c.id, [])
        c_accepted = sum(1 for d in c_doctors if d.portal_link_status == "accepted")
        c_invited = sum(
            1 for d in c_doctors if d.portal_link_status in ("invite_sent", "pending_acceptance", "accepted", "declined")
        )
        clinic_rows.append(
            {
                "clinicId": str(c.id),
                "clinicName": c.clinic_name,
                "slug": c.slug,
                "clinicType": c.clinic_type,
                "status": c.status,
                "city": c.city or "",
                "state": c.state or "",
                "registeredAt": _iso(c.created_at),
                "branchCount": len(c_branches),
                "activeBranchCount": sum(1 for b in c_branches if b.status == "active"),
                "doctorCount": len(c_doctors),
                "activeDoctorCount": sum(1 for d in c_doctors if d.status == "active"),
                "invitedDoctors": c_invited,
                "acceptedPortalDoctors": c_accepted,
                "portalAcceptanceRate": _pct(c_accepted, c_invited),
            }
        )

    return {
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "granularity": gran,
        "summary": {
            "totalClinics": total_clinics,
            "newClinicsInPeriod": new_clinics_in_period,
            "activeClinics": active_clinics,
            "pendingClinics": pending_clinics,
            "suspendedClinics": suspended_clinics,
            "individualClinics": individual_clinics,
            "groupClinics": group_clinics,
            "totalBranches": total_branches,
            "activeBranches": active_branches,
            "groupClinicsWithBranches": group_clinics_with_branches,
            "branchAdoptionRate": branch_adoption_rate,
            "avgBranchesPerGroup": avg_branches_per_group,
            "totalDoctors": total_doctors,
            "activeDoctors": active_doctors,
            "newDoctorsInPeriod": new_doctors_in_period,
            "invitedDoctors": invited_doctors,
            "acceptedDoctors": accepted_doctors,
            "pendingInviteDoctors": pending_invite_doctors,
            "declinedDoctors": declined_doctors,
            "notInvitedDoctors": not_invited_doctors,
            "portalAcceptanceRate": portal_acceptance_rate,
            "portalOnboardingRate": portal_onboarding_rate,
        },
        "trend": trend,
        "typeSplit": type_split,
        "statusSplit": status_split,
        "doctorPortalSplit": doctor_portal_split,
        "clinicRows": clinic_rows,
    }


def export_growth_csv(report: dict) -> Response:
    headers = [
        "Clinic Name",
        "Slug",
        "Type",
        "Status",
        "City",
        "State",
        "Registered At (IST)",
        "Total Branches",
        "Active Branches",
        "Total Doctors",
        "Active Doctors",
        "Invited Doctors",
        "Portal Accepted Doctors",
        "Portal Acceptance Rate (%)",
    ]
    rows: list[list[object]] = []
    for r in report["clinicRows"]:
        reg_str = ""
        if r["registeredAt"]:
            try:
                reg_str = _fmt_ist_dt(datetime.fromisoformat(r["registeredAt"]))
            except ValueError:
                reg_str = r["registeredAt"]
        rows.append(
            [
                r["clinicName"],
                r["slug"],
                r["clinicType"].capitalize(),
                r["status"].capitalize(),
                r["city"],
                r["state"],
                reg_str,
                r["branchCount"],
                r["activeBranchCount"],
                r["doctorCount"],
                r["activeDoctorCount"],
                r["invitedDoctors"],
                r["acceptedPortalDoctors"],
                r["portalAcceptanceRate"],
            ]
        )
    filename = f"digiq-network-growth-{report['startDate']}-to-{report['endDate']}.csv"
    return build_csv_response(headers, rows, filename)


# ---------------------------------------------------------------------------
# 2. Platform Token & Queue Throughput Report
# ---------------------------------------------------------------------------


def build_throughput_report(
    db: Session,
    *,
    user: AdminUser,
    start_date: str | None,
    end_date: str | None,
    clinic_id: str | None = None,
    specialization: str | None = None,
    booking_source: str | None = None,
    granularity: str | None = "auto",
) -> dict:
    start_dt, end_dt = parse_date_range(start_date, end_date)
    effective_ids, _ = parse_optional_clinic_filter(db, user, clinic_id)
    spec = normalize_specialization(specialization)
    source = normalize_booking_source(booking_source)
    gran = resolve_granularity(start_dt, end_dt, granularity)

    bookings = _load_scoped_bookings(
        db,
        effective_ids,
        start_dt,
        end_dt,
        specialization=spec,
        booking_source=source,
    )

    total_tokens = len(bookings)
    completed = sum(1 for b in bookings if b.status == "completed")
    cancelled = sum(1 for b in bookings if b.status == "cancelled")
    no_show = sum(1 for b in bookings if b.status == "no_show")
    missed = sum(1 for b in bookings if b.status == "missed")
    active = sum(1 for b in bookings if b.status in ("booked", "checked_in", "in_consultation"))

    def _patient_key(b: QueueBooking) -> str:
        if b.patient_id:
            return f"id:{b.patient_id}"
        digits = "".join(ch for ch in (b.patient_phone or "") if ch.isdigit())
        return f"ph:{digits or b.patient_phone}"

    unique_patients = len({_patient_key(b) for b in bookings})
    active_clinics_with_tokens = len({b.clinic_id for b in bookings})

    buckets = _generate_buckets(start_dt, end_dt, gran)
    bucket_stats: dict[str, dict[str, int]] = {
        bkey: {"total": 0, "completed": 0, "cancelled": 0, "noShow": 0, "missed": 0, "active": 0}
        for bkey, _ in buckets
    }

    channel_counts: dict[str, dict[str, int]] = {
        src: {"count": 0, "completed": 0} for src in VALID_BOOKING_SOURCES
    }
    clinic_agg: dict[uuid.UUID, dict] = {}

    for b in bookings:
        bkey, _ = _bucket_key_and_label(b.booking_date, gran)
        if bkey in bucket_stats:
            bs = bucket_stats[bkey]
            bs["total"] += 1
            if b.status == "completed":
                bs["completed"] += 1
            elif b.status == "cancelled":
                bs["cancelled"] += 1
            elif b.status == "no_show":
                bs["noShow"] += 1
            elif b.status == "missed":
                bs["missed"] += 1
            else:
                bs["active"] += 1

        src_key = b.booking_source if b.booking_source in channel_counts else "qr_guest"
        channel_counts[src_key]["count"] += 1
        if b.status == "completed":
            channel_counts[src_key]["completed"] += 1

        cid = b.clinic_id
        if cid not in clinic_agg:
            clinic_agg[cid] = {
                "clinicId": str(cid),
                "clinicName": b.clinic.clinic_name if b.clinic else "Clinic",
                "city": (b.clinic.city or "") if b.clinic else "",
                "clinicType": b.clinic.clinic_type if b.clinic else "individual",
                "totalTokens": 0,
                "completed": 0,
                "cancelled": 0,
                "noShow": 0,
                "missed": 0,
                "active": 0,
                "patients": set(),
            }
        ca = clinic_agg[cid]
        ca["totalTokens"] += 1
        ca["patients"].add(_patient_key(b))
        if b.status == "completed":
            ca["completed"] += 1
        elif b.status == "cancelled":
            ca["cancelled"] += 1
        elif b.status == "no_show":
            ca["noShow"] += 1
        elif b.status == "missed":
            ca["missed"] += 1
        else:
            ca["active"] += 1

    trend = [
        {
            "bucket": bkey,
            "label": label,
            **bucket_stats[bkey],
        }
        for bkey, label in buckets
    ]

    channel_mix = [
        {
            "source": src,
            "label": BOOKING_SOURCE_LABELS.get(src, src),
            "count": channel_counts[src]["count"],
            "pct": _pct(channel_counts[src]["count"], total_tokens),
            "completed": channel_counts[src]["completed"],
            "completionRate": _pct(channel_counts[src]["completed"], channel_counts[src]["count"]),
        }
        for src in VALID_BOOKING_SOURCES
    ]

    status_mix = [
        {"status": "completed", "label": "Completed", "count": completed, "pct": _pct(completed, total_tokens)},
        {"status": "active", "label": "Booked / Active", "count": active, "pct": _pct(active, total_tokens)},
        {"status": "cancelled", "label": "Cancelled", "count": cancelled, "pct": _pct(cancelled, total_tokens)},
        {"status": "no_show", "label": "No Show", "count": no_show, "pct": _pct(no_show, total_tokens)},
        {"status": "missed", "label": "Missed", "count": missed, "pct": _pct(missed, total_tokens)},
    ]

    top_clinics = []
    for ca in clinic_agg.values():
        tot = ca["totalTokens"]
        top_clinics.append(
            {
                "clinicId": ca["clinicId"],
                "clinicName": ca["clinicName"],
                "city": ca["city"],
                "clinicType": ca["clinicType"],
                "totalTokens": tot,
                "completed": ca["completed"],
                "cancelled": ca["cancelled"],
                "noShow": ca["noShow"],
                "missed": ca["missed"],
                "active": ca["active"],
                "completionRate": _pct(ca["completed"], tot),
                "cancellationRate": _pct(ca["cancelled"], tot),
                "noShowRate": _pct(ca["noShow"], tot),
                "missedRate": _pct(ca["missed"], tot),
                "uniquePatients": len(ca["patients"]),
            }
        )
    top_clinics.sort(key=lambda x: (-x["totalTokens"], x["clinicName"].lower()))

    return {
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "granularity": gran,
        "summary": {
            "totalTokens": total_tokens,
            "completedTokens": completed,
            "completionRate": _pct(completed, total_tokens),
            "cancelledTokens": cancelled,
            "cancellationRate": _pct(cancelled, total_tokens),
            "noShowTokens": no_show,
            "noShowRate": _pct(no_show, total_tokens),
            "missedTokens": missed,
            "missedRate": _pct(missed, total_tokens),
            "activeWaitingTokens": active,
            "uniquePatients": unique_patients,
            "activeClinicsWithTokens": active_clinics_with_tokens,
        },
        "trend": trend,
        "channelMix": channel_mix,
        "statusMix": status_mix,
        "topClinics": top_clinics,
    }


def export_throughput_csv(report: dict) -> Response:
    headers = [
        "Clinic Name",
        "City",
        "Type",
        "Total Tokens",
        "Completed",
        "Completion Rate (%)",
        "Cancelled",
        "Cancellation Rate (%)",
        "No Show",
        "No-Show Rate (%)",
        "Missed",
        "Missed Rate (%)",
        "Active / Waiting",
        "Unique Patients",
    ]
    rows = [
        [
            r["clinicName"],
            r["city"],
            r["clinicType"].capitalize(),
            r["totalTokens"],
            r["completed"],
            r["completionRate"],
            r["cancelled"],
            r["cancellationRate"],
            r["noShow"],
            r["noShowRate"],
            r["missed"],
            r["missedRate"],
            r["active"],
            r["uniquePatients"],
        ]
        for r in report["topClinics"]
    ]
    filename = f"digiq-token-throughput-{report['startDate']}-to-{report['endDate']}.csv"
    return build_csv_response(headers, rows, filename)


# ---------------------------------------------------------------------------
# 3. Wait-Time & OPD Efficiency Report
# ---------------------------------------------------------------------------


def _diff_minutes(start: datetime | None, end: datetime | None) -> float | None:
    if start is None or end is None:
        return None
    s = start if start.tzinfo else start.replace(tzinfo=timezone.utc)
    e = end if end.tzinfo else end.replace(tzinfo=timezone.utc)
    diff = (e - s).total_seconds() / 60.0
    if diff < 0 or diff > 480:
        return None
    return diff


def build_efficiency_report(
    db: Session,
    *,
    user: AdminUser,
    start_date: str | None,
    end_date: str | None,
    clinic_id: str | None = None,
    specialization: str | None = None,
    booking_source: str | None = None,
    granularity: str | None = "auto",
) -> dict:
    start_dt, end_dt = parse_date_range(start_date, end_date)
    effective_ids, _ = parse_optional_clinic_filter(db, user, clinic_id)
    spec = normalize_specialization(specialization)
    source = normalize_booking_source(booking_source)
    gran = resolve_granularity(start_dt, end_dt, granularity)

    bookings = _load_scoped_bookings(
        db,
        effective_ids,
        start_dt,
        end_dt,
        specialization=spec,
        booking_source=source,
    )

    if effective_ids is not None and not effective_ids:
        sessions: list[QueueSession] = []
    else:
        sq = (
            select(QueueSession)
            .options(joinedload(QueueSession.clinic), joinedload(QueueSession.doctor))
            .where(
                QueueSession.queue_date >= start_dt,
                QueueSession.queue_date <= end_dt,
            )
            .order_by(QueueSession.queue_date.desc(), QueueSession.slot_start_time.desc())
        )
        if effective_ids is not None:
            sq = sq.where(QueueSession.clinic_id.in_(effective_ids))
        sessions = list(db.scalars(sq).all())
        if spec:
            spec_lower = spec.lower()
            sessions = [
                s
                for s in sessions
                if s.doctor is not None and (s.doctor.specialization or "").strip().lower() == spec_lower
            ]

    wait_samples: list[float] = []
    actual_consult_samples: list[float] = []
    configured_consult_samples: list[float] = []
    late_arrivals = 0
    overbookings = 0

    buckets = _generate_buckets(start_dt, end_dt, gran)
    bucket_data: dict[str, dict] = {
        bkey: {
            "waits": [],
            "actuals": [],
            "configureds": [],
            "lateArrivals": 0,
            "overbookings": 0,
        }
        for bkey, _ in buckets
    }

    clinic_agg: dict[uuid.UUID, dict] = {}

    def _ensure_clinic_agg(cid: uuid.UUID, clinic_obj: ClinicRegistration | None) -> dict:
        if cid not in clinic_agg:
            clinic_agg[cid] = {
                "clinicId": str(cid),
                "clinicName": clinic_obj.clinic_name if clinic_obj else "Clinic",
                "city": (clinic_obj.city or "") if clinic_obj else "",
                "totalTokens": 0,
                "waits": [],
                "actuals": [],
                "configureds": [],
                "lateArrivals": 0,
                "overbookings": 0,
                "totalSessions": 0,
                "pausedSessions": 0,
                "stoppedSessions": 0,
            }
        return clinic_agg[cid]

    for b in bookings:
        ca = _ensure_clinic_agg(b.clinic_id, b.clinic)
        ca["totalTokens"] += 1

        bkey, _ = _bucket_key_and_label(b.booking_date, gran)
        bd = bucket_data.get(bkey)

        wait_min = _diff_minutes(b.checked_in_at, b.consultation_started_at)
        if wait_min is not None:
            wait_samples.append(wait_min)
            ca["waits"].append(wait_min)
            if bd is not None:
                bd["waits"].append(wait_min)

        actual_min = _diff_minutes(b.consultation_started_at, b.completed_at)
        configured_min = float(b.avg_consultation_minutes or 15)
        if actual_min is not None:
            actual_consult_samples.append(actual_min)
            configured_consult_samples.append(configured_min)
            ca["actuals"].append(actual_min)
            ca["configureds"].append(configured_min)
            if bd is not None:
                bd["actuals"].append(actual_min)
                bd["configureds"].append(configured_min)

        if b.is_late:
            late_arrivals += 1
            ca["lateArrivals"] += 1
            if bd is not None:
                bd["lateArrivals"] += 1

        if b.is_overbooked:
            overbookings += 1
            ca["overbookings"] += 1
            if bd is not None:
                bd["overbookings"] += 1

    total_sessions = len(sessions)
    paused_sessions = 0
    stopped_sessions = 0
    disrupted_rows = []
    for s in sessions:
        ca = _ensure_clinic_agg(s.clinic_id, s.clinic)
        ca["totalSessions"] += 1
        is_paused = s.status == "paused" or s.paused_at is not None
        is_stopped = s.status == "stopped" or s.stopped_at is not None
        if is_paused:
            paused_sessions += 1
            ca["pausedSessions"] += 1
        if is_stopped:
            stopped_sessions += 1
            ca["stoppedSessions"] += 1
        if is_paused or is_stopped:
            disrupted_rows.append(
                {
                    "sessionId": str(s.id),
                    "queueDate": s.queue_date.isoformat(),
                    "clinicId": str(s.clinic_id),
                    "clinicName": s.clinic.clinic_name if s.clinic else "Clinic",
                    "doctorName": format_doctor(s.doctor),
                    "specialization": s.doctor.specialization if s.doctor else "",
                    "slotWindow": f"{format_hhmm_12h(s.slot_start_time)} - {format_hhmm_12h(s.slot_end_time)}",
                    "status": s.status,
                    "statusReason": s.status_reason or "",
                    "pausedAt": _iso(s.paused_at),
                    "stoppedAt": _iso(s.stopped_at),
                }
            )

    disrupted_count = len(disrupted_rows)
    total_tokens = len(bookings)

    avg_wait = _round1(sum(wait_samples) / len(wait_samples)) if wait_samples else None
    median_wait = _round1(median(wait_samples)) if wait_samples else None
    avg_actual = _round1(sum(actual_consult_samples) / len(actual_consult_samples)) if actual_consult_samples else None
    avg_configured = (
        _round1(sum(configured_consult_samples) / len(configured_consult_samples))
        if configured_consult_samples
        else None
    )
    duration_variance = (
        _round1(avg_actual - avg_configured)
        if avg_actual is not None and avg_configured is not None
        else None
    )

    trend = []
    for bkey, label in buckets:
        bd = bucket_data[bkey]
        w_avg = _round1(sum(bd["waits"]) / len(bd["waits"])) if bd["waits"] else None
        a_avg = _round1(sum(bd["actuals"]) / len(bd["actuals"])) if bd["actuals"] else None
        c_avg = _round1(sum(bd["configureds"]) / len(bd["configureds"])) if bd["configureds"] else None
        trend.append(
            {
                "bucket": bkey,
                "label": label,
                "avgWaitMinutes": w_avg,
                "avgActualConsultMinutes": a_avg,
                "avgConfiguredConsultMinutes": c_avg,
                "lateArrivals": bd["lateArrivals"],
                "overbookings": bd["overbookings"],
            }
        )

    clinic_rows = []
    for ca in clinic_agg.values():
        c_wait = _round1(sum(ca["waits"]) / len(ca["waits"])) if ca["waits"] else None
        c_actual = _round1(sum(ca["actuals"]) / len(ca["actuals"])) if ca["actuals"] else None
        c_config = _round1(sum(ca["configureds"]) / len(ca["configureds"])) if ca["configureds"] else None
        c_var = _round1(c_actual - c_config) if c_actual is not None and c_config is not None else None
        tot = ca["totalTokens"]
        clinic_rows.append(
            {
                "clinicId": ca["clinicId"],
                "clinicName": ca["clinicName"],
                "city": ca["city"],
                "totalTokens": tot,
                "avgWaitMinutes": c_wait,
                "avgActualConsultMinutes": c_actual,
                "avgConfiguredConsultMinutes": c_config,
                "durationVarianceMinutes": c_var,
                "lateArrivals": ca["lateArrivals"],
                "lateArrivalRate": _pct(ca["lateArrivals"], tot),
                "overbookings": ca["overbookings"],
                "overbookingRate": _pct(ca["overbookings"], tot),
                "totalSessions": ca["totalSessions"],
                "pausedSessions": ca["pausedSessions"],
                "stoppedSessions": ca["stoppedSessions"],
            }
        )
    clinic_rows.sort(
        key=lambda x: (
            -(x["avgWaitMinutes"] if x["avgWaitMinutes"] is not None else -1),
            -x["totalTokens"],
            x["clinicName"].lower(),
        )
    )

    return {
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "granularity": gran,
        "summary": {
            "totalTokens": total_tokens,
            "avgWaitMinutes": avg_wait,
            "medianWaitMinutes": median_wait,
            "waitSampleCount": len(wait_samples),
            "avgActualConsultMinutes": avg_actual,
            "avgConfiguredConsultMinutes": avg_configured,
            "durationVarianceMinutes": duration_variance,
            "consultSampleCount": len(actual_consult_samples),
            "lateArrivalsCount": late_arrivals,
            "lateArrivalRate": _pct(late_arrivals, total_tokens),
            "overbookingsCount": overbookings,
            "overbookingRate": _pct(overbookings, total_tokens),
            "totalQueueSessions": total_sessions,
            "pausedSessionsCount": paused_sessions,
            "stoppedSessionsCount": stopped_sessions,
            "disruptedSessionsCount": disrupted_count,
            "disruptionRate": _pct(disrupted_count, total_sessions),
        },
        "trend": trend,
        "clinicRows": clinic_rows,
        "disruptedSessions": disrupted_rows[:100],
    }


def export_efficiency_csv(report: dict, table: str = "clinics") -> Response:
    if table == "sessions":
        headers = [
            "Date",
            "Clinic Name",
            "Doctor",
            "Specialization",
            "Slot Window",
            "Status",
            "Reason",
            "Paused At (IST)",
            "Stopped At (IST)",
        ]
        rows = []
        for s in report["disruptedSessions"]:
            paused_str = _fmt_ist_dt(datetime.fromisoformat(s["pausedAt"])) if s["pausedAt"] else ""
            stopped_str = _fmt_ist_dt(datetime.fromisoformat(s["stoppedAt"])) if s["stoppedAt"] else ""
            rows.append(
                [
                    s["queueDate"],
                    s["clinicName"],
                    s["doctorName"],
                    s["specialization"],
                    s["slotWindow"],
                    s["status"].capitalize(),
                    s["statusReason"],
                    paused_str,
                    stopped_str,
                ]
            )
        filename = f"digiq-disrupted-sessions-{report['startDate']}-to-{report['endDate']}.csv"
        return build_csv_response(headers, rows, filename)

    headers = [
        "Clinic Name",
        "City",
        "Total Tokens",
        "Avg Wait (min)",
        "Avg Actual Consult (min)",
        "Configured Consult (min)",
        "Duration Variance (min)",
        "Late Arrivals",
        "Late Arrival Rate (%)",
        "Overbookings",
        "Overbooking Rate (%)",
        "Queue Sessions",
        "Paused Sessions",
        "Stopped Sessions",
    ]
    rows = [
        [
            r["clinicName"],
            r["city"],
            r["totalTokens"],
            r["avgWaitMinutes"] if r["avgWaitMinutes"] is not None else "",
            r["avgActualConsultMinutes"] if r["avgActualConsultMinutes"] is not None else "",
            r["avgConfiguredConsultMinutes"] if r["avgConfiguredConsultMinutes"] is not None else "",
            r["durationVarianceMinutes"] if r["durationVarianceMinutes"] is not None else "",
            r["lateArrivals"],
            r["lateArrivalRate"],
            r["overbookings"],
            r["overbookingRate"],
            r["totalSessions"],
            r["pausedSessions"],
            r["stoppedSessions"],
        ]
        for r in report["clinicRows"]
    ]
    filename = f"digiq-opd-efficiency-{report['startDate']}-to-{report['endDate']}.csv"
    return build_csv_response(headers, rows, filename)


# ---------------------------------------------------------------------------
# 4. Specialization & Capacity Demand Report
# ---------------------------------------------------------------------------


def build_specialization_report(
    db: Session,
    *,
    user: AdminUser,
    start_date: str | None,
    end_date: str | None,
    clinic_id: str | None = None,
    specialization: str | None = None,
    booking_source: str | None = None,
) -> dict:
    start_dt, end_dt = parse_date_range(start_date, end_date)
    effective_ids, _ = parse_optional_clinic_filter(db, user, clinic_id)
    spec = normalize_specialization(specialization)
    source = normalize_booking_source(booking_source)

    doctors = _load_scoped_doctors(db, effective_ids, specialization=spec)
    active_doctors = [d for d in doctors if d.status == "active"]
    active_doctor_ids = {d.id for d in active_doctors}

    if active_doctor_ids:
        slots = list(
            db.scalars(
                select(ClinicDoctorSlot).where(ClinicDoctorSlot.doctor_id.in_(active_doctor_ids))
            ).all()
        )
        unavailabilities = list(
            db.scalars(
                select(ClinicDoctorUnavailability).where(
                    ClinicDoctorUnavailability.doctor_id.in_(active_doctor_ids),
                    ClinicDoctorUnavailability.unavailable_date >= start_dt,
                    ClinicDoctorUnavailability.unavailable_date <= end_dt,
                )
            ).all()
        )
    else:
        slots = []
        unavailabilities = []

    bookings = _load_scoped_bookings(
        db,
        effective_ids,
        start_dt,
        end_dt,
        specialization=spec,
        booking_source=source,
    )

    # Count occurrences of each weekday in [start_dt, end_dt]
    weekday_counts: dict[str, int] = {day: 0 for day in VALID_DAYS}
    cur = start_dt
    while cur <= end_dt:
        weekday_counts[VALID_DAYS[cur.weekday()]] += 1
        cur += timedelta(days=1)

    unavail_by_doc: dict[uuid.UUID, list[ClinicDoctorUnavailability]] = defaultdict(list)
    for u in unavailabilities:
        unavail_by_doc[u.doctor_id].append(u)

    doctor_by_id = {d.id: d for d in active_doctors}
    spec_agg: dict[str, dict] = {}

    def _ensure_spec(name: str) -> dict:
        key = name.strip() or "General"
        if key not in spec_agg:
            spec_agg[key] = {
                "specialization": key,
                "doctorIds": set(),
                "activeSlotCount": 0,
                "totalCapacity": 0,
                "totalBookings": 0,
                "nonCancelledBookings": 0,
                "completedBookings": 0,
                "overbookedCount": 0,
            }
        return spec_agg[key]

    for d in active_doctors:
        sa = _ensure_spec(d.specialization or "General")
        sa["doctorIds"].add(d.id)

    for slot in slots:
        doc = doctor_by_id.get(slot.doctor_id)
        if doc is None:
            continue
        sa = _ensure_spec(doc.specialization or "General")
        sa["activeSlotCount"] += 1

        occurrences = weekday_counts.get(slot.day_of_week, 0)
        if occurrences <= 0:
            continue

        # Subtract unavailable dates for this slot
        blocked_dates: set[date] = set()
        for u in unavail_by_doc.get(doc.id, []):
            if VALID_DAYS[u.unavailable_date.weekday()] != slot.day_of_week:
                continue
            if u.branch_id is not None and slot.branch_id is not None and u.branch_id != slot.branch_id:
                continue
            if u.is_full_day:
                blocked_dates.add(u.unavailable_date)
            elif u.slot_id == slot.id or (
                u.slot_start_time == slot.start_time and u.slot_end_time == slot.end_time
            ):
                blocked_dates.add(u.unavailable_date)

        effective_occurrences = max(0, occurrences - len(blocked_dates))
        per_slot_cap = compute_slot_capacity(
            slot.start_time, slot.end_time, doc.avg_consultation_minutes
        )
        sa["totalCapacity"] += per_slot_cap * effective_occurrences

    day_agg: dict[str, dict[str, int]] = {
        day: {"totalBookings": 0, "completedBookings": 0} for day in VALID_DAYS
    }
    window_agg: dict[tuple[str, str], dict] = {}

    for b in bookings:
        spec_name = (b.doctor.specialization if b.doctor else None) or "General"
        sa = _ensure_spec(spec_name)
        sa["totalBookings"] += 1
        if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES:
            sa["nonCancelledBookings"] += 1
        if b.status == "completed":
            sa["completedBookings"] += 1
        if b.is_overbooked:
            sa["overbookedCount"] += 1

        day_name = VALID_DAYS[b.booking_date.weekday()]
        day_agg[day_name]["totalBookings"] += 1
        if b.status == "completed":
            day_agg[day_name]["completedBookings"] += 1

        wkey = (b.slot_start_time, b.slot_end_time)
        if wkey not in window_agg:
            window_agg[wkey] = {
                "slotStartTime": b.slot_start_time,
                "slotEndTime": b.slot_end_time,
                "windowLabel": f"{format_hhmm_12h(b.slot_start_time)} - {format_hhmm_12h(b.slot_end_time)}",
                "totalBookings": 0,
                "completedBookings": 0,
                "overbookedCount": 0,
            }
        wa = window_agg[wkey]
        wa["totalBookings"] += 1
        if b.status == "completed":
            wa["completedBookings"] += 1
        if b.is_overbooked:
            wa["overbookedCount"] += 1

    total_bookings = len(bookings)
    total_non_cancelled = sum(1 for b in bookings if b.status not in ACTIVE_CAPACITY_EXCLUDED_STATUSES)
    total_capacity = sum(sa["totalCapacity"] for sa in spec_agg.values())
    overall_utilization = _pct(total_non_cancelled, total_capacity)

    specialization_rows = []
    for sa in spec_agg.values():
        specialization_rows.append(
            {
                "specialization": sa["specialization"],
                "doctorCount": len(sa["doctorIds"]),
                "activeSlotCount": sa["activeSlotCount"],
                "totalCapacity": sa["totalCapacity"],
                "totalBookings": sa["totalBookings"],
                "nonCancelledBookings": sa["nonCancelledBookings"],
                "completedBookings": sa["completedBookings"],
                "completionRate": _pct(sa["completedBookings"], sa["totalBookings"]),
                "utilizationRate": _pct(sa["nonCancelledBookings"], sa["totalCapacity"]),
                "overbookedCount": sa["overbookedCount"],
            }
        )
    specialization_rows.sort(
        key=lambda x: (-x["totalBookings"], -x["totalCapacity"], x["specialization"].lower())
    )

    peak_days = []
    for day in VALID_DAYS:
        occ = weekday_counts[day]
        tot = day_agg[day]["totalBookings"]
        peak_days.append(
            {
                "day": day,
                "occurrences": occ,
                "totalBookings": tot,
                "completedBookings": day_agg[day]["completedBookings"],
                "avgBookingsPerDay": round(tot / occ, 1) if occ > 0 else 0.0,
                "sharePct": _pct(tot, total_bookings),
            }
        )

    busiest_windows = []
    for wa in window_agg.values():
        busiest_windows.append(
            {
                **wa,
                "sharePct": _pct(wa["totalBookings"], total_bookings),
            }
        )
    busiest_windows.sort(key=lambda x: (-x["totalBookings"], x["slotStartTime"]))

    top_spec = specialization_rows[0] if specialization_rows and specialization_rows[0]["totalBookings"] > 0 else None
    peak_day_row = max(peak_days, key=lambda x: x["totalBookings"]) if total_bookings > 0 else None
    busiest_window_row = busiest_windows[0] if busiest_windows else None

    return {
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "summary": {
            "totalSpecializations": len(specialization_rows),
            "totalBookings": total_bookings,
            "totalSlotCapacity": total_capacity,
            "overallUtilizationRate": overall_utilization,
            "topSpecialization": top_spec["specialization"] if top_spec else None,
            "topSpecializationBookings": top_spec["totalBookings"] if top_spec else 0,
            "peakDayOfWeek": peak_day_row["day"] if peak_day_row else None,
            "peakDayBookings": peak_day_row["totalBookings"] if peak_day_row else 0,
            "busiestSlotWindow": busiest_window_row["windowLabel"] if busiest_window_row else None,
            "busiestSlotBookings": busiest_window_row["totalBookings"] if busiest_window_row else 0,
        },
        "specializationRows": specialization_rows,
        "peakDaysOfWeek": peak_days,
        "busiestSlotWindows": busiest_windows[:15],
    }


def export_specialization_csv(report: dict, table: str = "specializations") -> Response:
    if table == "slot_windows":
        headers = [
            "Slot Window",
            "Start Time",
            "End Time",
            "Total Bookings",
            "Completed",
            "Overbooked",
            "Share (%)",
        ]
        rows = [
            [
                w["windowLabel"],
                w["slotStartTime"],
                w["slotEndTime"],
                w["totalBookings"],
                w["completedBookings"],
                w["overbookedCount"],
                w["sharePct"],
            ]
            for w in report["busiestSlotWindows"]
        ]
        filename = f"digiq-busiest-slot-windows-{report['startDate']}-to-{report['endDate']}.csv"
        return build_csv_response(headers, rows, filename)

    headers = [
        "Specialization",
        "Active Doctors",
        "Configured Slots",
        "Total Capacity",
        "Total Bookings",
        "Active / Non-Cancelled Bookings",
        "Completed",
        "Completion Rate (%)",
        "Slot Utilization (%)",
        "Overbooked",
    ]
    rows = [
        [
            r["specialization"],
            r["doctorCount"],
            r["activeSlotCount"],
            r["totalCapacity"],
            r["totalBookings"],
            r["nonCancelledBookings"],
            r["completedBookings"],
            r["completionRate"],
            r["utilizationRate"],
            r["overbookedCount"],
        ]
        for r in report["specializationRows"]
    ]
    filename = f"digiq-specialization-demand-{report['startDate']}-to-{report['endDate']}.csv"
    return build_csv_response(headers, rows, filename)


# ---------------------------------------------------------------------------
# 5. Feedback & Ratings Report
# ---------------------------------------------------------------------------

FEEDBACK_ROLE_LABELS: dict[str, str] = {
    "patient": "Patient",
    "clinic": "Clinic Partner",
    "doctor": "Doctor",
}

FEEDBACK_STATUS_LABELS: dict[str, str] = {
    "pending": "Pending Review",
    "approved": "Approved",
    "rejected": "Rejected",
}


def build_feedback_report(
    db: Session,
    *,
    user: AdminUser,
    start_date: str | None,
    end_date: str | None,
    role: str | None = "all",
    clinic_id: str | None = None,
    rating: int | None = None,
    status: str | None = "all",
    granularity: str | None = "auto",
) -> dict:
    start_dt, end_dt = parse_date_range(start_date, end_date)
    effective_ids, _ = parse_optional_clinic_filter(db, user, clinic_id)
    gran = resolve_granularity(start_dt, end_dt, granularity)

    clean_role = (role or "all").strip().lower()
    if clean_role not in ("all", "patient", "clinic", "doctor"):
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid role filter '{role}'.", "code": "INVALID_ROLE"},
        )

    clean_status = (status or "all").strip().lower()
    if clean_status not in ("all", "pending", "approved", "rejected"):
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid moderation status filter '{status}'.", "code": "INVALID_STATUS"},
        )

    if rating is not None and (rating < 1 or rating > 5):
        raise HTTPException(
            status_code=400,
            detail={"error": "Rating filter must be between 1 and 5.", "code": "INVALID_RATING"},
        )

    if effective_ids is not None and len(effective_ids) == 0:
        entries: list[FeedbackEntry] = []
    else:
        # IST day boundaries converted to UTC for DB pre-filtering
        start_ist_dt = datetime(start_dt.year, start_dt.month, start_dt.day, 0, 0, 0, tzinfo=IST)
        end_ist_dt = datetime(end_dt.year, end_dt.month, end_dt.day, 23, 59, 59, 999999, tzinfo=IST)
        q = (
            select(FeedbackEntry)
            .options(joinedload(FeedbackEntry.clinic), joinedload(FeedbackEntry.branch))
            .where(
                FeedbackEntry.is_deleted.is_(False),
                FeedbackEntry.created_at >= start_ist_dt.astimezone(timezone.utc),
                FeedbackEntry.created_at <= end_ist_dt.astimezone(timezone.utc),
            )
            .order_by(FeedbackEntry.created_at.desc())
        )
        if effective_ids is not None:
            q = q.where(FeedbackEntry.clinic_id.in_(effective_ids))
        if clean_role != "all":
            q = q.where(FeedbackEntry.author_role == clean_role)
        if clean_status != "all":
            q = q.where(FeedbackEntry.moderation_status == clean_status)
        if rating is not None:
            q = q.where(FeedbackEntry.rating == rating)
        entries = list(db.scalars(q).unique().all())

    total = len(entries)
    overall_avg = round(sum(e.rating for e in entries) / total, 2) if total > 0 else None
    approved_count = sum(1 for e in entries if e.moderation_status == "approved")
    pending_count = sum(1 for e in entries if e.moderation_status == "pending")
    rejected_count = sum(1 for e in entries if e.moderation_status == "rejected")
    positive_count = sum(1 for e in entries if e.rating >= 4)
    negative_count = sum(1 for e in entries if e.rating <= 2)

    role_ratings: dict[str, list[int]] = {"patient": [], "clinic": [], "doctor": []}
    star_counts: dict[int, int] = {5: 0, 4: 0, 3: 0, 2: 0, 1: 0}

    buckets = _generate_buckets(start_dt, end_dt, gran)
    bucket_data: dict[str, dict] = {
        bkey: {
            "ratings": [],
            "patient": [],
            "clinic": [],
            "doctor": [],
            "approved": 0,
        }
        for bkey, _ in buckets
    }

    rows = []
    for e in entries:
        if e.author_role in role_ratings:
            role_ratings[e.author_role].append(e.rating)
        if e.rating in star_counts:
            star_counts[e.rating] += 1

        edate = _to_ist_date(e.created_at)
        if edate is not None and start_dt <= edate <= end_dt:
            bkey, _ = _bucket_key_and_label(edate, gran)
            if bkey in bucket_data:
                bd = bucket_data[bkey]
                bd["ratings"].append(e.rating)
                if e.author_role in ("patient", "clinic", "doctor"):
                    bd[e.author_role].append(e.rating)
                if e.moderation_status == "approved":
                    bd["approved"] += 1

        city = (e.author_city or "").strip() or (
            e.branch.city if e.branch and e.branch.city else (e.clinic.city if e.clinic else None)
        )
        rows.append(
            {
                "id": str(e.id),
                "createdAt": _iso(e.created_at),
                "authorName": e.author_name,
                "authorRole": e.author_role,
                "roleLabel": FEEDBACK_ROLE_LABELS.get(e.author_role, e.author_role),
                "clinicId": str(e.clinic_id) if e.clinic_id else None,
                "clinicName": e.clinic.clinic_name if e.clinic else None,
                "city": city,
                "rating": e.rating,
                "comment": e.comment,
                "moderationStatus": e.moderation_status,
                "moderationStatusLabel": FEEDBACK_STATUS_LABELS.get(e.moderation_status, e.moderation_status),
                "source": e.source,
            }
        )

    by_role: dict[str, dict] = {}
    role_breakdown = []
    for rk in ("patient", "clinic", "doctor"):
        vals = role_ratings[rk]
        cnt = len(vals)
        avg = round(sum(vals) / cnt, 2) if cnt > 0 else None
        by_role[rk] = {"count": cnt, "averageRating": avg}
        role_breakdown.append(
            {
                "role": rk,
                "label": FEEDBACK_ROLE_LABELS[rk],
                "count": cnt,
                "averageRating": avg,
                "sharePct": _pct(cnt, total),
            }
        )

    star_distribution = [
        {
            "rating": star,
            "count": star_counts[star],
            "sharePct": _pct(star_counts[star], total),
        }
        for star in (5, 4, 3, 2, 1)
    ]

    trend = []
    for bkey, label in buckets:
        bd = bucket_data[bkey]
        cnt = len(bd["ratings"])
        trend.append(
            {
                "bucket": bkey,
                "label": label,
                "count": cnt,
                "averageRating": round(sum(bd["ratings"]) / cnt, 2) if cnt > 0 else None,
                "patientAvg": round(sum(bd["patient"]) / len(bd["patient"]), 2) if bd["patient"] else None,
                "clinicAvg": round(sum(bd["clinic"]) / len(bd["clinic"]), 2) if bd["clinic"] else None,
                "doctorAvg": round(sum(bd["doctor"]) / len(bd["doctor"]), 2) if bd["doctor"] else None,
                "approvedCount": bd["approved"],
            }
        )

    return {
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "granularity": gran,
        "summary": {
            "totalFeedback": total,
            "overallAverageRating": overall_avg,
            "approvedCount": approved_count,
            "pendingCount": pending_count,
            "rejectedCount": rejected_count,
            "approvalRate": _pct(approved_count, total),
            "positiveCount": positive_count,
            "positiveRate": _pct(positive_count, total),
            "negativeCount": negative_count,
            "byRole": by_role,
        },
        "roleBreakdown": role_breakdown,
        "starDistribution": star_distribution,
        "trend": trend,
        "rows": rows,
    }


def export_feedback_csv(report: dict) -> Response:
    headers = [
        "Submitted At (IST)",
        "Author Name",
        "Role",
        "Clinic",
        "City",
        "Rating",
        "Comment",
        "Status",
        "Source",
    ]
    rows = []
    for r in report["rows"]:
        dt_str = _fmt_ist_dt(datetime.fromisoformat(r["createdAt"])) if r["createdAt"] else ""
        rows.append(
            [
                dt_str,
                r["authorName"],
                r["roleLabel"],
                r["clinicName"] or "",
                r["city"] or "",
                r["rating"],
                r["comment"] or "",
                r["moderationStatusLabel"],
                r["source"],
            ]
        )
    filename = f"digiq-feedback-ratings-{report['startDate']}-to-{report['endDate']}.csv"
    return build_csv_response(headers, rows, filename)

