"""Add clinic_registrations and clinic_registration_otp_challenges tables

Revision ID: 0004_clinic_registration
Revises: 0004_communication_logs
Create Date: 2026-12-08 10:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0004_clinic_registration"
down_revision: Union[str, Sequence[str], None] = "0004_communication_logs"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "clinic_registrations",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("phone", sa.String(length=24), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("clinic_name", sa.String(length=180), nullable=False),
        sa.Column("slug", sa.String(length=160), nullable=False),
        sa.Column("clinic_type", sa.String(length=24), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("pincode", sa.String(length=12), nullable=True),
        sa.Column("country", sa.String(length=80), nullable=True),
        sa.Column("state", sa.String(length=120), nullable=True),
        sa.Column("city", sa.String(length=120), nullable=True),
        sa.Column("address_line_1", sa.String(length=255), nullable=True),
        sa.Column("address_line_2", sa.String(length=255), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("phone_verified_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("clinic_type IN ('individual', 'group')", name="ck_clinic_registrations_type"),
        sa.CheckConstraint("status IN ('active', 'pending', 'suspended')", name="ck_clinic_registrations_status"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_registrations_phone", "clinic_registrations", ["phone"], unique=True)
    op.create_index("ix_clinic_registrations_email", "clinic_registrations", ["email"], unique=True)
    op.create_index("ix_clinic_registrations_slug", "clinic_registrations", ["slug"], unique=True)

    op.create_table(
        "clinic_registration_otp_challenges",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("phone", sa.String(length=24), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=True),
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
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_registration_otp_challenges_phone", "clinic_registration_otp_challenges", ["phone"])
    op.create_index("ix_clinic_registration_otp_challenges_email", "clinic_registration_otp_challenges", ["email"])
    op.create_index("ix_clinic_registration_otp_challenges_expires_at", "clinic_registration_otp_challenges", ["expires_at"])
    op.create_index(
        "ix_clinic_registration_otp_challenges_verification_token_hash",
        "clinic_registration_otp_challenges",
        ["verification_token_hash"],
        unique=True,
    )
    op.create_index("ix_clinic_registration_otp_challenges_created_at", "clinic_registration_otp_challenges", ["created_at"])
    op.create_index(
        "ix_clinic_reg_otp_phone_created",
        "clinic_registration_otp_challenges",
        ["phone", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_clinic_reg_otp_phone_created", table_name="clinic_registration_otp_challenges")
    op.drop_index("ix_clinic_registration_otp_challenges_created_at", table_name="clinic_registration_otp_challenges")
    op.drop_index("ix_clinic_registration_otp_challenges_verification_token_hash", table_name="clinic_registration_otp_challenges")
    op.drop_index("ix_clinic_registration_otp_challenges_expires_at", table_name="clinic_registration_otp_challenges")
    op.drop_index("ix_clinic_registration_otp_challenges_email", table_name="clinic_registration_otp_challenges")
    op.drop_index("ix_clinic_registration_otp_challenges_phone", table_name="clinic_registration_otp_challenges")
    op.drop_table("clinic_registration_otp_challenges")

    op.drop_index("ix_clinic_registrations_slug", table_name="clinic_registrations")
    op.drop_index("ix_clinic_registrations_email", table_name="clinic_registrations")
    op.drop_index("ix_clinic_registrations_phone", table_name="clinic_registrations")
    op.drop_table("clinic_registrations")
