"""Add subscription_plans and subscription_plan_patient_tiers tables with starter plans

Revision ID: 0014_subscription_plans
Revises: 0014_doctor_portal_auth
Create Date: 2026-12-09 10:00:00.000000
"""

from typing import Sequence, Union
import json
import uuid
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0014_subscription_plans"
down_revision: Union[str, Sequence[str], None] = "0014_doctor_portal_auth"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


STARTER_PLANS = [
    {
        "name": "Individual Starter",
        "plan_code": "DIGIQ-IND-START",
        "description": "Designed for single-location clinics getting started with digital OPD queues, QR token booking, and patient notifications.",
        "target_type": "individual",
        "billing_cycle": "monthly",
        "currency": "INR",
        "base_amount": 999.00,
        "trial_days": 14,
        "setup_fee": 0.00,
        "max_clinics": 1,
        "max_doctors": 3,
        "features": [
            "queue_token_management",
            "online_qr_booking",
            "doctor_portal_scheduling",
            "patient_portal",
            "email_notifications",
        ],
        "custom_highlights": [
            "Single clinic reception counter & QR poster",
            "Live token tracking for patients",
        ],
        "is_recommended": False,
        "display_order": 1,
        "status": "active",
        "tiers": [
            {"min_patients": 1, "max_patients": 100, "price_per_patient": 3.00},
            {"min_patients": 101, "max_patients": 500, "price_per_patient": 2.50},
            {"min_patients": 501, "max_patients": None, "price_per_patient": 2.00},
        ],
    },
    {
        "name": "Clinic Growth",
        "plan_code": "DIGIQ-CLN-GROW",
        "description": "Built for busy clinics and expanding multi-branch practices needing SMS/WhatsApp reminders, analytics exports, and higher doctor capacity.",
        "target_type": "both",
        "billing_cycle": "monthly",
        "currency": "INR",
        "base_amount": 2499.00,
        "trial_days": 14,
        "setup_fee": 1500.00,
        "max_clinics": 5,
        "max_doctors": 15,
        "features": [
            "queue_token_management",
            "online_qr_booking",
            "doctor_portal_scheduling",
            "multi_branch_management",
            "patient_portal",
            "sms_whatsapp_notifications",
            "email_notifications",
            "analytics_reports_export",
        ],
        "custom_highlights": [
            "Automated SMS & WhatsApp arrival alerts",
            "Cross-branch doctor scheduling & reports",
        ],
        "is_recommended": True,
        "display_order": 2,
        "status": "active",
        "tiers": [
            {"min_patients": 1, "max_patients": 100, "price_per_patient": 2.50},
            {"min_patients": 101, "max_patients": 500, "price_per_patient": 2.00},
            {"min_patients": 501, "max_patients": None, "price_per_patient": 1.50},
        ],
    },
    {
        "name": "Group Enterprise",
        "plan_code": "DIGIQ-GRP-ENT",
        "description": "Full-scale annual subscription for hospital chains and clinic groups with unlimited branches, unlimited doctors, and priority support.",
        "target_type": "group",
        "billing_cycle": "yearly",
        "currency": "INR",
        "base_amount": 59999.00,
        "trial_days": 30,
        "setup_fee": 5000.00,
        "max_clinics": None,
        "max_doctors": None,
        "features": [
            "queue_token_management",
            "online_qr_booking",
            "doctor_portal_scheduling",
            "multi_branch_management",
            "patient_portal",
            "sms_whatsapp_notifications",
            "email_notifications",
            "analytics_reports_export",
            "priority_support",
        ],
        "custom_highlights": [
            "Dedicated onboarding & SLA escalation",
            "Unlimited branches, doctors & group dashboards",
        ],
        "is_recommended": False,
        "display_order": 3,
        "status": "active",
        "tiers": [
            {"min_patients": 1, "max_patients": 500, "price_per_patient": 1.75},
            {"min_patients": 501, "max_patients": 2000, "price_per_patient": 1.25},
            {"min_patients": 2001, "max_patients": None, "price_per_patient": 0.90},
        ],
    },
]


def upgrade() -> None:
    op.create_table(
        "subscription_plans",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("plan_code", sa.String(length=64), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("target_type", sa.String(length=24), nullable=False),
        sa.Column("billing_cycle", sa.String(length=24), nullable=False, server_default="monthly"),
        sa.Column("currency", sa.String(length=8), nullable=False, server_default="INR"),
        sa.Column("base_amount", sa.Numeric(precision=12, scale=2), nullable=False, server_default="0"),
        sa.Column("trial_days", sa.Integer(), nullable=True),
        sa.Column("setup_fee", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("max_clinics", sa.Integer(), nullable=True),
        sa.Column("max_doctors", sa.Integer(), nullable=True),
        sa.Column(
            "features_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "custom_highlights_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("is_recommended", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("display_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="active"),
        sa.Column(
            "created_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "updated_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "target_type IN ('individual', 'group', 'both')",
            name="ck_subscription_plans_target_type",
        ),
        sa.CheckConstraint(
            "billing_cycle IN ('monthly', 'quarterly', 'yearly')",
            name="ck_subscription_plans_billing_cycle",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'inactive')",
            name="ck_subscription_plans_status",
        ),
        sa.CheckConstraint("base_amount >= 0", name="ck_subscription_plans_base_amount"),
        sa.CheckConstraint(
            "trial_days IS NULL OR trial_days >= 0",
            name="ck_subscription_plans_trial_days",
        ),
        sa.CheckConstraint(
            "setup_fee IS NULL OR setup_fee >= 0",
            name="ck_subscription_plans_setup_fee",
        ),
        sa.CheckConstraint(
            "max_clinics IS NULL OR max_clinics >= 1",
            name="ck_subscription_plans_max_clinics",
        ),
        sa.CheckConstraint(
            "max_doctors IS NULL OR max_doctors >= 1",
            name="ck_subscription_plans_max_doctors",
        ),
        sa.UniqueConstraint("name", name="uq_subscription_plans_name"),
        sa.UniqueConstraint("plan_code", name="uq_subscription_plans_plan_code"),
    )
    op.create_index("ix_subscription_plans_name", "subscription_plans", ["name"], unique=True)
    op.create_index("ix_subscription_plans_plan_code", "subscription_plans", ["plan_code"], unique=True)
    op.create_index("ix_subscription_plans_target_type", "subscription_plans", ["target_type"])
    op.create_index("ix_subscription_plans_billing_cycle", "subscription_plans", ["billing_cycle"])
    op.create_index("ix_subscription_plans_display_order", "subscription_plans", ["display_order"])
    op.create_index("ix_subscription_plans_status", "subscription_plans", ["status"])
    op.create_index(
        "ix_subscription_plans_status_order",
        "subscription_plans",
        ["status", "display_order"],
    )
    op.create_index(
        "ix_subscription_plans_target_billing",
        "subscription_plans",
        ["target_type", "billing_cycle"],
    )

    op.create_table(
        "subscription_plan_patient_tiers",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "plan_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("subscription_plans.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tier_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("min_patients", sa.Integer(), nullable=False),
        sa.Column("max_patients", sa.Integer(), nullable=True),
        sa.Column("price_per_patient", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint("min_patients >= 1", name="ck_plan_tiers_min_patients"),
        sa.CheckConstraint(
            "max_patients IS NULL OR max_patients >= min_patients",
            name="ck_plan_tiers_max_patients",
        ),
        sa.CheckConstraint("price_per_patient >= 0", name="ck_plan_tiers_price_per_patient"),
    )
    op.create_index(
        "ix_subscription_plan_patient_tiers_plan_id",
        "subscription_plan_patient_tiers",
        ["plan_id"],
    )
    op.create_index(
        "ix_plan_tiers_plan_order",
        "subscription_plan_patient_tiers",
        ["plan_id", "tier_order"],
    )

    # Seed realistic starter DigiQ plans when table is empty
    conn = op.get_bind()
    existing_count = conn.execute(sa.text("SELECT COUNT(*) FROM subscription_plans")).scalar() or 0
    if existing_count == 0:
        for plan in STARTER_PLANS:
            plan_id = uuid.uuid4()
            conn.execute(
                sa.text(
                    """
                    INSERT INTO subscription_plans (
                        id, name, plan_code, description, target_type, billing_cycle,
                        currency, base_amount, trial_days, setup_fee, max_clinics, max_doctors,
                        features_json, custom_highlights_json, is_recommended, display_order, status
                    ) VALUES (
                        :id, :name, :plan_code, :description, :target_type, :billing_cycle,
                        :currency, :base_amount, :trial_days, :setup_fee, :max_clinics, :max_doctors,
                        CAST(:features_json AS jsonb), CAST(:custom_highlights_json AS jsonb),
                        :is_recommended, :display_order, :status
                    )
                    """
                ),
                {
                    "id": plan_id,
                    "name": plan["name"],
                    "plan_code": plan["plan_code"],
                    "description": plan["description"],
                    "target_type": plan["target_type"],
                    "billing_cycle": plan["billing_cycle"],
                    "currency": plan["currency"],
                    "base_amount": plan["base_amount"],
                    "trial_days": plan["trial_days"],
                    "setup_fee": plan["setup_fee"],
                    "max_clinics": plan["max_clinics"],
                    "max_doctors": plan["max_doctors"],
                    "features_json": json.dumps(plan["features"]),
                    "custom_highlights_json": json.dumps(plan["custom_highlights"]),
                    "is_recommended": plan["is_recommended"],
                    "display_order": plan["display_order"],
                    "status": plan["status"],
                },
            )
            for idx, tier in enumerate(plan["tiers"]):
                conn.execute(
                    sa.text(
                        """
                        INSERT INTO subscription_plan_patient_tiers (
                            id, plan_id, tier_order, min_patients, max_patients, price_per_patient
                        ) VALUES (
                            :id, :plan_id, :tier_order, :min_patients, :max_patients, :price_per_patient
                        )
                        """
                    ),
                    {
                        "id": uuid.uuid4(),
                        "plan_id": plan_id,
                        "tier_order": idx + 1,
                        "min_patients": tier["min_patients"],
                        "max_patients": tier["max_patients"],
                        "price_per_patient": tier["price_per_patient"],
                    },
                )


def downgrade() -> None:
    op.drop_index("ix_plan_tiers_plan_order", table_name="subscription_plan_patient_tiers")
    op.drop_index(
        "ix_subscription_plan_patient_tiers_plan_id",
        table_name="subscription_plan_patient_tiers",
    )
    op.drop_table("subscription_plan_patient_tiers")

    op.drop_index("ix_subscription_plans_target_billing", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_status_order", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_status", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_display_order", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_billing_cycle", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_target_type", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_plan_code", table_name="subscription_plans")
    op.drop_index("ix_subscription_plans_name", table_name="subscription_plans")
    op.drop_table("subscription_plans")
