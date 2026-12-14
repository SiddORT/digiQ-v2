import asyncio
import logging
import math
import os
import sys
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.database import SessionLocal
from app.models import (
    AdminRole,
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    ClinicTrialMilestoneDispatch,
    utcnow,
)
from app.services.notification_service import (
    build_portal_url,
    dispatch_template_notifications,
    notify_clinic_trial_expiring,
    notify_super_admin_clinic_trial_expiring,
)

logger = logging.getLogger("digiq.clinic_trial")

IST = timezone(timedelta(hours=5, minutes=30))

FREE_TRIAL_DURATION_DAYS = 30
FREE_TRIAL_MAX_BRANCHES = 1
FREE_TRIAL_MAX_DOCTORS = 1
FREE_TRIAL_ALERT_MILESTONES = (5, 3, 1)

TRIAL_LIMIT_ERROR_MESSAGE = (
    "Free trial does not allow more than 1 branch and 1 doctor. "
    "Please enroll in a plan to add more branches or doctors."
)
TRIAL_EXPIRED_BOOKING_MESSAGE = (
    "This clinic's 30-day free trial has expired and patient booking is currently locked. "
    "Please enroll in a plan to resume patient bookings."
)
TRIAL_EXPIRED_PUBLIC_BOOKING_MESSAGE = (
    "Online booking is currently locked because this clinic's 30-day free trial has expired. "
    "Please contact the clinic directly."
)

CLINIC_TRIAL_EXPIRY_TEMPLATE_KEY = "clinic_trial_expiry_reminder"
ADMIN_TRIAL_EXPIRY_TEMPLATE_KEY = "admin_clinic_trial_expiry_alert"


def _ensure_tz(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _iso(dt: datetime | None) -> str | None:
    aware = _ensure_tz(dt)
    return aware.isoformat() if aware is not None else None


def format_trial_end_date_ist(dt: datetime | None) -> str:
    aware = _ensure_tz(dt)
    if aware is None:
        return ""
    return aware.astimezone(IST).strftime("%d %b %Y")


def start_clinic_free_trial(clinic: ClinicRegistration, *, started_at: datetime | None = None) -> None:
    now = _ensure_tz(started_at) or utcnow()
    clinic.trial_started_at = now
    clinic.trial_ends_at = now + timedelta(days=FREE_TRIAL_DURATION_DAYS)
    clinic.trial_status = "active"


def is_clinic_on_free_trial(clinic: ClinicRegistration) -> bool:
    return clinic.trial_ends_at is not None and clinic.trial_status != "converted"


def compute_clinic_trial_info(
    clinic: ClinicRegistration,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    ref_now = _ensure_tz(now) or utcnow()
    trial_started_at = _ensure_tz(clinic.trial_started_at)
    trial_ends_at = _ensure_tz(clinic.trial_ends_at)

    if trial_ends_at is None or clinic.trial_status == "converted":
        return {
            "isFreeTrial": False,
            "trialStatus": clinic.trial_status or "none",
            "trialStartedAt": _iso(trial_started_at),
            "trialEndsAt": _iso(trial_ends_at),
            "trialEndDateDisplay": format_trial_end_date_ist(trial_ends_at) or None,
            "daysRemaining": None,
            "isExpired": False,
            "isExpiringSoon": False,
            "isUrgentMilestone": False,
            "bookingLocked": False,
            "maxBranches": None,
            "maxDoctors": None,
            "trialDurationDays": FREE_TRIAL_DURATION_DAYS,
            "limitMessage": None,
            "bookingLockedMessage": None,
        }

    remaining_seconds = (trial_ends_at - ref_now).total_seconds()
    if remaining_seconds <= 0 or clinic.trial_status == "expired":
        days_remaining = 0
        is_expired = True
        effective_status = "expired"
    else:
        days_remaining = max(1, math.ceil(remaining_seconds / 86400.0))
        is_expired = False
        effective_status = "expiring_soon" if days_remaining <= 5 else "active"

    return {
        "isFreeTrial": True,
        "trialStatus": effective_status,
        "trialStartedAt": _iso(trial_started_at),
        "trialEndsAt": _iso(trial_ends_at),
        "trialEndDateDisplay": format_trial_end_date_ist(trial_ends_at),
        "daysRemaining": days_remaining,
        "isExpired": is_expired,
        "isExpiringSoon": (not is_expired) and days_remaining <= 5,
        "isUrgentMilestone": (not is_expired) and days_remaining in FREE_TRIAL_ALERT_MILESTONES,
        "bookingLocked": is_expired,
        "maxBranches": FREE_TRIAL_MAX_BRANCHES,
        "maxDoctors": FREE_TRIAL_MAX_DOCTORS,
        "trialDurationDays": FREE_TRIAL_DURATION_DAYS,
        "limitMessage": TRIAL_LIMIT_ERROR_MESSAGE,
        "bookingLockedMessage": TRIAL_EXPIRED_BOOKING_MESSAGE if is_expired else None,
    }


def is_clinic_trial_expired(
    clinic: ClinicRegistration,
    *,
    now: datetime | None = None,
) -> bool:
    return bool(compute_clinic_trial_info(clinic, now=now)["isExpired"])


def assert_trial_allows_new_branch(db: Session, clinic: ClinicRegistration) -> None:
    if not is_clinic_on_free_trial(clinic):
        return
    branch_count = (
        db.scalar(
            select(func.count(ClinicBranch.id)).where(ClinicBranch.clinic_id == clinic.id)
        )
        or 0
    )
    if int(branch_count) >= FREE_TRIAL_MAX_BRANCHES:
        raise HTTPException(
            status_code=403,
            detail={
                "error": TRIAL_LIMIT_ERROR_MESSAGE,
                "code": "TRIAL_BRANCH_LIMIT_REACHED",
                "maxBranches": FREE_TRIAL_MAX_BRANCHES,
                "maxDoctors": FREE_TRIAL_MAX_DOCTORS,
            },
        )


def assert_trial_allows_new_doctor(db: Session, clinic: ClinicRegistration) -> None:
    if not is_clinic_on_free_trial(clinic):
        return
    doctor_count = (
        db.scalar(
            select(func.count(ClinicDoctor.id)).where(ClinicDoctor.clinic_id == clinic.id)
        )
        or 0
    )
    if int(doctor_count) >= FREE_TRIAL_MAX_DOCTORS:
        raise HTTPException(
            status_code=403,
            detail={
                "error": TRIAL_LIMIT_ERROR_MESSAGE,
                "code": "TRIAL_DOCTOR_LIMIT_REACHED",
                "maxBranches": FREE_TRIAL_MAX_BRANCHES,
                "maxDoctors": FREE_TRIAL_MAX_DOCTORS,
            },
        )


def _get_active_super_admin_emails(db: Session) -> list[tuple[str, str]]:
    rows = db.scalars(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .join(AdminRole, AdminRole.id == AdminUser.role_id)
        .where(
            AdminUser.status == "active",
            AdminRole.status == "active",
            (AdminRole.role_name.in_(("Super Admin", "SUPER_ADMIN"))) | (AdminRole.is_system.is_(True)),
        )
    ).unique().all()
    recipients: list[tuple[str, str]] = []
    seen: set[str] = set()
    for admin in rows:
        email = (admin.email or "").strip().lower()
        if not email or email in seen:
            continue
        seen.add(email)
        recipients.append((email, admin.name or "Super Admin"))
    return recipients


def process_trial_expiry_alerts(
    db: Session,
    *,
    now: datetime | None = None,
) -> dict[str, int]:
    """
    Sweep free-trial clinics:
    1. Sync `trial_status` to `'expired'` once `trial_ends_at <= now`.
    2. For clinics at 5, 3, or 1 day remaining, dispatch in-app and email alerts
       to both the clinic and Super Admins, recording each milestone once to prevent duplicates.
    """
    ref_now = _ensure_tz(now) or utcnow()
    stats = {
        "checked": 0,
        "expired_updated": 0,
        "milestones_triggered": 0,
        "clinic_emails_sent": 0,
        "admin_emails_sent": 0,
    }

    trial_clinics = db.scalars(
        select(ClinicRegistration).where(
            ClinicRegistration.trial_ends_at.isnot(None),
            ClinicRegistration.trial_status != "converted",
        )
    ).all()

    if not trial_clinics:
        return stats

    super_admin_recipients: list[tuple[str, str]] | None = None
    clinic_login_url = build_portal_url("/clinic-login")
    admin_trials_url = build_portal_url("/free-trials")

    for clinic in trial_clinics:
        stats["checked"] += 1
        info = compute_clinic_trial_info(clinic, now=ref_now)

        if info["isExpired"]:
            if clinic.trial_status != "expired":
                clinic.trial_status = "expired"
                clinic.updated_at = ref_now
                db.commit()
                stats["expired_updated"] += 1
            continue

        days_remaining = info["daysRemaining"]
        if days_remaining not in FREE_TRIAL_ALERT_MILESTONES:
            continue

        existing = db.scalar(
            select(ClinicTrialMilestoneDispatch).where(
                ClinicTrialMilestoneDispatch.clinic_id == clinic.id,
                ClinicTrialMilestoneDispatch.milestone_days == days_remaining,
            )
        )
        if existing is not None:
            continue

        dispatch = ClinicTrialMilestoneDispatch(
            clinic_id=clinic.id,
            milestone_days=days_remaining,
        )
        db.add(dispatch)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            continue

        trial_end_display = info["trialEndDateDisplay"] or format_trial_end_date_ist(clinic.trial_ends_at)
        day_label = "day" if days_remaining == 1 else "days"
        clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"

        clinic_notif = notify_clinic_trial_expiring(
            db,
            clinic,
            days_remaining=days_remaining,
            trial_end_date_display=trial_end_display,
        )
        if clinic_notif is not None:
            dispatch.clinic_in_app_sent_at = ref_now

        admin_notif = notify_super_admin_clinic_trial_expiring(
            db,
            clinic,
            days_remaining=days_remaining,
            trial_end_date_display=trial_end_display,
        )
        if admin_notif is not None:
            dispatch.admin_in_app_sent_at = ref_now

        db.commit()

        if clinic.email:
            clinic_email_result = dispatch_template_notifications(
                db,
                template_key=CLINIC_TRIAL_EXPIRY_TEMPLATE_KEY,
                owner_type="clinic",
                owner_name=clinic.clinic_name,
                to_email=clinic.email,
                send_email=True,
                send_sms=False,
                variables={
                    "clinic_name": clinic.clinic_name,
                    "days_remaining": str(days_remaining),
                    "day_label": day_label,
                    "trial_end_date": trial_end_display,
                    "login_url": clinic_login_url,
                },
                clinic_id=clinic.id,
                commit=True,
            )
            if clinic_email_result.get("email", {}).get("sent"):
                dispatch.clinic_email_sent_at = ref_now
                stats["clinic_emails_sent"] += 1

        if super_admin_recipients is None:
            super_admin_recipients = _get_active_super_admin_emails(db)

        any_admin_email_sent = False
        for admin_email, admin_name in super_admin_recipients:
            admin_email_result = dispatch_template_notifications(
                db,
                template_key=ADMIN_TRIAL_EXPIRY_TEMPLATE_KEY,
                owner_type="admin",
                owner_name=admin_name,
                to_email=admin_email,
                send_email=True,
                send_sms=False,
                variables={
                    "clinic_name": clinic.clinic_name,
                    "clinic_type": clinic_type_label,
                    "clinic_phone": clinic.phone or "Not provided",
                    "clinic_email": clinic.email or "Not provided",
                    "days_remaining": str(days_remaining),
                    "day_label": day_label,
                    "trial_end_date": trial_end_display,
                    "admin_trials_url": admin_trials_url,
                },
                commit=True,
            )
            if admin_email_result.get("email", {}).get("sent"):
                any_admin_email_sent = True
                stats["admin_emails_sent"] += 1

        if any_admin_email_sent:
            dispatch.admin_email_sent_at = ref_now

        db.commit()
        stats["milestones_triggered"] += 1

    return stats


def run_trial_expiry_alert_sweep(*, now: datetime | None = None) -> dict[str, int]:
    with SessionLocal() as db:
        return process_trial_expiry_alerts(db, now=now)


def should_run_trial_expiry_scheduler() -> bool:
    if not settings.trial_expiry_alerts_enabled:
        return False
    if settings.environment.lower() == "test":
        return False
    if os.getenv("PYTEST_CURRENT_TEST") or "pytest" in sys.modules:
        return False
    return True


async def trial_expiry_scheduler_loop(stop_event: asyncio.Event) -> None:
    poll_seconds = settings.trial_expiry_poll_seconds
    logger.info("Clinic trial expiry alert scheduler started (interval=%ss)", poll_seconds)
    while not stop_event.is_set():
        try:
            stats = await asyncio.to_thread(run_trial_expiry_alert_sweep)
            if stats.get("milestones_triggered", 0) > 0 or stats.get("expired_updated", 0) > 0:
                logger.info(
                    "Clinic trial sweep completed (checked=%s, expired=%s, milestones=%s, clinic_emails=%s, admin_emails=%s)",
                    stats["checked"],
                    stats["expired_updated"],
                    stats["milestones_triggered"],
                    stats["clinic_emails_sent"],
                    stats["admin_emails_sent"],
                )
        except Exception:
            logger.exception("Clinic trial expiry alert sweep failed")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=poll_seconds)
        except asyncio.TimeoutError:
            continue
    logger.info("Clinic trial expiry alert scheduler stopped")
