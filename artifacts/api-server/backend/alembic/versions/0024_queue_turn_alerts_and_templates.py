"""Add turn_alerts_sent column on queue_bookings and room_name variable on queue turn templates.

Revision ID: 0024_queue_turn_alerts
Revises: 0023_opd_rooms_token_prefixes
Create Date: 2026-12-09 20:00:00.000000
"""

import json
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0024_queue_turn_alerts"
down_revision: Union[str, Sequence[str], None] = "0023_opd_rooms_token_prefixes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _add_vars_to_template(conn, channel: str, template_key: str, new_vars: list[str], activate: bool = False) -> None:
    row = conn.execute(
        sa.text(
            "SELECT id, variables_json, is_active FROM communication_templates "
            "WHERE channel = :channel AND template_key = :key"
        ),
        {"channel": channel, "key": template_key},
    ).fetchone()
    if row is None:
        return
    try:
        variables = json.loads(row.variables_json or "[]")
        if not isinstance(variables, list):
            variables = []
    except Exception:
        variables = []
    changed = False
    for var in new_vars:
        if var not in variables:
            variables.append(var)
            changed = True
    if changed or (activate and not row.is_active):
        if activate:
            conn.execute(
                sa.text(
                    "UPDATE communication_templates SET variables_json = :vars, is_active = true WHERE id = :id"
                ),
                {"vars": json.dumps(variables), "id": row.id},
            )
        else:
            conn.execute(
                sa.text(
                    "UPDATE communication_templates SET variables_json = :vars WHERE id = :id"
                ),
                {"vars": json.dumps(variables), "id": row.id},
            )


def upgrade() -> None:
    op.add_column(
        "queue_bookings",
        sa.Column("turn_alerts_sent", sa.String(length=64), nullable=True),
    )

    conn = op.get_bind()
    _add_vars_to_template(
        conn,
        "sms",
        "queue_turn_approaching",
        ["patient_name", "room_name"],
        activate=True,
    )
    _add_vars_to_template(
        conn,
        "sms",
        "token_called",
        ["room_name"],
        activate=False,
    )


def downgrade() -> None:
    op.drop_column("queue_bookings", "turn_alerts_sent")
