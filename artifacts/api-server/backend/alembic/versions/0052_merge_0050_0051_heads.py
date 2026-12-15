"""Merge the 0050_clinic_plan_usage_history and 0051_free_plan_catalog migration heads.

Revision ID: 0052_merge_0050_0051_heads
Revises: 0050_clinic_plan_usage_history, 0051_free_plan_catalog
Create Date: 2026-12-15 14:00:00.000000
"""

from typing import Sequence, Union

revision: str = "0052_merge_0050_0051_heads"
down_revision: Union[str, Sequence[str], None] = (
    "0050_clinic_plan_usage_history",
    "0051_free_plan_catalog",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
