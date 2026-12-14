"""Add 30-day clinic free trial fields and milestone alert dispatch tracking.

Revision ID: 0042_clinic_free_trial
Revises: 0041_branch_kiosk_reset_seconds
Create Date: 2026-12-14 09:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0042_clinic_free_trial"
down_revision: Union[str, Sequence[str], None] = "0041_branch_kiosk_reset_seconds"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column("trial_started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("trial_ends_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("trial_status", sa.String(length=24), nullable=True),
    )
    op.create_check_constraint(
        "ck_clinic_registrations_trial_status",
        "clinic_registrations",
        "trial_status IS NULL OR trial_status IN ('active', 'expired', 'converted')",
    )
    op.create_index(
        "ix_clinic_registrations_trial_ends_at",
        "clinic_registrations",
        ["trial_ends_at"],
    )
    op.create_index(
        "ix_clinic_registrations_trial_status",
        "clinic_registrations",
        ["trial_status"],
    )

    op.create_table(
        "clinic_trial_milestone_dispatches",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=False,
        ),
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
            name="ck_clinic_trial_milestone_dispatches_days",
        ),
        sa.UniqueConstraint(
            "clinic_id",
            "milestone_days",
            name="uq_clinic_trial_milestone_dispatches_clinic_days",
        ),
    )
    op.create_index(
        "ix_clinic_trial_milestone_dispatches_clinic_id",
        "clinic_trial_milestone_dispatches",
        ["clinic_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_clinic_trial_milestone_dispatches_clinic_id",
        table_name="clinic_trial_milestone_dispatches",
    )
    op.drop_table("clinic_trial_milestone_dispatches")

    op.drop_index(
        "ix_clinic_registrations_trial_status",
        table_name="clinic_registrations",
    )
    op.drop_index(
        "ix_clinic_registrations_trial_ends_at",
        table_name="clinic_registrations",
    )
    op.drop_constraint(
        "ck_clinic_registrations_trial_status",
        "clinic_registrations",
        type_="check",
    )
    op.drop_column("clinic_registrations", "trial_status")
    op.drop_column("clinic_registrations", "trial_ends_at")
    op.drop_column("clinic_registrations", "trial_started_at")
