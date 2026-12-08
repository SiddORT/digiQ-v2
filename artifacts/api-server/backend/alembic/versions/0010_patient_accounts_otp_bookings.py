"""Add patient accounts, patient sessions, OTP challenges, and queue bookings

Revision ID: 0010_patient_otp_bookings
Revises: 0009_group_mapping_branch_login
Create Date: 2026-12-08 20:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0010_patient_otp_bookings"
down_revision: Union[str, Sequence[str], None] = "0009_group_mapping_branch_login"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "patient_accounts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("phone", sa.String(length=24), nullable=False),
        sa.Column("full_name", sa.String(length=160), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("gender", sa.String(length=24), nullable=True),
        sa.Column("age", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("status IN ('active', 'suspended')", name="ck_patient_accounts_status"),
    )
    op.create_index("ix_patient_accounts_phone", "patient_accounts", ["phone"], unique=True)
    op.create_index("ix_patient_accounts_email", "patient_accounts", ["email"], unique=False)
    op.create_index("ix_patient_accounts_status", "patient_accounts", ["status"], unique=False)

    op.create_table(
        "patient_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "patient_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("patient_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token_hash", sa.String(length=128), nullable=False),
        sa.Column("csrf_token", sa.String(length=128), nullable=False),
        sa.Column("remember_me", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("device_name", sa.String(length=120), nullable=True),
        sa.Column("browser", sa.String(length=120), nullable=True),
        sa.Column("operating_system", sa.String(length=120), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_patient_sessions_patient_id", "patient_sessions", ["patient_id"], unique=False)
    op.create_index("ix_patient_sessions_token_hash", "patient_sessions", ["token_hash"], unique=True)
    op.create_index("ix_patient_sessions_expires_at", "patient_sessions", ["expires_at"], unique=False)
    op.create_index("ix_patient_sessions_revoked_at", "patient_sessions", ["revoked_at"], unique=False)

    op.create_table(
        "patient_otp_challenges",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("purpose", sa.String(length=32), nullable=False),
        sa.Column("phone", sa.String(length=24), nullable=False),
        sa.Column("otp_hash", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempt_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verification_token_hash", sa.String(length=128), nullable=True),
        sa.Column("verification_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(
            "purpose IN ('patient_login', 'guest_booking')",
            name="ck_patient_otp_challenges_purpose",
        ),
    )
    op.create_index("ix_patient_otp_challenges_purpose", "patient_otp_challenges", ["purpose"], unique=False)
    op.create_index("ix_patient_otp_challenges_phone", "patient_otp_challenges", ["phone"], unique=False)
    op.create_index("ix_patient_otp_challenges_expires_at", "patient_otp_challenges", ["expires_at"], unique=False)
    op.create_index(
        "ix_patient_otp_challenges_verification_token_hash",
        "patient_otp_challenges",
        ["verification_token_hash"],
        unique=True,
    )
    op.create_index("ix_patient_otp_challenges_created_at", "patient_otp_challenges", ["created_at"], unique=False)
    op.create_index(
        "ix_patient_otp_phone_purpose_created",
        "patient_otp_challenges",
        ["phone", "purpose", "created_at"],
        unique=False,
    )

    op.create_table(
        "queue_bookings",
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
            sa.ForeignKey("clinic_branches.id", ondelete="SET NULL"),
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
        sa.Column(
            "patient_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("patient_accounts.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("booking_date", sa.Date(), nullable=False),
        sa.Column("slot_start_time", sa.String(length=10), nullable=False),
        sa.Column("slot_end_time", sa.String(length=10), nullable=False),
        sa.Column("slot_label", sa.String(length=80), nullable=True),
        sa.Column("token_number", sa.Integer(), nullable=False),
        sa.Column("token_code", sa.String(length=24), nullable=False),
        sa.Column("queue_position", sa.Integer(), nullable=False),
        sa.Column("booking_source", sa.String(length=32), nullable=False, server_default="qr_guest"),
        sa.Column("patient_name", sa.String(length=160), nullable=False),
        sa.Column("patient_phone", sa.String(length=24), nullable=False),
        sa.Column("patient_age", sa.Integer(), nullable=True),
        sa.Column("patient_gender", sa.String(length=24), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("avg_consultation_minutes", sa.Integer(), nullable=False, server_default="15"),
        sa.Column("tentative_time", sa.String(length=10), nullable=False),
        sa.Column("recommended_arrival_time", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="booked"),
        sa.Column("checked_in_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("called_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(
            "booking_source IN ('qr_guest', 'qr_patient', 'portal_guest', 'walk_in', 'phone')",
            name="ck_queue_bookings_source",
        ),
        sa.CheckConstraint(
            "status IN ('booked', 'checked_in', 'in_consultation', 'completed', 'missed', 'cancelled', 'no_show')",
            name="ck_queue_bookings_status",
        ),
    )
    op.create_index("ix_queue_bookings_clinic_id", "queue_bookings", ["clinic_id"], unique=False)
    op.create_index("ix_queue_bookings_branch_id", "queue_bookings", ["branch_id"], unique=False)
    op.create_index("ix_queue_bookings_doctor_id", "queue_bookings", ["doctor_id"], unique=False)
    op.create_index("ix_queue_bookings_slot_id", "queue_bookings", ["slot_id"], unique=False)
    op.create_index("ix_queue_bookings_patient_id", "queue_bookings", ["patient_id"], unique=False)
    op.create_index("ix_queue_bookings_booking_date", "queue_bookings", ["booking_date"], unique=False)
    op.create_index("ix_queue_bookings_patient_phone", "queue_bookings", ["patient_phone"], unique=False)
    op.create_index("ix_queue_bookings_status", "queue_bookings", ["status"], unique=False)
    op.create_index("ix_queue_bookings_created_at", "queue_bookings", ["created_at"], unique=False)
    op.create_index(
        "ix_queue_bookings_slot_lookup",
        "queue_bookings",
        ["doctor_id", "branch_id", "booking_date", "slot_start_time", "slot_end_time"],
        unique=False,
    )
    op.create_index(
        "ix_queue_bookings_clinic_date_status",
        "queue_bookings",
        ["clinic_id", "booking_date", "status"],
        unique=False,
    )
    op.create_index(
        "ix_queue_bookings_patient_date",
        "queue_bookings",
        ["patient_id", "booking_date"],
        unique=False,
    )
    op.create_index(
        "ix_queue_bookings_phone_date",
        "queue_bookings",
        ["patient_phone", "booking_date"],
        unique=False,
    )
    op.create_index(
        "uq_queue_bookings_token_no_branch",
        "queue_bookings",
        ["doctor_id", "booking_date", "slot_start_time", "token_number"],
        unique=True,
        postgresql_where=sa.text("branch_id IS NULL"),
    )
    op.create_index(
        "uq_queue_bookings_token_with_branch",
        "queue_bookings",
        ["doctor_id", "branch_id", "booking_date", "slot_start_time", "token_number"],
        unique=True,
        postgresql_where=sa.text("branch_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_queue_bookings_token_with_branch", table_name="queue_bookings")
    op.drop_index("uq_queue_bookings_token_no_branch", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_phone_date", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_patient_date", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_clinic_date_status", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_slot_lookup", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_created_at", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_status", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_patient_phone", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_booking_date", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_patient_id", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_slot_id", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_doctor_id", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_branch_id", table_name="queue_bookings")
    op.drop_index("ix_queue_bookings_clinic_id", table_name="queue_bookings")
    op.drop_table("queue_bookings")

    op.drop_index("ix_patient_otp_phone_purpose_created", table_name="patient_otp_challenges")
    op.drop_index("ix_patient_otp_challenges_created_at", table_name="patient_otp_challenges")
    op.drop_index("ix_patient_otp_challenges_verification_token_hash", table_name="patient_otp_challenges")
    op.drop_index("ix_patient_otp_challenges_expires_at", table_name="patient_otp_challenges")
    op.drop_index("ix_patient_otp_challenges_phone", table_name="patient_otp_challenges")
    op.drop_index("ix_patient_otp_challenges_purpose", table_name="patient_otp_challenges")
    op.drop_table("patient_otp_challenges")

    op.drop_index("ix_patient_sessions_revoked_at", table_name="patient_sessions")
    op.drop_index("ix_patient_sessions_expires_at", table_name="patient_sessions")
    op.drop_index("ix_patient_sessions_token_hash", table_name="patient_sessions")
    op.drop_index("ix_patient_sessions_patient_id", table_name="patient_sessions")
    op.drop_table("patient_sessions")

    op.drop_index("ix_patient_accounts_status", table_name="patient_accounts")
    op.drop_index("ix_patient_accounts_email", table_name="patient_accounts")
    op.drop_index("ix_patient_accounts_phone", table_name="patient_accounts")
    op.drop_table("patient_accounts")
