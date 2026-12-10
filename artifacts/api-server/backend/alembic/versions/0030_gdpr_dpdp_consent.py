"""Add GDPR & DPDP consent_accepted_at timestamps to clinic_registrations and patient_accounts.

Revision ID: 0030_gdpr_dpdp_consent
Revises: 0029_daily_summary_preferences
Create Date: 2026-12-10 16:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0030_gdpr_dpdp_consent"
down_revision: Union[str, Sequence[str], None] = "0029_daily_summary_preferences"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "clinic_registrations",
        sa.Column("consent_accepted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "patient_accounts",
        sa.Column("consent_accepted_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("patient_accounts", "consent_accepted_at")
    op.drop_column("clinic_registrations", "consent_accepted_at")
