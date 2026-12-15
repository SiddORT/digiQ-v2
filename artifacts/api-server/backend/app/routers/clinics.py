import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload, object_session

from app.csv_utils import (
    build_csv_response,
    format_csv_datetime_ist,
    format_csv_iso_ist,
    safe_filename_slug,
)
from app.database import get_db
from app.dependencies import AuthContext, require_any_permission, require_permission
from app.services.doctor_name_service import format_doctor
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicRegistration,
    PatientAccount,
    PatientSession,
    QueueBooking,
    SubscriptionPlan,
    utcnow,
)
from app.routers.clinic_portal import (
    DoctorUnavailabilityBulkDeleteInput,
    DoctorUnavailabilityInput,
    _build_share_url,
    _doctor_eager_options,
    _serialize_branch,
    _serialize_doctor,
    bulk_delete_doctor_unavailabilities_for_clinic,
    create_doctor_unavailability_for_clinic,
    delete_doctor_unavailability_for_clinic,
)
from app.routers.clinic_queue import (
    ManualTokenCreateInput,
    QueueSessionOnlineBookingInput,
    QueueSessionStatusInput,
    TokenActionInput,
    _error_response,
)
from app.routers.clinic_registration import normalize_phone
from app.services.audit_service import record_audit_log
from app.services.clinic_quota_service import (
    add_billing_cycle,
    archive_and_reset_monthly_usage_on_plan_change,
    compute_clinic_booking_lock,
    compute_clinic_plan_expiry_info,
    credit_clinic_topup,
    evaluate_clinic_quota_alerts_for_month,
    format_date_ist,
    get_clinic_quota_usage,
    get_manual_renewal_reminder_status_map,
    get_plan_expiry_milestone_dispatches_map,
    parse_plan_datetime_input,
    send_manual_plan_renewal_reminder,
    serialize_topup_credit,
)
from app.services.clinic_patients_service import (
    build_clinic_patients_csv_response,
    get_clinic_patient_detail,
    parse_optional_uuid as _parse_optional_uuid,
    query_clinic_patients,
    safe_norm_phone as _safe_norm_phone,
    serialize_booking_record as _serialize_booking_record,
)
from app.services.clinic_trial_service import compute_clinic_trial_info
from app.services.clinic_queue_service import (
    BOOKING_SOURCE_LABELS,
    ClinicQueueError,
    STAFF_MAX_ADVANCE_BOOKING_DAYS,
    create_manual_queue_token,
    get_clinic_doctor_availability_calendar,
    get_clinic_slot_queue,
    lookup_clinic_patient_by_phone,
    update_queue_session_online_booking,
    update_queue_session_status,
    update_queue_token_action,
)
from app.services.notification_jobs import enqueue_template_notifications
from app.services.notification_service import (
    build_portal_url,
    notify_super_admin_clinic_status_changed,
)
from app.services.patient_booking_service import (
    DATE_ISO_RE,
    format_hhmm_12h,
    today_ist,
)
from app.security import SlidingWindowRateLimiter
from app.services.rbac_service import get_scoped_clinic_ids, is_clinic_in_scope

router = APIRouter(prefix="/clinics", tags=["clinics"])
manual_renewal_reminder_rate_limiter = SlidingWindowRateLimiter(
    max_requests=20,
    window_seconds=300,
)


class ClinicStatusUpdatePayload(BaseModel):
    status: Literal["active", "pending", "suspended"]
    reason: str | None = Field(default=None, max_length=300)


class ClinicPlanAssignPayload(BaseModel):
    planId: str | None = None
    planStartedAt: str | None = None
    planExpiresAt: str | None = None


class ClinicQuotaTopupPayload(BaseModel):
    channel: Literal["sms", "email"]
    topupPackId: str | None = None
    quantity: int | None = Field(default=None, ge=1, le=100_000_000)
    amount: float | None = Field(default=None, ge=0, le=100_000_000)
    label: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=500)
    usageMonth: str | None = Field(default=None, max_length=7)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _serialize(row: ClinicRegistration) -> dict:
    db_sess = object_session(row)
    plan_obj = row.subscription_plan if row.subscription_plan_id else None
    plan_expiry = compute_clinic_plan_expiry_info(row, plan_obj)
    booking_lock = compute_clinic_booking_lock(db_sess, row, plan=plan_obj)
    return {
        "id": str(row.id),
        "clinicName": row.clinic_name,
        "slug": row.slug,
        "clinicType": row.clinic_type,
        "phone": row.phone,
        "email": row.email,
        "pincode": row.pincode,
        "country": row.country,
        "state": row.state,
        "city": row.city,
        "addressLine1": row.address_line_1,
        "addressLine2": row.address_line_2,
        "status": row.status,
        "phoneVerifiedAt": _iso(row.phone_verified_at),
        "emailVerifiedAt": _iso(row.email_verified_at),
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
        "subscriptionPlanId": str(row.subscription_plan_id) if row.subscription_plan_id else None,
        "planAssignedAt": _iso(row.plan_assigned_at),
        "planStartedAt": _iso(row.plan_started_at),
        "planExpiresAt": _iso(row.plan_expires_at),
        "planExpiry": plan_expiry,
        "bookingLock": booking_lock,
        "trial": compute_clinic_trial_info(row),
    }


def _parse_clinic_uuid(clinic_id: str) -> uuid.UUID:
    try:
        return uuid.UUID(clinic_id)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid clinic ID format.", "code": "INVALID_CLINIC_ID"},
        )


@router.get("")
def list_clinics(
    clinicType: Literal["all", "individual", "group"] = Query(default="all"),
    status: Literal["all", "active", "pending", "suspended"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_any_permission(("clinics", "view"), ("doctors", "view"))),
    db: Session = Depends(get_db),
) -> dict:
    scoped_ids = get_scoped_clinic_ids(db, ctx.user)
    base_query = db.query(ClinicRegistration)
    if scoped_ids is not None:
        if not scoped_ids:
            return {
                "items": [],
                "total": 0,
                "page": page,
                "pageSize": pageSize,
                "summary": {
                    "total": 0,
                    "active": 0,
                    "pending": 0,
                    "suspended": 0,
                    "individual": 0,
                    "group": 0,
                },
            }
        base_query = base_query.filter(ClinicRegistration.id.in_(scoped_ids))

    query = base_query

    if clinicType != "all":
        query = query.filter(ClinicRegistration.clinic_type == clinicType)
    if status != "all":
        query = query.filter(ClinicRegistration.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.filter(
            or_(
                ClinicRegistration.clinic_name.ilike(like),
                ClinicRegistration.slug.ilike(like),
                ClinicRegistration.phone.ilike(like),
                ClinicRegistration.email.ilike(like),
                ClinicRegistration.city.ilike(like),
                ClinicRegistration.state.ilike(like),
                ClinicRegistration.pincode.ilike(like),
            )
        )

    total = query.count()
    items = (
        query.order_by(ClinicRegistration.created_at.desc())
        .offset((page - 1) * pageSize)
        .limit(pageSize)
        .all()
    )

    total_all = base_query.with_entities(func.count(ClinicRegistration.id)).scalar() or 0
    total_active = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "active")
        .scalar()
        or 0
    )
    total_pending = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "pending")
        .scalar()
        or 0
    )
    total_suspended = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.status == "suspended")
        .scalar()
        or 0
    )
    total_individual = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.clinic_type == "individual")
        .scalar()
        or 0
    )
    total_group = (
        base_query.with_entities(func.count(ClinicRegistration.id))
        .filter(ClinicRegistration.clinic_type == "group")
        .scalar()
        or 0
    )

    return {
        "items": [_serialize(r) for r in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": total_all,
            "active": total_active,
            "pending": total_pending,
            "suspended": total_suspended,
            "individual": total_individual,
            "group": total_group,
        },
    }


@router.get("/free-trials")
def list_free_trial_clinics(
    clinicType: Literal["all", "individual", "group"] = Query(default="all"),
    status: Literal["all", "active", "expiring_soon", "expired"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    scoped_ids = get_scoped_clinic_ids(db, ctx.user)
    base_query = db.query(ClinicRegistration).filter(
        ClinicRegistration.trial_ends_at.isnot(None),
        or_(
            ClinicRegistration.trial_status.is_(None),
            ClinicRegistration.trial_status != "converted",
        ),
    )
    if scoped_ids is not None:
        if not scoped_ids:
            return {
                "items": [],
                "total": 0,
                "page": page,
                "pageSize": pageSize,
                "summary": {
                    "total": 0,
                    "active": 0,
                    "expiringSoon": 0,
                    "expired": 0,
                },
            }
        base_query = base_query.filter(ClinicRegistration.id.in_(scoped_ids))

    now = utcnow()
    all_trial_clinics = base_query.order_by(ClinicRegistration.trial_ends_at.asc()).all()

    summary_total = 0
    summary_active = 0
    summary_expiring_soon = 0
    summary_expired = 0
    enriched: list[tuple[ClinicRegistration, dict]] = []

    for row in all_trial_clinics:
        t_info = compute_clinic_trial_info(row, now=now)
        if not t_info["isFreeTrial"]:
            continue
        summary_total += 1
        t_status = t_info["trialStatus"]
        if t_status == "expired":
            summary_expired += 1
        elif t_status == "expiring_soon":
            summary_expiring_soon += 1
        else:
            summary_active += 1
        enriched.append((row, t_info))

    filtered: list[tuple[ClinicRegistration, dict]] = []
    q = search.strip().lower() if search and search.strip() else ""
    for row, t_info in enriched:
        if clinicType != "all" and row.clinic_type != clinicType:
            continue
        if status != "all" and t_info["trialStatus"] != status:
            continue
        if q:
            haystack = " ".join(
                filter(
                    None,
                    [
                        row.clinic_name,
                        row.slug,
                        row.phone,
                        row.email,
                        row.city,
                        row.state,
                        row.pincode,
                    ],
                )
            ).lower()
            if q not in haystack:
                continue
        filtered.append((row, t_info))

    # Sort soonest expiring first: active/expiring_soon by ascending daysRemaining (soonest first), then expired by most recently expired
    filtered.sort(
        key=lambda pair: (
            1 if pair[1]["isExpired"] else 0,
            pair[1]["daysRemaining"] if pair[1]["daysRemaining"] is not None else 999999,
            pair[0].trial_ends_at or now,
        )
    )

    total = len(filtered)
    start_idx = (page - 1) * pageSize
    page_slice = filtered[start_idx : start_idx + pageSize]
    page_ids = [row.id for row, _ in page_slice]

    branch_counts: dict[uuid.UUID, int] = {}
    doctor_counts: dict[uuid.UUID, int] = {}
    if page_ids:
        for cid, cnt in db.execute(
            select(ClinicBranch.clinic_id, func.count(ClinicBranch.id))
            .where(ClinicBranch.clinic_id.in_(page_ids))
            .group_by(ClinicBranch.clinic_id)
        ).all():
            branch_counts[cid] = int(cnt)
        for cid, cnt in db.execute(
            select(ClinicDoctor.clinic_id, func.count(ClinicDoctor.id))
            .where(ClinicDoctor.clinic_id.in_(page_ids))
            .group_by(ClinicDoctor.clinic_id)
        ).all():
            doctor_counts[cid] = int(cnt)

    items_out = []
    for row, t_info in page_slice:
        serialized = _serialize(row)
        serialized["trial"] = t_info
        serialized["branchCount"] = branch_counts.get(row.id, 0)
        serialized["doctorCount"] = doctor_counts.get(row.id, 0)
        items_out.append(serialized)

    return {
        "items": items_out,
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": summary_total,
            "active": summary_active,
            "expiringSoon": summary_expiring_soon,
            "expired": summary_expired,
        },
    }


@router.get("/paid-plans")
def list_paid_plan_clinics(
    clinicType: Literal["all", "individual", "group"] = Query(default="all"),
    status: Literal["all", "active", "expiring_soon", "expired"] = Query(default="all"),
    billingCycle: Literal["all", "monthly", "quarterly", "yearly"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    scoped_ids = get_scoped_clinic_ids(db, ctx.user)
    base_query = (
        db.query(ClinicRegistration)
        .options(joinedload(ClinicRegistration.subscription_plan))
        .filter(ClinicRegistration.subscription_plan_id.isnot(None))
    )
    if scoped_ids is not None:
        if not scoped_ids:
            return {
                "items": [],
                "total": 0,
                "page": page,
                "pageSize": pageSize,
                "summary": {
                    "total": 0,
                    "active": 0,
                    "expiringSoon": 0,
                    "expired": 0,
                },
            }
        base_query = base_query.filter(ClinicRegistration.id.in_(scoped_ids))

    now = utcnow()
    all_paid_clinics = base_query.all()

    summary_total = 0
    summary_active = 0
    summary_expiring_soon = 0
    summary_expired = 0
    enriched: list[tuple[ClinicRegistration, SubscriptionPlan, dict]] = []

    for row in all_paid_clinics:
        plan = row.subscription_plan
        if plan is None:
            continue
        p_info = compute_clinic_plan_expiry_info(row, plan, now=now)
        if not p_info["hasPlan"]:
            continue
        summary_total += 1
        p_status = p_info["planStatus"]
        if p_status == "expired":
            summary_expired += 1
        elif p_status == "expiring_soon":
            summary_expiring_soon += 1
        else:
            summary_active += 1
        enriched.append((row, plan, p_info))

    filtered: list[tuple[ClinicRegistration, SubscriptionPlan, dict]] = []
    q = search.strip().lower() if search and search.strip() else ""
    for row, plan, p_info in enriched:
        if clinicType != "all" and row.clinic_type != clinicType:
            continue
        if status != "all" and p_info["planStatus"] != status:
            continue
        if billingCycle != "all" and (plan.billing_cycle or "").strip().lower() != billingCycle:
            continue
        if q:
            haystack = " ".join(
                filter(
                    None,
                    [
                        row.clinic_name,
                        row.slug,
                        row.phone,
                        row.email,
                        row.city,
                        row.state,
                        row.pincode,
                        plan.name,
                        plan.plan_code,
                    ],
                )
            ).lower()
            if q not in haystack:
                continue
        filtered.append((row, plan, p_info))

    # Sort soonest expiring first:
    # 0 = active/expiring_soon with a plan_expires_at (ascending plan_expires_at)
    # 1 = expired (ascending plan_expires_at)
    # 2 = active without plan_expires_at (sorted by clinic name)
    def _sort_key(entry: tuple[ClinicRegistration, SubscriptionPlan, dict]):
        row, _plan, p_info = entry
        exp = row.plan_expires_at
        if exp is not None and exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp is None:
            return (2, datetime.max.replace(tzinfo=timezone.utc), row.clinic_name.lower())
        bucket = 1 if p_info["isExpired"] else 0
        return (bucket, exp, row.clinic_name.lower())

    filtered.sort(key=_sort_key)

    total = len(filtered)
    start_idx = (page - 1) * pageSize
    page_slice = filtered[start_idx : start_idx + pageSize]
    page_clinics = [row for row, _, _ in page_slice]
    page_ids = [row.id for row in page_clinics]

    branch_counts: dict[uuid.UUID, int] = {}
    doctor_counts: dict[uuid.UUID, int] = {}
    if page_ids:
        for cid, cnt in db.execute(
            select(ClinicBranch.clinic_id, func.count(ClinicBranch.id))
            .where(ClinicBranch.clinic_id.in_(page_ids))
            .group_by(ClinicBranch.clinic_id)
        ).all():
            branch_counts[cid] = int(cnt)
        for cid, cnt in db.execute(
            select(ClinicDoctor.clinic_id, func.count(ClinicDoctor.id))
            .where(ClinicDoctor.clinic_id.in_(page_ids))
            .group_by(ClinicDoctor.clinic_id)
        ).all():
            doctor_counts[cid] = int(cnt)

    dispatches_map = get_plan_expiry_milestone_dispatches_map(db, page_clinics)
    manual_reminders_map = get_manual_renewal_reminder_status_map(db, page_ids, now=now)

    items_out = []
    for row, plan, p_info in page_slice:
        serialized = _serialize(row)
        serialized["planExpiry"] = p_info
        serialized["plan"] = {
            "id": str(plan.id),
            "name": plan.name,
            "planCode": plan.plan_code,
            "pricingModel": plan.pricing_model,
            "billingCycle": plan.billing_cycle,
            "currency": plan.currency,
            "baseAmount": round(float(plan.base_amount), 2) if plan.base_amount is not None else 0.0,
            "status": plan.status,
        }
        serialized["reminderDispatches"] = dispatches_map.get(row.id, {})
        serialized["manualReminder"] = manual_reminders_map.get(row.id)
        serialized["branchCount"] = branch_counts.get(row.id, 0)
        serialized["doctorCount"] = doctor_counts.get(row.id, 0)
        items_out.append(serialized)

    return {
        "items": items_out,
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": summary_total,
            "active": summary_active,
            "expiringSoon": summary_expiring_soon,
            "expired": summary_expired,
        },
    }


@router.post("/{clinic_id}/send-renewal-reminder")
def admin_send_clinic_renewal_reminder(
    clinic_id: str,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)

    allowed, retry_after = manual_renewal_reminder_rate_limiter.check_and_record(
        f"admin:{ctx.user.id}"
    )
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail={
                "error": (
                    f"Too many renewal reminders sent in a short time. "
                    f"Please wait {retry_after} seconds before trying again."
                ),
                "code": "RATE_LIMITED",
                "retryAfterSeconds": retry_after,
            },
        )

    actor_name = ctx.user.name or ctx.user.email
    result = send_manual_plan_renewal_reminder(
        db,
        clinic=clinic,
        actor_name=actor_name,
    )

    channels: list[str] = []
    if result.get("inAppSent"):
        channels.append("in-app notification")
    if result.get("emailSent") and result.get("emailRecipient"):
        channels.append(f"email ({result['emailRecipient']})")
    elif result.get("emailRecipient"):
        channels.append(f"email not delivered ({result.get('emailSkippedReason') or 'skipped'})")
    else:
        channels.append("no email on file")

    expiry_note = (
        f"expired {result['planExpiryDateDisplay']}"
        if result.get("planStatus") == "expired"
        else f"expires {result['planExpiryDateDisplay']}"
    )
    record_audit_log(
        db,
        action="CLINIC_RENEWAL_REMINDER_SENT",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Sent manual renewal reminder to '{clinic.clinic_name}' ({clinic.slug}) "
            f"for {result['planName']} ({expiry_note}). Channels: {', '.join(channels)}."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return result


@router.get("/{clinic_id}")
def get_clinic(
    clinic_id: str,
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_clinic_uuid(clinic_id)
    if not is_clinic_in_scope(db, ctx.user, parsed_id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )
    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic registration not found.", "code": "CLINIC_NOT_FOUND"},
        )
    return {"clinic": _serialize(clinic)}


@router.patch("/{clinic_id}/status")
def update_clinic_status(
    clinic_id: str,
    payload: ClinicStatusUpdatePayload,
    ctx: AuthContext = Depends(require_permission("clinics", "status")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_clinic_uuid(clinic_id)
    if not is_clinic_in_scope(db, ctx.user, parsed_id):
        raise HTTPException(
            status_code=403,
            detail={"error": "This clinic is outside your assigned clinic scope.", "code": "CLINIC_OUT_OF_SCOPE"},
        )
    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic registration not found.", "code": "CLINIC_NOT_FOUND"},
        )

    previous_status = clinic.status
    new_status = payload.status
    reason = (payload.reason or "").strip()

    if previous_status != new_status:
        clinic.status = new_status
        clinic.updated_at = utcnow()
        reason_suffix = f" Reason: {reason}" if reason else ""
        record_audit_log(
            db,
            action="CLINIC_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated clinic '{clinic.clinic_name}' ({clinic.slug}) "
                f"status from '{previous_status}' to '{new_status}'.{reason_suffix}"
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        notify_super_admin_clinic_status_changed(
            db,
            clinic,
            previous_status=previous_status,
            new_status=new_status,
            reason=reason or None,
            actor_name=ctx.user.name,
        )
        db.commit()
        db.refresh(clinic)

        if new_status == "active":
            enqueue_template_notifications(
                [
                    {
                        "template_key": "clinic_account_activated",
                        "owner_type": "clinic",
                        "owner_name": clinic.clinic_name,
                        "to_email": clinic.email,
                        "to_phone": clinic.phone,
                        "variables": {
                            "clinic_name": clinic.clinic_name,
                            "clinic_slug": clinic.slug,
                            "reason": reason or "Your clinic account has been activated by DigiQ Super Admin.",
                            "login_url": build_portal_url("/clinic-login"),
                        },
                    }
                ]
            )
        else:
            status_label = "Suspended" if new_status == "suspended" else "Pending Review"
            enqueue_template_notifications(
                [
                    {
                        "template_key": "clinic_account_suspended",
                        "owner_type": "clinic",
                        "owner_name": clinic.clinic_name,
                        "to_email": clinic.email,
                        "to_phone": clinic.phone,
                        "variables": {
                            "clinic_name": clinic.clinic_name,
                            "status_label": status_label,
                            "reason": reason or f"Account status updated to {status_label} by DigiQ Super Admin.",
                            "support_url": build_portal_url("/clinic-portal/support"),
                        },
                    }
                ]
            )

    return {
        "clinic": _serialize(clinic),
        "message": (
            f"Clinic status is already {new_status}."
            if previous_status == new_status
            else f"Clinic status updated from {previous_status} to {new_status}."
        ),
    }


def _get_clinic_or_404(
    db: Session,
    clinic_id: str,
    ctx: AuthContext | None = None,
) -> ClinicRegistration:
    parsed_id = _parse_clinic_uuid(clinic_id)
    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Clinic registration not found.", "code": "CLINIC_NOT_FOUND"},
        )
    if ctx is not None and not ctx.is_superadmin and not is_clinic_in_scope(db, ctx.user, clinic.id):
        raise HTTPException(
            status_code=403,
            detail={
                "error": "This clinic is outside your assigned clinic scope.",
                "code": "CLINIC_OUT_OF_SCOPE",
            },
        )
    return clinic


def _parse_optional_iso_date(raw: str | None, fallback: date, label: str) -> date:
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


_TOKEN_STATUS_LABELS: dict[str, str] = {
    "booked": "Booked",
    "checked_in": "Arrived",
    "in_consultation": "In Consultation",
    "completed": "Completed",
    "missed": "Missed",
    "cancelled": "Cancelled",
    "no_show": "No Show",
}


@router.get("/{clinic_id}/details")
def get_clinic_details(
    request: Request,
    clinic_id: str,
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)

    branches = list(
        db.scalars(
            select(ClinicBranch)
            .where(ClinicBranch.clinic_id == clinic.id)
            .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.created_at.asc())
        ).all()
    )

    doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(*_doctor_eager_options())
            .where(ClinicDoctor.clinic_id == clinic.id)
            .order_by(ClinicDoctor.created_at.asc())
        ).all()
    )

    counts_by_branch: dict[uuid.UUID, int] = {}
    for doc in doctors:
        mapped_ids = {m.branch_id for m in (doc.branch_mappings or [])}
        if not mapped_ids and doc.branch_id:
            mapped_ids.add(doc.branch_id)
        for bid in mapped_ids:
            counts_by_branch[bid] = counts_by_branch.get(bid, 0) + 1

    today = today_ist()
    total_bookings = (
        db.scalar(select(func.count(QueueBooking.id)).where(QueueBooking.clinic_id == clinic.id))
        or 0
    )
    today_bookings = (
        db.scalar(
            select(func.count(QueueBooking.id)).where(
                QueueBooking.clinic_id == clinic.id,
                QueueBooking.booking_date == today,
            )
        )
        or 0
    )

    phone_rows = db.execute(
        select(QueueBooking.patient_id, QueueBooking.patient_phone)
        .where(QueueBooking.clinic_id == clinic.id)
        .distinct()
    ).all()
    unique_patient_keys: set[str] = set()
    for pid, phone in phone_rows:
        if pid:
            unique_patient_keys.add(f"id:{pid}")
        elif phone:
            unique_patient_keys.add(f"ph:{_safe_norm_phone(phone)}")

    total_slots = sum(len(d.slots or []) for d in doctors)

    return {
        "clinic": _serialize(clinic),
        "shareUrl": _build_share_url(request, clinic.slug),
        "branches": [_serialize_branch(b, counts_by_branch.get(b.id, 0)) for b in branches],
        "doctors": [_serialize_doctor(d, clinic_slug=clinic.slug, request=request) for d in doctors],
        "quotaUsage": get_clinic_quota_usage(db, clinic),
        "stats": {
            "branchCount": len(branches),
            "activeBranchCount": sum(1 for b in branches if b.status == "active"),
            "doctorCount": len(doctors),
            "activeDoctorCount": sum(1 for d in doctors if d.status == "active"),
            "totalSlots": total_slots,
            "totalBookings": int(total_bookings),
            "todayBookings": int(today_bookings),
            "uniquePatients": len(unique_patient_keys),
        },
    }


@router.get("/{clinic_id}/quota-usage")
def get_clinic_monthly_quota_usage(
    clinic_id: str,
    month: str | None = Query(default=None, max_length=7),
    topupStatus: str | None = Query(default=None, max_length=16),
    topupChannel: str | None = Query(default=None, max_length=16),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    return get_clinic_quota_usage(
        db,
        clinic,
        usage_month=month,
        topup_status=topupStatus,
        topup_channel=topupChannel,
    )


@router.put("/{clinic_id}/plan")
@router.patch("/{clinic_id}/plan")
def assign_clinic_subscription_plan(
    clinic_id: str,
    payload: ClinicPlanAssignPayload,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)

    previous_plan = (
        db.get(SubscriptionPlan, clinic.subscription_plan_id)
        if clinic.subscription_plan_id
        else None
    )

    if payload.planId is None or not payload.planId.strip():
        now = utcnow()
        archive_and_reset_monthly_usage_on_plan_change(
            db,
            clinic=clinic,
            previous_plan=previous_plan,
            new_plan=None,
            admin_user_id=ctx.user.id,
            now=now,
        )
        clinic.subscription_plan_id = None
        clinic.plan_assigned_at = None
        clinic.plan_started_at = None
        clinic.plan_expires_at = None
        clinic.updated_at = now
        record_audit_log(
            db,
            action="CLINIC_PLAN_UNASSIGNED",
            status="success",
            admin_user_id=ctx.user.id,
            description=f"Removed assigned subscription plan from clinic '{clinic.clinic_name}'.",
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(clinic)
        return {
            "clinic": _serialize(clinic),
            "quotaUsage": get_clinic_quota_usage(db, clinic),
            "message": f"Subscription plan removed from {clinic.clinic_name}.",
        }

    try:
        parsed_plan_id = uuid.UUID(payload.planId.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid subscription plan ID format.", "code": "INVALID_PLAN_ID"},
        )

    plan = db.get(SubscriptionPlan, parsed_plan_id)
    if plan is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Subscription plan not found.", "code": "PLAN_NOT_FOUND"},
        )
    if plan.status != "active":
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Subscription plan '{plan.name}' is inactive and cannot be assigned.",
                "code": "PLAN_INACTIVE",
            },
        )
    if plan.pricing_model == "free_plan":
        raise HTTPException(
            status_code=400,
            detail={
                "error": "The built-in Free Plan is automatically granted to newly registered clinics and cannot be assigned as a paid subscription.",
                "code": "FREE_PLAN_NOT_ASSIGNABLE",
            },
        )

    now = utcnow()
    started_at = (
        parse_plan_datetime_input(
            payload.planStartedAt, field_name="planStartedAt", end_of_day_ist=False
        )
        or now
    )
    expires_at = (
        parse_plan_datetime_input(
            payload.planExpiresAt, field_name="planExpiresAt", end_of_day_ist=True
        )
        or add_billing_cycle(started_at, plan.billing_cycle)
    )
    if expires_at <= started_at:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Plan expiry date must be after the plan start date.",
                "code": "INVALID_PLAN_EXPIRY",
            },
        )

    archive_and_reset_monthly_usage_on_plan_change(
        db,
        clinic=clinic,
        previous_plan=previous_plan,
        new_plan=plan,
        admin_user_id=ctx.user.id,
        now=now,
    )

    clinic.subscription_plan_id = plan.id
    clinic.plan_assigned_at = now
    clinic.plan_started_at = started_at
    clinic.plan_expires_at = expires_at
    if clinic.trial_status in ("active", "expired"):
        clinic.trial_status = "converted"
    clinic.updated_at = now
    db.flush()

    evaluate_clinic_quota_alerts_for_month(db, clinic=clinic, now=now)

    expiry_display = format_date_ist(expires_at)
    record_audit_log(
        db,
        action="CLINIC_PLAN_ASSIGNED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Assigned subscription plan '{plan.name}' ({plan.pricing_model}) to clinic '{clinic.clinic_name}' "
            f"(valid until {expiry_display})."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(clinic)

    return {
        "clinic": _serialize(clinic),
        "quotaUsage": get_clinic_quota_usage(db, clinic),
        "message": f"Assigned '{plan.name}' to {clinic.clinic_name} (valid until {expiry_display}).",
    }


@router.post("/{clinic_id}/quota-topups", status_code=201)
def create_clinic_quota_topup(
    clinic_id: str,
    payload: ClinicQuotaTopupPayload,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)

    credit = credit_clinic_topup(
        db,
        clinic=clinic,
        channel=payload.channel,
        usage_month=payload.usageMonth,
        topup_pack_id=payload.topupPackId,
        quantity=payload.quantity,
        amount=payload.amount,
        label=payload.label,
        note=payload.note,
        admin_user_id=ctx.user.id,
    )

    ch_label = "SMS" if credit.channel == "sms" else "Email"
    record_audit_log(
        db,
        action="CLINIC_QUOTA_TOPUP_CREDITED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Credited {credit.quantity:,} {ch_label} top-up balance to '{clinic.clinic_name}' "
            f"for {credit.usage_month} ({credit.label or 'Top-up'})."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(credit)

    return {
        "credit": serialize_topup_credit(credit),
        "quotaUsage": get_clinic_quota_usage(db, clinic, usage_month=credit.usage_month),
        "message": f"Credited {credit.quantity:,} {ch_label} messages to {clinic.clinic_name}.",
    }


def _query_clinic_token_history(
    db: Session,
    *,
    clinic: ClinicRegistration,
    doctor_id: str | None,
    slot_id: str | None,
    branch_id: str | None,
    start_date: str | None,
    end_date: str | None,
    status: str | None,
    search: str | None,
) -> tuple[list[QueueBooking], date, date]:
    today = today_ist()
    start_dt = _parse_optional_iso_date(start_date, today - timedelta(days=6), "Start date")
    end_dt = _parse_optional_iso_date(end_date, today, "End date")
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

    doctor_uuid = _parse_optional_uuid(doctor_id, "doctor")
    branch_uuid = _parse_optional_uuid(branch_id, "branch")
    slot_uuid = _parse_optional_uuid(slot_id, "slot")

    query = (
        select(QueueBooking)
        .options(joinedload(QueueBooking.doctor), joinedload(QueueBooking.branch))
        .where(
            QueueBooking.clinic_id == clinic.id,
            QueueBooking.booking_date >= start_dt,
            QueueBooking.booking_date <= end_dt,
        )
    )
    if doctor_uuid is not None:
        query = query.where(QueueBooking.doctor_id == doctor_uuid)
    if branch_uuid is not None:
        query = query.where(QueueBooking.branch_id == branch_uuid)
    if slot_uuid is not None:
        slot = db.get(ClinicDoctorSlot, slot_uuid)
        if slot is not None:
            query = query.where(
                or_(
                    QueueBooking.slot_id == slot_uuid,
                    (
                        (QueueBooking.doctor_id == slot.doctor_id)
                        & (QueueBooking.slot_start_time == slot.start_time)
                        & (QueueBooking.slot_end_time == slot.end_time)
                    ),
                )
            )
        else:
            query = query.where(QueueBooking.slot_id == slot_uuid)
    if status and status != "all":
        query = query.where(QueueBooking.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.where(
            or_(
                QueueBooking.patient_name.ilike(like),
                QueueBooking.patient_phone.ilike(like),
                QueueBooking.token_code.ilike(like),
            )
        )

    all_matching = list(
        db.scalars(
            query.order_by(
                QueueBooking.booking_date.desc(),
                QueueBooking.slot_start_time.asc(),
                QueueBooking.token_number.asc(),
            )
        ).all()
    )
    return all_matching, start_dt, end_dt


@router.get("/{clinic_id}/token-history")
def get_clinic_token_history(
    clinic_id: str,
    doctorId: str | None = Query(default=None, max_length=64),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    status: str | None = Query(default="all", max_length=32),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=50, ge=1, le=200),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    all_matching, start_dt, end_dt = _query_clinic_token_history(
        db,
        clinic=clinic,
        doctor_id=doctorId,
        slot_id=slotId,
        branch_id=branchId,
        start_date=startDate,
        end_date=endDate,
        status=status,
        search=search,
    )

    total = len(all_matching)
    offset = (page - 1) * pageSize
    page_items = all_matching[offset : offset + pageSize]

    summary = {
        "total": total,
        "completed": sum(1 for b in all_matching if b.status == "completed"),
        "waiting": sum(1 for b in all_matching if b.status in ("booked", "checked_in")),
        "inConsultation": sum(1 for b in all_matching if b.status == "in_consultation"),
        "missed": sum(1 for b in all_matching if b.status == "missed"),
        "cancelled": sum(1 for b in all_matching if b.status in ("cancelled", "no_show")),
    }

    return {
        "items": [_serialize_booking_record(b) for b in page_items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "startDate": start_dt.isoformat(),
        "endDate": end_dt.isoformat(),
        "summary": summary,
    }


@router.get("/{clinic_id}/token-history/export")
def export_clinic_token_history_csv(
    clinic_id: str,
    doctorId: str | None = Query(default=None, max_length=64),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    status: str | None = Query(default="all", max_length=32),
    search: str | None = Query(default=None, max_length=160),
    ctx: AuthContext = Depends(require_permission("clinics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    all_matching, start_dt, end_dt = _query_clinic_token_history(
        db,
        clinic=clinic,
        doctor_id=doctorId,
        slot_id=slotId,
        branch_id=branchId,
        start_date=startDate,
        end_date=endDate,
        status=status,
        search=search,
    )

    headers = [
        "Booking Date",
        "Token Number",
        "Token Code",
        "Queue Position",
        "Doctor",
        "Specialization",
        "Branch",
        "Slot Window",
        "Slot Label",
        "Patient Name",
        "Patient Phone",
        "Patient Age",
        "Patient Gender",
        "Booking Source",
        "Status",
        "Estimated Time",
        "Recommended Arrival",
        "Booked At (IST)",
        "Checked In At (IST)",
        "Consultation Started At (IST)",
        "Completed At (IST)",
        "Cancelled At (IST)",
        "Cancel Reason",
        "Overbooked",
        "Miss Count",
        "Notes",
    ]
    rows: list[list[object]] = []
    for b in all_matching:
        slot_window = (
            f"{format_hhmm_12h(b.slot_start_time)} - {format_hhmm_12h(b.slot_end_time)}"
            if b.slot_start_time and b.slot_end_time
            else ""
        )
        rows.append(
            [
                b.booking_date.isoformat(),
                b.token_number,
                b.token_code,
                b.queue_position,
                format_doctor(b.doctor),
                b.doctor.specialization if b.doctor else "",
                b.branch.branch_name if b.branch else "",
                slot_window,
                b.slot_label or "",
                b.patient_name,
                b.patient_phone,
                b.patient_age if b.patient_age is not None else "",
                b.patient_gender or "",
                BOOKING_SOURCE_LABELS.get(b.booking_source, b.booking_source),
                _TOKEN_STATUS_LABELS.get(b.status, b.status),
                format_hhmm_12h(b.tentative_time),
                format_hhmm_12h(b.recommended_arrival_time),
                format_csv_datetime_ist(b.created_at),
                format_csv_datetime_ist(b.checked_in_at),
                format_csv_datetime_ist(b.consultation_started_at),
                format_csv_datetime_ist(b.completed_at),
                format_csv_datetime_ist(b.cancelled_at),
                b.cancel_reason or "",
                "Yes" if b.is_overbooked else "No",
                int(b.miss_count or 0),
                b.notes or "",
            ]
        )

    filename = f"{safe_filename_slug(clinic.slug, default='clinic')}-token-history-{start_dt.isoformat()}-to-{end_dt.isoformat()}.csv"
    return build_csv_response(headers, rows, filename)


@router.get("/{clinic_id}/patients")
def list_clinic_patients(
    clinic_id: str,
    branchId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    items = query_clinic_patients(
        db,
        clinic=clinic,
        branch_id=branchId,
        search=search,
        include_admin_fields=True,
    )
    total = len(items)
    offset = (page - 1) * pageSize
    return {
        "items": items[offset : offset + pageSize],
        "total": total,
        "page": page,
        "pageSize": pageSize,
    }


@router.get("/{clinic_id}/patients/export")
def export_clinic_patients_csv(
    clinic_id: str,
    branchId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=160),
    ctx: AuthContext = Depends(require_permission("clinics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    items = query_clinic_patients(
        db,
        clinic=clinic,
        branch_id=branchId,
        search=search,
        include_admin_fields=True,
    )
    return build_clinic_patients_csv_response(
        clinic=clinic,
        items=items,
        include_admin_fields=True,
    )


@router.get("/{clinic_id}/patients/{patient_key}")
def get_clinic_patient_360(
    clinic_id: str,
    patient_key: str,
    branchId: str | None = Query(default=None, max_length=64),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    return get_clinic_patient_detail(
        db,
        clinic=clinic,
        patient_key=patient_key,
        branch_id=branchId,
        include_sessions=True,
    )


# ---------------------------------------------------------------------------
# Super Admin Live Queue Wrappers (reuses clinic_queue_service)
# ---------------------------------------------------------------------------


@router.get("/{clinic_id}/queue/availability")
def admin_get_clinic_doctor_availability(
    clinic_id: str,
    doctorId: str = Query(..., min_length=1, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    days: int = Query(default=STAFF_MAX_ADVANCE_BOOKING_DAYS, ge=1, le=STAFF_MAX_ADVANCE_BOOKING_DAYS),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        return get_clinic_doctor_availability_calendar(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=doctorId,
            branch_id_raw=branchId,
            days=days,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/{clinic_id}/queue/slot")
def admin_get_clinic_slot_queue(
    clinic_id: str,
    doctorId: str = Query(..., min_length=1, max_length=64),
    date: str | None = Query(default=None, max_length=10),
    slotId: str | None = Query(default=None, max_length=64),
    branchId: str | None = Query(default=None, max_length=64),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        return get_clinic_slot_queue(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=doctorId,
            date_raw=date,
            slot_id_raw=slotId,
            branch_id_raw=branchId,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.get("/{clinic_id}/queue/patient-lookup")
def admin_lookup_clinic_patient_by_phone(
    clinic_id: str,
    phone: str = Query(..., min_length=1, max_length=24),
    ctx: AuthContext = Depends(require_permission("clinics", "view")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        return lookup_clinic_patient_by_phone(
            db,
            clinic=clinic,
            scoped_branch=None,
            phone_raw=phone,
        )
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/tokens", status_code=201)
def admin_create_manual_token(
    clinic_id: str,
    payload: ManualTokenCreateInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        token = create_manual_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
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
        record_audit_log(
            db,
            action="ADMIN_QUEUE_MANUAL_TOKEN",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Issued manual {payload.bookingSource} token {token['tokenCode']} "
                f"for {token['patientName']} at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return {
            "token": token,
            "message": f"Token {token['tokenCode']} issued for {token['patientName']}.",
        }
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/tokens/{booking_id}/action")
def admin_token_action(
    clinic_id: str,
    booking_id: str,
    payload: TokenActionInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    actor_label = f"{ctx.user.full_name or ctx.user.email} (Super Admin)"
    try:
        res = update_queue_token_action(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=booking_id,
            action=payload.action,
            target_position=payload.targetPosition,
            reason=payload.reason,
            priority_override=payload.priorityOverride,
            actor_label=actor_label,
        )
        override_note = (
            f" via priority override (reason: {payload.reason.strip()})"
            if payload.priorityOverride and payload.reason and payload.reason.strip()
            else ""
        )
        record_audit_log(
            db,
            action="ADMIN_QUEUE_TOKEN_ACTION",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Executed queue action '{payload.action}'{override_note} on booking {booking_id} "
                f"at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return res
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/session/status")
def admin_update_queue_session_status(
    clinic_id: str,
    payload: QueueSessionStatusInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        res = update_queue_session_status(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            action=payload.action,
            reason=payload.reason,
            cancel_mode=payload.cancelMode,
            cancel_booking_ids=payload.cancelBookingIds,
        )
        record_audit_log(
            db,
            action="ADMIN_QUEUE_SESSION_STATUS",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated queue session ({payload.action}) for doctor {payload.doctorId} "
                f"on {payload.bookingDate} at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return res
    except ClinicQueueError as exc:
        return _error_response(exc)


@router.post("/{clinic_id}/queue/session/online-booking")
def admin_update_queue_session_online_booking(
    clinic_id: str,
    payload: QueueSessionOnlineBookingInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    try:
        res = update_queue_session_online_booking(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=payload.doctorId,
            branch_id_raw=payload.branchId,
            booking_date_raw=payload.bookingDate,
            slot_id_raw=payload.slotId,
            enabled=payload.enabled,
            reason=payload.reason,
        )
        action_verb = "Reopened" if payload.enabled else "Stopped"
        record_audit_log(
            db,
            action="ADMIN_QUEUE_SESSION_ONLINE_BOOKING",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"{action_verb} patient online booking for doctor {payload.doctorId} "
                f"on {payload.bookingDate} at '{clinic.clinic_name}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        return res
    except ClinicQueueError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Super Admin Doctor Unavailability Wrappers (reuses clinic_portal helpers)
# ---------------------------------------------------------------------------


@router.post("/{clinic_id}/doctors/{doctor_id}/unavailabilities", status_code=201)
def admin_create_doctor_unavailability(
    request: Request,
    clinic_id: str,
    doctor_id: str,
    payload: DoctorUnavailabilityInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    res = create_doctor_unavailability_for_clinic(
        request,
        doctor_id,
        payload,
        clinic=clinic,
        scoped_branch=None,
        db=db,
    )
    record_audit_log(
        db,
        action="ADMIN_DOCTOR_UNAVAILABILITY_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Marked unavailability for doctor {doctor_id} at '{clinic.clinic_name}' "
            f"starting {payload.date}."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return res


@router.delete("/{clinic_id}/doctors/{doctor_id}/unavailabilities/{unavailability_id}")
def admin_delete_doctor_unavailability(
    request: Request,
    clinic_id: str,
    doctor_id: str,
    unavailability_id: str,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    res = delete_doctor_unavailability_for_clinic(
        request,
        doctor_id,
        unavailability_id,
        clinic=clinic,
        scoped_branch=None,
        db=db,
    )
    record_audit_log(
        db,
        action="ADMIN_DOCTOR_UNAVAILABILITY_DELETED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Removed unavailability {unavailability_id} for doctor {doctor_id} "
            f"at '{clinic.clinic_name}'."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return res


@router.post("/{clinic_id}/doctors/{doctor_id}/unavailabilities/bulk-delete")
def admin_bulk_delete_doctor_unavailabilities(
    request: Request,
    clinic_id: str,
    doctor_id: str,
    payload: DoctorUnavailabilityBulkDeleteInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    clinic = _get_clinic_or_404(db, clinic_id, ctx)
    res = bulk_delete_doctor_unavailabilities_for_clinic(
        request,
        doctor_id,
        payload,
        clinic=clinic,
        scoped_branch=None,
        db=db,
    )
    record_audit_log(
        db,
        action="ADMIN_DOCTOR_UNAVAILABILITY_BULK_DELETED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Removed {res.get('deletedCount', 0)} unavailability entries for doctor {doctor_id} "
            f"at '{clinic.clinic_name}'."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return res
