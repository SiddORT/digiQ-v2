"""Monthly SMS and Email quota metering, top-up credit balances, and low-quota alerting per clinic."""

from __future__ import annotations

import asyncio
import calendar
import logging
import math
import os
import re
import sys
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload, selectinload

from app.config import settings
from app.database import SessionLocal
from app.models import (
    ClinicBranch,
    ClinicMessagingTopupCredit,
    ClinicMonthlyMessagingUsage,
    ClinicPlanExpiryMilestoneDispatch,
    ClinicPlanUsageHistory,
    ClinicRegistration,
    InAppNotification,
    SubscriptionPlan,
    SubscriptionPlanTopupPack,
    SupportTicket,
    utcnow,
)

logger = logging.getLogger("digiq.clinic_quota")

IST = timezone(timedelta(hours=5, minutes=30))
USAGE_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")

QUOTA_WARNING_THRESHOLD_PCT = 80.0
QUOTA_EXCEEDED_THRESHOLD_PCT = 100.0

MONTH_NAMES = (
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)


DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PLAN_EXPIRING_SOON_DAYS = 5
PLAN_EXPIRY_ALERT_MILESTONES = (5, 3, 1)
PLAN_EXPIRED_MILESTONE_DAYS = 0
MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS = 3600
CLINIC_PLAN_EXPIRY_TEMPLATE_KEY = "clinic_plan_expiry_reminder"
ADMIN_PLAN_EXPIRY_TEMPLATE_KEY = "admin_clinic_plan_expiry_alert"
CLINIC_PLAN_EXPIRED_TEMPLATE_KEY = "clinic_plan_expired"
ADMIN_PLAN_EXPIRED_TEMPLATE_KEY = "admin_clinic_plan_expired_alert"


def _ensure_tz(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _iso(dt: datetime | None) -> str | None:
    aware = _ensure_tz(dt)
    return aware.isoformat() if aware is not None else None


def format_date_ist(dt: datetime | None) -> str:
    aware = _ensure_tz(dt)
    if aware is None:
        return ""
    return aware.astimezone(IST).strftime("%d %b %Y")


def add_billing_cycle(start_dt: datetime, billing_cycle: str | None) -> datetime:
    """Compute default inclusive plan expiry (end-of-day IST, one day before the next cycle anniversary)."""
    aware = _ensure_tz(start_dt) or utcnow()
    cycle = (billing_cycle or "monthly").strip().lower()
    months_to_add = 12 if cycle == "yearly" else 3 if cycle == "quarterly" else 1
    ist_dt = aware.astimezone(IST)
    total_month = (ist_dt.month - 1) + months_to_add
    target_year = ist_dt.year + (total_month // 12)
    target_month = (total_month % 12) + 1
    last_day = calendar.monthrange(target_year, target_month)[1]
    target_day = min(ist_dt.day, last_day)
    anniversary_eod_ist = datetime(target_year, target_month, target_day, 23, 59, 59, tzinfo=IST)
    inclusive_expiry_ist = anniversary_eod_ist - timedelta(days=1)
    return inclusive_expiry_ist.astimezone(timezone.utc)


def parse_plan_datetime_input(
    raw: str | None,
    *,
    field_name: str,
    end_of_day_ist: bool = False,
) -> datetime | None:
    """Parse YYYY-MM-DD (interpreted in IST) or ISO-8601 datetime string."""
    if raw is None or not raw.strip():
        return None
    cleaned = raw.strip()
    try:
        if DATE_ONLY_RE.match(cleaned):
            y, m, d = (int(part) for part in cleaned.split("-"))
            if end_of_day_ist:
                dt_ist = datetime(y, m, d, 23, 59, 59, tzinfo=IST)
            else:
                dt_ist = datetime(y, m, d, 0, 0, 0, tzinfo=IST)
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
            detail={
                "error": f"Invalid date/time format for {field_name}. Use YYYY-MM-DD or ISO-8601.",
                "code": "INVALID_PLAN_DATE",
            },
        )


def compute_clinic_plan_expiry_info(
    clinic: ClinicRegistration,
    plan: SubscriptionPlan | None,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    ref_now = _ensure_tz(now) or utcnow()
    if plan is None or clinic.subscription_plan_id is None:
        return {
            "hasPlan": False,
            "planStatus": "none",
            "planStartedAt": None,
            "planExpiresAt": None,
            "planStartDateDisplay": None,
            "planExpiryDateDisplay": None,
            "daysRemaining": None,
            "isExpired": False,
            "isExpiringSoon": False,
        }

    started_at = _ensure_tz(clinic.plan_started_at or clinic.plan_assigned_at)
    expires_at = _ensure_tz(clinic.plan_expires_at)

    if expires_at is None:
        return {
            "hasPlan": True,
            "planStatus": "active",
            "planStartedAt": _iso(started_at),
            "planExpiresAt": None,
            "planStartDateDisplay": format_date_ist(started_at) or None,
            "planExpiryDateDisplay": None,
            "daysRemaining": None,
            "isExpired": False,
            "isExpiringSoon": False,
        }

    remaining_seconds = (expires_at - ref_now).total_seconds()
    if remaining_seconds <= 0:
        days_remaining = 0
        is_expired = True
        plan_status = "expired"
    else:
        inclusive_days = (expires_at.astimezone(IST).date() - ref_now.astimezone(IST).date()).days + 1
        days_remaining = max(1, inclusive_days)
        is_expired = False
        plan_status = "expiring_soon" if days_remaining <= PLAN_EXPIRING_SOON_DAYS else "active"

    return {
        "hasPlan": True,
        "planStatus": plan_status,
        "planStartedAt": _iso(started_at),
        "planExpiresAt": _iso(expires_at),
        "planStartDateDisplay": format_date_ist(started_at) or None,
        "planExpiryDateDisplay": format_date_ist(expires_at) or None,
        "daysRemaining": days_remaining,
        "isExpired": is_expired,
        "isExpiringSoon": (not is_expired) and days_remaining <= PLAN_EXPIRING_SOON_DAYS,
    }


def compute_clinic_booking_lock(
    db: Session | None,
    clinic: ClinicRegistration,
    *,
    plan: SubscriptionPlan | None = None,
    sms_metrics: dict[str, Any] | None = None,
    email_metrics: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """
    Unified booking lock evaluator across online/QR, walk-in, and phone bookings.
    Blocks bookings when:
    1. Clinic's 30-day free trial has expired (and not converted to a plan).
    2. Clinic's assigned subscription plan has expired.
    3. Clinic's Fixed Monthly SMS or Email quota for the current IST month has reached 100%.
    """
    from app.services.clinic_trial_service import (
        TRIAL_EXPIRED_BOOKING_MESSAGE,
        TRIAL_EXPIRED_PUBLIC_BOOKING_MESSAGE,
        compute_clinic_trial_info,
    )

    ref_now = _ensure_tz(now) or utcnow()
    trial_info = compute_clinic_trial_info(clinic, now=ref_now)
    if trial_info["isExpired"]:
        return {
            "bookingLocked": True,
            "reason": "trial_expired",
            "code": "TRIAL_EXPIRED",
            "title": "30-Day Free Trial Expired",
            "message": TRIAL_EXPIRED_BOOKING_MESSAGE,
            "publicMessage": TRIAL_EXPIRED_PUBLIC_BOOKING_MESSAGE,
            "exhaustedChannels": [],
        }

    resolved_plan = plan
    if resolved_plan is None and clinic.subscription_plan_id is not None and db is not None:
        resolved_plan = _load_clinic_plan(db, clinic)

    plan_expiry = compute_clinic_plan_expiry_info(clinic, resolved_plan, now=ref_now)
    if plan_expiry["hasPlan"] and plan_expiry["isExpired"]:
        plan_name = resolved_plan.name if resolved_plan is not None else "subscription"
        expiry_disp = plan_expiry["planExpiryDateDisplay"] or "the end of its billing cycle"
        return {
            "bookingLocked": True,
            "reason": "plan_expired",
            "code": "PLAN_EXPIRED",
            "title": "Subscription Plan Expired",
            "message": (
                f"This clinic's {plan_name} plan expired on {expiry_disp} and patient booking is currently locked. "
                "Please renew your plan with DigiQ Super Admin to resume patient bookings."
            ),
            "publicMessage": (
                "Online booking is currently unavailable because this clinic's subscription plan has expired. "
                "Please contact the clinic directly."
            ),
            "exhaustedChannels": [],
        }

    if (
        resolved_plan is not None
        and resolved_plan.pricing_model == "fixed_monthly_quota"
        and db is not None
    ):
        curr_month = current_usage_month_ist(ref_now)
        curr_sms = sms_metrics
        curr_email = email_metrics
        if curr_sms is None or curr_email is None:
            usage_row = db.scalar(
                select(ClinicMonthlyMessagingUsage).where(
                    ClinicMonthlyMessagingUsage.clinic_id == clinic.id,
                    ClinicMonthlyMessagingUsage.usage_month == curr_month,
                )
            )
            topup_totals = _get_topup_totals(db, clinic.id, curr_month)
            curr_sms = _compute_channel_metrics(
                channel="sms",
                used=int(usage_row.sms_sent_count) if usage_row else 0,
                topup_credited=topup_totals.get("sms", 0),
                plan=resolved_plan,
                warning_alert_sent_at=usage_row.sms_warning_alert_sent_at if usage_row else None,
                exceeded_alert_sent_at=usage_row.sms_exceeded_alert_sent_at if usage_row else None,
            )
            curr_email = _compute_channel_metrics(
                channel="email",
                used=int(usage_row.email_sent_count) if usage_row else 0,
                topup_credited=topup_totals.get("email", 0),
                plan=resolved_plan,
                warning_alert_sent_at=usage_row.email_warning_alert_sent_at if usage_row else None,
                exceeded_alert_sent_at=usage_row.email_exceeded_alert_sent_at if usage_row else None,
            )

        exhausted: list[str] = []
        if curr_sms["alertStatus"] == "exceeded":
            exhausted.append("sms")
        if curr_email["alertStatus"] == "exceeded":
            exhausted.append("email")

        if exhausted:
            if len(exhausted) == 2:
                ch_label = "SMS and Email"
            elif exhausted[0] == "sms":
                ch_label = "SMS"
            else:
                ch_label = "Email"
            month_label = format_usage_month_label(curr_month)
            return {
                "bookingLocked": True,
                "reason": "quota_exhausted",
                "code": "QUOTA_EXHAUSTED",
                "title": f"Monthly {ch_label} Quota Exhausted",
                "message": (
                    f"This clinic's monthly {ch_label} quota for {month_label} has reached 100% and patient booking is currently locked. "
                    "Request a top-up pack from DigiQ Super Admin to resume patient bookings."
                ),
                "publicMessage": (
                    "Online booking is temporarily paused because this clinic has reached its monthly messaging quota. "
                    "Please contact the clinic directly."
                ),
                "exhaustedChannels": exhausted,
            }

    return {
        "bookingLocked": False,
        "reason": None,
        "code": None,
        "title": None,
        "message": None,
        "publicMessage": None,
        "exhaustedChannels": [],
    }


def _num(val: Decimal | float | int | None, digits: int = 2) -> float | None:
    if val is None:
        return None
    return round(float(val), digits)


def coerce_uuid(raw: uuid.UUID | str | None) -> uuid.UUID | None:
    if raw is None:
        return None
    if isinstance(raw, uuid.UUID):
        return raw
    try:
        return uuid.UUID(str(raw).strip())
    except (ValueError, TypeError):
        return None


def current_usage_month_ist(now: datetime | None = None) -> str:
    ref = now or utcnow()
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=timezone.utc)
    ist_dt = ref.astimezone(IST)
    return ist_dt.strftime("%Y-%m")


def parse_usage_month(raw: str | None, *, now: datetime | None = None) -> str:
    if raw is None or not raw.strip():
        return current_usage_month_ist(now)
    cleaned = raw.strip()
    if not USAGE_MONTH_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Usage month must be in YYYY-MM format (for example, 2026-12).",
                "code": "INVALID_USAGE_MONTH",
            },
        )
    return cleaned


def format_usage_month_label(usage_month: str) -> str:
    if not USAGE_MONTH_RE.match(usage_month):
        return usage_month
    year_str, month_str = usage_month.split("-", 1)
    month_idx = int(month_str)
    return f"{MONTH_NAMES[month_idx]} {year_str}"


def _load_clinic_plan(db: Session, clinic: ClinicRegistration) -> SubscriptionPlan | None:
    if clinic.subscription_plan_id is None:
        return None
    return db.scalar(
        select(SubscriptionPlan)
        .options(selectinload(SubscriptionPlan.topup_packs))
        .where(SubscriptionPlan.id == clinic.subscription_plan_id)
    )


def _get_topup_totals(
    db: Session,
    clinic_id: uuid.UUID,
    usage_month: str,
) -> dict[str, int]:
    rows = db.execute(
        select(
            ClinicMessagingTopupCredit.channel,
            func.coalesce(func.sum(ClinicMessagingTopupCredit.quantity), 0),
        )
        .where(
            ClinicMessagingTopupCredit.clinic_id == clinic_id,
            ClinicMessagingTopupCredit.usage_month == usage_month,
        )
        .group_by(ClinicMessagingTopupCredit.channel)
    ).all()
    totals = {"sms": 0, "email": 0}
    for ch, qty in rows:
        if ch in totals:
            totals[ch] = int(qty or 0)
    return totals


def _compute_channel_metrics(
    *,
    channel: str,
    used: int,
    topup_credited: int,
    plan: SubscriptionPlan | None,
    warning_alert_sent_at: datetime | None,
    exceeded_alert_sent_at: datetime | None,
) -> dict[str, Any]:
    is_fixed = plan is not None and plan.pricing_model == "fixed_monthly_quota"
    plan_quota: int | None = None
    overage_rate: float | None = None

    if is_fixed and plan is not None:
        if channel == "sms":
            plan_quota = int(plan.monthly_sms_quota or 0)
            overage_rate = _num(plan.sms_topup_per_unit_price, 4)
        else:
            plan_quota = int(plan.monthly_email_quota or 0)
            overage_rate = _num(plan.email_topup_per_unit_price, 4)

    if not is_fixed or plan_quota is None:
        return {
            "channel": channel,
            "planQuota": None,
            "topupCredited": int(topup_credited),
            "totalAllowance": None,
            "used": int(used),
            "remaining": None,
            "overage": 0,
            "topupRemaining": int(topup_credited),
            "utilizationPercent": None,
            "alertStatus": "unmetered",
            "warningThresholdPercent": int(QUOTA_WARNING_THRESHOLD_PCT),
            "warningAlertSentAt": _iso(warning_alert_sent_at),
            "exceededAlertSentAt": _iso(exceeded_alert_sent_at),
            "overageRatePerUnit": None,
            "estimatedOverageCost": None,
        }

    total_allowance = int(plan_quota) + int(topup_credited)
    remaining = max(0, total_allowance - int(used))
    overage = max(0, int(used) - total_allowance)
    used_beyond_plan = max(0, int(used) - int(plan_quota))
    topup_remaining = max(0, int(topup_credited) - used_beyond_plan)

    if total_allowance > 0:
        utilization_pct = round((int(used) / total_allowance) * 100.0, 1)
    else:
        utilization_pct = 100.0 if int(used) > 0 else 0.0

    if (total_allowance > 0 and int(used) >= total_allowance) or (
        total_allowance == 0 and int(used) > 0
    ):
        alert_status = "exceeded"
    elif total_allowance > 0 and utilization_pct >= QUOTA_WARNING_THRESHOLD_PCT:
        alert_status = "approaching"
    else:
        alert_status = "ok"

    estimated_overage_cost = (
        round(overage * overage_rate, 2)
        if overage_rate is not None and overage > 0
        else (0.0 if overage_rate is not None else None)
    )

    return {
        "channel": channel,
        "planQuota": int(plan_quota),
        "topupCredited": int(topup_credited),
        "totalAllowance": total_allowance,
        "used": int(used),
        "remaining": remaining,
        "overage": overage,
        "topupRemaining": topup_remaining,
        "utilizationPercent": utilization_pct,
        "alertStatus": alert_status,
        "warningThresholdPercent": int(QUOTA_WARNING_THRESHOLD_PCT),
        "warningAlertSentAt": _iso(warning_alert_sent_at),
        "exceededAlertSentAt": _iso(exceeded_alert_sent_at),
        "overageRatePerUnit": overage_rate,
        "estimatedOverageCost": estimated_overage_cost,
    }


def _build_active_alerts(
    sms_metrics: dict[str, Any],
    email_metrics: dict[str, Any],
    usage_month: str,
) -> list[dict[str, Any]]:
    alerts: list[dict[str, Any]] = []
    month_label = format_usage_month_label(usage_month)
    for metrics in (sms_metrics, email_metrics):
        status = metrics["alertStatus"]
        if status not in ("approaching", "exceeded"):
            continue
        ch_label = "SMS" if metrics["channel"] == "sms" else "Email"
        used = metrics["used"]
        total = metrics["totalAllowance"] or 0
        remaining = metrics["remaining"] or 0
        overage = metrics["overage"] or 0
        pct = metrics["utilizationPercent"] or 0.0

        if status == "exceeded":
            title = (
                f"{ch_label} quota exceeded ({used:,} / {total:,})"
                if overage > 0
                else f"{ch_label} monthly quota reached ({used:,} / {total:,})"
            )
            message = (
                f"{ch_label} sends for {month_label} have crossed the allowance of {total:,} "
                f"by {overage:,} overage message(s). Credit a top-up pack to restore remaining allowance."
                if overage > 0
                else f"{ch_label} sends for {month_label} have reached 100% of the {total:,} allowance. "
                f"Additional sends will accrue as overage unless a top-up is credited."
            )
            alerts.append(
                {
                    "channel": metrics["channel"],
                    "severity": "exceeded",
                    "title": title,
                    "message": message,
                    "utilizationPercent": pct,
                    "used": used,
                    "totalAllowance": total,
                    "remaining": remaining,
                    "overage": overage,
                }
            )
        else:
            alerts.append(
                {
                    "channel": metrics["channel"],
                    "severity": "warning",
                    "title": f"{ch_label} quota at {pct:.0f}% ({remaining:,} remaining)",
                    "message": (
                        f"{used:,} of {total:,} {ch_label} messages used in {month_label}. "
                        f"Only {remaining:,} remaining before reaching the monthly limit."
                    ),
                    "utilizationPercent": pct,
                    "used": used,
                    "totalAllowance": total,
                    "remaining": remaining,
                    "overage": overage,
                }
            )
    return alerts


def serialize_plan_summary(
    plan: SubscriptionPlan | None,
    *,
    assigned_at: datetime | None = None,
    plan_started_at: datetime | None = None,
    plan_expires_at: datetime | None = None,
    plan_expiry: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if plan is None:
        return None
    ordered_packs = sorted(
        plan.topup_packs or [],
        key=lambda p: (0 if p.channel == "sms" else 1, p.pack_order, p.quantity),
    )
    started_at_val = plan_started_at or assigned_at
    return {
        "id": str(plan.id),
        "name": plan.name,
        "planCode": plan.plan_code,
        "targetType": plan.target_type,
        "pricingModel": plan.pricing_model,
        "billingCycle": plan.billing_cycle,
        "currency": plan.currency,
        "baseAmount": _num(plan.base_amount, 2) or 0.0,
        "monthlySmsQuota": plan.monthly_sms_quota,
        "monthlyEmailQuota": plan.monthly_email_quota,
        "smsTopupPerUnitPrice": _num(plan.sms_topup_per_unit_price, 4),
        "emailTopupPerUnitPrice": _num(plan.email_topup_per_unit_price, 4),
        "status": plan.status,
        "assignedAt": _iso(assigned_at),
        "planStartedAt": plan_expiry["planStartedAt"] if plan_expiry else _iso(started_at_val),
        "planExpiresAt": plan_expiry["planExpiresAt"] if plan_expiry else _iso(plan_expires_at),
        "planStartDateDisplay": plan_expiry["planStartDateDisplay"] if plan_expiry else (format_date_ist(started_at_val) or None),
        "planExpiryDateDisplay": plan_expiry["planExpiryDateDisplay"] if plan_expiry else (format_date_ist(plan_expires_at) or None),
        "daysRemaining": plan_expiry["daysRemaining"] if plan_expiry else None,
        "planStatus": plan_expiry["planStatus"] if plan_expiry else "active",
        "isExpired": plan_expiry["isExpired"] if plan_expiry else False,
        "isExpiringSoon": plan_expiry["isExpiringSoon"] if plan_expiry else False,
        "topupPacks": [
            {
                "id": str(p.id),
                "channel": p.channel,
                "packOrder": int(p.pack_order),
                "label": p.label,
                "quantity": int(p.quantity),
                "price": _num(p.price, 2) or 0.0,
            }
            for p in ordered_packs
        ],
    }


def serialize_topup_credit(credit: ClinicMessagingTopupCredit) -> dict[str, Any]:
    return {
        "id": str(credit.id),
        "clinicId": str(credit.clinic_id),
        "usageMonth": credit.usage_month,
        "channel": credit.channel,
        "quantity": int(credit.quantity),
        "amount": _num(credit.amount, 2),
        "topupPackId": str(credit.topup_pack_id) if credit.topup_pack_id else None,
        "label": credit.label,
        "note": credit.note,
        "creditedByAdminId": str(credit.credited_by_admin_id) if credit.credited_by_admin_id else None,
        "createdAt": _iso(credit.created_at),
    }


def _evaluate_and_dispatch_channel_alert(
    db: Session,
    *,
    clinic: ClinicRegistration,
    plan: SubscriptionPlan,
    usage_row: ClinicMonthlyMessagingUsage,
    channel: str,
    topup_credited: int,
    now: datetime,
) -> str | None:
    if plan.pricing_model != "fixed_monthly_quota":
        return None

    used = int(usage_row.sms_sent_count if channel == "sms" else usage_row.email_sent_count)
    warning_sent_at = (
        usage_row.sms_warning_alert_sent_at
        if channel == "sms"
        else usage_row.email_warning_alert_sent_at
    )
    exceeded_sent_at = (
        usage_row.sms_exceeded_alert_sent_at
        if channel == "sms"
        else usage_row.email_exceeded_alert_sent_at
    )

    metrics = _compute_channel_metrics(
        channel=channel,
        used=used,
        topup_credited=topup_credited,
        plan=plan,
        warning_alert_sent_at=warning_sent_at,
        exceeded_alert_sent_at=exceeded_sent_at,
    )
    status = metrics["alertStatus"]
    if status not in ("approaching", "exceeded"):
        return None

    from app.services.notification_service import (
        dispatch_clinic_quota_alert_emails,
        notify_clinic_quota_alert,
        notify_super_admin_clinic_quota_alert,
    )

    month_label = format_usage_month_label(usage_row.usage_month)

    if status == "exceeded" and exceeded_sent_at is None:
        if channel == "sms":
            usage_row.sms_exceeded_alert_sent_at = now
            if usage_row.sms_warning_alert_sent_at is None:
                usage_row.sms_warning_alert_sent_at = now
        else:
            usage_row.email_exceeded_alert_sent_at = now
            if usage_row.email_warning_alert_sent_at is None:
                usage_row.email_warning_alert_sent_at = now
        db.flush()

        util_pct = metrics["utilizationPercent"] or 100.0
        notify_clinic_quota_alert(
            db,
            clinic,
            channel=channel,
            severity="exceeded",
            usage_month=usage_row.usage_month,
            usage_month_label=month_label,
            used=metrics["used"],
            total_allowance=metrics["totalAllowance"] or 0,
            remaining=metrics["remaining"] or 0,
            overage=metrics["overage"] or 0,
            utilization_percent=util_pct,
        )
        notify_super_admin_clinic_quota_alert(
            db,
            clinic,
            channel=channel,
            severity="exceeded",
            usage_month=usage_row.usage_month,
            usage_month_label=month_label,
            used=metrics["used"],
            total_allowance=metrics["totalAllowance"] or 0,
            remaining=metrics["remaining"] or 0,
            overage=metrics["overage"] or 0,
            utilization_percent=util_pct,
        )
        try:
            dispatch_clinic_quota_alert_emails(
                db,
                clinic,
                plan_name=plan.name,
                channel=channel,
                severity="exceeded",
                usage_month=usage_row.usage_month,
                usage_month_label=month_label,
                used=metrics["used"],
                total_allowance=metrics["totalAllowance"] or 0,
                remaining=metrics["remaining"] or 0,
                overage=metrics["overage"] or 0,
                utilization_percent=util_pct,
                commit=False,
            )
        except Exception:
            logger.exception(
                "Failed to dispatch quota exceeded email alerts for clinic %s (%s)",
                clinic.id,
                channel,
            )
        return "exceeded"

    if status == "approaching" and warning_sent_at is None:
        if channel == "sms":
            usage_row.sms_warning_alert_sent_at = now
        else:
            usage_row.email_warning_alert_sent_at = now
        db.flush()

        util_pct = metrics["utilizationPercent"] or QUOTA_WARNING_THRESHOLD_PCT
        notify_clinic_quota_alert(
            db,
            clinic,
            channel=channel,
            severity="warning",
            usage_month=usage_row.usage_month,
            usage_month_label=month_label,
            used=metrics["used"],
            total_allowance=metrics["totalAllowance"] or 0,
            remaining=metrics["remaining"] or 0,
            overage=metrics["overage"] or 0,
            utilization_percent=util_pct,
        )
        notify_super_admin_clinic_quota_alert(
            db,
            clinic,
            channel=channel,
            severity="warning",
            usage_month=usage_row.usage_month,
            usage_month_label=month_label,
            used=metrics["used"],
            total_allowance=metrics["totalAllowance"] or 0,
            remaining=metrics["remaining"] or 0,
            overage=metrics["overage"] or 0,
            utilization_percent=util_pct,
        )
        try:
            dispatch_clinic_quota_alert_emails(
                db,
                clinic,
                plan_name=plan.name,
                channel=channel,
                severity="warning",
                usage_month=usage_row.usage_month,
                usage_month_label=month_label,
                used=metrics["used"],
                total_allowance=metrics["totalAllowance"] or 0,
                remaining=metrics["remaining"] or 0,
                overage=metrics["overage"] or 0,
                utilization_percent=util_pct,
                commit=False,
            )
        except Exception:
            logger.exception(
                "Failed to dispatch quota warning email alerts for clinic %s (%s)",
                clinic.id,
                channel,
            )
        return "warning"

    return None


def record_clinic_messaging_usage(
    db: Session,
    *,
    clinic_id: uuid.UUID | str | None,
    channel: str,
    count: int = 1,
    sent_at: datetime | None = None,
) -> ClinicMonthlyMessagingUsage | None:
    """
    Atomically increment a clinic's monthly SMS or Email usage counter and
    trigger approaching (80%) or exceeded (100%) alerts when on a Fixed Monthly plan.
    """
    parsed_id = coerce_uuid(clinic_id)
    if parsed_id is None or count <= 0:
        return None
    norm_channel = (channel or "").strip().lower()
    if norm_channel not in ("sms", "email"):
        return None

    now = sent_at or utcnow()
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    usage_month = current_usage_month_ist(now)

    sms_delta = int(count) if norm_channel == "sms" else 0
    email_delta = int(count) if norm_channel == "email" else 0

    stmt = (
        pg_insert(ClinicMonthlyMessagingUsage)
        .values(
            id=uuid.uuid4(),
            clinic_id=parsed_id,
            usage_month=usage_month,
            sms_sent_count=sms_delta,
            email_sent_count=email_delta,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_update(
            constraint="uq_clinic_monthly_messaging_usage_clinic_month",
            set_={
                "sms_sent_count": ClinicMonthlyMessagingUsage.sms_sent_count + sms_delta,
                "email_sent_count": ClinicMonthlyMessagingUsage.email_sent_count + email_delta,
                "updated_at": now,
            },
        )
    )
    db.execute(stmt)

    usage_row = db.scalar(
        select(ClinicMonthlyMessagingUsage).where(
            ClinicMonthlyMessagingUsage.clinic_id == parsed_id,
            ClinicMonthlyMessagingUsage.usage_month == usage_month,
        )
    )
    if usage_row is None:
        return None

    clinic = db.get(ClinicRegistration, parsed_id)
    if clinic is None or clinic.subscription_plan_id is None:
        return usage_row

    plan = _load_clinic_plan(db, clinic)
    if plan is None or plan.pricing_model != "fixed_monthly_quota":
        return usage_row

    topup_totals = _get_topup_totals(db, parsed_id, usage_month)
    _evaluate_and_dispatch_channel_alert(
        db,
        clinic=clinic,
        plan=plan,
        usage_row=usage_row,
        channel=norm_channel,
        topup_credited=topup_totals.get(norm_channel, 0),
        now=now,
    )
    return usage_row


def evaluate_clinic_quota_alerts_for_month(
    db: Session,
    *,
    clinic: ClinicRegistration,
    usage_month: str | None = None,
    now: datetime | None = None,
) -> list[str]:
    """Re-evaluate both SMS and Email alerts for a clinic (e.g. after assigning a Fixed Monthly plan)."""
    ref_now = now or utcnow()
    month = parse_usage_month(usage_month, now=ref_now)
    plan = _load_clinic_plan(db, clinic)
    if plan is None or plan.pricing_model != "fixed_monthly_quota":
        return []

    usage_row = db.scalar(
        select(ClinicMonthlyMessagingUsage).where(
            ClinicMonthlyMessagingUsage.clinic_id == clinic.id,
            ClinicMonthlyMessagingUsage.usage_month == month,
        )
    )
    if usage_row is None:
        return []

    topup_totals = _get_topup_totals(db, clinic.id, month)
    triggered: list[str] = []
    for ch in ("sms", "email"):
        res = _evaluate_and_dispatch_channel_alert(
            db,
            clinic=clinic,
            plan=plan,
            usage_row=usage_row,
            channel=ch,
            topup_credited=topup_totals.get(ch, 0),
            now=ref_now,
        )
        if res:
            triggered.append(f"{ch}:{res}")
    return triggered


PLAN_USAGE_TRANSITION_LABELS: dict[str, str] = {
    "trial_converted": "Upgraded from Trial",
    "plan_changed": "Plan Changed",
    "plan_renewed": "Plan Renewed",
    "plan_removed": "Plan Removed",
}


def serialize_plan_usage_history(row: ClinicPlanUsageHistory) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "clinicId": str(row.clinic_id),
        "subscriptionPlanId": str(row.subscription_plan_id) if row.subscription_plan_id else None,
        "planName": row.plan_name,
        "planCode": row.plan_code,
        "pricingModel": row.pricing_model,
        "isFreeTrial": bool(row.is_free_trial),
        "usageMonth": row.usage_month,
        "usageMonthLabel": format_usage_month_label(row.usage_month),
        "periodStartedAt": _iso(row.period_started_at),
        "periodEndedAt": _iso(row.period_ended_at),
        "periodStartDateDisplay": format_date_ist(row.period_started_at) or None,
        "periodEndDateDisplay": format_date_ist(row.period_ended_at) or None,
        "smsUsed": int(row.sms_used),
        "emailUsed": int(row.email_used),
        "smsQuota": int(row.sms_quota) if row.sms_quota is not None else None,
        "emailQuota": int(row.email_quota) if row.email_quota is not None else None,
        "transitionReason": row.transition_reason,
        "transitionReasonLabel": PLAN_USAGE_TRANSITION_LABELS.get(
            row.transition_reason, "Plan Changed"
        ),
        "changedByAdminId": str(row.changed_by_admin_id) if row.changed_by_admin_id else None,
        "createdAt": _iso(row.created_at),
    }


def archive_and_reset_monthly_usage_on_plan_change(
    db: Session,
    *,
    clinic: ClinicRegistration,
    previous_plan: SubscriptionPlan | None,
    new_plan: SubscriptionPlan | None,
    admin_user_id: uuid.UUID | None = None,
    now: datetime | None = None,
) -> ClinicPlanUsageHistory | None:
    """
    Archive the outgoing Free Trial or plan period's current-month SMS/Email usage
    into clinic_plan_usage_history and reset the active month's metered counters
    and alert timestamps to zero so prior usage does not count against the new plan.
    """
    ref_now = _ensure_tz(now) or utcnow()
    usage_month = current_usage_month_ist(ref_now)

    usage_row = db.scalar(
        select(ClinicMonthlyMessagingUsage).where(
            ClinicMonthlyMessagingUsage.clinic_id == clinic.id,
            ClinicMonthlyMessagingUsage.usage_month == usage_month,
        )
    )
    sms_used = int(usage_row.sms_sent_count) if usage_row else 0
    email_used = int(usage_row.email_sent_count) if usage_row else 0

    history_row: ClinicPlanUsageHistory | None = None

    if previous_plan is not None:
        if new_plan is None:
            reason = "plan_removed"
        elif new_plan.id == previous_plan.id:
            reason = "plan_renewed"
        else:
            reason = "plan_changed"

        is_fixed = previous_plan.pricing_model == "fixed_monthly_quota"
        history_row = ClinicPlanUsageHistory(
            clinic_id=clinic.id,
            subscription_plan_id=previous_plan.id,
            plan_name=previous_plan.name,
            plan_code=previous_plan.plan_code,
            pricing_model=previous_plan.pricing_model,
            is_free_trial=False,
            usage_month=usage_month,
            period_started_at=clinic.plan_started_at or clinic.plan_assigned_at,
            period_ended_at=ref_now,
            sms_used=sms_used,
            email_used=email_used,
            sms_quota=(
                int(previous_plan.monthly_sms_quota)
                if is_fixed and previous_plan.monthly_sms_quota is not None
                else None
            ),
            email_quota=(
                int(previous_plan.monthly_email_quota)
                if is_fixed and previous_plan.monthly_email_quota is not None
                else None
            ),
            transition_reason=reason,
            changed_by_admin_id=admin_user_id,
            created_at=ref_now,
        )
        db.add(history_row)
    else:
        was_on_trial = (
            clinic.trial_started_at is not None
            or clinic.trial_status in ("active", "expired")
        )
        if was_on_trial or sms_used > 0 or email_used > 0:
            reason = "trial_converted" if new_plan is not None else "plan_removed"
            history_row = ClinicPlanUsageHistory(
                clinic_id=clinic.id,
                subscription_plan_id=None,
                plan_name="Free Trial",
                plan_code=None,
                pricing_model="free_trial",
                is_free_trial=True,
                usage_month=usage_month,
                period_started_at=clinic.trial_started_at or clinic.created_at,
                period_ended_at=ref_now,
                sms_used=sms_used,
                email_used=email_used,
                sms_quota=None,
                email_quota=None,
                transition_reason=reason,
                changed_by_admin_id=admin_user_id,
                created_at=ref_now,
            )
            db.add(history_row)

    if usage_row is not None:
        usage_row.sms_sent_count = 0
        usage_row.email_sent_count = 0
        usage_row.sms_warning_alert_sent_at = None
        usage_row.sms_exceeded_alert_sent_at = None
        usage_row.email_warning_alert_sent_at = None
        usage_row.email_exceeded_alert_sent_at = None
        usage_row.updated_at = ref_now

    return history_row


def reset_alert_flags_after_topup(
    db: Session,
    *,
    clinic: ClinicRegistration,
    channel: str,
    usage_month: str,
) -> None:
    """Clear alert timestamps when a top-up brings utilization back below alert thresholds."""
    usage_row = db.scalar(
        select(ClinicMonthlyMessagingUsage).where(
            ClinicMonthlyMessagingUsage.clinic_id == clinic.id,
            ClinicMonthlyMessagingUsage.usage_month == usage_month,
        )
    )
    if usage_row is None:
        return

    plan = _load_clinic_plan(db, clinic)
    if plan is None or plan.pricing_model != "fixed_monthly_quota":
        return

    topup_totals = _get_topup_totals(db, clinic.id, usage_month)
    used = int(usage_row.sms_sent_count if channel == "sms" else usage_row.email_sent_count)
    metrics = _compute_channel_metrics(
        channel=channel,
        used=used,
        topup_credited=topup_totals.get(channel, 0),
        plan=plan,
        warning_alert_sent_at=None,
        exceeded_alert_sent_at=None,
    )
    if metrics["alertStatus"] == "ok":
        if channel == "sms":
            usage_row.sms_warning_alert_sent_at = None
            usage_row.sms_exceeded_alert_sent_at = None
        else:
            usage_row.email_warning_alert_sent_at = None
            usage_row.email_exceeded_alert_sent_at = None
    elif metrics["alertStatus"] == "approaching":
        if channel == "sms":
            usage_row.sms_exceeded_alert_sent_at = None
        else:
            usage_row.email_exceeded_alert_sent_at = None


VALID_TOPUP_REQUEST_STATUSES = ("pending", "credited", "closed")
VALID_TOPUP_REQUEST_CHANNELS = ("sms", "email")


def _normalize_topup_filter(
    raw: str | None,
    *,
    allowed: tuple[str, ...],
    code: str,
    label: str,
) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip().lower()
    if not cleaned or cleaned == "all":
        return None
    if cleaned not in allowed:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Invalid top-up request {label} filter. Use all, {', '.join(allowed)}.",
                "code": code,
            },
        )
    return cleaned


def _load_clinic_topup_requests(
    db: Session,
    clinic_id: uuid.UUID,
    *,
    selected_month: str,
    limit: int = 50,
    status: str | None = None,
    channel: str | None = None,
) -> list[dict[str, Any]]:
    from app.services.support_ticket_service import _extract_topup_request

    normalized_status = _normalize_topup_filter(
        status,
        allowed=VALID_TOPUP_REQUEST_STATUSES,
        code="INVALID_TOPUP_STATUS_FILTER",
        label="status",
    )
    normalized_channel = _normalize_topup_filter(
        channel,
        allowed=VALID_TOPUP_REQUEST_CHANNELS,
        code="INVALID_TOPUP_CHANNEL_FILTER",
        label="channel",
    )

    ticket_rows = list(
        db.scalars(
            select(SupportTicket)
            .where(
                SupportTicket.requester_clinic_id == clinic_id,
                SupportTicket.requester_type == "clinic",
                SupportTicket.target_type == "system",
                SupportTicket.category_key == "onboarding_billing",
            )
            .order_by(SupportTicket.created_at.desc())
            .limit(max(limit * 2, 100))
        ).all()
    )

    items: list[dict[str, Any]] = []
    for ticket in ticket_rows:
        tr = _extract_topup_request(ticket)
        if tr is None:
            continue
        if tr.get("status") == "credited":
            req_status = "credited"
        elif ticket.status in ("resolved", "closed"):
            req_status = "closed"
        else:
            req_status = "pending"

        req_channel = str(tr["channel"]).strip().lower()
        if normalized_status is not None and req_status != normalized_status:
            continue
        if normalized_channel is not None and req_channel != normalized_channel:
            continue

        req_month = str(tr.get("usageMonth") or "")
        items.append(
            {
                "ticketId": str(ticket.id),
                "ticketNumber": ticket.ticket_number,
                "ticketStatus": ticket.status,
                "status": req_status,
                "channel": req_channel,
                "usageMonth": req_month,
                "usageMonthLabel": str(tr.get("usageMonthLabel") or req_month),
                "topupPackId": tr.get("topupPackId"),
                "packLabel": str(tr.get("packLabel") or "Top-Up Pack"),
                "isCustomQuantity": bool(tr.get("isCustomQuantity", False)),
                "quantity": int(tr["quantity"]),
                "estimatedAmount": tr.get("estimatedAmount"),
                "currency": str(tr.get("currency") or "INR"),
                "note": tr.get("note"),
                "creditedCreditId": tr.get("creditedCreditId"),
                "creditedQuantity": tr.get("creditedQuantity"),
                "creditedAmount": tr.get("creditedAmount"),
                "creditedAt": tr.get("creditedAt"),
                "createdAt": _iso(ticket.created_at),
                "updatedAt": _iso(ticket.updated_at),
                "matchesSelectedMonth": req_month == selected_month,
            }
        )
        if len(items) >= limit:
            break
    return items


def get_clinic_quota_usage(
    db: Session,
    clinic: ClinicRegistration,
    *,
    usage_month: str | None = None,
    now: datetime | None = None,
    include_topup_requests: bool = True,
    topup_status: str | None = None,
    topup_channel: str | None = None,
) -> dict[str, Any]:
    month = parse_usage_month(usage_month, now=now)
    plan = _load_clinic_plan(db, clinic)

    usage_row = db.scalar(
        select(ClinicMonthlyMessagingUsage).where(
            ClinicMonthlyMessagingUsage.clinic_id == clinic.id,
            ClinicMonthlyMessagingUsage.usage_month == month,
        )
    )

    credits = list(
        db.scalars(
            select(ClinicMessagingTopupCredit)
            .where(
                ClinicMessagingTopupCredit.clinic_id == clinic.id,
                ClinicMessagingTopupCredit.usage_month == month,
            )
            .order_by(ClinicMessagingTopupCredit.created_at.desc())
        ).all()
    )

    sms_topup = sum(int(c.quantity) for c in credits if c.channel == "sms")
    email_topup = sum(int(c.quantity) for c in credits if c.channel == "email")

    sms_metrics = _compute_channel_metrics(
        channel="sms",
        used=int(usage_row.sms_sent_count) if usage_row else 0,
        topup_credited=sms_topup,
        plan=plan,
        warning_alert_sent_at=usage_row.sms_warning_alert_sent_at if usage_row else None,
        exceeded_alert_sent_at=usage_row.sms_exceeded_alert_sent_at if usage_row else None,
    )
    email_metrics = _compute_channel_metrics(
        channel="email",
        used=int(usage_row.email_sent_count) if usage_row else 0,
        topup_credited=email_topup,
        plan=plan,
        warning_alert_sent_at=usage_row.email_warning_alert_sent_at if usage_row else None,
        exceeded_alert_sent_at=usage_row.email_exceeded_alert_sent_at if usage_row else None,
    )

    active_alerts = _build_active_alerts(sms_metrics, email_metrics, month)
    ref_now = _ensure_tz(now) or utcnow()
    plan_expiry = compute_clinic_plan_expiry_info(clinic, plan, now=ref_now)
    is_current_month = month == current_usage_month_ist(ref_now)
    booking_lock = compute_clinic_booking_lock(
        db,
        clinic,
        plan=plan,
        sms_metrics=sms_metrics if is_current_month else None,
        email_metrics=email_metrics if is_current_month else None,
        now=ref_now,
    )

    topup_requests = (
        _load_clinic_topup_requests(
            db,
            clinic.id,
            selected_month=month,
            status=topup_status,
            channel=topup_channel,
        )
        if include_topup_requests
        else []
    )

    history_rows = list(
        db.scalars(
            select(ClinicPlanUsageHistory)
            .where(ClinicPlanUsageHistory.clinic_id == clinic.id)
            .order_by(
                ClinicPlanUsageHistory.period_ended_at.desc(),
                ClinicPlanUsageHistory.created_at.desc(),
            )
            .limit(50)
        ).all()
    )

    if plan is not None:
        current_period: dict[str, Any] = {
            "planName": plan.name,
            "planCode": plan.plan_code,
            "pricingModel": plan.pricing_model,
            "isFreeTrial": False,
            "periodStartedAt": _iso(clinic.plan_started_at or clinic.plan_assigned_at),
            "periodExpiresAt": _iso(clinic.plan_expires_at),
            "periodStartDateDisplay": format_date_ist(
                clinic.plan_started_at or clinic.plan_assigned_at
            )
            or None,
            "periodExpiryDateDisplay": format_date_ist(clinic.plan_expires_at) or None,
            "smsUsed": sms_metrics["used"],
            "emailUsed": email_metrics["used"],
            "smsQuota": sms_metrics["totalAllowance"],
            "emailQuota": email_metrics["totalAllowance"],
            "status": plan_expiry["planStatus"],
        }
    elif clinic.trial_started_at is not None or clinic.trial_status in ("active", "expired"):
        current_period = {
            "planName": "Free Trial",
            "planCode": None,
            "pricingModel": "free_trial",
            "isFreeTrial": True,
            "periodStartedAt": _iso(clinic.trial_started_at or clinic.created_at),
            "periodExpiresAt": _iso(clinic.trial_ends_at),
            "periodStartDateDisplay": format_date_ist(
                clinic.trial_started_at or clinic.created_at
            )
            or None,
            "periodExpiryDateDisplay": format_date_ist(clinic.trial_ends_at) or None,
            "smsUsed": sms_metrics["used"],
            "emailUsed": email_metrics["used"],
            "smsQuota": None,
            "emailQuota": None,
            "status": "expired" if clinic.trial_status == "expired" else "active",
        }
    else:
        current_period = {
            "planName": "No Plan Assigned",
            "planCode": None,
            "pricingModel": None,
            "isFreeTrial": False,
            "periodStartedAt": _iso(clinic.created_at),
            "periodExpiresAt": None,
            "periodStartDateDisplay": format_date_ist(clinic.created_at) or None,
            "periodExpiryDateDisplay": None,
            "smsUsed": sms_metrics["used"],
            "emailUsed": email_metrics["used"],
            "smsQuota": None,
            "emailQuota": None,
            "status": "none",
        }

    return {
        "clinicId": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "usageMonth": month,
        "usageMonthLabel": format_usage_month_label(month),
        "hasFixedMonthlyQuota": bool(plan is not None and plan.pricing_model == "fixed_monthly_quota"),
        "plan": serialize_plan_summary(
            plan,
            assigned_at=clinic.plan_assigned_at,
            plan_started_at=clinic.plan_started_at,
            plan_expires_at=clinic.plan_expires_at,
            plan_expiry=plan_expiry,
        ),
        "planExpiry": plan_expiry,
        "bookingLock": booking_lock,
        "sms": sms_metrics,
        "email": email_metrics,
        "activeAlerts": active_alerts,
        "topupCredits": [serialize_topup_credit(c) for c in credits],
        "topupRequests": topup_requests,
        "currentPeriod": current_period,
        "planUsageHistory": [serialize_plan_usage_history(r) for r in history_rows],
    }


def credit_clinic_topup(
    db: Session,
    *,
    clinic: ClinicRegistration,
    channel: str,
    usage_month: str | None = None,
    topup_pack_id: str | None = None,
    quantity: int | None = None,
    amount: float | None = None,
    label: str | None = None,
    note: str | None = None,
    admin_user_id: uuid.UUID | None = None,
) -> ClinicMessagingTopupCredit:
    month = parse_usage_month(usage_month)
    norm_channel = channel.strip().lower()
    if norm_channel not in ("sms", "email"):
        raise HTTPException(
            status_code=400,
            detail={"error": "Channel must be 'sms' or 'email'.", "code": "INVALID_CHANNEL"},
        )

    resolved_pack: SubscriptionPlanTopupPack | None = None
    resolved_qty = quantity
    resolved_amount = amount
    resolved_label = (label or "").strip() or None

    if topup_pack_id:
        parsed_pack_id = coerce_uuid(topup_pack_id)
        if parsed_pack_id is None:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid top-up pack ID.", "code": "INVALID_TOPUP_PACK_ID"},
            )
        resolved_pack = db.get(SubscriptionPlanTopupPack, parsed_pack_id)
        if resolved_pack is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "Top-up pack not found.", "code": "TOPUP_PACK_NOT_FOUND"},
            )
        if resolved_pack.channel != norm_channel:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"Selected top-up pack is for {resolved_pack.channel.upper()}, not {norm_channel.upper()}.",
                    "code": "TOPUP_PACK_CHANNEL_MISMATCH",
                },
            )
        resolved_qty = int(resolved_pack.quantity)
        if resolved_amount is None:
            resolved_amount = float(resolved_pack.price)
        if not resolved_label:
            resolved_label = resolved_pack.label or f"{resolved_pack.quantity:,} {norm_channel.upper()} Pack"

    if resolved_qty is None or resolved_qty < 1:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Top-up quantity must be at least 1.",
                "code": "INVALID_TOPUP_QUANTITY",
            },
        )
    if resolved_amount is not None and resolved_amount < 0:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Top-up amount must be 0 or greater.",
                "code": "INVALID_TOPUP_AMOUNT",
            },
        )

    credit = ClinicMessagingTopupCredit(
        clinic_id=clinic.id,
        usage_month=month,
        channel=norm_channel,
        quantity=int(resolved_qty),
        amount=round(float(resolved_amount), 2) if resolved_amount is not None else None,
        topup_pack_id=resolved_pack.id if resolved_pack else None,
        label=resolved_label or f"Manual {norm_channel.upper()} top-up",
        note=(note or "").strip() or None,
        credited_by_admin_id=admin_user_id,
    )
    db.add(credit)
    db.flush()

    reset_alert_flags_after_topup(
        db,
        clinic=clinic,
        channel=norm_channel,
        usage_month=month,
    )
    return credit


def get_fixed_monthly_quota_overview(
    db: Session,
    *,
    usage_month: str | None = None,
    alert_status: str = "all",
    pricing_model: str = "all",
    lock_status: str = "all",
    search: str | None = None,
    scoped_clinic_ids: list[uuid.UUID] | None = None,
) -> dict[str, Any]:
    month = parse_usage_month(usage_month)

    stmt = (
        select(ClinicRegistration)
        .join(SubscriptionPlan, SubscriptionPlan.id == ClinicRegistration.subscription_plan_id)
        .options(
            selectinload(ClinicRegistration.subscription_plan).selectinload(
                SubscriptionPlan.topup_packs
            )
        )
    )
    if pricing_model in ("fixed_monthly_quota", "per_patient_tiered"):
        stmt = stmt.where(SubscriptionPlan.pricing_model == pricing_model)

    empty_summary = {
        "enrolledClinics": 0,
        "fixedMonthlyCount": 0,
        "tieredCount": 0,
        "expiredPlanCount": 0,
        "expiringSoonCount": 0,
        "lockedCount": 0,
        "approachingCount": 0,
        "exceededCount": 0,
        "healthyCount": 0,
        "pendingTopupRequestsCount": 0,
        "totalTopupCreditsMonth": 0,
        "totalSmsUsed": 0,
        "totalEmailUsed": 0,
        "totalSmsOverage": 0,
        "totalEmailOverage": 0,
    }

    if scoped_clinic_ids is not None:
        if not scoped_clinic_ids:
            return {
                "usageMonth": month,
                "usageMonthLabel": format_usage_month_label(month),
                "items": [],
                "total": 0,
                "summary": empty_summary,
            }
        stmt = stmt.where(ClinicRegistration.id.in_(scoped_clinic_ids))

    if search and search.strip():
        like = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                ClinicRegistration.clinic_name.ilike(like),
                ClinicRegistration.phone.ilike(like),
                ClinicRegistration.email.ilike(like),
                ClinicRegistration.city.ilike(like),
                SubscriptionPlan.name.ilike(like),
            )
        )

    clinics = list(
        db.scalars(stmt.order_by(ClinicRegistration.clinic_name.asc())).unique().all()
    )

    clinic_ids = [c.id for c in clinics]

    # Load pending top-up support tickets for enrolled clinics
    pending_by_clinic: dict[uuid.UUID, list[dict[str, Any]]] = {cid: [] for cid in clinic_ids}
    if clinic_ids:
        ticket_rows = list(
            db.scalars(
                select(SupportTicket)
                .where(
                    SupportTicket.requester_clinic_id.in_(clinic_ids),
                    SupportTicket.status.notin_(("resolved", "closed")),
                )
                .order_by(SupportTicket.created_at.desc())
            ).all()
        )
        for t in ticket_rows:
            meta = t.metadata_json if isinstance(t.metadata_json, dict) else {}
            tr = meta.get("topupRequest")
            if isinstance(tr, dict) and tr.get("status", "pending") == "pending" and t.requester_clinic_id:
                pending_by_clinic.setdefault(t.requester_clinic_id, []).append(
                    {
                        "ticketId": str(t.id),
                        "ticketNumber": t.ticket_number,
                        "channel": tr.get("channel") or "sms",
                        "quantity": int(tr.get("quantity") or 0),
                        "packLabel": tr.get("packLabel"),
                        "estimatedAmount": tr.get("estimatedAmount"),
                        "usageMonth": tr.get("usageMonth"),
                        "createdAt": _iso(t.created_at),
                    }
                )

    # Load recent top-up credits (across months) per clinic
    recent_credits_by_clinic: dict[uuid.UUID, list[dict[str, Any]]] = {cid: [] for cid in clinic_ids}
    if clinic_ids:
        credit_rows = list(
            db.scalars(
                select(ClinicMessagingTopupCredit)
                .where(ClinicMessagingTopupCredit.clinic_id.in_(clinic_ids))
                .order_by(ClinicMessagingTopupCredit.created_at.desc())
            ).all()
        )
        for cr in credit_rows:
            bucket = recent_credits_by_clinic.setdefault(cr.clinic_id, [])
            if len(bucket) < 5:
                bucket.append(serialize_topup_credit(cr))

    summary = dict(empty_summary)
    summary["enrolledClinics"] = len(clinics)

    filtered_items: list[dict[str, Any]] = []
    for c in clinics:
        snap = get_clinic_quota_usage(db, c, usage_month=month, include_topup_requests=False)
        snap["clinicPhone"] = c.phone
        snap["clinicEmail"] = c.email
        snap["clinicCity"] = c.city
        snap["clinicType"] = c.clinic_type
        snap["clinicStatus"] = c.status

        pending_list = pending_by_clinic.get(c.id, [])
        snap["pendingTopupRequestCount"] = len(pending_list)
        snap["pendingTopupRequests"] = pending_list[:5]
        snap["recentTopupCredits"] = recent_credits_by_clinic.get(c.id, [])

        if snap["hasFixedMonthlyQuota"]:
            summary["fixedMonthlyCount"] += 1
        else:
            summary["tieredCount"] += 1

        plan_exp = snap.get("planExpiry") or {}
        b_lock = snap.get("bookingLock") or {}

        if plan_exp.get("isExpired"):
            summary["expiredPlanCount"] += 1
        elif plan_exp.get("isExpiringSoon"):
            summary["expiringSoonCount"] += 1

        if b_lock.get("bookingLocked"):
            summary["lockedCount"] += 1

        summary["pendingTopupRequestsCount"] += len(pending_list)
        summary["totalTopupCreditsMonth"] += len(snap.get("topupCredits") or [])

        sms_st = snap["sms"]["alertStatus"]
        email_st = snap["email"]["alertStatus"]
        if sms_st == "exceeded" or email_st == "exceeded":
            overall = "exceeded"
            summary["exceededCount"] += 1
        elif sms_st == "approaching" or email_st == "approaching":
            overall = "approaching"
            summary["approachingCount"] += 1
        else:
            overall = "ok"
            summary["healthyCount"] += 1

        summary["totalSmsUsed"] += int(snap["sms"]["used"])
        summary["totalEmailUsed"] += int(snap["email"]["used"])
        summary["totalSmsOverage"] += int(snap["sms"]["overage"])
        summary["totalEmailOverage"] += int(snap["email"]["overage"])

        snap["overallAlertStatus"] = overall

        matches_alert = alert_status == "all" or alert_status == overall
        matches_lock = (
            lock_status == "all"
            or (lock_status == "locked" and bool(b_lock.get("bookingLocked")))
            or (lock_status == "plan_expired" and b_lock.get("reason") == "plan_expired")
            or (lock_status == "quota_exhausted" and b_lock.get("reason") == "quota_exhausted")
            or (lock_status == "expiring_soon" and bool(plan_exp.get("isExpiringSoon")))
            or (
                lock_status == "healthy"
                and not bool(b_lock.get("bookingLocked"))
                and not bool(plan_exp.get("isExpiringSoon"))
                and overall == "ok"
            )
        )

        if matches_alert and matches_lock:
            filtered_items.append(snap)

    # Sort locked first (plan expired, quota exhausted), then approaching/expiring, then by utilization
    def _sort_key(item: dict[str, Any]) -> tuple:
        b_lock = item.get("bookingLock") or {}
        p_exp = item.get("planExpiry") or {}
        if b_lock.get("reason") == "plan_expired":
            priority = 0
        elif b_lock.get("reason") == "quota_exhausted":
            priority = 1
        elif b_lock.get("bookingLocked"):
            priority = 2
        elif item["overallAlertStatus"] == "exceeded":
            priority = 3
        elif p_exp.get("isExpiringSoon") or item["overallAlertStatus"] == "approaching":
            priority = 4
        else:
            priority = 5
        return (
            priority,
            -int(item.get("pendingTopupRequestCount") or 0),
            -max(
                float(item["sms"]["utilizationPercent"] or 0.0),
                float(item["email"]["utilizationPercent"] or 0.0),
            ),
            item["clinicName"].lower(),
        )

    filtered_items.sort(key=_sort_key)

    return {
        "usageMonth": month,
        "usageMonthLabel": format_usage_month_label(month),
        "items": filtered_items,
        "total": len(filtered_items),
        "summary": summary,
    }


def create_clinic_topup_request(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None = None,
    channel: str,
    usage_month: str | None = None,
    topup_pack_id: str | None = None,
    quantity: int | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    """Create a tracked Super Admin support ticket for a clinic's SMS or Email top-up request."""
    if branch is not None:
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

    month = parse_usage_month(usage_month)
    month_label = format_usage_month_label(month)

    norm_channel = (channel or "").strip().lower()
    if norm_channel not in ("sms", "email"):
        raise HTTPException(
            status_code=400,
            detail={"error": "Channel must be 'sms' or 'email'.", "code": "INVALID_CHANNEL"},
        )

    plan = _load_clinic_plan(db, clinic)
    if plan is None or plan.pricing_model != "fixed_monthly_quota":
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Top-up requests are only available for clinics on a Fixed Monthly quota plan.",
                "code": "FIXED_MONTHLY_PLAN_REQUIRED",
            },
        )

    ch_label = "SMS" if norm_channel == "sms" else "Email"
    resolved_pack: SubscriptionPlanTopupPack | None = None
    resolved_qty: int | None = quantity
    resolved_price: float | None = None
    pack_label: str

    if topup_pack_id and topup_pack_id.strip():
        parsed_pack_id = coerce_uuid(topup_pack_id)
        if parsed_pack_id is None:
            raise HTTPException(
                status_code=400,
                detail={"error": "Invalid top-up pack ID.", "code": "INVALID_TOPUP_PACK_ID"},
            )
        resolved_pack = db.get(SubscriptionPlanTopupPack, parsed_pack_id)
        if resolved_pack is None or resolved_pack.plan_id != plan.id:
            raise HTTPException(
                status_code=404,
                detail={
                    "error": "Selected top-up pack was not found for your clinic's plan.",
                    "code": "TOPUP_PACK_NOT_FOUND",
                },
            )
        if resolved_pack.channel != norm_channel:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": (
                        f"Selected top-up pack is for {resolved_pack.channel.upper()}, "
                        f"not {ch_label.upper()}."
                    ),
                    "code": "TOPUP_PACK_CHANNEL_MISMATCH",
                },
            )
        resolved_qty = int(resolved_pack.quantity)
        resolved_price = _num(resolved_pack.price, 2)
        pack_label = resolved_pack.label or f"{resolved_qty:,} {ch_label} Pack"
    else:
        if resolved_qty is None or resolved_qty < 1:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Top-up quantity must be at least 1.",
                    "code": "INVALID_TOPUP_QUANTITY",
                },
            )
        resolved_qty = int(resolved_qty)
        unit_price = _num(
            plan.sms_topup_per_unit_price if norm_channel == "sms" else plan.email_topup_per_unit_price,
            4,
        )
        resolved_price = round(resolved_qty * unit_price, 2) if unit_price is not None else None
        pack_label = "Custom Quantity"

    clean_note = (note or "").strip() or None
    snapshot = get_clinic_quota_usage(db, clinic, usage_month=month)
    ch_metrics = snapshot[norm_channel]

    actor_name = (
        f"{clinic.clinic_name} ({branch.branch_name})"
        if branch is not None
        else clinic.clinic_name
    )
    price_suffix = f", ₹{resolved_price:,.2f}" if resolved_price is not None else ""
    subject = f"{ch_label} Top-Up Request: +{resolved_qty:,} {ch_label} ({month_label})"
    if len(subject) > 200:
        subject = subject[:197] + "..."

    description_lines = [
        f"Top-up request submitted by {actor_name} from the Monthly Quota Usage card.",
        "",
        f"Plan: {plan.name}",
        f"Usage Month: {month_label} ({month})",
        f"Channel: {ch_label}",
        f"Requested Pack: {pack_label} (+{resolved_qty:,} {ch_label} messages{price_suffix})",
        (
            f"Current Usage: {ch_metrics['used']:,} / {ch_metrics['totalAllowance']:,} "
            f"({float(ch_metrics['utilizationPercent'] or 0.0):.1f}%) — "
            f"Remaining: {ch_metrics['remaining']:,}, Overage: {ch_metrics['overage']:,}"
        ),
    ]
    if clean_note:
        description_lines.extend(["", f"Clinic Note: {clean_note}"])

    from app.services.support_ticket_service import create_clinic_system_ticket

    topup_request_metadata: dict[str, Any] = {
        "channel": norm_channel,
        "usageMonth": month,
        "usageMonthLabel": month_label,
        "topupPackId": str(resolved_pack.id) if resolved_pack else None,
        "packLabel": pack_label,
        "isCustomQuantity": resolved_pack is None,
        "quantity": resolved_qty,
        "estimatedAmount": resolved_price,
        "currency": plan.currency or "INR",
        "planId": str(plan.id),
        "planName": plan.name,
        "note": clean_note,
        "status": "pending",
        "creditedCreditId": None,
        "creditedAt": None,
        "creditedByAdminId": None,
        "creditedByLabel": None,
        "creditedQuantity": None,
        "creditedAmount": None,
    }

    ticket = create_clinic_system_ticket(
        db,
        clinic=clinic,
        branch=branch,
        category_key="onboarding_billing",
        subject=subject,
        description="\n".join(description_lines),
        metadata={"topupRequest": topup_request_metadata},
    )

    return {
        "ticket": ticket,
        "request": {
            "channel": norm_channel,
            "usageMonth": month,
            "usageMonthLabel": month_label,
            "topupPackId": str(resolved_pack.id) if resolved_pack else None,
            "packLabel": pack_label,
            "quantity": resolved_qty,
            "estimatedAmount": resolved_price,
            "note": clean_note,
        },
        "message": (
            f"{ch_label} top-up request submitted (Ticket {ticket['ticketNumber']}). "
            "DigiQ Super Admin has been notified."
        ),
    }


def _format_billing_cycle_label(billing_cycle: str | None) -> str:
    cycle = (billing_cycle or "monthly").strip().lower()
    if cycle == "yearly":
        return "Yearly"
    if cycle == "quarterly":
        return "Quarterly"
    return "Monthly"


def process_plan_expiry_alerts(
    db: Session,
    *,
    now: datetime | None = None,
) -> dict[str, int]:
    """
    Sweep active clinics on paid subscription plans:
    - For clinics with `plan_expires_at` at 5, 3, or 1 day remaining, dispatch
      deduplicated pre-expiry in-app and email reminders to both the Clinic Admin and Super Admins.
    - For clinics that have crossed `plan_expires_at` (day-0 expired & bookings locked), dispatch
      deduplicated expiration in-app and email alerts to both the Clinic Admin and Super Admins.
    Each milestone (5, 3, 1, 0) is recorded once per billing cycle (`clinic_id`, `plan_expires_at`, `milestone_days`).
    """
    from app.services.clinic_trial_service import _get_active_super_admin_emails
    from app.services.notification_service import (
        build_portal_url,
        dispatch_template_notifications,
        notify_clinic_plan_expired,
        notify_clinic_plan_expiring,
        notify_super_admin_clinic_plan_expired,
        notify_super_admin_clinic_plan_expiring,
    )

    ref_now = _ensure_tz(now) or utcnow()
    stats = {
        "checked": 0,
        "milestones_triggered": 0,
        "expired_triggered": 0,
        "clinic_emails_sent": 0,
        "admin_emails_sent": 0,
    }

    paid_clinics = db.scalars(
        select(ClinicRegistration)
        .options(joinedload(ClinicRegistration.subscription_plan))
        .where(
            ClinicRegistration.status == "active",
            ClinicRegistration.subscription_plan_id.isnot(None),
            ClinicRegistration.plan_expires_at.isnot(None),
        )
    ).unique().all()

    if not paid_clinics:
        return stats

    super_admin_recipients: list[tuple[str, str]] | None = None
    clinic_login_url = build_portal_url("/clinic-login")

    for clinic in paid_clinics:
        plan = clinic.subscription_plan
        if plan is None:
            continue

        stats["checked"] += 1
        info = compute_clinic_plan_expiry_info(clinic, plan, now=ref_now)
        if not info["hasPlan"]:
            continue

        is_day0_expired = bool(info["isExpired"])
        if is_day0_expired:
            milestone_days = PLAN_EXPIRED_MILESTONE_DAYS
        else:
            milestone_days = info["daysRemaining"]
            if milestone_days not in PLAN_EXPIRY_ALERT_MILESTONES:
                continue

        cycle_expires_at = _ensure_tz(clinic.plan_expires_at)
        if cycle_expires_at is None:
            continue

        existing = db.scalar(
            select(ClinicPlanExpiryMilestoneDispatch).where(
                ClinicPlanExpiryMilestoneDispatch.clinic_id == clinic.id,
                ClinicPlanExpiryMilestoneDispatch.plan_expires_at == cycle_expires_at,
                ClinicPlanExpiryMilestoneDispatch.milestone_days == milestone_days,
            )
        )
        if existing is not None:
            continue

        dispatch = ClinicPlanExpiryMilestoneDispatch(
            clinic_id=clinic.id,
            subscription_plan_id=plan.id,
            plan_expires_at=cycle_expires_at,
            milestone_days=milestone_days,
        )
        db.add(dispatch)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            continue

        plan_expiry_display = info["planExpiryDateDisplay"] or format_date_ist(cycle_expires_at)
        cycle_label = _format_billing_cycle_label(plan.billing_cycle)
        clinic_type_label = "Group Clinic" if clinic.clinic_type == "group" else "Individual Clinic"
        admin_clinic_url = build_portal_url(f"/clinics/{clinic.id}")

        if is_day0_expired:
            clinic_notif = notify_clinic_plan_expired(
                db,
                clinic,
                plan_name=plan.name,
                billing_cycle=plan.billing_cycle,
                plan_expiry_date_display=plan_expiry_display,
            )
            admin_notif = notify_super_admin_clinic_plan_expired(
                db,
                clinic,
                plan_name=plan.name,
                billing_cycle=plan.billing_cycle,
                plan_expiry_date_display=plan_expiry_display,
            )
            clinic_template_key = CLINIC_PLAN_EXPIRED_TEMPLATE_KEY
            admin_template_key = ADMIN_PLAN_EXPIRED_TEMPLATE_KEY
            clinic_email_vars = {
                "clinic_name": clinic.clinic_name,
                "plan_name": plan.name,
                "billing_cycle": cycle_label,
                "plan_expiry_date": plan_expiry_display,
                "login_url": clinic_login_url,
            }
            admin_email_vars = {
                "clinic_name": clinic.clinic_name,
                "clinic_type": clinic_type_label,
                "clinic_phone": clinic.phone or "Not provided",
                "clinic_email": clinic.email or "Not provided",
                "plan_name": plan.name,
                "billing_cycle": cycle_label,
                "plan_expiry_date": plan_expiry_display,
                "admin_clinic_url": admin_clinic_url,
            }
        else:
            day_label = "day" if milestone_days == 1 else "days"
            clinic_notif = notify_clinic_plan_expiring(
                db,
                clinic,
                plan_name=plan.name,
                billing_cycle=plan.billing_cycle,
                days_remaining=milestone_days,
                plan_expiry_date_display=plan_expiry_display,
            )
            admin_notif = notify_super_admin_clinic_plan_expiring(
                db,
                clinic,
                plan_name=plan.name,
                billing_cycle=plan.billing_cycle,
                days_remaining=milestone_days,
                plan_expiry_date_display=plan_expiry_display,
            )
            clinic_template_key = CLINIC_PLAN_EXPIRY_TEMPLATE_KEY
            admin_template_key = ADMIN_PLAN_EXPIRY_TEMPLATE_KEY
            clinic_email_vars = {
                "clinic_name": clinic.clinic_name,
                "plan_name": plan.name,
                "billing_cycle": cycle_label,
                "days_remaining": str(milestone_days),
                "day_label": day_label,
                "plan_expiry_date": plan_expiry_display,
                "login_url": clinic_login_url,
            }
            admin_email_vars = {
                "clinic_name": clinic.clinic_name,
                "clinic_type": clinic_type_label,
                "clinic_phone": clinic.phone or "Not provided",
                "clinic_email": clinic.email or "Not provided",
                "plan_name": plan.name,
                "billing_cycle": cycle_label,
                "days_remaining": str(milestone_days),
                "day_label": day_label,
                "plan_expiry_date": plan_expiry_display,
                "admin_clinic_url": admin_clinic_url,
            }

        if clinic_notif is not None:
            dispatch.clinic_in_app_sent_at = ref_now

        if admin_notif is not None:
            dispatch.admin_in_app_sent_at = ref_now

        db.commit()

        if clinic.email:
            clinic_email_result = dispatch_template_notifications(
                db,
                template_key=clinic_template_key,
                owner_type="clinic",
                owner_name=clinic.clinic_name,
                to_email=clinic.email,
                send_email=True,
                send_sms=False,
                variables=clinic_email_vars,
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
                template_key=admin_template_key,
                owner_type="admin",
                owner_name=admin_name,
                to_email=admin_email,
                send_email=True,
                send_sms=False,
                variables=admin_email_vars,
                commit=True,
            )
            if admin_email_result.get("email", {}).get("sent"):
                any_admin_email_sent = True
                stats["admin_emails_sent"] += 1

        if any_admin_email_sent:
            dispatch.admin_email_sent_at = ref_now

        db.commit()
        stats["milestones_triggered"] += 1
        if is_day0_expired:
            stats["expired_triggered"] += 1

    return stats


def get_plan_expiry_milestone_dispatches_map(
    db: Session,
    clinics: list[ClinicRegistration],
) -> dict[uuid.UUID, dict[str, dict[str, Any]]]:
    """
    Return 5, 3, and 1-day renewal reminder dispatch timestamps per clinic for each
    clinic's current billing cycle (`clinic.plan_expires_at`).
    """
    clinic_cycle_map: dict[uuid.UUID, datetime | None] = {
        c.id: _ensure_tz(c.plan_expires_at) for c in clinics
    }
    clinic_ids = list(clinic_cycle_map.keys())

    matched: dict[uuid.UUID, dict[int, ClinicPlanExpiryMilestoneDispatch]] = {
        cid: {} for cid in clinic_ids
    }
    if clinic_ids:
        rows = db.scalars(
            select(ClinicPlanExpiryMilestoneDispatch).where(
                ClinicPlanExpiryMilestoneDispatch.clinic_id.in_(clinic_ids)
            )
        ).all()
        for row in rows:
            current_expiry = clinic_cycle_map.get(row.clinic_id)
            row_expiry = _ensure_tz(row.plan_expires_at)
            if current_expiry is None or row_expiry is None:
                continue
            if row_expiry == current_expiry:
                matched[row.clinic_id][int(row.milestone_days)] = row

    result: dict[uuid.UUID, dict[str, dict[str, Any]]] = {}
    for cid in clinic_ids:
        by_day = matched.get(cid, {})
        clinic_entry: dict[str, dict[str, Any]] = {}
        for day in PLAN_EXPIRY_ALERT_MILESTONES:
            d = by_day.get(day)
            clinic_entry[str(day)] = {
                "milestoneDays": day,
                "dispatched": d is not None,
                "dispatchedAt": _iso(d.created_at) if d is not None else None,
                "clinicInAppSentAt": _iso(d.clinic_in_app_sent_at) if d is not None else None,
                "clinicEmailSentAt": _iso(d.clinic_email_sent_at) if d is not None else None,
                "adminInAppSentAt": _iso(d.admin_in_app_sent_at) if d is not None else None,
                "adminEmailSentAt": _iso(d.admin_email_sent_at) if d is not None else None,
            }
        result[cid] = clinic_entry
    return result


def _format_cooldown_wait(seconds: int) -> str:
    secs = max(1, int(seconds))
    if secs < 60:
        return f"{secs} second" if secs == 1 else f"{secs} seconds"
    mins = math.ceil(secs / 60.0)
    return f"{mins} minute" if mins == 1 else f"{mins} minutes"


def get_manual_renewal_reminder_status_map(
    db: Session,
    clinic_ids: list[uuid.UUID],
    *,
    now: datetime | None = None,
) -> dict[uuid.UUID, dict[str, Any]]:
    """
    Return the latest manual renewal reminder timestamp and cooldown status per clinic.
    Backed by `in_app_notifications` where `metadata_json->>'manualReminder' = 'true'`.
    """
    from app.services.notification_service import (
        EVENT_CLINIC_PLAN_EXPIRED,
        EVENT_CLINIC_PLAN_EXPIRING,
        SCOPE_CLINIC,
    )

    ref_now = _ensure_tz(now) or utcnow()
    last_sent_by_clinic: dict[uuid.UUID, datetime] = {}

    if clinic_ids:
        rows = db.execute(
            select(
                InAppNotification.clinic_id,
                func.max(InAppNotification.created_at),
            )
            .where(
                InAppNotification.recipient_scope == SCOPE_CLINIC,
                InAppNotification.clinic_id.in_(clinic_ids),
                InAppNotification.event_type.in_(
                    (EVENT_CLINIC_PLAN_EXPIRING, EVENT_CLINIC_PLAN_EXPIRED)
                ),
                InAppNotification.metadata_json["manualReminder"].astext == "true",
            )
            .group_by(InAppNotification.clinic_id)
        ).all()
        for cid, max_created_at in rows:
            if cid is not None and max_created_at is not None:
                aware = _ensure_tz(max_created_at)
                if aware is not None:
                    last_sent_by_clinic[cid] = aware

    result: dict[uuid.UUID, dict[str, Any]] = {}
    for cid in clinic_ids:
        last_sent = last_sent_by_clinic.get(cid)
        if last_sent is None:
            result[cid] = {
                "lastSentAt": None,
                "cooldownSeconds": MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS,
                "nextAllowedAt": None,
                "cooldownRemainingSeconds": 0,
                "isOnCooldown": False,
            }
            continue

        elapsed = max(0.0, (ref_now - last_sent).total_seconds())
        remaining = max(0, math.ceil(MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS - elapsed))
        next_allowed = last_sent + timedelta(seconds=MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS)
        result[cid] = {
            "lastSentAt": _iso(last_sent),
            "cooldownSeconds": MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS,
            "nextAllowedAt": _iso(next_allowed) if remaining > 0 else None,
            "cooldownRemainingSeconds": remaining,
            "isOnCooldown": remaining > 0,
        }
    return result


def send_manual_plan_renewal_reminder(
    db: Session,
    *,
    clinic: ClinicRegistration,
    actor_name: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """
    Dispatch a manual renewal reminder (in-app notification + email) for a clinic on a paid plan.
    Enforces a per-clinic cooldown (`MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS`) backed by
    `in_app_notifications` so clinics are not spammed by repeated clicks.
    Does not commit so the caller can record an audit log in the same transaction.
    """
    from app.services.notification_service import (
        build_portal_url,
        dispatch_template_notifications,
        notify_clinic_plan_expired,
        notify_clinic_plan_expiring,
    )

    ref_now = _ensure_tz(now) or utcnow()
    plan = _load_clinic_plan(db, clinic)
    if clinic.subscription_plan_id is None or plan is None:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "This clinic does not have an assigned paid subscription plan.",
                "code": "NO_PAID_PLAN",
            },
        )

    plan_expiry = compute_clinic_plan_expiry_info(clinic, plan, now=ref_now)
    cycle_expires_at = _ensure_tz(clinic.plan_expires_at)
    if cycle_expires_at is None:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "This clinic's plan has no expiry date set, so a renewal reminder cannot be sent.",
                "code": "NO_PLAN_EXPIRY",
            },
        )

    status_map = get_manual_renewal_reminder_status_map(db, [clinic.id], now=ref_now)
    current_status = status_map.get(clinic.id, {})
    if current_status.get("isOnCooldown"):
        retry_after = int(current_status.get("cooldownRemainingSeconds") or 1)
        wait_label = _format_cooldown_wait(retry_after)
        raise HTTPException(
            status_code=429,
            detail={
                "error": (
                    f"A renewal reminder was recently sent to {clinic.clinic_name}. "
                    f"Please wait {wait_label} before sending another."
                ),
                "code": "RENEWAL_REMINDER_COOLDOWN",
                "retryAfterSeconds": retry_after,
                "lastSentAt": current_status.get("lastSentAt"),
                "nextAllowedAt": current_status.get("nextAllowedAt"),
            },
        )

    plan_expiry_display = plan_expiry["planExpiryDateDisplay"] or format_date_ist(cycle_expires_at)
    cycle_label = _format_billing_cycle_label(plan.billing_cycle)
    clinic_login_url = build_portal_url("/clinic-login")
    is_expired = bool(plan_expiry["isExpired"])
    days_remaining = int(plan_expiry["daysRemaining"] or 0)

    if is_expired:
        clinic_notif = notify_clinic_plan_expired(
            db,
            clinic,
            plan_name=plan.name,
            billing_cycle=plan.billing_cycle,
            plan_expiry_date_display=plan_expiry_display,
            manual_reminder=True,
            triggered_by=actor_name,
        )
        clinic_template_key = CLINIC_PLAN_EXPIRED_TEMPLATE_KEY
        clinic_email_vars = {
            "clinic_name": clinic.clinic_name,
            "plan_name": plan.name,
            "billing_cycle": cycle_label,
            "plan_expiry_date": plan_expiry_display,
            "login_url": clinic_login_url,
        }
    else:
        effective_days = max(1, days_remaining)
        day_label = "day" if effective_days == 1 else "days"
        clinic_notif = notify_clinic_plan_expiring(
            db,
            clinic,
            plan_name=plan.name,
            billing_cycle=plan.billing_cycle,
            days_remaining=effective_days,
            plan_expiry_date_display=plan_expiry_display,
            manual_reminder=True,
            triggered_by=actor_name,
        )
        clinic_template_key = CLINIC_PLAN_EXPIRY_TEMPLATE_KEY
        clinic_email_vars = {
            "clinic_name": clinic.clinic_name,
            "plan_name": plan.name,
            "billing_cycle": cycle_label,
            "days_remaining": str(effective_days),
            "day_label": day_label,
            "plan_expiry_date": plan_expiry_display,
            "login_url": clinic_login_url,
        }

    if clinic_notif is not None:
        clinic_notif.created_at = ref_now
        db.flush()

    email_sent = False
    email_skipped_reason: str | None = None
    clean_email = (clinic.email or "").strip() or None
    if clean_email:
        email_result = dispatch_template_notifications(
            db,
            template_key=clinic_template_key,
            owner_type="clinic",
            owner_name=clinic.clinic_name,
            to_email=clean_email,
            send_email=True,
            send_sms=False,
            variables=clinic_email_vars,
            clinic_id=clinic.id,
            commit=False,
            meter_quota=False,
        )
        email_summary = email_result.get("email") or {}
        email_sent = bool(email_summary.get("sent"))
        if not email_sent:
            email_skipped_reason = email_summary.get("reason") or "Email delivery was skipped or failed."
    else:
        email_skipped_reason = "Clinic has no email address on file."

    next_allowed_at = ref_now + timedelta(seconds=MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS)

    if email_sent and clinic_notif is not None:
        message = f"Renewal reminder sent to {clinic.clinic_name} via email ({clean_email}) and in-app notification."
    elif clinic_notif is not None and not clean_email:
        message = (
            f"In-app renewal reminder sent to {clinic.clinic_name}. "
            "No email address is on file for this clinic."
        )
    elif clinic_notif is not None:
        message = (
            f"In-app renewal reminder sent to {clinic.clinic_name}; "
            f"email was not delivered ({email_skipped_reason})."
        )
    else:
        message = f"Renewal reminder processed for {clinic.clinic_name}."

    return {
        "clinicId": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "planName": plan.name,
        "planStatus": plan_expiry["planStatus"],
        "daysRemaining": plan_expiry["daysRemaining"],
        "planExpiryDateDisplay": plan_expiry_display,
        "inAppSent": clinic_notif is not None,
        "emailSent": email_sent,
        "emailRecipient": clean_email,
        "emailSkippedReason": email_skipped_reason,
        "sentAt": _iso(ref_now),
        "manualReminder": {
            "lastSentAt": _iso(ref_now),
            "cooldownSeconds": MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS,
            "nextAllowedAt": _iso(next_allowed_at),
            "cooldownRemainingSeconds": MANUAL_RENEWAL_REMINDER_COOLDOWN_SECONDS,
            "isOnCooldown": True,
        },
        "message": message,
    }


def run_plan_expiry_alert_sweep(*, now: datetime | None = None) -> dict[str, int]:
    with SessionLocal() as db:
        return process_plan_expiry_alerts(db, now=now)


def should_run_plan_expiry_scheduler() -> bool:
    if not settings.plan_expiry_alerts_enabled:
        return False
    if settings.environment.lower() == "test":
        return False
    if os.getenv("PYTEST_CURRENT_TEST") or "pytest" in sys.modules:
        return False
    return True


async def plan_expiry_scheduler_loop(stop_event: asyncio.Event) -> None:
    poll_seconds = settings.plan_expiry_poll_seconds
    logger.info("Clinic paid plan expiry alert scheduler started (interval=%ss)", poll_seconds)
    while not stop_event.is_set():
        try:
            stats = await asyncio.to_thread(run_plan_expiry_alert_sweep)
            if stats.get("milestones_triggered", 0) > 0 or stats.get("expired_triggered", 0) > 0:
                logger.info(
                    "Clinic paid plan expiry sweep completed (checked=%s, milestones=%s, expired=%s, clinic_emails=%s, admin_emails=%s)",
                    stats["checked"],
                    stats["milestones_triggered"],
                    stats["expired_triggered"],
                    stats["clinic_emails_sent"],
                    stats["admin_emails_sent"],
                )
        except Exception:
            logger.exception("Clinic paid plan expiry alert sweep failed")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=poll_seconds)
        except asyncio.TimeoutError:
            continue
    logger.info("Clinic paid plan expiry alert scheduler stopped")
