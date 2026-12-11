"""Add early_queue_start_buffer_minutes column to clinic_registrations.

Revision ID: 0036_clinic_early_start_buffer
Revises: 0035_queue_booking_patient_email
Create Date: 2026-12-11 09:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0036_clinic_early_start_buffer"
down_revision: Union[str, Sequence[str], None] = "0035_queue_booking_patient_email"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column(
            "early_queue_start_buffer_minutes",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("30"),
        ),
    )
    op.create_check_constraint(
        "ck_clinic_registrations_early_queue_start_buffer_minutes",
        "clinic_registrations",
        "early_queue_start_buffer_minutes >= 0 AND early_queue_start_buffer_minutes <= 120",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_clinic_registrations_early_queue_start_buffer_minutes",
        "clinic_registrations",
        type_="check",
    )
    op.drop_column("clinic_registrations", "early_queue_start_buffer_minutes")
