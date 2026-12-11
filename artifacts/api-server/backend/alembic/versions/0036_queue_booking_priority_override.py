"""Add priority override audit columns to queue_bookings.

Revision ID: 0036_priority_override
Revises: 0035_queue_booking_patient_email
Create Date: 2026-12-11 10:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0036_priority_override"
down_revision: Union[str, Sequence[str], None] = "0035_queue_booking_patient_email"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "queue_bookings",
        sa.Column(
            "is_priority_override",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("priority_override_reason", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("priority_override_by", sa.String(length=160), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("priority_override_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("queue_bookings", "priority_override_at")
    op.drop_column("queue_bookings", "priority_override_by")
    op.drop_column("queue_bookings", "priority_override_reason")
    op.drop_column("queue_bookings", "is_priority_override")
