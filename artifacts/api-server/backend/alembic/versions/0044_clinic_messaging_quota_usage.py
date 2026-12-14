"""Add clinic plan assignment, monthly SMS/Email quota usage counters, and top-up credit balances

Revision ID: 0044_clinic_messaging_quota
Revises: 0043_fixed_monthly_plans
Create Date: 2026-12-14 10:30:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0044_clinic_messaging_quota"
down_revision: Union[str, Sequence[str], None] = "0043_fixed_monthly_plans"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column(
            "subscription_plan_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("subscription_plans.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("plan_assigned_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_clinic_registrations_subscription_plan_id",
        "clinic_registrations",
        ["subscription_plan_id"],
    )

    op.add_column(
        "communication_logs",
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index(
        "ix_communication_logs_clinic_id",
        "communication_logs",
        ["clinic_id"],
    )

    op.create_table(
        "clinic_monthly_messaging_usage",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("usage_month", sa.String(length=7), nullable=False),
        sa.Column("sms_sent_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("email_sent_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("sms_warning_alert_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sms_exceeded_alert_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("email_warning_alert_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("email_exceeded_alert_sent_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.CheckConstraint("sms_sent_count >= 0", name="ck_clinic_monthly_usage_sms_sent"),
        sa.CheckConstraint("email_sent_count >= 0", name="ck_clinic_monthly_usage_email_sent"),
        sa.UniqueConstraint(
            "clinic_id",
            "usage_month",
            name="uq_clinic_monthly_messaging_usage_clinic_month",
        ),
    )
    op.create_index(
        "ix_clinic_monthly_messaging_usage_clinic_id",
        "clinic_monthly_messaging_usage",
        ["clinic_id"],
    )
    op.create_index(
        "ix_clinic_monthly_usage_month",
        "clinic_monthly_messaging_usage",
        ["usage_month"],
    )

    op.create_table(
        "clinic_messaging_topup_credits",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("usage_month", sa.String(length=7), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("amount", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column(
            "topup_pack_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("subscription_plan_topup_packs.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("label", sa.String(length=120), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "credited_by_admin_id",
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
        sa.CheckConstraint("channel IN ('sms', 'email')", name="ck_clinic_topup_credits_channel"),
        sa.CheckConstraint("quantity >= 1", name="ck_clinic_topup_credits_quantity"),
        sa.CheckConstraint("amount IS NULL OR amount >= 0", name="ck_clinic_topup_credits_amount"),
    )
    op.create_index(
        "ix_clinic_messaging_topup_credits_clinic_id",
        "clinic_messaging_topup_credits",
        ["clinic_id"],
    )
    op.create_index(
        "ix_clinic_messaging_topup_credits_usage_month",
        "clinic_messaging_topup_credits",
        ["usage_month"],
    )
    op.create_index(
        "ix_clinic_messaging_topup_credits_created_at",
        "clinic_messaging_topup_credits",
        ["created_at"],
    )
    op.create_index(
        "ix_clinic_topup_credits_clinic_month_channel",
        "clinic_messaging_topup_credits",
        ["clinic_id", "usage_month", "channel"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_clinic_topup_credits_clinic_month_channel",
        table_name="clinic_messaging_topup_credits",
    )
    op.drop_index(
        "ix_clinic_messaging_topup_credits_created_at",
        table_name="clinic_messaging_topup_credits",
    )
    op.drop_index(
        "ix_clinic_messaging_topup_credits_usage_month",
        table_name="clinic_messaging_topup_credits",
    )
    op.drop_index(
        "ix_clinic_messaging_topup_credits_clinic_id",
        table_name="clinic_messaging_topup_credits",
    )
    op.drop_table("clinic_messaging_topup_credits")

    op.drop_index("ix_clinic_monthly_usage_month", table_name="clinic_monthly_messaging_usage")
    op.drop_index(
        "ix_clinic_monthly_messaging_usage_clinic_id",
        table_name="clinic_monthly_messaging_usage",
    )
    op.drop_table("clinic_monthly_messaging_usage")

    op.drop_index("ix_communication_logs_clinic_id", table_name="communication_logs")
    op.drop_column("communication_logs", "clinic_id")

    op.drop_index(
        "ix_clinic_registrations_subscription_plan_id",
        table_name="clinic_registrations",
    )
    op.drop_column("clinic_registrations", "plan_assigned_at")
    op.drop_column("clinic_registrations", "subscription_plan_id")
