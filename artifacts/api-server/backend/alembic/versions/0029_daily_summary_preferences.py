"""Add per-recipient daily summary email opt-out and preferred IST hour columns.

Revision ID: 0029_daily_summary_preferences
Revises: 0028_daily_summary_dispatches
Create Date: 2026-12-10 16:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0029_daily_summary_preferences"
down_revision: Union[str, Sequence[str], None] = "0028_daily_summary_dispatches"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column(
            "daily_summary_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("daily_summary_hour_ist", sa.Integer(), nullable=True),
    )
    op.create_check_constraint(
        "ck_clinic_registrations_daily_summary_hour_ist",
        "clinic_registrations",
        "daily_summary_hour_ist IS NULL OR (daily_summary_hour_ist >= 0 AND daily_summary_hour_ist <= 23)",
    )

    op.add_column(
        "clinic_branches",
        sa.Column(
            "daily_summary_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )
    op.add_column(
        "clinic_branches",
        sa.Column("daily_summary_hour_ist", sa.Integer(), nullable=True),
    )
    op.create_check_constraint(
        "ck_clinic_branches_daily_summary_hour_ist",
        "clinic_branches",
        "daily_summary_hour_ist IS NULL OR (daily_summary_hour_ist >= 0 AND daily_summary_hour_ist <= 23)",
    )

    op.add_column(
        "doctor_accounts",
        sa.Column(
            "daily_summary_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )
    op.add_column(
        "doctor_accounts",
        sa.Column("daily_summary_hour_ist", sa.Integer(), nullable=True),
    )
    op.create_check_constraint(
        "ck_doctor_accounts_daily_summary_hour_ist",
        "doctor_accounts",
        "daily_summary_hour_ist IS NULL OR (daily_summary_hour_ist >= 0 AND daily_summary_hour_ist <= 23)",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_doctor_accounts_daily_summary_hour_ist",
        "doctor_accounts",
        type_="check",
    )
    op.drop_column("doctor_accounts", "daily_summary_hour_ist")
    op.drop_column("doctor_accounts", "daily_summary_enabled")

    op.drop_constraint(
        "ck_clinic_branches_daily_summary_hour_ist",
        "clinic_branches",
        type_="check",
    )
    op.drop_column("clinic_branches", "daily_summary_hour_ist")
    op.drop_column("clinic_branches", "daily_summary_enabled")

    op.drop_constraint(
        "ck_clinic_registrations_daily_summary_hour_ist",
        "clinic_registrations",
        type_="check",
    )
    op.drop_column("clinic_registrations", "daily_summary_hour_ist")
    op.drop_column("clinic_registrations", "daily_summary_enabled")
