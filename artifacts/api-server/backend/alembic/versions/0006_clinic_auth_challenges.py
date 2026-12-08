"""Add clinic_auth_challenges table for OTP login and password recovery

Revision ID: 0006_clinic_auth_challenges
Revises: 0005_clinic_auth_sessions
Create Date: 2026-12-08 12:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0006_clinic_auth_challenges"
down_revision: Union[str, Sequence[str], None] = "0005_clinic_auth_sessions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "clinic_auth_challenges",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("clinic_id", postgresql.UUID(as_uuid=True), nullable=False),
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
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(
            "purpose IN ('login_otp', 'password_reset_otp', 'password_reset_link')",
            name="ck_clinic_auth_challenges_purpose",
        ),
        sa.CheckConstraint(
            "channel IN ('sms', 'email')",
            name="ck_clinic_auth_challenges_channel",
        ),
        sa.ForeignKeyConstraint(["clinic_id"], ["clinic_registrations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_clinic_auth_challenges_clinic_id", "clinic_auth_challenges", ["clinic_id"])
    op.create_index("ix_clinic_auth_challenges_purpose", "clinic_auth_challenges", ["purpose"])
    op.create_index("ix_clinic_auth_challenges_destination", "clinic_auth_challenges", ["destination"])
    op.create_index("ix_clinic_auth_challenges_code_hash", "clinic_auth_challenges", ["code_hash"])
    op.create_index("ix_clinic_auth_challenges_token_hash", "clinic_auth_challenges", ["token_hash"], unique=True)
    op.create_index("ix_clinic_auth_challenges_expires_at", "clinic_auth_challenges", ["expires_at"])
    op.create_index("ix_clinic_auth_challenges_created_at", "clinic_auth_challenges", ["created_at"])
    op.create_index(
        "ix_clinic_auth_challenges_clinic_purpose_created",
        "clinic_auth_challenges",
        ["clinic_id", "purpose", "created_at"],
    )
    op.create_index(
        "ix_clinic_auth_challenges_dest_purpose_created",
        "clinic_auth_challenges",
        ["destination", "purpose", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_clinic_auth_challenges_dest_purpose_created", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_clinic_purpose_created", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_created_at", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_expires_at", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_token_hash", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_code_hash", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_destination", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_purpose", table_name="clinic_auth_challenges")
    op.drop_index("ix_clinic_auth_challenges_clinic_id", table_name="clinic_auth_challenges")
    op.drop_table("clinic_auth_challenges")
