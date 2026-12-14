"""Add kiosk auto-reset wait time columns to clinic_registrations.

Revision ID: 0040_clinic_kiosk_reset_seconds
Revises: 0039_token_check_in_qr
Create Date: 2026-12-14 06:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0040_clinic_kiosk_reset_seconds"
down_revision: Union[str, Sequence[str], None] = "0039_token_check_in_qr"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column(
            "kiosk_success_reset_seconds",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("8"),
        ),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column(
            "kiosk_error_reset_seconds",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("6"),
        ),
    )
    op.create_check_constraint(
        "ck_clinic_registrations_kiosk_success_reset_seconds",
        "clinic_registrations",
        "kiosk_success_reset_seconds >= 2 AND kiosk_success_reset_seconds <= 60",
    )
    op.create_check_constraint(
        "ck_clinic_registrations_kiosk_error_reset_seconds",
        "clinic_registrations",
        "kiosk_error_reset_seconds >= 2 AND kiosk_error_reset_seconds <= 60",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_clinic_registrations_kiosk_error_reset_seconds",
        "clinic_registrations",
        type_="check",
    )
    op.drop_constraint(
        "ck_clinic_registrations_kiosk_success_reset_seconds",
        "clinic_registrations",
        type_="check",
    )
    op.drop_column("clinic_registrations", "kiosk_error_reset_seconds")
    op.drop_column("clinic_registrations", "kiosk_success_reset_seconds")
