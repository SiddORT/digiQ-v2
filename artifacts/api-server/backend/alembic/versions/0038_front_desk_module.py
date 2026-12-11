"""Add per-clinic Front Desk users, doctor assignments, and sessions tables.

Revision ID: 0038_front_desk_module
Revises: 0037_merge_0036_heads
Create Date: 2026-12-11 13:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0038_front_desk_module"
down_revision: Union[str, Sequence[str], None] = "0037_merge_0036_heads"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "front_desk_users",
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
        sa.Column("display_name", sa.String(length=160), nullable=False),
        sa.Column("username", sa.String(length=64), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("failed_login_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("status IN ('active', 'inactive')", name="ck_front_desk_users_status"),
    )
    op.create_index("ix_front_desk_users_clinic_id", "front_desk_users", ["clinic_id"])
    op.create_index("ix_front_desk_users_branch_id", "front_desk_users", ["branch_id"])
    op.create_index("ix_front_desk_users_username", "front_desk_users", ["username"], unique=True)
    op.create_index("ix_front_desk_users_clinic_status", "front_desk_users", ["clinic_id", "status"])

    op.create_table(
        "front_desk_doctor_assignments",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "front_desk_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("front_desk_users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "doctor_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_doctors.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint(
            "front_desk_user_id",
            "doctor_id",
            name="uq_front_desk_doctor_assignments_user_doctor",
        ),
    )
    op.create_index(
        "ix_front_desk_doctor_assignments_front_desk_user_id",
        "front_desk_doctor_assignments",
        ["front_desk_user_id"],
    )
    op.create_index(
        "ix_front_desk_doctor_assignments_doctor_id",
        "front_desk_doctor_assignments",
        ["doctor_id"],
    )

    op.create_table(
        "front_desk_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "front_desk_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("front_desk_users.id", ondelete="CASCADE"),
            nullable=False,
        ),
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
        sa.CheckConstraint("status IN ('active', 'revoked', 'expired')", name="ck_front_desk_sessions_status"),
    )
    op.create_index(
        "ix_front_desk_sessions_front_desk_user_id",
        "front_desk_sessions",
        ["front_desk_user_id"],
    )
    op.create_index(
        "ix_front_desk_sessions_session_token_hash",
        "front_desk_sessions",
        ["session_token_hash"],
        unique=True,
    )
    op.create_index("ix_front_desk_sessions_expires_at", "front_desk_sessions", ["expires_at"])
    op.create_index("ix_front_desk_sessions_status", "front_desk_sessions", ["status"])
    op.create_index(
        "ix_front_desk_sessions_user_status",
        "front_desk_sessions",
        ["front_desk_user_id", "status"],
    )


def downgrade() -> None:
    op.drop_table("front_desk_sessions")
    op.drop_table("front_desk_doctor_assignments")
    op.drop_table("front_desk_users")
