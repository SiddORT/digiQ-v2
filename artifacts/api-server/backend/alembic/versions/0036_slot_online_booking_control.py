"""Add per-slot online booking controls to doctor slots and queue sessions.

Revision ID: 0036_slot_online_booking_control
Revises: 0035_queue_booking_patient_email
Create Date: 2026-12-11 10:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0036_slot_online_booking_control"
down_revision: Union[str, Sequence[str], None] = "0035_queue_booking_patient_email"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_doctor_slots",
        sa.Column(
            "online_booking_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
    )
    op.add_column(
        "queue_sessions",
        sa.Column("online_booking_enabled_override", sa.Boolean(), nullable=True),
    )
    op.add_column(
        "queue_sessions",
        sa.Column("online_booking_closed_reason", sa.String(length=500), nullable=True),
    )
    op.add_column(
        "queue_sessions",
        sa.Column("online_booking_updated_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("queue_sessions", "online_booking_updated_at")
    op.drop_column("queue_sessions", "online_booking_closed_reason")
    op.drop_column("queue_sessions", "online_booking_enabled_override")
    op.drop_column("clinic_doctor_slots", "online_booking_enabled")
