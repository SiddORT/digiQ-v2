"""Add support_tickets, support_ticket_replies, and patient notification scoping

Revision ID: 0013_support_tickets
Revises: 0012_in_app_notifications
Create Date: 2026-12-08 23:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0013_support_tickets"
down_revision: Union[str, Sequence[str], None] = "0012_in_app_notifications"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Extend in_app_notifications to support patient recipient scope
    op.add_column(
        "in_app_notifications",
        sa.Column(
            "patient_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("patient_accounts.id", ondelete="CASCADE"),
            nullable=True,
        ),
    )
    op.drop_constraint(
        "ck_in_app_notifications_recipient_scope",
        "in_app_notifications",
        type_="check",
    )
    op.create_check_constraint(
        "ck_in_app_notifications_recipient_scope",
        "in_app_notifications",
        "recipient_scope IN ('super_admin', 'clinic', 'patient')",
    )
    op.create_index(
        "ix_in_app_notifications_patient_id",
        "in_app_notifications",
        ["patient_id"],
    )
    op.create_index(
        "ix_in_app_notifications_patient_read_created",
        "in_app_notifications",
        ["patient_id", "is_read", "created_at"],
    )

    # 2. Create support_tickets table
    op.create_table(
        "support_tickets",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("ticket_number", sa.String(length=32), nullable=False),
        sa.Column("requester_type", sa.String(length=24), nullable=False),
        sa.Column("target_type", sa.String(length=24), nullable=False),
        sa.Column("category_key", sa.String(length=64), nullable=False),
        sa.Column("category_label", sa.String(length=120), nullable=False),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="open"),
        sa.Column(
            "requester_patient_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("patient_accounts.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "requester_clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "requester_branch_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_branches.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "target_clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "target_branch_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_branches.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "booking_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("queue_bookings.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_by_type", sa.String(length=24), nullable=True),
        sa.Column("resolved_by_label", sa.String(length=180), nullable=True),
        sa.Column("last_reply_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "requester_type IN ('patient', 'clinic')",
            name="ck_support_tickets_requester_type",
        ),
        sa.CheckConstraint(
            "target_type IN ('clinic', 'system')",
            name="ck_support_tickets_target_type",
        ),
        sa.CheckConstraint(
            "status IN ('open', 'replied', 'resolved')",
            name="ck_support_tickets_status",
        ),
        sa.CheckConstraint(
            "resolved_by_type IS NULL OR resolved_by_type IN ('patient', 'clinic', 'super_admin')",
            name="ck_support_tickets_resolved_by_type",
        ),
    )
    op.create_index("ix_support_tickets_ticket_number", "support_tickets", ["ticket_number"], unique=True)
    op.create_index("ix_support_tickets_requester_type", "support_tickets", ["requester_type"])
    op.create_index("ix_support_tickets_target_type", "support_tickets", ["target_type"])
    op.create_index("ix_support_tickets_category_key", "support_tickets", ["category_key"])
    op.create_index("ix_support_tickets_status", "support_tickets", ["status"])
    op.create_index("ix_support_tickets_requester_patient_id", "support_tickets", ["requester_patient_id"])
    op.create_index("ix_support_tickets_requester_clinic_id", "support_tickets", ["requester_clinic_id"])
    op.create_index("ix_support_tickets_requester_branch_id", "support_tickets", ["requester_branch_id"])
    op.create_index("ix_support_tickets_target_clinic_id", "support_tickets", ["target_clinic_id"])
    op.create_index("ix_support_tickets_target_branch_id", "support_tickets", ["target_branch_id"])
    op.create_index("ix_support_tickets_booking_id", "support_tickets", ["booking_id"])
    op.create_index("ix_support_tickets_last_reply_at", "support_tickets", ["last_reply_at"])
    op.create_index("ix_support_tickets_created_at", "support_tickets", ["created_at"])
    op.create_index(
        "ix_support_tickets_target_status_created",
        "support_tickets",
        ["target_type", "status", "created_at"],
    )
    op.create_index(
        "ix_support_tickets_target_clinic_status",
        "support_tickets",
        ["target_clinic_id", "target_branch_id", "status"],
    )
    op.create_index(
        "ix_support_tickets_req_patient_created",
        "support_tickets",
        ["requester_patient_id", "created_at"],
    )
    op.create_index(
        "ix_support_tickets_req_clinic_created",
        "support_tickets",
        ["requester_clinic_id", "requester_branch_id", "created_at"],
    )

    # 3. Create support_ticket_replies table
    op.create_table(
        "support_ticket_replies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "ticket_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("support_tickets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("sender_type", sa.String(length=24), nullable=False),
        sa.Column("sender_label", sa.String(length=180), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "sender_type IN ('patient', 'clinic', 'super_admin')",
            name="ck_support_ticket_replies_sender_type",
        ),
    )
    op.create_index("ix_support_ticket_replies_ticket_id", "support_ticket_replies", ["ticket_id"])
    op.create_index("ix_support_ticket_replies_created_at", "support_ticket_replies", ["created_at"])
    op.create_index(
        "ix_support_ticket_replies_ticket_created",
        "support_ticket_replies",
        ["ticket_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_support_ticket_replies_ticket_created", table_name="support_ticket_replies")
    op.drop_index("ix_support_ticket_replies_created_at", table_name="support_ticket_replies")
    op.drop_index("ix_support_ticket_replies_ticket_id", table_name="support_ticket_replies")
    op.drop_table("support_ticket_replies")

    op.drop_index("ix_support_tickets_req_clinic_created", table_name="support_tickets")
    op.drop_index("ix_support_tickets_req_patient_created", table_name="support_tickets")
    op.drop_index("ix_support_tickets_target_clinic_status", table_name="support_tickets")
    op.drop_index("ix_support_tickets_target_status_created", table_name="support_tickets")
    op.drop_index("ix_support_tickets_created_at", table_name="support_tickets")
    op.drop_index("ix_support_tickets_last_reply_at", table_name="support_tickets")
    op.drop_index("ix_support_tickets_booking_id", table_name="support_tickets")
    op.drop_index("ix_support_tickets_target_branch_id", table_name="support_tickets")
    op.drop_index("ix_support_tickets_target_clinic_id", table_name="support_tickets")
    op.drop_index("ix_support_tickets_requester_branch_id", table_name="support_tickets")
    op.drop_index("ix_support_tickets_requester_clinic_id", table_name="support_tickets")
    op.drop_index("ix_support_tickets_requester_patient_id", table_name="support_tickets")
    op.drop_index("ix_support_tickets_status", table_name="support_tickets")
    op.drop_index("ix_support_tickets_category_key", table_name="support_tickets")
    op.drop_index("ix_support_tickets_target_type", table_name="support_tickets")
    op.drop_index("ix_support_tickets_requester_type", table_name="support_tickets")
    op.drop_index("ix_support_tickets_ticket_number", table_name="support_tickets")
    op.drop_table("support_tickets")

    op.drop_index("ix_in_app_notifications_patient_read_created", table_name="in_app_notifications")
    op.drop_index("ix_in_app_notifications_patient_id", table_name="in_app_notifications")
    op.drop_constraint(
        "ck_in_app_notifications_recipient_scope",
        "in_app_notifications",
        type_="check",
    )
    op.create_check_constraint(
        "ck_in_app_notifications_recipient_scope",
        "in_app_notifications",
        "recipient_scope IN ('super_admin', 'clinic')",
    )
    op.drop_column("in_app_notifications", "patient_id")
