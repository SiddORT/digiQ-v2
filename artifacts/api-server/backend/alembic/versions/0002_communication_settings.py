"""Add communication_channel_settings table for SMS, WABA, and SMTP

Revision ID: 0002_communication_settings
Revises: 0001_initial_superadmin_auth
Create Date: 2026-12-08 07:10:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0002_communication_settings"
down_revision: Union[str, Sequence[str], None] = "0001_initial_superadmin_auth"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "communication_channel_settings",
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("config_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("secret_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("updated_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint("channel IN ('sms', 'waba', 'smtp')", name="ck_comm_channel_settings_channel"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["admin_users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("channel"),
    )


def downgrade() -> None:
    op.drop_table("communication_channel_settings")
