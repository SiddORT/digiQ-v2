"""Add free_plan pricing model and seed built-in 30-day Free Plan in subscription_plans

Revision ID: 0051_free_plan_catalog
Revises: 0050_support_ticket_attachments
Create Date: 2026-12-15 10:00:00.000000
"""

from typing import Sequence, Union
import json
import uuid

from alembic import op
import sqlalchemy as sa

revision: str = "0051_free_plan_catalog"
down_revision: Union[str, Sequence[str], None] = "0050_support_ticket_attachments"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

FREE_PLAN_SEED = {
    "name": "Free Plan",
    "plan_code": "DIGIQ-FREE",
    "description": (
        "Built-in 30-day Free Trial automatically assigned to every newly registered clinic — "
        "includes core OPD queue, QR slot booking, Doctor & Patient Portals, and email alerts "
        "for 1 clinic and 1 doctor."
    ),
    "target_type": "individual",
    "pricing_model": "free_plan",
    "billing_cycle": "monthly",
    "currency": "INR",
    "base_amount": 0.00,
    "trial_days": 30,
    "setup_fee": 0.00,
    "max_clinics": 1,
    "max_doctors": 1,
    "features": [
        "queue_token_management",
        "online_qr_booking",
        "doctor_portal_scheduling",
        "patient_portal",
        "email_notifications",
    ],
    "custom_highlights": [
        "Auto-assigned on clinic registration",
        "Limited to 1 clinic/branch and 1 doctor",
        "Patient booking locks after 30 days until upgraded",
    ],
    "is_recommended": False,
    "display_order": 0,
    "status": "active",
}


def upgrade() -> None:
    op.drop_constraint(
        "ck_subscription_plans_pricing_model",
        "subscription_plans",
        type_="check",
    )
    op.create_check_constraint(
        "ck_subscription_plans_pricing_model",
        "subscription_plans",
        "pricing_model IN ('free_plan', 'per_patient_tiered', 'fixed_monthly_quota')",
    )

    conn = op.get_bind()
    existing_id = conn.execute(
        sa.text(
            """
            SELECT id FROM subscription_plans
            WHERE pricing_model = 'free_plan'
               OR UPPER(COALESCE(plan_code, '')) = 'DIGIQ-FREE'
               OR LOWER(name) = 'free plan'
            LIMIT 1
            """
        )
    ).scalar()

    if existing_id is None:
        conn.execute(
            sa.text(
                """
                INSERT INTO subscription_plans (
                    id,
                    name,
                    plan_code,
                    description,
                    target_type,
                    pricing_model,
                    billing_cycle,
                    currency,
                    base_amount,
                    monthly_sms_quota,
                    monthly_email_quota,
                    sms_topup_per_unit_price,
                    email_topup_per_unit_price,
                    trial_days,
                    setup_fee,
                    max_clinics,
                    max_doctors,
                    features_json,
                    custom_highlights_json,
                    is_recommended,
                    display_order,
                    status
                ) VALUES (
                    :id,
                    :name,
                    :plan_code,
                    :description,
                    :target_type,
                    :pricing_model,
                    :billing_cycle,
                    :currency,
                    :base_amount,
                    NULL,
                    NULL,
                    NULL,
                    NULL,
                    :trial_days,
                    :setup_fee,
                    :max_clinics,
                    :max_doctors,
                    CAST(:features_json AS jsonb),
                    CAST(:custom_highlights_json AS jsonb),
                    :is_recommended,
                    :display_order,
                    :status
                )
                """
            ),
            {
                "id": uuid.uuid4(),
                "name": FREE_PLAN_SEED["name"],
                "plan_code": FREE_PLAN_SEED["plan_code"],
                "description": FREE_PLAN_SEED["description"],
                "target_type": FREE_PLAN_SEED["target_type"],
                "pricing_model": FREE_PLAN_SEED["pricing_model"],
                "billing_cycle": FREE_PLAN_SEED["billing_cycle"],
                "currency": FREE_PLAN_SEED["currency"],
                "base_amount": FREE_PLAN_SEED["base_amount"],
                "trial_days": FREE_PLAN_SEED["trial_days"],
                "setup_fee": FREE_PLAN_SEED["setup_fee"],
                "max_clinics": FREE_PLAN_SEED["max_clinics"],
                "max_doctors": FREE_PLAN_SEED["max_doctors"],
                "features_json": json.dumps(FREE_PLAN_SEED["features"]),
                "custom_highlights_json": json.dumps(FREE_PLAN_SEED["custom_highlights"]),
                "is_recommended": FREE_PLAN_SEED["is_recommended"],
                "display_order": FREE_PLAN_SEED["display_order"],
                "status": FREE_PLAN_SEED["status"],
            },
        )


def downgrade() -> None:
    op.execute(
        sa.text("DELETE FROM subscription_plans WHERE pricing_model = 'free_plan'")
    )
    op.drop_constraint(
        "ck_subscription_plans_pricing_model",
        "subscription_plans",
        type_="check",
    )
    op.create_check_constraint(
        "ck_subscription_plans_pricing_model",
        "subscription_plans",
        "pricing_model IN ('per_patient_tiered', 'fixed_monthly_quota')",
    )
