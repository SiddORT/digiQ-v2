"""Add nullable state column on website_enquiries.

Revision ID: 0026_website_enquiry_state
Revises: 0025_feedback_system
Create Date: 2026-12-10 10:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0026_website_enquiry_state"
down_revision: Union[str, Sequence[str], None] = "0025_feedback_system"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "website_enquiries",
        sa.Column("state", sa.String(length=120), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("website_enquiries", "state")
