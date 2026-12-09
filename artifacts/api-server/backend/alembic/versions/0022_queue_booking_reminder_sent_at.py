"""Add reminder_sent_at tracking to queue_bookings and activate appointment_reminder templates.

Revision ID: 0022_queue_booking_reminder
Revises: 0021_queue_booking_reschedule
Create Date: 2026-12-09 16:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0022_queue_booking_reminder"
down_revision: Union[str, Sequence[str], None] = "0021_queue_booking_reschedule"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "queue_bookings",
        sa.Column("reminder_sent_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_queue_bookings_due_reminder",
        "queue_bookings",
        ["booking_date", "status"],
        unique=False,
        postgresql_where=sa.text("reminder_sent_at IS NULL"),
    )
    op.execute(
        sa.text(
            "UPDATE communication_templates SET is_active = TRUE "
            "WHERE template_key = 'appointment_reminder' AND channel IN ('email', 'sms')"
        )
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE communication_templates SET is_active = FALSE "
            "WHERE template_key = 'appointment_reminder' AND channel IN ('email', 'sms')"
        )
    )
    op.drop_index("ix_queue_bookings_due_reminder", table_name="queue_bookings")
    op.drop_column("queue_bookings", "reminder_sent_at")
