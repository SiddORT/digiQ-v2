"""Add started_at timestamp to queue_sessions for explicit Start Queue tracking.

Revision ID: 0033_queue_session_started_at
Revises: 0032_doctor_salutations
Create Date: 2026-12-10 19:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0033_queue_session_started_at"
down_revision: Union[str, Sequence[str], None] = "0032_doctor_salutations"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "queue_sessions",
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("queue_sessions", "started_at")
