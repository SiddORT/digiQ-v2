"""Remove the unsupported Admin password-change SMS template."""

from alembic import op
import sqlalchemy as sa

revision = "0015_remove_admin_password_sms"
down_revision = "0014_admin_rbac_tokens"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        sa.text(
            "DELETE FROM communication_templates "
            "WHERE channel = 'sms' AND template_key = 'admin_password_changed'"
        )
    )


def downgrade() -> None:
    # Removed SMS content is intentionally not recreated.
    pass
