"""Add feedback_entries and feedback_prompt_states tables for DigiQ feedback system.

Revision ID: 0025_feedback_system
Revises: 0024_queue_turn_alerts
Create Date: 2026-12-10 09:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0025_feedback_system"
down_revision: Union[str, Sequence[str], None] = "0024_queue_turn_alerts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "feedback_entries",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("author_role", sa.String(length=24), nullable=False),
        sa.Column(
            "patient_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("patient_accounts.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "branch_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_branches.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "doctor_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("doctor_accounts.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "clinic_doctor_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_doctors.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "booking_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("queue_bookings.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("author_name", sa.String(length=160), nullable=False),
        sa.Column("author_phone", sa.String(length=24), nullable=True),
        sa.Column("author_city", sa.String(length=120), nullable=True),
        sa.Column("source", sa.String(length=32), nullable=False, server_default="portal"),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("moderation_status", sa.String(length=24), nullable=False, server_default="pending"),
        sa.Column(
            "moderated_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("moderated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("moderation_note", sa.Text(), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by_role", sa.String(length=24), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(
            "author_role IN ('patient', 'clinic', 'doctor')",
            name="ck_feedback_entries_author_role",
        ),
        sa.CheckConstraint(
            "rating >= 1 AND rating <= 5",
            name="ck_feedback_entries_rating",
        ),
        sa.CheckConstraint(
            "moderation_status IN ('pending', 'approved', 'rejected')",
            name="ck_feedback_entries_moderation_status",
        ),
        sa.CheckConstraint(
            "source IN ('post_booking', 'portal', 'daily_prompt')",
            name="ck_feedback_entries_source",
        ),
        sa.CheckConstraint(
            "deleted_by_role IS NULL OR deleted_by_role IN ('patient', 'clinic', 'doctor', 'admin')",
            name="ck_feedback_entries_deleted_by_role",
        ),
    )
    op.create_index("ix_feedback_entries_author_role", "feedback_entries", ["author_role"])
    op.create_index("ix_feedback_entries_patient_id", "feedback_entries", ["patient_id"])
    op.create_index("ix_feedback_entries_clinic_id", "feedback_entries", ["clinic_id"])
    op.create_index("ix_feedback_entries_branch_id", "feedback_entries", ["branch_id"])
    op.create_index("ix_feedback_entries_doctor_account_id", "feedback_entries", ["doctor_account_id"])
    op.create_index("ix_feedback_entries_clinic_doctor_id", "feedback_entries", ["clinic_doctor_id"])
    op.create_index("ix_feedback_entries_booking_id", "feedback_entries", ["booking_id"])
    op.create_index("ix_feedback_entries_rating", "feedback_entries", ["rating"])
    op.create_index("ix_feedback_entries_moderation_status", "feedback_entries", ["moderation_status"])
    op.create_index("ix_feedback_entries_is_deleted", "feedback_entries", ["is_deleted"])
    op.create_index("ix_feedback_entries_created_at", "feedback_entries", ["created_at"])
    op.create_index(
        "ix_feedback_entries_role_status_created",
        "feedback_entries",
        ["author_role", "moderation_status", "created_at"],
    )
    op.create_index(
        "ix_feedback_entries_public_carousel",
        "feedback_entries",
        ["moderation_status", "is_deleted", "moderated_at", "created_at"],
    )
    op.create_index(
        "ix_feedback_entries_patient_active",
        "feedback_entries",
        ["patient_id", "is_deleted", "created_at"],
    )
    op.create_index(
        "ix_feedback_entries_clinic_active",
        "feedback_entries",
        ["clinic_id", "is_deleted", "created_at"],
    )
    op.create_index(
        "ix_feedback_entries_doctor_active",
        "feedback_entries",
        ["doctor_account_id", "is_deleted", "created_at"],
    )
    op.create_index(
        "ix_feedback_entries_booking_active",
        "feedback_entries",
        ["booking_id", "is_deleted"],
    )

    op.create_table(
        "feedback_prompt_states",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("actor_role", sa.String(length=24), nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "branch_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_branches.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "doctor_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("doctor_accounts.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("prompt_date", sa.Date(), nullable=False),
        sa.Column("action", sa.String(length=24), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.CheckConstraint(
            "actor_role IN ('clinic', 'doctor')",
            name="ck_feedback_prompt_states_actor_role",
        ),
        sa.CheckConstraint(
            "action IN ('dismissed', 'submitted')",
            name="ck_feedback_prompt_states_action",
        ),
    )
    op.create_index("ix_feedback_prompt_states_actor_role", "feedback_prompt_states", ["actor_role"])
    op.create_index("ix_feedback_prompt_states_clinic_id", "feedback_prompt_states", ["clinic_id"])
    op.create_index("ix_feedback_prompt_states_branch_id", "feedback_prompt_states", ["branch_id"])
    op.create_index(
        "ix_feedback_prompt_states_doctor_account_id",
        "feedback_prompt_states",
        ["doctor_account_id"],
    )
    op.create_index("ix_feedback_prompt_states_prompt_date", "feedback_prompt_states", ["prompt_date"])
    op.create_index(
        "uq_feedback_prompt_clinic_main",
        "feedback_prompt_states",
        ["clinic_id", "prompt_date"],
        unique=True,
        postgresql_where=sa.text("actor_role = 'clinic' AND branch_id IS NULL"),
    )
    op.create_index(
        "uq_feedback_prompt_clinic_branch",
        "feedback_prompt_states",
        ["clinic_id", "branch_id", "prompt_date"],
        unique=True,
        postgresql_where=sa.text("actor_role = 'clinic' AND branch_id IS NOT NULL"),
    )
    op.create_index(
        "uq_feedback_prompt_doctor",
        "feedback_prompt_states",
        ["doctor_account_id", "prompt_date"],
        unique=True,
        postgresql_where=sa.text("actor_role = 'doctor'"),
    )


def downgrade() -> None:
    op.drop_table("feedback_prompt_states")
    op.drop_table("feedback_entries")
