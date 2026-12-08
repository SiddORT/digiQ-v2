"""Add clinic_doctor_slots and clinic_doctor_unavailabilities tables

Revision ID: 0008_doctor_slots_unavailability
Revises: 0007_specializations_doctors
Create Date: 2026-12-08 16:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0008_doctor_slots_unavailability"
down_revision: Union[str, Sequence[str], None] = "0007_specializations_doctors"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "clinic_doctor_slots",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("doctor_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("day_of_week", sa.String(length=10), nullable=False),
        sa.Column("start_time", sa.String(length=10), nullable=False),
        sa.Column("end_time", sa.String(length=10), nullable=False),
        sa.Column("label", sa.String(length=80), nullable=True),
        sa.Column("display_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(
            "day_of_week IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')",
            name="ck_clinic_doctor_slots_day_of_week",
        ),
        sa.ForeignKeyConstraint(["doctor_id"], ["clinic_doctors.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_doctor_slots_doctor_id", "clinic_doctor_slots", ["doctor_id"])
    op.create_index(
        "ix_clinic_doctor_slots_doctor_day_start",
        "clinic_doctor_slots",
        ["doctor_id", "day_of_week", "start_time"],
    )

    op.create_table(
        "clinic_doctor_unavailabilities",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("doctor_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("unavailable_date", sa.Date(), nullable=False),
        sa.Column("slot_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("slot_start_time", sa.String(length=10), nullable=True),
        sa.Column("slot_end_time", sa.String(length=10), nullable=True),
        sa.Column("slot_label", sa.String(length=80), nullable=True),
        sa.Column("is_full_day", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("reason", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.ForeignKeyConstraint(["doctor_id"], ["clinic_doctors.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["slot_id"], ["clinic_doctor_slots.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_clinic_doctor_unavailabilities_doctor_id",
        "clinic_doctor_unavailabilities",
        ["doctor_id"],
    )
    op.create_index(
        "ix_clinic_doctor_unavailabilities_slot_id",
        "clinic_doctor_unavailabilities",
        ["slot_id"],
    )
    op.create_index(
        "ix_clinic_doctor_unavailabilities_doctor_date",
        "clinic_doctor_unavailabilities",
        ["doctor_id", "unavailable_date"],
    )


def downgrade() -> None:
    op.drop_index("ix_clinic_doctor_unavailabilities_doctor_date", table_name="clinic_doctor_unavailabilities")
    op.drop_index("ix_clinic_doctor_unavailabilities_slot_id", table_name="clinic_doctor_unavailabilities")
    op.drop_index("ix_clinic_doctor_unavailabilities_doctor_id", table_name="clinic_doctor_unavailabilities")
    op.drop_table("clinic_doctor_unavailabilities")

    op.drop_index("ix_clinic_doctor_slots_doctor_day_start", table_name="clinic_doctor_slots")
    op.drop_index("ix_clinic_doctor_slots_doctor_id", table_name="clinic_doctor_slots")
    op.drop_table("clinic_doctor_slots")
