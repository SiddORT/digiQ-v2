"""Add daily_summary_dispatches table to prevent duplicate daily summary emails.

Revision ID: 0028_daily_summary_dispatches
Revises: 0027_backfill_opd_room_codes
Create Date: 2026-12-10 14:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0028_daily_summary_dispatches"
down_revision: Union[str, Sequence[str], None] = "0027_backfill_opd_room_codes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "daily_summary_dispatches",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("summary_date", sa.Date(), nullable=False),
        sa.Column("recipient_type", sa.String(length=32), nullable=False),
        sa.Column("recipient_id", sa.String(length=128), nullable=False),
        sa.Column("recipient_email", sa.String(length=255), nullable=False),
        sa.Column("template_key", sa.String(length=80), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            nullable=False,
            server_default="claimed",
        ),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column(
            "dispatched_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "recipient_type IN ('clinic', 'branch', 'clinic_group', 'doctor')",
            name="ck_daily_summary_dispatches_recipient_type",
        ),
        sa.CheckConstraint(
            "status IN ('claimed', 'sent', 'failed')",
            name="ck_daily_summary_dispatches_status",
        ),
        sa.UniqueConstraint(
            "summary_date",
            "recipient_type",
            "recipient_id",
            name="uq_daily_summary_dispatches_date_type_recipient",
        ),
    )
    op.create_index(
        "ix_daily_summary_dispatches_summary_date",
        "daily_summary_dispatches",
        ["summary_date"],
    )
    op.create_index(
        "ix_daily_summary_dispatches_recipient_type",
        "daily_summary_dispatches",
        ["recipient_type"],
    )
    op.create_index(
        "ix_daily_summary_dispatches_date_status",
        "daily_summary_dispatches",
        ["summary_date", "status"],
    )


def downgrade() -> None:
    op.drop_index("ix_daily_summary_dispatches_date_status", table_name="daily_summary_dispatches")
    op.drop_index("ix_daily_summary_dispatches_recipient_type", table_name="daily_summary_dispatches")
    op.drop_index("ix_daily_summary_dispatches_summary_date", table_name="daily_summary_dispatches")
    op.drop_table("daily_summary_dispatches")
