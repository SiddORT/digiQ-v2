"""Allow day-0 expired milestone in clinic_plan_expiry_milestone_dispatches.

Revision ID: 0048_plan_expiry_day0_dispatch
Revises: 0047_plan_expiry_dispatches
Create Date: 2026-12-14 18:00:00.000000
"""

from typing import Sequence, Union

from alembic import op

revision: str = "0048_plan_expiry_day0_dispatch"
down_revision: Union[str, Sequence[str], None] = "0047_plan_expiry_dispatches"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.drop_constraint(
        "ck_clinic_plan_expiry_dispatches_days",
        "clinic_plan_expiry_milestone_dispatches",
        type_="check",
    )
    op.create_check_constraint(
        "ck_clinic_plan_expiry_dispatches_days",
        "clinic_plan_expiry_milestone_dispatches",
        "milestone_days IN (5, 3, 1, 0)",
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM clinic_plan_expiry_milestone_dispatches WHERE milestone_days = 0"
    )
    op.drop_constraint(
        "ck_clinic_plan_expiry_dispatches_days",
        "clinic_plan_expiry_milestone_dispatches",
        type_="check",
    )
    op.create_check_constraint(
        "ck_clinic_plan_expiry_dispatches_days",
        "clinic_plan_expiry_milestone_dispatches",
        "milestone_days IN (5, 3, 1)",
    )
