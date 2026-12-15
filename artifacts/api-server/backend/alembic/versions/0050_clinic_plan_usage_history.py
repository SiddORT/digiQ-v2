"""Add clinic_plan_usage_history table for archiving SMS/Email usage on plan changes.

Revision ID: 0050_clinic_plan_usage_history
Revises: 0049_support_ticket_clinic_read
Create Date: 2026-12-15 12:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0050_clinic_plan_usage_history"
down_revision: Union[str, Sequence[str], None] = "0049_support_ticket_clinic_read"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "clinic_plan_usage_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "subscription_plan_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("subscription_plans.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("plan_name", sa.String(length=160), nullable=False),
        sa.Column("plan_code", sa.String(length=64), nullable=True),
        sa.Column("pricing_model", sa.String(length=32), nullable=True),
        sa.Column(
            "is_free_trial",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column("usage_month", sa.String(length=7), nullable=False),
        sa.Column("period_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "period_ended_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("sms_used", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("email_used", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("sms_quota", sa.Integer(), nullable=True),
        sa.Column("email_quota", sa.Integer(), nullable=True),
        sa.Column("transition_reason", sa.String(length=32), nullable=False),
        sa.Column(
            "changed_by_admin_id",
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
        sa.CheckConstraint("sms_used >= 0", name="ck_clinic_plan_usage_history_sms_used"),
        sa.CheckConstraint("email_used >= 0", name="ck_clinic_plan_usage_history_email_used"),
        sa.CheckConstraint(
            "transition_reason IN ('trial_converted', 'plan_changed', 'plan_renewed', 'plan_removed')",
            name="ck_clinic_plan_usage_history_reason",
        ),
    )
    op.create_index(
        "ix_clinic_plan_usage_history_clinic_id",
        "clinic_plan_usage_history",
        ["clinic_id"],
    )
    op.create_index(
        "ix_clinic_plan_usage_history_usage_month",
        "clinic_plan_usage_history",
        ["usage_month"],
    )
    op.create_index(
        "ix_clinic_plan_usage_history_created_at",
        "clinic_plan_usage_history",
        ["created_at"],
    )
    op.create_index(
        "ix_clinic_plan_usage_history_clinic_created",
        "clinic_plan_usage_history",
        ["clinic_id", "created_at"],
    )
    op.create_index(
        "ix_clinic_plan_usage_history_clinic_month",
        "clinic_plan_usage_history",
        ["clinic_id", "usage_month"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_clinic_plan_usage_history_clinic_month",
        table_name="clinic_plan_usage_history",
    )
    op.drop_index(
        "ix_clinic_plan_usage_history_clinic_created",
        table_name="clinic_plan_usage_history",
    )
    op.drop_index(
        "ix_clinic_plan_usage_history_created_at",
        table_name="clinic_plan_usage_history",
    )
    op.drop_index(
        "ix_clinic_plan_usage_history_usage_month",
        table_name="clinic_plan_usage_history",
    )
    op.drop_index(
        "ix_clinic_plan_usage_history_clinic_id",
        table_name="clinic_plan_usage_history",
    )
    op.drop_table("clinic_plan_usage_history")
