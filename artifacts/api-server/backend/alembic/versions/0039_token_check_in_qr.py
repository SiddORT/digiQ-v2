"""Add and backfill opaque patient token arrival codes."""

import secrets

from alembic import op
import sqlalchemy as sa

revision = "0039_token_check_in_qr"
down_revision = "0038_front_desk_module"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("queue_bookings", sa.Column("check_in_code", sa.String(43), nullable=True))
    connection = op.get_bind()
    # Bounded batches; no database extension or predictable IDs used as entropy.
    while True:
        ids = connection.execute(sa.text(
            "SELECT id FROM queue_bookings WHERE check_in_code IS NULL LIMIT 1000"
        )).scalars().all()
        if not ids:
            break
        connection.execute(
            sa.text("UPDATE queue_bookings SET check_in_code = :code WHERE id = :id"),
            [{"id": booking_id, "code": secrets.token_urlsafe(32)} for booking_id in ids],
        )
    op.alter_column("queue_bookings", "check_in_code", nullable=False)
    op.create_index("ix_queue_bookings_check_in_code", "queue_bookings", ["check_in_code"], unique=True)


def downgrade():
    op.drop_index("ix_queue_bookings_check_in_code", table_name="queue_bookings")
    op.drop_column("queue_bookings", "check_in_code")
