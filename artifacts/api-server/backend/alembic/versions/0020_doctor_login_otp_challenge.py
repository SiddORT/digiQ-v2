"""Allow login_otp purpose in doctor_auth_challenges check constraint.

Revision ID: 0020_doctor_login_otp
Revises: 0019_add_date_arrival_done_sms
Create Date: 2026-12-09 12:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0020_doctor_login_otp"
down_revision: Union[str, Sequence[str], None] = "0019_add_date_arrival_done_sms"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.drop_constraint(
        "ck_doctor_auth_challenges_purpose",
        "doctor_auth_challenges",
        type_="check",
    )
    op.create_check_constraint(
        "ck_doctor_auth_challenges_purpose",
        "doctor_auth_challenges",
        "purpose IN ('invite_setup', 'invite_otp', 'password_reset_otp', 'login_otp')",
    )


def downgrade() -> None:
    op.execute(
        sa.text("DELETE FROM doctor_auth_challenges WHERE purpose = 'login_otp'")
    )
    op.drop_constraint(
        "ck_doctor_auth_challenges_purpose",
        "doctor_auth_challenges",
        type_="check",
    )
    op.create_check_constraint(
        "ck_doctor_auth_challenges_purpose",
        "doctor_auth_challenges",
        "purpose IN ('invite_setup', 'invite_otp', 'password_reset_otp')",
    )
