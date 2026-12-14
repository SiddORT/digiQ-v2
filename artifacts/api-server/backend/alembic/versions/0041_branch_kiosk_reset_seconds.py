"""Add optional per-branch kiosk auto-reset wait time overrides to clinic_branches.

Revision ID: 0041_branch_kiosk_reset_seconds
Revises: 0040_clinic_kiosk_reset_seconds
Create Date: 2026-12-14 07:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0041_branch_kiosk_reset_seconds"
down_revision: Union[str, Sequence[str], None] = "0040_clinic_kiosk_reset_seconds"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_branches",
        sa.Column("kiosk_success_reset_seconds", sa.Integer(), nullable=True),
    )
    op.add_column(
        "clinic_branches",
        sa.Column("kiosk_error_reset_seconds", sa.Integer(), nullable=True),
    )
    op.create_check_constraint(
        "ck_clinic_branches_kiosk_success_reset_seconds",
        "clinic_branches",
        "kiosk_success_reset_seconds IS NULL OR (kiosk_success_reset_seconds >= 2 AND kiosk_success_reset_seconds <= 60)",
    )
    op.create_check_constraint(
        "ck_clinic_branches_kiosk_error_reset_seconds",
        "clinic_branches",
        "kiosk_error_reset_seconds IS NULL OR (kiosk_error_reset_seconds >= 2 AND kiosk_error_reset_seconds <= 60)",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_clinic_branches_kiosk_error_reset_seconds",
        "clinic_branches",
        type_="check",
    )
    op.drop_constraint(
        "ck_clinic_branches_kiosk_success_reset_seconds",
        "clinic_branches",
        type_="check",
    )
    op.drop_column("clinic_branches", "kiosk_error_reset_seconds")
    op.drop_column("clinic_branches", "kiosk_success_reset_seconds")
