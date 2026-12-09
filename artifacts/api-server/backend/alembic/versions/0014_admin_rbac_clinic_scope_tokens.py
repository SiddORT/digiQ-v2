"""Add admin RBAC permissions, role clinic scoping, invited user status, and email tokens

Revision ID: 0014_admin_rbac_tokens
Revises: 0014_subscription_plans
Create Date: 2026-12-09 10:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0014_admin_rbac_tokens"
down_revision: Union[str, Sequence[str], None] = "0014_subscription_plans"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Extend admin_roles with status, is_system, clinic_scope_type, clinic_scope_values_json, updated_at
    op.add_column(
        "admin_roles",
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
    )
    op.add_column(
        "admin_roles",
        sa.Column("is_system", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "admin_roles",
        sa.Column("clinic_scope_type", sa.String(length=32), nullable=False, server_default="all"),
    )
    op.add_column(
        "admin_roles",
        sa.Column("clinic_scope_values_json", sa.Text(), nullable=False, server_default="[]"),
    )
    op.add_column(
        "admin_roles",
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_check_constraint(
        "ck_admin_roles_status",
        "admin_roles",
        "status IN ('active', 'inactive')",
    )
    op.create_check_constraint(
        "ck_admin_roles_clinic_scope_type",
        "admin_roles",
        "clinic_scope_type IN ('all', 'pincode', 'city', 'custom')",
    )

    # Mark Role ID 1 (superadmin) as system-protected
    op.execute("UPDATE admin_roles SET is_system = true, status = 'active', clinic_scope_type = 'all' WHERE id = 1")

    # Ensure admin_roles.id auto-assigns cleanly from >= 2 while preserving Role ID 1
    op.execute("CREATE SEQUENCE IF NOT EXISTS admin_roles_id_seq")
    op.execute(
        "SELECT setval('admin_roles_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM admin_roles), 1), 1), true)"
    )
    op.execute("ALTER SEQUENCE admin_roles_id_seq OWNED BY admin_roles.id")
    op.execute("ALTER TABLE admin_roles ALTER COLUMN id SET DEFAULT nextval('admin_roles_id_seq')")

    # 2. Create admin_role_permissions table
    op.create_table(
        "admin_role_permissions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "role_id",
            sa.Integer(),
            sa.ForeignKey("admin_roles.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("module_key", sa.String(length=64), nullable=False),
        sa.Column("can_view", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("can_add", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("can_edit", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("can_status", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("can_download", sa.Boolean(), nullable=False, server_default=sa.text("false")),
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
        sa.UniqueConstraint("role_id", "module_key", name="uq_admin_role_permissions_role_module"),
    )
    op.create_index("ix_admin_role_permissions_role_id", "admin_role_permissions", ["role_id"])

    # 3. Create admin_role_clinics table (custom clinic / group assignment)
    op.create_table(
        "admin_role_clinics",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "role_id",
            sa.Integer(),
            sa.ForeignKey("admin_roles.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "clinic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.UniqueConstraint("role_id", "clinic_id", name="uq_admin_role_clinics_role_clinic"),
    )
    op.create_index("ix_admin_role_clinics_role_id", "admin_role_clinics", ["role_id"])
    op.create_index("ix_admin_role_clinics_clinic_id", "admin_role_clinics", ["clinic_id"])

    # 4. Update admin_users to support 'invited' status, nullable password_hash, invited_at, invited_by_id
    op.drop_constraint("ck_admin_users_status", "admin_users", type_="check")
    op.create_check_constraint(
        "ck_admin_users_status",
        "admin_users",
        "status IN ('active', 'inactive', 'suspended', 'invited')",
    )
    op.alter_column("admin_users", "password_hash", existing_type=sa.Text(), nullable=True)
    op.add_column(
        "admin_users",
        sa.Column("invited_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "admin_users",
        sa.Column(
            "invited_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )

    # 5. Create admin_email_tokens table for invite and password_reset flows
    op.create_table(
        "admin_email_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "admin_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("purpose", sa.String(length=32), nullable=False),
        sa.Column("token_hash", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("admin_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "purpose IN ('invite', 'password_reset')",
            name="ck_admin_email_tokens_purpose",
        ),
        sa.UniqueConstraint("token_hash", name="uq_admin_email_tokens_token_hash"),
    )
    op.create_index("ix_admin_email_tokens_admin_user_id", "admin_email_tokens", ["admin_user_id"])
    op.create_index("ix_admin_email_tokens_token_hash", "admin_email_tokens", ["token_hash"])
    op.create_index(
        "ix_admin_email_tokens_user_purpose",
        "admin_email_tokens",
        ["admin_user_id", "purpose"],
    )


def downgrade() -> None:
    op.drop_index("ix_admin_email_tokens_user_purpose", table_name="admin_email_tokens")
    op.drop_index("ix_admin_email_tokens_token_hash", table_name="admin_email_tokens")
    op.drop_index("ix_admin_email_tokens_admin_user_id", table_name="admin_email_tokens")
    op.drop_table("admin_email_tokens")

    op.drop_column("admin_users", "invited_by_id")
    op.drop_column("admin_users", "invited_at")
    op.execute("UPDATE admin_users SET password_hash = '' WHERE password_hash IS NULL")
    op.alter_column("admin_users", "password_hash", existing_type=sa.Text(), nullable=False)
    op.execute("UPDATE admin_users SET status = 'inactive' WHERE status = 'invited'")
    op.drop_constraint("ck_admin_users_status", "admin_users", type_="check")
    op.create_check_constraint(
        "ck_admin_users_status",
        "admin_users",
        "status IN ('active', 'inactive', 'suspended')",
    )

    op.drop_index("ix_admin_role_clinics_clinic_id", table_name="admin_role_clinics")
    op.drop_index("ix_admin_role_clinics_role_id", table_name="admin_role_clinics")
    op.drop_table("admin_role_clinics")

    op.drop_index("ix_admin_role_permissions_role_id", table_name="admin_role_permissions")
    op.drop_table("admin_role_permissions")

    op.execute("ALTER TABLE admin_roles ALTER COLUMN id DROP DEFAULT")
    op.execute("DROP SEQUENCE IF EXISTS admin_roles_id_seq")
    op.drop_constraint("ck_admin_roles_clinic_scope_type", "admin_roles", type_="check")
    op.drop_constraint("ck_admin_roles_status", "admin_roles", type_="check")
    op.drop_column("admin_roles", "updated_at")
    op.drop_column("admin_roles", "clinic_scope_values_json")
    op.drop_column("admin_roles", "clinic_scope_type")
    op.drop_column("admin_roles", "is_system")
    op.drop_column("admin_roles", "status")
