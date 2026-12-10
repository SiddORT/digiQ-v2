"""Backfill missing short codes for existing OPD rooms.

Revision ID: 0027_backfill_opd_room_codes
Revises: 0026_website_enquiry_state
Create Date: 2026-12-10 12:00:00.000000
"""

from typing import Sequence, Union

from alembic import op

from app.services.token_code_service import backfill_missing_opd_room_codes

revision: str = "0027_backfill_opd_room_codes"
down_revision: Union[str, Sequence[str], None] = "0026_website_enquiry_state"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    backfill_missing_opd_room_codes(op.get_bind())


def downgrade() -> None:
    # Non-destructive data backfill; preserve populated room codes on downgrade.
    pass
