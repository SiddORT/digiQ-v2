"""Add fixed monthly quota pricing model, SMS/Email quotas, per-unit rates, and top-up packs

Revision ID: 0043_fixed_monthly_plans
Revises: 0042_clinic_free_trial
Create Date: 2026-12-14 09:30:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0043_fixed_monthly_plans"
down_revision: Union[str, Sequence[str], None] = "0042_clinic_free_trial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "subscription_plans",
        sa.Column(
            "pricing_model",
            sa.String(length=32),
            nullable=False,
            server_default="per_patient_tiered",
        ),
    )
    op.add_column(
        "subscription_plans",
        sa.Column("monthly_sms_quota", sa.Integer(), nullable=True),
    )
    op.add_column(
        "subscription_plans",
        sa.Column("monthly_email_quota", sa.Integer(), nullable=True),
    )
    op.add_column(
        "subscription_plans",
        sa.Column("sms_topup_per_unit_price", sa.Numeric(precision=10, scale=4), nullable=True),
    )
    op.add_column(
        "subscription_plans",
        sa.Column("email_topup_per_unit_price", sa.Numeric(precision=10, scale=4), nullable=True),
    )

    op.create_check_constraint(
        "ck_subscription_plans_pricing_model",
        "subscription_plans",
        "pricing_model IN ('per_patient_tiered', 'fixed_monthly_quota')",
    )
    op.create_check_constraint(
        "ck_subscription_plans_monthly_sms_quota",
        "subscription_plans",
        "monthly_sms_quota IS NULL OR monthly_sms_quota >= 0",
    )
    op.create_check_constraint(
        "ck_subscription_plans_monthly_email_quota",
        "subscription_plans",
        "monthly_email_quota IS NULL OR monthly_email_quota >= 0",
    )
    op.create_check_constraint(
        "ck_subscription_plans_sms_topup_rate",
        "subscription_plans",
        "sms_topup_per_unit_price IS NULL OR sms_topup_per_unit_price >= 0",
    )
    op.create_check_constraint(
        "ck_subscription_plans_email_topup_rate",
        "subscription_plans",
        "email_topup_per_unit_price IS NULL OR email_topup_per_unit_price >= 0",
    )
    op.create_index(
        "ix_subscription_plans_pricing_model",
        "subscription_plans",
        ["pricing_model"],
    )

    op.create_table(
        "subscription_plan_topup_packs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "plan_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("subscription_plans.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("pack_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("label", sa.String(length=80), nullable=True),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("price", sa.Numeric(precision=12, scale=2), nullable=False),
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
        sa.CheckConstraint("channel IN ('sms', 'email')", name="ck_plan_topup_packs_channel"),
        sa.CheckConstraint("quantity >= 1", name="ck_plan_topup_packs_quantity"),
        sa.CheckConstraint("price >= 0", name="ck_plan_topup_packs_price"),
    )
    op.create_index(
        "ix_subscription_plan_topup_packs_plan_id",
        "subscription_plan_topup_packs",
        ["plan_id"],
    )
    op.create_index(
        "ix_plan_topup_packs_plan_channel_order",
        "subscription_plan_topup_packs",
        ["plan_id", "channel", "pack_order"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_plan_topup_packs_plan_channel_order",
        table_name="subscription_plan_topup_packs",
    )
    op.drop_index(
        "ix_subscription_plan_topup_packs_plan_id",
        table_name="subscription_plan_topup_packs",
    )
    op.drop_table("subscription_plan_topup_packs")

    op.drop_index("ix_subscription_plans_pricing_model", table_name="subscription_plans")
    op.drop_constraint("ck_subscription_plans_email_topup_rate", "subscription_plans", type_="check")
    op.drop_constraint("ck_subscription_plans_sms_topup_rate", "subscription_plans", type_="check")
    op.drop_constraint("ck_subscription_plans_monthly_email_quota", "subscription_plans", type_="check")
    op.drop_constraint("ck_subscription_plans_monthly_sms_quota", "subscription_plans", type_="check")
    op.drop_constraint("ck_subscription_plans_pricing_model", "subscription_plans", type_="check")

    op.drop_column("subscription_plans", "email_topup_per_unit_price")
    op.drop_column("subscription_plans", "sms_topup_per_unit_price")
    op.drop_column("subscription_plans", "monthly_email_quota")
    op.drop_column("subscription_plans", "monthly_sms_quota")
    op.drop_column("subscription_plans", "pricing_model")
