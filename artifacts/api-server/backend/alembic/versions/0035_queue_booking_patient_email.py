"""Add optional patient_email column to queue_bookings.

Revision ID: 0035_queue_booking_patient_email
Revises: 0034_split_plan_comm_channels
Create Date: 2026-12-10 22:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0035_queue_booking_patient_email"
down_revision: Union[str, Sequence[str], None] = "0034_split_plan_comm_channels"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "queue_bookings",
        sa.Column("patient_email", sa.String(length=255), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("queue_bookings", "patient_email")
