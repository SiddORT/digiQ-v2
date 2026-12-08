"""Add queue sessions and token lifecycle fields

Revision ID: 0011_queue_sessions_lifecycle
Revises: 0010_patient_otp_bookings
Create Date: 2026-12-08 21:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0011_queue_sessions_lifecycle"
down_revision: Union[str, Sequence[str], None] = "0010_patient_otp_bookings"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "queue_bookings",
        sa.Column("consultation_started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("cancel_reason", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("is_overbooked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("overbook_reason", sa.String(length=255), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("miss_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("last_missed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("is_late", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("late_inserted_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        "queue_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "branch_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_branches.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "doctor_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_doctors.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "slot_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_doctor_slots.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("queue_date", sa.Date(), nullable=False),
        sa.Column("slot_start_time", sa.String(length=10), nullable=False),
        sa.Column("slot_end_time", sa.String(length=10), nullable=False),
        sa.Column("slot_label", sa.String(length=80), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("status_reason", sa.String(length=500), nullable=True),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stopped_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'paused', 'stopped', 'ended')",
            name="ck_queue_sessions_status",
        ),
    )
    op.create_index("ix_queue_sessions_clinic_id", "queue_sessions", ["clinic_id"], unique=False)
    op.create_index("ix_queue_sessions_branch_id", "queue_sessions", ["branch_id"], unique=False)
    op.create_index("ix_queue_sessions_doctor_id", "queue_sessions", ["doctor_id"], unique=False)
    op.create_index("ix_queue_sessions_slot_id", "queue_sessions", ["slot_id"], unique=False)
    op.create_index("ix_queue_sessions_queue_date", "queue_sessions", ["queue_date"], unique=False)
    op.create_index("ix_queue_sessions_status", "queue_sessions", ["status"], unique=False)
    op.create_index("ix_queue_sessions_created_at", "queue_sessions", ["created_at"], unique=False)
    op.create_index(
        "ix_queue_sessions_clinic_date_status",
        "queue_sessions",
        ["clinic_id", "queue_date", "status"],
        unique=False,
    )
    op.create_index(
        "uq_queue_sessions_slot_no_branch",
        "queue_sessions",
        ["doctor_id", "queue_date", "slot_start_time", "slot_end_time"],
        unique=True,
        postgresql_where=sa.text("branch_id IS NULL"),
    )
    op.create_index(
        "uq_queue_sessions_slot_with_branch",
        "queue_sessions",
        ["doctor_id", "branch_id", "queue_date", "slot_start_time", "slot_end_time"],
        unique=True,
        postgresql_where=sa.text("branch_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_queue_sessions_slot_with_branch", table_name="queue_sessions")
    op.drop_index("uq_queue_sessions_slot_no_branch", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_clinic_date_status", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_created_at", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_status", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_queue_date", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_slot_id", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_doctor_id", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_branch_id", table_name="queue_sessions")
    op.drop_index("ix_queue_sessions_clinic_id", table_name="queue_sessions")
    op.drop_table("queue_sessions")

    op.drop_column("queue_bookings", "late_inserted_at")
    op.drop_column("queue_bookings", "is_late")
    op.drop_column("queue_bookings", "last_missed_at")
    op.drop_column("queue_bookings", "miss_count")
    op.drop_column("queue_bookings", "overbook_reason")
    op.drop_column("queue_bookings", "is_overbooked")
    op.drop_column("queue_bookings", "cancel_reason")
    op.drop_column("queue_bookings", "consultation_started_at")
