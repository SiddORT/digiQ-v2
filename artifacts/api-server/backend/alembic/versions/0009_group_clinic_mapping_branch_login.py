"""Add doctor-branch mappings, per-clinic slots/unavailability, and branch login fields

Revision ID: 0009_group_mapping_branch_login
Revises: 0008_doctor_slots_unavailability
Create Date: 2026-12-08 18:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0009_group_mapping_branch_login"
down_revision: Union[str, Sequence[str], None] = "0008_doctor_slots_unavailability"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Add individual clinic login fields to clinic_branches
    op.add_column("clinic_branches", sa.Column("login_id", sa.String(length=64), nullable=True))
    op.add_column("clinic_branches", sa.Column("password_hash", sa.Text(), nullable=True))
    op.add_column(
        "clinic_branches",
        sa.Column("login_enabled", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "clinic_branches",
        sa.Column("failed_login_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column("clinic_branches", sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True))
    op.add_column("clinic_branches", sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "clinic_branches", sa.Column("credentials_sent_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_index("ix_clinic_branches_login_id", "clinic_branches", ["login_id"], unique=True)

    # 2. Add optional branch_id scope on clinic_sessions
    op.add_column(
        "clinic_sessions", sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.create_foreign_key(
        "fk_clinic_sessions_branch_id",
        "clinic_sessions",
        "clinic_branches",
        ["branch_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index("ix_clinic_sessions_branch_id", "clinic_sessions", ["branch_id"])

    # 3. Create clinic_doctor_branch_mappings many-to-many table
    op.create_table(
        "clinic_doctor_branch_mappings",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("doctor_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("clinic_days", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("clinic_start_time", sa.String(length=10), nullable=True),
        sa.Column("clinic_end_time", sa.String(length=10), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.CheckConstraint(
            "status IN ('active', 'inactive')", name="ck_doctor_branch_mappings_status"
        ),
        sa.ForeignKeyConstraint(["doctor_id"], ["clinic_doctors.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["branch_id"], ["clinic_branches.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("doctor_id", "branch_id", name="uq_doctor_branch_mapping"),
    )
    op.create_index(
        "ix_clinic_doctor_branch_mappings_doctor_id",
        "clinic_doctor_branch_mappings",
        ["doctor_id"],
    )
    op.create_index(
        "ix_clinic_doctor_branch_mappings_branch_id",
        "clinic_doctor_branch_mappings",
        ["branch_id"],
    )
    op.create_index(
        "ix_clinic_doctor_branch_mappings_status",
        "clinic_doctor_branch_mappings",
        ["status"],
    )
    op.create_index(
        "ix_doctor_branch_mappings_branch_status",
        "clinic_doctor_branch_mappings",
        ["branch_id", "status"],
    )

    # 4. Add optional branch_id to clinic_doctor_slots and clinic_doctor_unavailabilities
    op.add_column(
        "clinic_doctor_slots", sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.create_foreign_key(
        "fk_clinic_doctor_slots_branch_id",
        "clinic_doctor_slots",
        "clinic_branches",
        ["branch_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index("ix_clinic_doctor_slots_branch_id", "clinic_doctor_slots", ["branch_id"])
    op.create_index(
        "ix_clinic_doctor_slots_doctor_branch_day",
        "clinic_doctor_slots",
        ["doctor_id", "branch_id", "day_of_week"],
    )

    op.add_column(
        "clinic_doctor_unavailabilities",
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_clinic_doctor_unavailabilities_branch_id",
        "clinic_doctor_unavailabilities",
        "clinic_branches",
        ["branch_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_index(
        "ix_clinic_doctor_unavailabilities_branch_id",
        "clinic_doctor_unavailabilities",
        ["branch_id"],
    )
    op.create_index(
        "ix_clinic_doctor_unavailabilities_doctor_branch_date",
        "clinic_doctor_unavailabilities",
        ["doctor_id", "branch_id", "unavailable_date"],
    )

    # 5. Backfill existing single-branch doctor assignments, slots, and unavailabilities
    op.execute(
        sa.text(
            """
            INSERT INTO clinic_doctor_branch_mappings (
                id, doctor_id, branch_id, clinic_days, clinic_start_time, clinic_end_time, status, created_at, updated_at
            )
            SELECT
                gen_random_uuid(),
                d.id,
                d.branch_id,
                d.clinic_days,
                d.clinic_start_time,
                d.clinic_end_time,
                d.status,
                d.created_at,
                d.updated_at
            FROM clinic_doctors d
            WHERE d.branch_id IS NOT NULL
            ON CONFLICT (doctor_id, branch_id) DO NOTHING
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE clinic_doctor_slots s
            SET branch_id = d.branch_id
            FROM clinic_doctors d
            WHERE s.doctor_id = d.id
              AND d.branch_id IS NOT NULL
              AND s.branch_id IS NULL
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE clinic_doctor_unavailabilities u
            SET branch_id = d.branch_id
            FROM clinic_doctors d
            WHERE u.doctor_id = d.id
              AND d.branch_id IS NOT NULL
              AND u.branch_id IS NULL
            """
        )
    )


def downgrade() -> None:
    op.drop_index(
        "ix_clinic_doctor_unavailabilities_doctor_branch_date",
        table_name="clinic_doctor_unavailabilities",
    )
    op.drop_index(
        "ix_clinic_doctor_unavailabilities_branch_id",
        table_name="clinic_doctor_unavailabilities",
    )
    op.drop_constraint(
        "fk_clinic_doctor_unavailabilities_branch_id",
        "clinic_doctor_unavailabilities",
        type_="foreignkey",
    )
    op.drop_column("clinic_doctor_unavailabilities", "branch_id")

    op.drop_index("ix_clinic_doctor_slots_doctor_branch_day", table_name="clinic_doctor_slots")
    op.drop_index("ix_clinic_doctor_slots_branch_id", table_name="clinic_doctor_slots")
    op.drop_constraint("fk_clinic_doctor_slots_branch_id", "clinic_doctor_slots", type_="foreignkey")
    op.drop_column("clinic_doctor_slots", "branch_id")

    op.drop_index(
        "ix_doctor_branch_mappings_branch_status", table_name="clinic_doctor_branch_mappings"
    )
    op.drop_index(
        "ix_clinic_doctor_branch_mappings_status", table_name="clinic_doctor_branch_mappings"
    )
    op.drop_index(
        "ix_clinic_doctor_branch_mappings_branch_id", table_name="clinic_doctor_branch_mappings"
    )
    op.drop_index(
        "ix_clinic_doctor_branch_mappings_doctor_id", table_name="clinic_doctor_branch_mappings"
    )
    op.drop_table("clinic_doctor_branch_mappings")

    op.drop_index("ix_clinic_sessions_branch_id", table_name="clinic_sessions")
    op.drop_constraint("fk_clinic_sessions_branch_id", "clinic_sessions", type_="foreignkey")
    op.drop_column("clinic_sessions", "branch_id")

    op.drop_index("ix_clinic_branches_login_id", table_name="clinic_branches")
    op.drop_column("clinic_branches", "credentials_sent_at")
    op.drop_column("clinic_branches", "last_login_at")
    op.drop_column("clinic_branches", "locked_until")
    op.drop_column("clinic_branches", "failed_login_count")
    op.drop_column("clinic_branches", "login_enabled")
    op.drop_column("clinic_branches", "password_hash")
    op.drop_column("clinic_branches", "login_id")
