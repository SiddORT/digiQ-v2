"""Add clinic_last_read_at column to support_tickets for unread admin reply tracking.

Revision ID: 0049_support_ticket_clinic_read
Revises: 0048_plan_expiry_day0_dispatch
Create Date: 2026-12-15 10:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0049_support_ticket_clinic_read"
down_revision: Union[str, Sequence[str], None] = "0048_plan_expiry_day0_dispatch"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "support_tickets",
        sa.Column("clinic_last_read_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_support_tickets_clinic_last_read_at",
        "support_tickets",
        ["clinic_last_read_at"],
        unique=False,
    )
    op.execute(
        """
        UPDATE support_tickets
        SET clinic_last_read_at = GREATEST(
            COALESCE(last_reply_at, created_at),
            COALESCE(resolved_at, created_at),
            COALESCE(updated_at, created_at)
        )
        WHERE status = 'resolved'
          AND clinic_last_read_at IS NULL
        """
    )


def downgrade() -> None:
    op.drop_index("ix_support_tickets_clinic_last_read_at", table_name="support_tickets")
    op.drop_column("support_tickets", "clinic_last_read_at")
