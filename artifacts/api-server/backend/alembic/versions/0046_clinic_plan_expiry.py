"""Add plan_started_at and plan_expires_at columns to clinic_registrations

Revision ID: 0046_clinic_plan_expiry
Revises: 0045_support_ticket_metadata
Create Date: 2026-12-14 14:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


revision: str = "0046_clinic_plan_expiry"
down_revision: Union[str, Sequence[str], None] = "0045_support_ticket_metadata"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column("plan_started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("plan_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_clinic_registrations_plan_expires_at",
        "clinic_registrations",
        ["plan_expires_at"],
    )

    # Backfill existing clinics that already have an assigned subscription plan
    op.execute(
        """
        UPDATE clinic_registrations AS cr
        SET
            plan_started_at = COALESCE(cr.plan_assigned_at, cr.created_at, now()),
            plan_expires_at = CASE sp.billing_cycle
                WHEN 'yearly' THEN COALESCE(cr.plan_assigned_at, cr.created_at, now()) + interval '1 year'
                WHEN 'quarterly' THEN COALESCE(cr.plan_assigned_at, cr.created_at, now()) + interval '3 months'
                ELSE COALESCE(cr.plan_assigned_at, cr.created_at, now()) + interval '1 month'
            END
        FROM subscription_plans AS sp
        WHERE cr.subscription_plan_id = sp.id
          AND cr.plan_started_at IS NULL
        """
    )


def downgrade() -> None:
    op.drop_index("ix_clinic_registrations_plan_expires_at", table_name="clinic_registrations")
    op.drop_column("clinic_registrations", "plan_expires_at")
    op.drop_column("clinic_registrations", "plan_started_at")
