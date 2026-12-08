"""Add clinic login lockout and last-login tracking columns

Revision ID: 0005_clinic_auth_sessions
Revises: 0005_clinic_portal_onboarding
Create Date: 2026-12-08 11:10:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0005_clinic_auth_sessions"
down_revision: Union[str, Sequence[str], None] = "0005_clinic_portal_onboarding"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column("failed_login_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "clinic_registrations",
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("clinic_registrations", "last_login_at")
    op.drop_column("clinic_registrations", "locked_until")
    op.drop_column("clinic_registrations", "failed_login_count")
