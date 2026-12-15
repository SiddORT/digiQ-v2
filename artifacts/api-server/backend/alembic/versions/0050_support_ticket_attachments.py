"""Add support_ticket_attachments table for ticket creation and reply attachments.

Revision ID: 0050_support_ticket_attachments
Revises: 0049_support_ticket_clinic_read
Create Date: 2026-12-15 10:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0050_support_ticket_attachments"
down_revision: Union[str, Sequence[str], None] = "0049_support_ticket_clinic_read"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "support_ticket_attachments",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "ticket_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("support_tickets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "reply_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("support_ticket_replies.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("file_name", sa.String(length=255), nullable=False),
        sa.Column("content_type", sa.String(length=128), nullable=False),
        sa.Column("file_size", sa.Integer(), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index(
        "ix_support_ticket_attachments_ticket_id",
        "support_ticket_attachments",
        ["ticket_id"],
    )
    op.create_index(
        "ix_support_ticket_attachments_reply_id",
        "support_ticket_attachments",
        ["reply_id"],
    )
    op.create_index(
        "ix_support_ticket_attachments_created_at",
        "support_ticket_attachments",
        ["created_at"],
    )
    op.create_index(
        "ix_support_ticket_attachments_ticket_reply",
        "support_ticket_attachments",
        ["ticket_id", "reply_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_support_ticket_attachments_ticket_reply", table_name="support_ticket_attachments")
    op.drop_index("ix_support_ticket_attachments_created_at", table_name="support_ticket_attachments")
    op.drop_index("ix_support_ticket_attachments_reply_id", table_name="support_ticket_attachments")
    op.drop_index("ix_support_ticket_attachments_ticket_id", table_name="support_ticket_attachments")
    op.drop_table("support_ticket_attachments")
