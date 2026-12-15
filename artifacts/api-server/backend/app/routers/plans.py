import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.models import (
    SubscriptionPlan,
    SubscriptionPlanPatientTier,
    SubscriptionPlanTopupPack,
    utcnow,
)
from app.services.audit_service import record_audit_log
from app.services.clinic_quota_service import get_fixed_monthly_quota_overview

router = APIRouter(prefix="/plans", tags=["plans"])

DIGIQ_FEATURE_CATALOG: list[dict[str, str]] = [
    {
        "key": "queue_token_management",
        "label": "Queue & Token Management",
        "description": "Live OPD queue board, token calling, check-in, and consultation flow.",
        "category": "module",
    },
    {
        "key": "online_qr_booking",
        "label": "Online & QR Slot Booking",
        "description": "Public clinic QR posters and instant patient token booking.",
        "category": "module",
    },
    {
        "key": "doctor_portal_scheduling",
        "label": "Doctor Portal & Scheduling",
        "description": "Doctor login, OPD slot schedules, and unavailability management.",
        "category": "module",
    },
    {
        "key": "multi_branch_management",
        "label": "Multi-Branch Management",
        "description": "Branch logins, doctor-branch mapping, and consolidated group control.",
        "category": "module",
    },
    {
        "key": "patient_portal",
        "label": "Patient Portal",
        "description": "Patient self-service token tracking, history, and profile access.",
        "category": "module",
    },
    {
        "key": "analytics_reports_export",
        "label": "Analytics & Reports Export",
        "description": "OPD utilization charts, wait-time insights, and exportable reports.",
        "category": "module",
    },
    {
        "key": "priority_support",
        "label": "Priority Support",
        "description": "Dedicated onboarding assistance and priority SLA support.",
        "category": "module",
    },
    {
        "key": "sms_notifications",
        "label": "SMS Notifications",
        "description": "Automated SMS booking confirmations, OTPs, and queue arrival alerts.",
        "category": "communication",
    },
    {
        "key": "waba_notifications",
        "label": "WABA (WhatsApp)",
        "description": "WhatsApp Business API booking confirmations, token updates, and arrival alerts.",
        "category": "communication",
    },
    {
        "key": "email_notifications",
        "label": "Email Notifications",
        "description": "Transactional email alerts, summaries, and customizable clinic templates.",
        "category": "communication",
    },
]

LEGACY_FEATURE_EXPANSIONS: dict[str, list[str]] = {
    "sms_whatsapp_notifications": ["sms_notifications", "waba_notifications"],
}

VALID_FEATURE_KEYS = {item["key"] for item in DIGIQ_FEATURE_CATALOG}
FEATURE_ORDER = {item["key"]: idx for idx, item in enumerate(DIGIQ_FEATURE_CATALOG)}


def _expand_legacy_feature_keys(raw_features: list[str] | None) -> list[str]:
    expanded: list[str] = []
    for key in raw_features or []:
        if key in LEGACY_FEATURE_EXPANSIONS:
            expanded.extend(LEGACY_FEATURE_EXPANSIONS[key])
        else:
            expanded.append(key)
    return expanded


def _normalize_stored_features(raw_features: list[str] | None) -> list[str]:
    expanded = _expand_legacy_feature_keys(raw_features)
    return sorted(set(expanded), key=lambda k: FEATURE_ORDER.get(k, 999))


PricingModel = Literal["free_plan", "per_patient_tiered", "fixed_monthly_quota"]
TopupChannel = Literal["sms", "email"]


class PatientTierInput(BaseModel):
    minPatients: int = Field(..., ge=1, le=10_000_000)
    maxPatients: int | None = Field(default=None, ge=1, le=10_000_000)
    pricePerPatient: float = Field(..., ge=0, le=100_000)


class TopupPackInput(BaseModel):
    channel: TopupChannel
    label: str | None = Field(default=None, max_length=80)
    quantity: int = Field(..., ge=1, le=100_000_000)
    price: float = Field(..., ge=0, le=100_000_000)


class SubscriptionPlanInput(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    planCode: str | None = Field(default=None, max_length=64)
    description: str | None = Field(default=None, max_length=1000)
    targetType: Literal["individual", "group", "both"]
    pricingModel: PricingModel = "per_patient_tiered"
    billingCycle: Literal["monthly", "quarterly", "yearly"] = "monthly"
    baseAmount: float = Field(..., ge=0, le=100_000_000)
    monthlySmsQuota: int | None = Field(default=None, ge=0, le=100_000_000)
    monthlyEmailQuota: int | None = Field(default=None, ge=0, le=100_000_000)
    smsTopupPerUnitPrice: float | None = Field(default=None, ge=0, le=10_000)
    emailTopupPerUnitPrice: float | None = Field(default=None, ge=0, le=10_000)
    trialDays: int | None = Field(default=None, ge=0, le=365)
    setupFee: float | None = Field(default=None, ge=0, le=100_000_000)
    maxClinics: int | None = Field(default=None, ge=1, le=100_000)
    maxDoctors: int | None = Field(default=None, ge=1, le=100_000)
    features: list[str] = Field(default_factory=list)
    customHighlights: list[str] = Field(default_factory=list)
    isRecommended: bool = False
    displayOrder: int | None = Field(default=None, ge=0, le=10_000)
    status: Literal["active", "inactive"] = "active"
    patientTiers: list[PatientTierInput] = Field(default_factory=list, max_length=20)
    topupPacks: list[TopupPackInput] = Field(default_factory=list, max_length=40)


class PlanStatusPayload(BaseModel):
    status: Literal["active", "inactive"]


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _num(val: Decimal | float | int | None) -> float | None:
    if val is None:
        return None
    return round(float(val), 2)


def _num_rate(val: Decimal | float | int | None) -> float | None:
    if val is None:
        return None
    return round(float(val), 4)


def _parse_uuid(raw: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid plan ID format.", "code": "INVALID_PLAN_ID"},
        )


def _clean_optional_str(val: str | None) -> str | None:
    if val is None:
        return None
    trimmed = val.strip()
    return trimmed or None


def _normalize_plan_code(val: str | None) -> str | None:
    cleaned = _clean_optional_str(val)
    if cleaned is None:
        return None
    return cleaned.upper()


def _validate_and_normalize_payload(payload: SubscriptionPlanInput) -> dict:
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Plan name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )

    plan_code = _normalize_plan_code(payload.planCode)
    if plan_code is not None and len(plan_code) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Plan code must be at least 2 characters when provided.", "code": "VALIDATION_ERROR"},
        )

    # Clinic capacity validation
    if payload.targetType == "individual":
        if payload.maxClinics is not None and payload.maxClinics != 1:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Individual plans are fixed at 1 clinic. Switch Target Type to Group or Both to allow multiple clinics.",
                    "code": "INVALID_CLINIC_LIMIT",
                },
            )
        max_clinics: int | None = 1
    else:
        max_clinics = payload.maxClinics  # None means Unlimited

    max_doctors = payload.maxDoctors  # None means Unlimited

    # Features validation (expand legacy combined key safely before checking)
    expanded_features = _expand_legacy_feature_keys(payload.features)
    unknown_features = [f for f in expanded_features if f not in VALID_FEATURE_KEYS]
    if unknown_features:
        raise HTTPException(
            status_code=400,
            detail={
                "error": f"Unknown feature key(s): {', '.join(unknown_features)}.",
                "code": "INVALID_FEATURES",
            },
        )
    deduped_features = sorted(set(expanded_features), key=lambda k: FEATURE_ORDER.get(k, 999))

    # Custom highlights normalization
    custom_highlights: list[str] = []
    for raw_item in payload.customHighlights:
        cleaned = raw_item.strip()
        if not cleaned:
            continue
        if len(cleaned) > 140:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Each custom highlight must be 140 characters or fewer.",
                    "code": "VALIDATION_ERROR",
                },
            )
        custom_highlights.append(cleaned)
    if len(custom_highlights) > 12:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "You can add up to 12 custom feature highlights per plan.",
                "code": "VALIDATION_ERROR",
            },
        )

    pricing_model = payload.pricingModel
    normalized_tiers: list[dict] = []
    normalized_topup_packs: list[dict] = []
    monthly_sms_quota: int | None = None
    monthly_email_quota: int | None = None
    sms_topup_per_unit_price: float | None = None
    email_topup_per_unit_price: float | None = None
    resolved_billing_cycle = payload.billingCycle
    resolved_base_amount = round(float(payload.baseAmount), 2)
    resolved_setup_fee = (
        round(float(payload.setupFee), 2) if payload.setupFee is not None else None
    )
    resolved_trial_days = payload.trialDays

    if pricing_model == "free_plan":
        if resolved_base_amount != 0:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Free Plan base amount must be ₹0.",
                    "code": "INVALID_FREE_PLAN_PRICE",
                },
            )
        if resolved_setup_fee is not None and resolved_setup_fee != 0:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Free Plan setup fee must be ₹0.",
                    "code": "INVALID_FREE_PLAN_PRICE",
                },
            )
        resolved_billing_cycle = "monthly"
        resolved_setup_fee = 0.0
        if resolved_trial_days is None:
            resolved_trial_days = 30
    elif pricing_model == "fixed_monthly_quota":
        if payload.billingCycle != "monthly":
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Fixed Monthly plans must use monthly billing.",
                    "code": "INVALID_BILLING_CYCLE",
                },
            )
        if payload.monthlySmsQuota is None:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Included monthly SMS quota is required for Fixed Monthly plans (0 or greater).",
                    "code": "INVALID_QUOTA",
                },
            )
        if payload.monthlyEmailQuota is None:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Included monthly Email quota is required for Fixed Monthly plans (0 or greater).",
                    "code": "INVALID_QUOTA",
                },
            )

        monthly_sms_quota = int(payload.monthlySmsQuota)
        monthly_email_quota = int(payload.monthlyEmailQuota)
        sms_topup_per_unit_price = (
            round(float(payload.smsTopupPerUnitPrice), 4)
            if payload.smsTopupPerUnitPrice is not None
            else None
        )
        email_topup_per_unit_price = (
            round(float(payload.emailTopupPerUnitPrice), 4)
            if payload.emailTopupPerUnitPrice is not None
            else None
        )

        channel_counters: dict[str, int] = {"sms": 0, "email": 0}
        for pack in payload.topupPacks:
            if pack.quantity < 1:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"{pack.channel.upper()} top-up pack quantity must be at least 1.",
                        "code": "INVALID_TOPUP_PACK",
                    },
                )
            if pack.price < 0:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"{pack.channel.upper()} top-up pack price must be ₹0 or greater.",
                        "code": "INVALID_TOPUP_PACK",
                    },
                )
            channel_counters[pack.channel] += 1
            normalized_topup_packs.append(
                {
                    "channel": pack.channel,
                    "pack_order": channel_counters[pack.channel],
                    "label": _clean_optional_str(pack.label),
                    "quantity": int(pack.quantity),
                    "price": round(float(pack.price), 2),
                }
            )
    else:
        # Patient pricing tiers validation: ascending, non-overlapping, optional open-ended final tier
        tiers = payload.patientTiers
        if not tiers:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "At least one monthly per-patient pricing tier is required.",
                    "code": "INVALID_TIERS",
                },
            )

        prev_max: int | None = None
        for idx, tier in enumerate(tiers):
            tier_num = idx + 1
            if tier.maxPatients is not None and tier.maxPatients < tier.minPatients:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Tier {tier_num}: max patients ({tier.maxPatients}) cannot be less than min patients ({tier.minPatients}).",
                        "code": "INVALID_TIER_RANGE",
                    },
                )
            if tier.maxPatients is None and idx < len(tiers) - 1:
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Tier {tier_num}: only the final tier can be open-ended (no max patients).",
                        "code": "INVALID_TIER_OPEN_ENDED",
                    },
                )
            if idx > 0:
                if prev_max is None or tier.minPatients <= prev_max:
                    raise HTTPException(
                        status_code=400,
                        detail={
                            "error": f"Tier {tier_num}: min patients ({tier.minPatients}) must be greater than the previous tier's max ({prev_max}).",
                            "code": "OVERLAPPING_TIER_RANGE",
                        },
                    )
            prev_max = tier.maxPatients
            normalized_tiers.append(
                {
                    "tier_order": tier_num,
                    "min_patients": tier.minPatients,
                    "max_patients": tier.maxPatients,
                    "price_per_patient": round(float(tier.pricePerPatient), 2),
                }
            )

    return {
        "name": name,
        "plan_code": plan_code,
        "description": _clean_optional_str(payload.description),
        "target_type": payload.targetType,
        "pricing_model": pricing_model,
        "billing_cycle": resolved_billing_cycle,
        "base_amount": resolved_base_amount,
        "monthly_sms_quota": monthly_sms_quota,
        "monthly_email_quota": monthly_email_quota,
        "sms_topup_per_unit_price": sms_topup_per_unit_price,
        "email_topup_per_unit_price": email_topup_per_unit_price,
        "trial_days": resolved_trial_days,
        "setup_fee": resolved_setup_fee,
        "max_clinics": max_clinics,
        "max_doctors": max_doctors,
        "features_json": deduped_features,
        "custom_highlights_json": custom_highlights,
        "is_recommended": payload.isRecommended,
        "display_order": payload.displayOrder,
        "status": payload.status,
        "tiers": normalized_tiers,
        "topup_packs": normalized_topup_packs,
    }


def _serialize_tier(tier: SubscriptionPlanPatientTier) -> dict:
    return {
        "id": str(tier.id),
        "tierOrder": tier.tier_order,
        "minPatients": tier.min_patients,
        "maxPatients": tier.max_patients,
        "pricePerPatient": _num(tier.price_per_patient) or 0.0,
    }


def _serialize_topup_pack(pack: SubscriptionPlanTopupPack) -> dict:
    return {
        "id": str(pack.id),
        "channel": pack.channel,
        "packOrder": pack.pack_order,
        "label": pack.label,
        "quantity": int(pack.quantity),
        "price": _num(pack.price) or 0.0,
    }


def _serialize_plan(plan: SubscriptionPlan) -> dict:
    ordered_tiers = sorted(plan.patient_tiers, key=lambda t: (t.tier_order, t.min_patients))
    ordered_packs = sorted(
        plan.topup_packs,
        key=lambda p: (0 if p.channel == "sms" else 1, p.pack_order, p.quantity),
    )
    return {
        "id": str(plan.id),
        "name": plan.name,
        "planCode": plan.plan_code,
        "description": plan.description,
        "targetType": plan.target_type,
        "pricingModel": plan.pricing_model,
        "billingCycle": plan.billing_cycle,
        "currency": plan.currency,
        "baseAmount": _num(plan.base_amount) or 0.0,
        "monthlySmsQuota": plan.monthly_sms_quota,
        "monthlyEmailQuota": plan.monthly_email_quota,
        "smsTopupPerUnitPrice": _num_rate(plan.sms_topup_per_unit_price),
        "emailTopupPerUnitPrice": _num_rate(plan.email_topup_per_unit_price),
        "trialDays": plan.trial_days,
        "setupFee": _num(plan.setup_fee),
        "maxClinics": plan.max_clinics,
        "maxDoctors": plan.max_doctors,
        "features": _normalize_stored_features(plan.features_json),
        "customHighlights": list(plan.custom_highlights_json or []),
        "isRecommended": bool(plan.is_recommended),
        "displayOrder": int(plan.display_order),
        "status": plan.status,
        "patientTiers": [_serialize_tier(t) for t in ordered_tiers],
        "topupPacks": [_serialize_topup_pack(p) for p in ordered_packs],
        "createdAt": _iso(plan.created_at),
        "updatedAt": _iso(plan.updated_at),
    }


def _get_plan_or_404(db: Session, plan_id: str) -> SubscriptionPlan:
    parsed_id = _parse_uuid(plan_id)
    plan = db.scalar(
        select(SubscriptionPlan)
        .options(
            selectinload(SubscriptionPlan.patient_tiers),
            selectinload(SubscriptionPlan.topup_packs),
        )
        .where(SubscriptionPlan.id == parsed_id)
    )
    if plan is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Subscription plan not found.", "code": "PLAN_NOT_FOUND"},
        )
    return plan


def _check_uniqueness(
    db: Session,
    *,
    name: str,
    plan_code: str | None,
    exclude_id: uuid.UUID | None = None,
) -> None:
    name_stmt = select(SubscriptionPlan).where(func.lower(SubscriptionPlan.name) == name.lower())
    if exclude_id is not None:
        name_stmt = name_stmt.where(SubscriptionPlan.id != exclude_id)
    if db.scalar(name_stmt) is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"A subscription plan named '{name}' already exists.",
                "code": "PLAN_NAME_DUPLICATE",
            },
        )

    if plan_code:
        code_stmt = select(SubscriptionPlan).where(
            func.lower(SubscriptionPlan.plan_code) == plan_code.lower()
        )
        if exclude_id is not None:
            code_stmt = code_stmt.where(SubscriptionPlan.id != exclude_id)
        if db.scalar(code_stmt) is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "error": f"Plan code '{plan_code}' is already in use by another plan.",
                    "code": "PLAN_CODE_DUPLICATE",
                },
            )


@router.get("")
def list_plans(
    status: Literal["all", "active", "inactive"] = Query(default="all"),
    targetType: Literal["all", "individual", "group", "both"] = Query(default="all"),
    pricingModel: Literal["all", "free_plan", "per_patient_tiered", "fixed_monthly_quota"] = Query(
        default="all"
    ),
    billingCycle: Literal["all", "monthly", "quarterly", "yearly"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=120),
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    stmt = select(SubscriptionPlan).options(
        selectinload(SubscriptionPlan.patient_tiers),
        selectinload(SubscriptionPlan.topup_packs),
    )

    if status != "all":
        stmt = stmt.where(SubscriptionPlan.status == status)
    if targetType != "all":
        stmt = stmt.where(SubscriptionPlan.target_type == targetType)
    if pricingModel != "all":
        stmt = stmt.where(SubscriptionPlan.pricing_model == pricingModel)
    if billingCycle != "all":
        stmt = stmt.where(SubscriptionPlan.billing_cycle == billingCycle)
    if search and search.strip():
        like = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                SubscriptionPlan.name.ilike(like),
                SubscriptionPlan.plan_code.ilike(like),
                SubscriptionPlan.description.ilike(like),
            )
        )

    items = (
        db.scalars(
            stmt.order_by(
                SubscriptionPlan.display_order.asc(),
                SubscriptionPlan.created_at.asc(),
            )
        )
        .unique()
        .all()
    )

    total_all = db.scalar(select(func.count(SubscriptionPlan.id))) or 0
    total_active = (
        db.scalar(
            select(func.count(SubscriptionPlan.id)).where(SubscriptionPlan.status == "active")
        )
        or 0
    )
    total_inactive = (
        db.scalar(
            select(func.count(SubscriptionPlan.id)).where(SubscriptionPlan.status == "inactive")
        )
        or 0
    )
    total_group_eligible = (
        db.scalar(
            select(func.count(SubscriptionPlan.id)).where(
                SubscriptionPlan.target_type.in_(["group", "both"])
            )
        )
        or 0
    )
    total_fixed_monthly = (
        db.scalar(
            select(func.count(SubscriptionPlan.id)).where(
                SubscriptionPlan.pricing_model == "fixed_monthly_quota"
            )
        )
        or 0
    )
    total_tiered = (
        db.scalar(
            select(func.count(SubscriptionPlan.id)).where(
                SubscriptionPlan.pricing_model == "per_patient_tiered"
            )
        )
        or 0
    )
    total_free_plan = (
        db.scalar(
            select(func.count(SubscriptionPlan.id)).where(
                SubscriptionPlan.pricing_model == "free_plan"
            )
        )
        or 0
    )

    return {
        "items": [_serialize_plan(p) for p in items],
        "total": len(items),
        "summary": {
            "total": int(total_all),
            "active": int(total_active),
            "inactive": int(total_inactive),
            "groupEligible": int(total_group_eligible),
            "fixedMonthly": int(total_fixed_monthly),
            "perPatientTiered": int(total_tiered),
            "freePlan": int(total_free_plan),
        },
        "featureCatalog": DIGIQ_FEATURE_CATALOG,
    }


@router.get("/public")
def list_public_plans(
    targetType: Literal["all", "individual", "group", "both"] = Query(default="all"),
    pricingModel: Literal["all", "free_plan", "per_patient_tiered", "fixed_monthly_quota"] = Query(
        default="all"
    ),
    billingCycle: Literal["all", "monthly", "quarterly", "yearly"] = Query(default="all"),
    db: Session = Depends(get_db),
) -> dict:
    stmt = (
        select(SubscriptionPlan)
        .options(
            selectinload(SubscriptionPlan.patient_tiers),
            selectinload(SubscriptionPlan.topup_packs),
        )
        .where(SubscriptionPlan.status == "active")
    )

    if targetType != "all":
        if targetType in ("individual", "group"):
            stmt = stmt.where(SubscriptionPlan.target_type.in_([targetType, "both"]))
        else:
            stmt = stmt.where(SubscriptionPlan.target_type == targetType)
    if pricingModel != "all":
        stmt = stmt.where(SubscriptionPlan.pricing_model == pricingModel)
    if billingCycle != "all":
        stmt = stmt.where(SubscriptionPlan.billing_cycle == billingCycle)

    items = (
        db.scalars(
            stmt.order_by(
                SubscriptionPlan.display_order.asc(),
                SubscriptionPlan.created_at.asc(),
            )
        )
        .unique()
        .all()
    )

    return {
        "items": [_serialize_plan(p) for p in items],
        "total": len(items),
        "featureCatalog": DIGIQ_FEATURE_CATALOG,
    }


@router.get("/quota-usage")
def list_fixed_monthly_quota_usage(
    month: str | None = Query(default=None, max_length=7),
    alertStatus: Literal["all", "ok", "approaching", "exceeded"] = Query(default="all"),
    pricingModel: Literal["all", "fixed_monthly_quota", "per_patient_tiered"] = Query(default="all"),
    lockStatus: Literal[
        "all", "locked", "plan_expired", "quota_exhausted", "expiring_soon", "healthy"
    ] = Query(default="all"),
    search: str | None = Query(default=None, max_length=120),
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    return get_fixed_monthly_quota_overview(
        db,
        usage_month=month,
        alert_status=alertStatus,
        pricing_model=pricingModel,
        lock_status=lockStatus,
        search=search,
    )


@router.get("/{plan_id}")
def get_plan(
    plan_id: str,
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    plan = _get_plan_or_404(db, plan_id)
    return {"plan": _serialize_plan(plan)}


@router.post("", status_code=201)
def create_plan(
    payload: SubscriptionPlanInput,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    data = _validate_and_normalize_payload(payload)
    _check_uniqueness(db, name=data["name"], plan_code=data["plan_code"])

    display_order = data["display_order"]
    if display_order is None:
        max_order = db.scalar(select(func.max(SubscriptionPlan.display_order))) or 0
        display_order = int(max_order) + 1

    plan = SubscriptionPlan(
        name=data["name"],
        plan_code=data["plan_code"],
        description=data["description"],
        target_type=data["target_type"],
        pricing_model=data["pricing_model"],
        billing_cycle=data["billing_cycle"],
        currency="INR",
        base_amount=data["base_amount"],
        monthly_sms_quota=data["monthly_sms_quota"],
        monthly_email_quota=data["monthly_email_quota"],
        sms_topup_per_unit_price=data["sms_topup_per_unit_price"],
        email_topup_per_unit_price=data["email_topup_per_unit_price"],
        trial_days=data["trial_days"],
        setup_fee=data["setup_fee"],
        max_clinics=data["max_clinics"],
        max_doctors=data["max_doctors"],
        features_json=data["features_json"],
        custom_highlights_json=data["custom_highlights_json"],
        is_recommended=data["is_recommended"],
        display_order=display_order,
        status=data["status"],
        created_by_id=ctx.user.id,
        updated_by_id=ctx.user.id,
    )
    for t in data["tiers"]:
        plan.patient_tiers.append(
            SubscriptionPlanPatientTier(
                tier_order=t["tier_order"],
                min_patients=t["min_patients"],
                max_patients=t["max_patients"],
                price_per_patient=t["price_per_patient"],
            )
        )
    for p in data["topup_packs"]:
        plan.topup_packs.append(
            SubscriptionPlanTopupPack(
                channel=p["channel"],
                pack_order=p["pack_order"],
                label=p["label"],
                quantity=p["quantity"],
                price=p["price"],
            )
        )

    db.add(plan)
    db.flush()

    pricing_detail = (
        f"free plan, {plan.trial_days or 0}-day trial"
        if plan.pricing_model == "free_plan"
        else (
            f"fixed monthly, {plan.monthly_sms_quota} SMS/mo, {plan.monthly_email_quota} Email/mo, "
            f"{len(plan.topup_packs)} top-up pack(s)"
            if plan.pricing_model == "fixed_monthly_quota"
            else f"{len(plan.patient_tiers)} patient tier(s)"
        )
    )
    record_audit_log(
        db,
        action="SUBSCRIPTION_PLAN_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Created subscription plan '{plan.name}' ({plan.target_type}, {plan.billing_cycle}, "
            f"₹{plan.base_amount}, {pricing_detail}, status '{plan.status}')."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    plan = _get_plan_or_404(db, str(plan.id))

    return {
        "plan": _serialize_plan(plan),
        "message": f"Subscription plan '{plan.name}' created.",
    }


@router.put("/{plan_id}")
@router.patch("/{plan_id}")
def update_plan(
    plan_id: str,
    payload: SubscriptionPlanInput,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    plan = _get_plan_or_404(db, plan_id)
    data = _validate_and_normalize_payload(payload)
    _check_uniqueness(db, name=data["name"], plan_code=data["plan_code"], exclude_id=plan.id)

    prev_name = plan.name
    prev_status = plan.status

    plan.name = data["name"]
    plan.plan_code = data["plan_code"]
    plan.description = data["description"]
    plan.target_type = data["target_type"]
    plan.pricing_model = data["pricing_model"]
    plan.billing_cycle = data["billing_cycle"]
    plan.base_amount = data["base_amount"]
    plan.monthly_sms_quota = data["monthly_sms_quota"]
    plan.monthly_email_quota = data["monthly_email_quota"]
    plan.sms_topup_per_unit_price = data["sms_topup_per_unit_price"]
    plan.email_topup_per_unit_price = data["email_topup_per_unit_price"]
    plan.trial_days = data["trial_days"]
    plan.setup_fee = data["setup_fee"]
    plan.max_clinics = data["max_clinics"]
    plan.max_doctors = data["max_doctors"]
    plan.features_json = data["features_json"]
    plan.custom_highlights_json = data["custom_highlights_json"]
    plan.is_recommended = data["is_recommended"]
    if data["display_order"] is not None:
        plan.display_order = data["display_order"]
    plan.status = data["status"]
    plan.updated_by_id = ctx.user.id
    plan.updated_at = utcnow()

    # Replace patient pricing tiers and top-up packs
    plan.patient_tiers.clear()
    plan.topup_packs.clear()
    db.flush()
    for t in data["tiers"]:
        plan.patient_tiers.append(
            SubscriptionPlanPatientTier(
                tier_order=t["tier_order"],
                min_patients=t["min_patients"],
                max_patients=t["max_patients"],
                price_per_patient=t["price_per_patient"],
            )
        )
    for p in data["topup_packs"]:
        plan.topup_packs.append(
            SubscriptionPlanTopupPack(
                channel=p["channel"],
                pack_order=p["pack_order"],
                label=p["label"],
                quantity=p["quantity"],
                price=p["price"],
            )
        )

    record_audit_log(
        db,
        action="SUBSCRIPTION_PLAN_UPDATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Updated subscription plan '{prev_name}' -> '{plan.name}' "
            f"(model: {plan.pricing_model}, target: {plan.target_type}, cycle: {plan.billing_cycle}, ₹{plan.base_amount}, "
            f"status: '{prev_status}' -> '{plan.status}')."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    plan = _get_plan_or_404(db, str(plan.id))

    return {
        "plan": _serialize_plan(plan),
        "message": f"Subscription plan '{plan.name}' updated.",
    }


@router.post("/{plan_id}/duplicate", status_code=201)
def duplicate_plan(
    plan_id: str,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    source = _get_plan_or_404(db, plan_id)
    if source.pricing_model == "free_plan":
        raise HTTPException(
            status_code=400,
            detail={
                "error": "The built-in Free Plan cannot be duplicated.",
                "code": "FREE_PLAN_NOT_DUPLICABLE",
            },
        )

    # Generate unique copy name
    base_copy_name = f"{source.name} (Copy)"
    candidate_name = base_copy_name[:120]
    suffix = 2
    while (
        db.scalar(
            select(SubscriptionPlan).where(
                func.lower(SubscriptionPlan.name) == candidate_name.lower()
            )
        )
        is not None
    ):
        tag = f" (Copy {suffix})"
        candidate_name = f"{source.name[: 120 - len(tag)]}{tag}"
        suffix += 1

    # Generate unique copy code if source has a plan_code
    candidate_code: str | None = None
    if source.plan_code:
        base_code = f"{source.plan_code}-COPY"[:64]
        candidate_code = base_code
        code_suffix = 2
        while (
            db.scalar(
                select(SubscriptionPlan).where(
                    func.lower(SubscriptionPlan.plan_code) == candidate_code.lower()
                )
            )
            is not None
        ):
            tag = f"-COPY-{code_suffix}"
            candidate_code = f"{source.plan_code[: 64 - len(tag)]}{tag}"
            code_suffix += 1

    max_order = db.scalar(select(func.max(SubscriptionPlan.display_order))) or 0

    copied = SubscriptionPlan(
        name=candidate_name,
        plan_code=candidate_code,
        description=source.description,
        target_type=source.target_type,
        pricing_model=source.pricing_model,
        billing_cycle=source.billing_cycle,
        currency=source.currency,
        base_amount=source.base_amount,
        monthly_sms_quota=source.monthly_sms_quota,
        monthly_email_quota=source.monthly_email_quota,
        sms_topup_per_unit_price=source.sms_topup_per_unit_price,
        email_topup_per_unit_price=source.email_topup_per_unit_price,
        trial_days=source.trial_days,
        setup_fee=source.setup_fee,
        max_clinics=source.max_clinics,
        max_doctors=source.max_doctors,
        features_json=_normalize_stored_features(source.features_json),
        custom_highlights_json=list(source.custom_highlights_json or []),
        is_recommended=False,
        display_order=int(max_order) + 1,
        status="inactive",
        created_by_id=ctx.user.id,
        updated_by_id=ctx.user.id,
    )
    ordered_source_tiers = sorted(
        source.patient_tiers, key=lambda t: (t.tier_order, t.min_patients)
    )
    for idx, t in enumerate(ordered_source_tiers):
        copied.patient_tiers.append(
            SubscriptionPlanPatientTier(
                tier_order=idx + 1,
                min_patients=t.min_patients,
                max_patients=t.max_patients,
                price_per_patient=t.price_per_patient,
            )
        )
    ordered_source_packs = sorted(
        source.topup_packs,
        key=lambda p: (0 if p.channel == "sms" else 1, p.pack_order, p.quantity),
    )
    pack_counters: dict[str, int] = {"sms": 0, "email": 0}
    for p in ordered_source_packs:
        pack_counters[p.channel] = pack_counters.get(p.channel, 0) + 1
        copied.topup_packs.append(
            SubscriptionPlanTopupPack(
                channel=p.channel,
                pack_order=pack_counters[p.channel],
                label=p.label,
                quantity=p.quantity,
                price=p.price,
            )
        )

    db.add(copied)
    db.flush()

    record_audit_log(
        db,
        action="SUBSCRIPTION_PLAN_DUPLICATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=f"Duplicated subscription plan '{source.name}' into '{copied.name}' (inactive draft).",
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    copied = _get_plan_or_404(db, str(copied.id))

    return {
        "plan": _serialize_plan(copied),
        "message": f"Duplicated '{source.name}' as '{copied.name}'.",
    }


@router.patch("/{plan_id}/status")
def update_plan_status(
    plan_id: str,
    payload: PlanStatusPayload,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    plan = _get_plan_or_404(db, plan_id)
    prev_status = plan.status

    if prev_status != payload.status:
        plan.status = payload.status
        plan.updated_by_id = ctx.user.id
        plan.updated_at = utcnow()
        record_audit_log(
            db,
            action="SUBSCRIPTION_PLAN_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Updated subscription plan '{plan.name}' status from '{prev_status}' to '{payload.status}'."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        plan = _get_plan_or_404(db, str(plan.id))

    return {
        "plan": _serialize_plan(plan),
        "message": (
            f"Plan '{plan.name}' is already {payload.status}."
            if prev_status == payload.status
            else f"Plan '{plan.name}' marked as {payload.status}."
        ),
    }
