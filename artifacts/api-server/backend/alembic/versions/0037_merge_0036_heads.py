"""Merge the three independent 0036 migration heads into a single head.

Revision ID: 0037_merge_0036_heads
Revises: 0036_clinic_early_start_buffer, 0036_priority_override, 0036_slot_online_booking_control
Create Date: 2026-12-11 12:00:00.000000
"""

from typing import Sequence, Union

revision: str = "0037_merge_0036_heads"
down_revision: Union[str, Sequence[str], None] = (
    "0036_clinic_early_start_buffer",
    "0036_priority_override",
    "0036_slot_online_booking_control",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
