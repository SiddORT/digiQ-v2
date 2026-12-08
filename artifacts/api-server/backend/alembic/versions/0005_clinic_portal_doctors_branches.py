"""Add clinic_sessions, clinic_branches, and clinic_doctors tables

Revision ID: 0005_clinic_portal_onboarding
Revises: 0004_clinic_registration
Create Date: 2026-12-08 11:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0005_clinic_portal_onboarding"
down_revision: Union[str, Sequence[str], None] = "0004_clinic_registration"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "clinic_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("clinic_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("session_token_hash", sa.String(length=128), nullable=False),
        sa.Column("csrf_token", sa.String(length=128), nullable=False),
        sa.Column("device_name", sa.String(length=160), nullable=False),
        sa.Column("browser", sa.String(length=120), nullable=False),
        sa.Column("operating_system", sa.String(length=120), nullable=False),
        sa.Column("ip_address", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("last_activity_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.CheckConstraint("status IN ('active', 'revoked', 'expired')", name="ck_clinic_sessions_status"),
        sa.ForeignKeyConstraint(["clinic_id"], ["clinic_registrations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_sessions_clinic_id", "clinic_sessions", ["clinic_id"])
    op.create_index("ix_clinic_sessions_session_token_hash", "clinic_sessions", ["session_token_hash"], unique=True)
    op.create_index("ix_clinic_sessions_expires_at", "clinic_sessions", ["expires_at"])
    op.create_index("ix_clinic_sessions_status", "clinic_sessions", ["status"])
    op.create_index("ix_clinic_sessions_clinic_status", "clinic_sessions", ["clinic_id", "status"])

    op.create_table(
        "clinic_branches",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("clinic_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_name", sa.String(length=160), nullable=False),
        sa.Column("branch_code", sa.String(length=64), nullable=True),
        sa.Column("phone", sa.String(length=24), nullable=True),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("pincode", sa.String(length=12), nullable=False),
        sa.Column("country", sa.String(length=80), nullable=False),
        sa.Column("state", sa.String(length=120), nullable=False),
        sa.Column("city", sa.String(length=120), nullable=False),
        sa.Column("address_line_1", sa.String(length=255), nullable=False),
        sa.Column("address_line_2", sa.String(length=255), nullable=True),
        sa.Column("is_primary", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("status IN ('active', 'inactive')", name="ck_clinic_branches_status"),
        sa.ForeignKeyConstraint(["clinic_id"], ["clinic_registrations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_branches_clinic_id", "clinic_branches", ["clinic_id"])
    op.create_index("ix_clinic_branches_status", "clinic_branches", ["status"])
    op.create_index("ix_clinic_branches_clinic_status", "clinic_branches", ["clinic_id", "status"])

    op.create_table(
        "clinic_doctors",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("clinic_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("full_name", sa.String(length=160), nullable=False),
        sa.Column("specialization", sa.String(length=120), nullable=False),
        sa.Column("qualification", sa.String(length=160), nullable=True),
        sa.Column("registration_number", sa.String(length=80), nullable=True),
        sa.Column("phone", sa.String(length=24), nullable=True),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("experience_years", sa.Integer(), nullable=True),
        sa.Column("consultation_fee", sa.Integer(), nullable=True),
        sa.Column("avg_consultation_minutes", sa.Integer(), nullable=True, server_default="15"),
        sa.Column("bio", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("status IN ('active', 'inactive')", name="ck_clinic_doctors_status"),
        sa.ForeignKeyConstraint(["clinic_id"], ["clinic_registrations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["clinic_branches.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_doctors_clinic_id", "clinic_doctors", ["clinic_id"])
    op.create_index("ix_clinic_doctors_branch_id", "clinic_doctors", ["branch_id"])
    op.create_index("ix_clinic_doctors_status", "clinic_doctors", ["status"])
    op.create_index("ix_clinic_doctors_clinic_status", "clinic_doctors", ["clinic_id", "status"])


def downgrade() -> None:
    op.drop_index("ix_clinic_doctors_clinic_status", table_name="clinic_doctors")
    op.drop_index("ix_clinic_doctors_status", table_name="clinic_doctors")
    op.drop_index("ix_clinic_doctors_branch_id", table_name="clinic_doctors")
    op.drop_index("ix_clinic_doctors_clinic_id", table_name="clinic_doctors")
    op.drop_table("clinic_doctors")

    op.drop_index("ix_clinic_branches_clinic_status", table_name="clinic_branches")
    op.drop_index("ix_clinic_branches_status", table_name="clinic_branches")
    op.drop_index("ix_clinic_branches_clinic_id", table_name="clinic_branches")
    op.drop_table("clinic_branches")

    op.drop_index("ix_clinic_sessions_clinic_status", table_name="clinic_sessions")
    op.drop_index("ix_clinic_sessions_status", table_name="clinic_sessions")
    op.drop_index("ix_clinic_sessions_expires_at", table_name="clinic_sessions")
    op.drop_index("ix_clinic_sessions_session_token_hash", table_name="clinic_sessions")
    op.drop_index("ix_clinic_sessions_clinic_id", table_name="clinic_sessions")
    op.drop_table("clinic_sessions")
