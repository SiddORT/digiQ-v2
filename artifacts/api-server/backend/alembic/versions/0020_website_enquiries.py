"""Add website_enquiries and website_enquiry_replies tables

Revision ID: 0020_website_enquiries
Revises: 0019_add_date_arrival_done_sms
Create Date: 2026-12-09 12:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0020_website_enquiries"
down_revision: Union[str, Sequence[str], None] = "0019_add_date_arrival_done_sms"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "website_enquiries",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("enquiry_number", sa.String(length=32), nullable=False),
        sa.Column("full_name", sa.String(length=140), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("phone", sa.String(length=24), nullable=True),
        sa.Column("clinic_name", sa.String(length=180), nullable=True),
        sa.Column("clinic_type", sa.String(length=24), nullable=True),
        sa.Column("city", sa.String(length=120), nullable=True),
        sa.Column("inquiry_type", sa.String(length=32), nullable=False, server_default="demo"),
        sa.Column(
            "plan_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("subscription_plans.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("plan_name", sa.String(length=120), nullable=True),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("source", sa.String(length=40), nullable=False, server_default="website"),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="new"),
        sa.Column("admin_notes", sa.Text(), nullable=True),
        sa.Column("ack_email_status", sa.String(length=24), nullable=True),
        sa.Column("ack_email_error", sa.Text(), nullable=True),
        sa.Column("last_replied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "last_replied_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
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
            "inquiry_type IN ('demo', 'pricing', 'onboarding', 'enterprise', 'support', 'other')",
            name="ck_website_enquiries_inquiry_type",
        ),
        sa.CheckConstraint(
            "clinic_type IS NULL OR clinic_type IN ('individual', 'group', 'hospital', 'other')",
            name="ck_website_enquiries_clinic_type",
        ),
        sa.CheckConstraint(
            "status IN ('new', 'in_review', 'replied', 'converted', 'closed')",
            name="ck_website_enquiries_status",
        ),
        sa.CheckConstraint(
            "ack_email_status IS NULL OR ack_email_status IN ('sent', 'failed', 'skipped')",
            name="ck_website_enquiries_ack_email_status",
        ),
    )
    op.create_index("ix_website_enquiries_enquiry_number", "website_enquiries", ["enquiry_number"], unique=True)
    op.create_index("ix_website_enquiries_email", "website_enquiries", ["email"])
    op.create_index("ix_website_enquiries_phone", "website_enquiries", ["phone"])
    op.create_index("ix_website_enquiries_inquiry_type", "website_enquiries", ["inquiry_type"])
    op.create_index("ix_website_enquiries_plan_id", "website_enquiries", ["plan_id"])
    op.create_index("ix_website_enquiries_status", "website_enquiries", ["status"])
    op.create_index("ix_website_enquiries_last_replied_at", "website_enquiries", ["last_replied_at"])
    op.create_index("ix_website_enquiries_created_at", "website_enquiries", ["created_at"])
    op.create_index("ix_website_enquiries_status_created", "website_enquiries", ["status", "created_at"])
    op.create_index("ix_website_enquiries_inquiry_type_created", "website_enquiries", ["inquiry_type", "created_at"])

    op.create_table(
        "website_enquiry_replies",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "enquiry_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("website_enquiries.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "sender_admin_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("sender_name", sa.String(length=140), nullable=False),
        sa.Column("sender_email", sa.String(length=255), nullable=True),
        sa.Column("to_email", sa.String(length=255), nullable=False),
        sa.Column("subject", sa.String(length=255), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("delivery_status", sa.String(length=24), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "delivery_status IN ('sent', 'failed')",
            name="ck_website_enquiry_replies_delivery_status",
        ),
    )
    op.create_index("ix_website_enquiry_replies_enquiry_id", "website_enquiry_replies", ["enquiry_id"])
    op.create_index("ix_website_enquiry_replies_sender_admin_id", "website_enquiry_replies", ["sender_admin_id"])
    op.create_index("ix_website_enquiry_replies_delivery_status", "website_enquiry_replies", ["delivery_status"])
    op.create_index("ix_website_enquiry_replies_created_at", "website_enquiry_replies", ["created_at"])
    op.create_index(
        "ix_website_enquiry_replies_enquiry_created",
        "website_enquiry_replies",
        ["enquiry_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_table("website_enquiry_replies")
    op.drop_table("website_enquiries")
