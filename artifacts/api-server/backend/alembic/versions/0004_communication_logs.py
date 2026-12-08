"""Add communication_logs table for outbound SMS and Email tracking

Revision ID: 0004_communication_logs
Revises: 0003_communication_templates
Create Date: 2026-12-08 09:20:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0004_communication_logs"
down_revision: Union[str, Sequence[str], None] = "0003_communication_templates"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "communication_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("recipient", sa.String(length=255), nullable=False),
        sa.Column("owner_name", sa.String(length=160), nullable=False),
        sa.Column("owner_type", sa.String(length=32), nullable=False),
        sa.Column("template_key", sa.String(length=80), nullable=True),
        sa.Column("subject", sa.String(length=255), nullable=True),
        sa.Column("message_preview", sa.Text(), nullable=True),
        sa.Column("provider", sa.String(length=64), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="sent"),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("gateway_response", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("channel IN ('sms', 'email')", name="ck_comm_logs_channel"),
        sa.CheckConstraint("owner_type IN ('clinic', 'patient', 'admin')", name="ck_comm_logs_owner_type"),
        sa.CheckConstraint("status IN ('sent', 'failed', 'queued')", name="ck_comm_logs_status"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_communication_logs_channel", "communication_logs", ["channel"])
    op.create_index("ix_communication_logs_recipient", "communication_logs", ["recipient"])
    op.create_index("ix_communication_logs_owner_name", "communication_logs", ["owner_name"])
    op.create_index("ix_communication_logs_owner_type", "communication_logs", ["owner_type"])
    op.create_index("ix_communication_logs_template_key", "communication_logs", ["template_key"])
    op.create_index("ix_communication_logs_status", "communication_logs", ["status"])
    op.create_index("ix_communication_logs_created_at", "communication_logs", ["created_at"])
    op.create_index("ix_comm_logs_channel_created", "communication_logs", ["channel", "created_at"])
    op.create_index("ix_comm_logs_owner_type_created", "communication_logs", ["owner_type", "created_at"])
    op.create_index("ix_comm_logs_status_created", "communication_logs", ["status", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_comm_logs_status_created", table_name="communication_logs")
    op.drop_index("ix_comm_logs_owner_type_created", table_name="communication_logs")
    op.drop_index("ix_comm_logs_channel_created", table_name="communication_logs")
    op.drop_index("ix_communication_logs_created_at", table_name="communication_logs")
    op.drop_index("ix_communication_logs_status", table_name="communication_logs")
    op.drop_index("ix_communication_logs_template_key", table_name="communication_logs")
    op.drop_index("ix_communication_logs_owner_type", table_name="communication_logs")
    op.drop_index("ix_communication_logs_owner_name", table_name="communication_logs")
    op.drop_index("ix_communication_logs_recipient", table_name="communication_logs")
    op.drop_index("ix_communication_logs_channel", table_name="communication_logs")
    op.drop_table("communication_logs")
