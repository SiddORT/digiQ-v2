"""Add clinic paid plan expiry milestone alert dispatch tracking.

Revision ID: 0047_plan_expiry_dispatches
Revises: 0046_clinic_plan_expiry
Create Date: 2026-12-14 16:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0047_plan_expiry_dispatches"
down_revision: Union[str, Sequence[str], None] = "0046_clinic_plan_expiry"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "clinic_plan_expiry_milestone_dispatches",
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
        sa.Column("plan_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("milestone_days", sa.Integer(), nullable=False),
        sa.Column("clinic_in_app_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("clinic_email_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("admin_in_app_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("admin_email_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "milestone_days IN (5, 3, 1)",
            name="ck_clinic_plan_expiry_dispatches_days",
        ),
        sa.UniqueConstraint(
            "clinic_id",
            "plan_expires_at",
            "milestone_days",
            name="uq_clinic_plan_expiry_dispatches_clinic_cycle_days",
        ),
    )
    op.create_index(
        "ix_clinic_plan_expiry_dispatches_clinic_id",
        "clinic_plan_expiry_milestone_dispatches",
        ["clinic_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_clinic_plan_expiry_dispatches_clinic_id",
        table_name="clinic_plan_expiry_milestone_dispatches",
    )
    op.drop_table("clinic_plan_expiry_milestone_dispatches")
