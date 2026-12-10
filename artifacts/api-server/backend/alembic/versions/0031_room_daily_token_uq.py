"""Replace legacy slot-level token_number unique indexes with room- and unassigned-scoped daily token_code unique indexes.

Revision ID: 0031_room_daily_token_uq
Revises: 0030_gdpr_dpdp_consent
Create Date: 2026-12-10 18:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0031_room_daily_token_uq"
down_revision: Union[str, Sequence[str], None] = "0030_gdpr_dpdp_consent"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Exclude legacy multi-part (CLN-DR-01) and zero-padded T-01 tokens so pre-existing
# databases with historical per-slot duplicates upgrade safely without rewriting history.
LEGACY_TOKEN_EXCLUSION_SQL = (
    "token_code !~ '^([A-Z0-9]{2,6}-[A-Z0-9]{2,6}-[0-9]{2,}|T-[0-9]{2,})$'"
)


def upgrade() -> None:
    op.drop_index("uq_queue_bookings_token_with_branch", table_name="queue_bookings", if_exists=True)
    op.drop_index("uq_queue_bookings_token_no_branch", table_name="queue_bookings", if_exists=True)

    op.create_index(
        "uq_queue_bookings_room_date_token_code",
        "queue_bookings",
        ["room_id", "booking_date", "token_code"],
        unique=True,
        postgresql_where=sa.text(f"room_id IS NOT NULL AND {LEGACY_TOKEN_EXCLUSION_SQL}"),
    )
    op.create_index(
        "uq_queue_bookings_unassigned_no_branch_token",
        "queue_bookings",
        ["clinic_id", "booking_date", "token_code"],
        unique=True,
        postgresql_where=sa.text(
            f"room_id IS NULL AND branch_id IS NULL AND {LEGACY_TOKEN_EXCLUSION_SQL}"
        ),
    )
    op.create_index(
        "uq_queue_bookings_unassigned_with_branch_token",
        "queue_bookings",
        ["clinic_id", "branch_id", "booking_date", "token_code"],
        unique=True,
        postgresql_where=sa.text(
            f"room_id IS NULL AND branch_id IS NOT NULL AND {LEGACY_TOKEN_EXCLUSION_SQL}"
        ),
    )


def downgrade() -> None:
    op.drop_index("uq_queue_bookings_unassigned_with_branch_token", table_name="queue_bookings", if_exists=True)
    op.drop_index("uq_queue_bookings_unassigned_no_branch_token", table_name="queue_bookings", if_exists=True)
    op.drop_index("uq_queue_bookings_room_date_token_code", table_name="queue_bookings", if_exists=True)

    op.create_index(
        "uq_queue_bookings_token_no_branch",
        "queue_bookings",
        ["doctor_id", "booking_date", "slot_start_time", "token_number"],
        unique=True,
        postgresql_where=sa.text("branch_id IS NULL"),
    )
    op.create_index(
        "uq_queue_bookings_token_with_branch",
        "queue_bookings",
        ["doctor_id", "branch_id", "booking_date", "slot_start_time", "token_number"],
        unique=True,
        postgresql_where=sa.text("branch_id IS NOT NULL"),
    )
