"""Add in_app_notifications table for Super Admin and Clinic Portal bell notifications

Revision ID: 0012_in_app_notifications
Revises: 0011_queue_sessions_lifecycle
Create Date: 2026-12-08 22:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0012_in_app_notifications"
down_revision: Union[str, Sequence[str], None] = "0011_queue_sessions_lifecycle"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "in_app_notifications",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("recipient_scope", sa.String(length=24), nullable=False),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "branch_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_branches.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=180), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column(
            "is_read",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "recipient_scope IN ('super_admin', 'clinic')",
            name="ck_in_app_notifications_recipient_scope",
        ),
    )
    op.create_index(
        "ix_in_app_notifications_recipient_scope",
        "in_app_notifications",
        ["recipient_scope"],
    )
    op.create_index(
        "ix_in_app_notifications_clinic_id",
        "in_app_notifications",
        ["clinic_id"],
    )
    op.create_index(
        "ix_in_app_notifications_branch_id",
        "in_app_notifications",
        ["branch_id"],
    )
    op.create_index(
        "ix_in_app_notifications_event_type",
        "in_app_notifications",
        ["event_type"],
    )
    op.create_index(
        "ix_in_app_notifications_is_read",
        "in_app_notifications",
        ["is_read"],
    )
    op.create_index(
        "ix_in_app_notifications_created_at",
        "in_app_notifications",
        ["created_at"],
    )
    op.create_index(
        "ix_in_app_notifications_scope_read_created",
        "in_app_notifications",
        ["recipient_scope", "is_read", "created_at"],
    )
    op.create_index(
        "ix_in_app_notifications_clinic_read_created",
        "in_app_notifications",
        ["clinic_id", "is_read", "created_at"],
    )
    op.create_index(
        "ix_in_app_notifications_clinic_branch_read_created",
        "in_app_notifications",
        ["clinic_id", "branch_id", "is_read", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_in_app_notifications_clinic_branch_read_created", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_clinic_read_created", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_scope_read_created", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_created_at", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_is_read", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_event_type", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_branch_id", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_clinic_id", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_recipient_scope", table_name="in_app_notifications")
    op.drop_table("in_app_notifications")
