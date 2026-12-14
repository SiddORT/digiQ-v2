"""Monthly SMS and Email quota metering, top-up credit balances, and low-quota alerting per clinic."""

from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, selectinload

from app.models import (
    ClinicBranch,
    ClinicMessagingTopupCredit,
    ClinicMonthlyMessagingUsage,
    ClinicRegistration,
    SubscriptionPlan,
    SubscriptionPlanTopupPack,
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


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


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
) -> dict[str, Any] | None:
    if plan is None:
        return None
    ordered_packs = sorted(
        plan.topup_packs or [],
        key=lambda p: (0 if p.channel == "sms" else 1, p.pack_order, p.quantity),
    )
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


def get_clinic_quota_usage(
    db: Session,
    clinic: ClinicRegistration,
    *,
    usage_month: str | None = None,
    now: datetime | None = None,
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

    return {
        "clinicId": str(clinic.id),
        "clinicName": clinic.clinic_name,
        "usageMonth": month,
        "usageMonthLabel": format_usage_month_label(month),
        "hasFixedMonthlyQuota": bool(plan is not None and plan.pricing_model == "fixed_monthly_quota"),
        "plan": serialize_plan_summary(plan, assigned_at=clinic.plan_assigned_at),
        "sms": sms_metrics,
        "email": email_metrics,
        "activeAlerts": active_alerts,
        "topupCredits": [serialize_topup_credit(c) for c in credits],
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
        .where(SubscriptionPlan.pricing_model == "fixed_monthly_quota")
    )
    if scoped_clinic_ids is not None:
        if not scoped_clinic_ids:
            return {
                "usageMonth": month,
                "usageMonthLabel": format_usage_month_label(month),
                "items": [],
                "total": 0,
                "summary": {
                    "enrolledClinics": 0,
                    "approachingCount": 0,
                    "exceededCount": 0,
                    "healthyCount": 0,
                    "totalSmsUsed": 0,
                    "totalEmailUsed": 0,
                    "totalSmsOverage": 0,
                    "totalEmailOverage": 0,
                },
            }
        stmt = stmt.where(ClinicRegistration.id.in_(scoped_clinic_ids))

    if search and search.strip():
        like = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                ClinicRegistration.clinic_name.ilike(like),
                ClinicRegistration.phone.ilike(like),
                ClinicRegistration.email.ilike(like),
                SubscriptionPlan.name.ilike(like),
            )
        )

    clinics = list(
        db.scalars(stmt.order_by(ClinicRegistration.clinic_name.asc())).unique().all()
    )

    all_snapshots = [get_clinic_quota_usage(db, c, usage_month=month) for c in clinics]

    summary = {
        "enrolledClinics": len(all_snapshots),
        "approachingCount": 0,
        "exceededCount": 0,
        "healthyCount": 0,
        "totalSmsUsed": 0,
        "totalEmailUsed": 0,
        "totalSmsOverage": 0,
        "totalEmailOverage": 0,
    }

    filtered_items: list[dict[str, Any]] = []
    for snap in all_snapshots:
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
        if alert_status == "all" or alert_status == overall:
            filtered_items.append(snap)

    # Sort exceeded first, then approaching, then by highest utilization
    rank = {"exceeded": 0, "approaching": 1, "ok": 2}
    filtered_items.sort(
        key=lambda item: (
            rank.get(item["overallAlertStatus"], 3),
            -max(
                float(item["sms"]["utilizationPercent"] or 0.0),
                float(item["email"]["utilizationPercent"] or 0.0),
            ),
            item["clinicName"].lower(),
        )
    )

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
