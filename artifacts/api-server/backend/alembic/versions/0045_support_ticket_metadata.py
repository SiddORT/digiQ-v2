"""Add metadata_json column to support_tickets for structured ticket metadata (e.g. top-up requests)

Revision ID: 0045_support_ticket_metadata
Revises: 0044_clinic_messaging_quota
Create Date: 2026-12-14 12:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0045_support_ticket_metadata"
down_revision: Union[str, Sequence[str], None] = "0044_clinic_messaging_quota"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "support_tickets",
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("support_tickets", "metadata_json")
