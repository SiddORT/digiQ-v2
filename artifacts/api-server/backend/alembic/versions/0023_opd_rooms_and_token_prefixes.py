"""Add clinic OPD rooms, slot/session/booking room links, and token prefix fields.

Revision ID: 0023_opd_rooms_token_prefixes
Revises: 0022_queue_booking_reminder
Create Date: 2026-12-09 18:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0023_opd_rooms_token_prefixes"
down_revision: Union[str, Sequence[str], None] = "0022_queue_booking_reminder"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Token prefix columns on clinic, branch, doctor
    op.add_column(
        "clinic_registrations",
        sa.Column("token_prefix", sa.String(length=12), nullable=True),
    )
    op.add_column(
        "clinic_branches",
        sa.Column("token_prefix", sa.String(length=12), nullable=True),
    )
    op.add_column(
        "clinic_doctors",
        sa.Column("token_prefix", sa.String(length=12), nullable=True),
    )

    # 2. OPD rooms table
    op.create_table(
        "clinic_opd_rooms",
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
        sa.Column("room_name", sa.String(length=80), nullable=False),
        sa.Column("room_code", sa.String(length=24), nullable=True),
        sa.Column("floor_or_wing", sa.String(length=80), nullable=True),
        sa.Column("notes", sa.String(length=255), nullable=True),
        sa.Column(
            "status",
            sa.String(length=32),
            nullable=False,
            server_default="active",
        ),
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
            "status IN ('active', 'inactive')",
            name="ck_clinic_opd_rooms_status",
        ),
    )
    op.create_index("ix_clinic_opd_rooms_clinic_id", "clinic_opd_rooms", ["clinic_id"])
    op.create_index("ix_clinic_opd_rooms_branch_id", "clinic_opd_rooms", ["branch_id"])
    op.create_index("ix_clinic_opd_rooms_status", "clinic_opd_rooms", ["status"])
    op.create_index(
        "ix_clinic_opd_rooms_clinic_status",
        "clinic_opd_rooms",
        ["clinic_id", "status"],
    )
    op.create_index(
        "ix_clinic_opd_rooms_clinic_branch_status",
        "clinic_opd_rooms",
        ["clinic_id", "branch_id", "status"],
    )

    # 3. Link slots, queue sessions, and queue bookings to rooms
    op.add_column(
        "clinic_doctor_slots",
        sa.Column(
            "room_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_opd_rooms.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_clinic_doctor_slots_room_id", "clinic_doctor_slots", ["room_id"])

    op.add_column(
        "queue_sessions",
        sa.Column(
            "room_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_opd_rooms.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_queue_sessions_room_id", "queue_sessions", ["room_id"])

    op.add_column(
        "queue_bookings",
        sa.Column(
            "room_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_opd_rooms.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "queue_bookings",
        sa.Column("room_name", sa.String(length=80), nullable=True),
    )
    op.create_index("ix_queue_bookings_room_id", "queue_bookings", ["room_id"])


def downgrade() -> None:
    op.drop_index("ix_queue_bookings_room_id", table_name="queue_bookings")
    op.drop_column("queue_bookings", "room_name")
    op.drop_column("queue_bookings", "room_id")

    op.drop_index("ix_queue_sessions_room_id", table_name="queue_sessions")
    op.drop_column("queue_sessions", "room_id")

    op.drop_index("ix_clinic_doctor_slots_room_id", table_name="clinic_doctor_slots")
    op.drop_column("clinic_doctor_slots", "room_id")

    op.drop_index("ix_clinic_opd_rooms_clinic_branch_status", table_name="clinic_opd_rooms")
    op.drop_index("ix_clinic_opd_rooms_clinic_status", table_name="clinic_opd_rooms")
    op.drop_index("ix_clinic_opd_rooms_status", table_name="clinic_opd_rooms")
    op.drop_index("ix_clinic_opd_rooms_branch_id", table_name="clinic_opd_rooms")
    op.drop_index("ix_clinic_opd_rooms_clinic_id", table_name="clinic_opd_rooms")
    op.drop_table("clinic_opd_rooms")

    op.drop_column("clinic_doctors", "token_prefix")
    op.drop_column("clinic_branches", "token_prefix")
    op.drop_column("clinic_registrations", "token_prefix")
