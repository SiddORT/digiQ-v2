"""Add doctor_accounts, doctor_sessions, doctor_auth_challenges, and clinic_doctors portal linking

Revision ID: 0014_doctor_portal_auth
Revises: 0013_support_tickets
Create Date: 2026-12-09 10:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0014_doctor_portal_auth"
down_revision: Union[str, Sequence[str], None] = "0013_support_tickets"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Create doctor_accounts table
    op.create_table(
        "doctor_accounts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("phone", sa.String(length=24), nullable=False),
        sa.Column("full_name", sa.String(length=160), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("password_hash", sa.Text(), nullable=True),
        sa.Column("phone_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="pending"),
        sa.Column("failed_login_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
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
            "status IN ('pending', 'active', 'suspended')",
            name="ck_doctor_accounts_status",
        ),
    )
    op.create_index("ix_doctor_accounts_phone", "doctor_accounts", ["phone"], unique=True)
    op.create_index("ix_doctor_accounts_email", "doctor_accounts", ["email"])
    op.create_index("ix_doctor_accounts_status", "doctor_accounts", ["status"])

    # 2. Create doctor_sessions table
    op.create_table(
        "doctor_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "doctor_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("doctor_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("session_token_hash", sa.String(length=128), nullable=False),
        sa.Column("csrf_token", sa.String(length=128), nullable=False),
        sa.Column("device_name", sa.String(length=160), nullable=False),
        sa.Column("browser", sa.String(length=120), nullable=False),
        sa.Column("operating_system", sa.String(length=120), nullable=False),
        sa.Column("ip_address", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "last_activity_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.CheckConstraint(
            "status IN ('active', 'revoked', 'expired')",
            name="ck_doctor_sessions_status",
        ),
    )
    op.create_index("ix_doctor_sessions_doctor_account_id", "doctor_sessions", ["doctor_account_id"])
    op.create_index("ix_doctor_sessions_session_token_hash", "doctor_sessions", ["session_token_hash"], unique=True)
    op.create_index("ix_doctor_sessions_expires_at", "doctor_sessions", ["expires_at"])
    op.create_index("ix_doctor_sessions_status", "doctor_sessions", ["status"])
    op.create_index(
        "ix_doctor_sessions_account_status",
        "doctor_sessions",
        ["doctor_account_id", "status"],
    )

    # 3. Create doctor_auth_challenges table
    op.create_table(
        "doctor_auth_challenges",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "doctor_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("doctor_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "clinic_doctor_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_doctors.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("purpose", sa.String(length=32), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("destination", sa.String(length=255), nullable=False),
        sa.Column("code_hash", sa.String(length=128), nullable=True),
        sa.Column("token_hash", sa.String(length=128), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "purpose IN ('invite_setup', 'invite_otp', 'password_reset_otp')",
            name="ck_doctor_auth_challenges_purpose",
        ),
        sa.CheckConstraint(
            "channel IN ('link', 'sms', 'email')",
            name="ck_doctor_auth_challenges_channel",
        ),
    )
    op.create_index("ix_doctor_auth_challenges_doctor_account_id", "doctor_auth_challenges", ["doctor_account_id"])
    op.create_index("ix_doctor_auth_challenges_clinic_doctor_id", "doctor_auth_challenges", ["clinic_doctor_id"])
    op.create_index("ix_doctor_auth_challenges_purpose", "doctor_auth_challenges", ["purpose"])
    op.create_index("ix_doctor_auth_challenges_destination", "doctor_auth_challenges", ["destination"])
    op.create_index("ix_doctor_auth_challenges_code_hash", "doctor_auth_challenges", ["code_hash"])
    op.create_index("ix_doctor_auth_challenges_token_hash", "doctor_auth_challenges", ["token_hash"], unique=True)
    op.create_index("ix_doctor_auth_challenges_expires_at", "doctor_auth_challenges", ["expires_at"])
    op.create_index("ix_doctor_auth_challenges_created_at", "doctor_auth_challenges", ["created_at"])
    op.create_index(
        "ix_doctor_auth_challenges_account_purpose_created",
        "doctor_auth_challenges",
        ["doctor_account_id", "purpose", "created_at"],
    )
    op.create_index(
        "ix_doctor_auth_challenges_dest_purpose_created",
        "doctor_auth_challenges",
        ["destination", "purpose", "created_at"],
    )

    # 4. Extend clinic_doctors with doctor_account_id & portal link status
    op.add_column(
        "clinic_doctors",
        sa.Column(
            "doctor_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("doctor_accounts.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "clinic_doctors",
        sa.Column(
            "portal_link_status",
            sa.String(length=32),
            nullable=False,
            server_default="not_invited",
        ),
    )
    op.add_column(
        "clinic_doctors",
        sa.Column("invited_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "clinic_doctors",
        sa.Column("invite_responded_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_clinic_doctors_portal_link_status",
        "clinic_doctors",
        "portal_link_status IN ('not_invited', 'invite_sent', 'pending_acceptance', 'accepted', 'declined')",
    )
    op.create_index("ix_clinic_doctors_doctor_account_id", "clinic_doctors", ["doctor_account_id"])
    op.create_index("ix_clinic_doctors_portal_link_status", "clinic_doctors", ["portal_link_status"])
    op.create_index(
        "ix_clinic_doctors_account_link_status",
        "clinic_doctors",
        ["doctor_account_id", "portal_link_status"],
    )

    # 5. Allow 'doctor' owner_type in communication_logs
    op.drop_constraint("ck_comm_logs_owner_type", "communication_logs", type_="check")
    op.create_check_constraint(
        "ck_comm_logs_owner_type",
        "communication_logs",
        "owner_type IN ('clinic', 'patient', 'doctor', 'admin')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_comm_logs_owner_type", "communication_logs", type_="check")
    op.create_check_constraint(
        "ck_comm_logs_owner_type",
        "communication_logs",
        "owner_type IN ('clinic', 'patient', 'admin')",
    )

    op.drop_index("ix_clinic_doctors_account_link_status", table_name="clinic_doctors")
    op.drop_index("ix_clinic_doctors_portal_link_status", table_name="clinic_doctors")
    op.drop_index("ix_clinic_doctors_doctor_account_id", table_name="clinic_doctors")
    op.drop_constraint("ck_clinic_doctors_portal_link_status", "clinic_doctors", type_="check")
    op.drop_column("clinic_doctors", "invite_responded_at")
    op.drop_column("clinic_doctors", "invited_at")
    op.drop_column("clinic_doctors", "portal_link_status")
    op.drop_column("clinic_doctors", "doctor_account_id")

    op.drop_table("doctor_auth_challenges")
    op.drop_table("doctor_sessions")
    op.drop_table("doctor_accounts")
