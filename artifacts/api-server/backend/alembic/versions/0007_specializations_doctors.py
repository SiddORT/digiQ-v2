"""Add doctor_specializations master table and extend clinic_doctors for admin management

Revision ID: 0007_specializations_doctors
Revises: 0006_clinic_auth_challenges
Create Date: 2026-12-08 14:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0007_specializations_doctors"
down_revision: Union[str, Sequence[str], None] = "0006_clinic_auth_challenges"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "doctor_specializations",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("status IN ('active', 'inactive')", name="ck_doctor_specializations_status"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", name="uq_doctor_specializations_name"),
    )
    op.create_index("ix_doctor_specializations_name", "doctor_specializations", ["name"], unique=True)
    op.create_index("ix_doctor_specializations_status", "doctor_specializations", ["status"])
    op.create_index("ix_doctor_specializations_status_name", "doctor_specializations", ["status", "name"])

    op.alter_column(
        "clinic_doctors",
        "clinic_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=True,
    )
    op.add_column("clinic_doctors", sa.Column("specialization_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column(
        "clinic_doctors",
        sa.Column("phone_country_code", sa.String(length=12), nullable=True, server_default="+91"),
    )
    op.add_column(
        "clinic_doctors",
        sa.Column("clinic_days", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.add_column("clinic_doctors", sa.Column("clinic_start_time", sa.String(length=10), nullable=True))
    op.add_column("clinic_doctors", sa.Column("clinic_end_time", sa.String(length=10), nullable=True))

    op.create_foreign_key(
        "fk_clinic_doctors_specialization_id",
        "clinic_doctors",
        "doctor_specializations",
        ["specialization_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("ix_clinic_doctors_specialization_id", "clinic_doctors", ["specialization_id"])


def downgrade() -> None:
    op.drop_index("ix_clinic_doctors_specialization_id", table_name="clinic_doctors")
    op.drop_constraint("fk_clinic_doctors_specialization_id", "clinic_doctors", type_="foreignkey")
    op.drop_column("clinic_doctors", "clinic_end_time")
    op.drop_column("clinic_doctors", "clinic_start_time")
    op.drop_column("clinic_doctors", "clinic_days")
    op.drop_column("clinic_doctors", "phone_country_code")
    op.drop_column("clinic_doctors", "specialization_id")
    op.alter_column(
        "clinic_doctors",
        "clinic_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=False,
    )

    op.drop_index("ix_doctor_specializations_status_name", table_name="doctor_specializations")
    op.drop_index("ix_doctor_specializations_status", table_name="doctor_specializations")
    op.drop_index("ix_doctor_specializations_name", table_name="doctor_specializations")
    op.drop_table("doctor_specializations")
