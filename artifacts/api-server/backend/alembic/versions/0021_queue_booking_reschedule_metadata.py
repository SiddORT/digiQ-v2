"""Add reschedule metadata columns to queue_bookings.

Revision ID: 0021_queue_booking_reschedule
Revises: 0020_doctor_pw_reset_otp_email, 0020_website_enquiries
Create Date: 2026-12-09 14:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0021_queue_booking_reschedule"
down_revision: Union[str, Sequence[str], None] = (
    "0020_doctor_pw_reset_otp_email",
    "0020_website_enquiries",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "queue_bookings",
        sa.Column("rescheduled_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column(
            "reschedule_count",
            sa.Integer(),
            nullable=False,
            server_default="0",
        ),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("previous_schedule_summary", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("reschedule_reason", sa.String(length=255), nullable=True),
    )
    op.execute(
        sa.text(
            "UPDATE communication_templates SET is_active = TRUE "
            "WHERE template_key = 'appointment_rescheduled' AND channel IN ('email', 'sms')"
        )
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE communication_templates SET is_active = FALSE "
            "WHERE template_key = 'appointment_rescheduled' AND channel IN ('email', 'sms')"
        )
    )
    op.drop_column("queue_bookings", "reschedule_reason")
    op.drop_column("queue_bookings", "previous_schedule_summary")
    op.drop_column("queue_bookings", "reschedule_count")
    op.drop_column("queue_bookings", "rescheduled_at")
