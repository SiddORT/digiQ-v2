"""Add communication_templates table for Email and SMS templates

Revision ID: 0003_communication_templates
Revises: 0002_communication_settings
Create Date: 2026-12-08 08:45:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0003_communication_templates"
down_revision: Union[str, Sequence[str], None] = "0002_communication_settings"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "communication_templates",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("template_key", sa.String(length=80), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("subject", sa.String(length=255), nullable=True),
        sa.Column("body", sa.Text(), nullable=False, server_default=""),
        sa.Column("dlt_template_id", sa.String(length=128), nullable=True),
        sa.Column("variables_json", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint("channel IN ('email', 'sms')", name="ck_comm_templates_channel"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["admin_users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_communication_templates_channel", "communication_templates", ["channel"])
    op.create_index("ix_communication_templates_template_key", "communication_templates", ["template_key"])
    op.create_index(
        "uq_comm_templates_channel_key",
        "communication_templates",
        ["channel", "template_key"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_comm_templates_channel_key", table_name="communication_templates")
    op.drop_index("ix_communication_templates_template_key", table_name="communication_templates")
    op.drop_index("ix_communication_templates_channel", table_name="communication_templates")
    op.drop_table("communication_templates")
