"""Add booking_date and arrival_time variables to consultation_completed SMS template."""

import json
from alembic import op
import sqlalchemy as sa

revision = "0019_add_date_arrival_done_sms"
down_revision = "0018_add_patient_name_remind"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    row = conn.execute(
        sa.text(
            "SELECT id, variables_json FROM communication_templates "
            "WHERE channel = 'sms' AND template_key = 'consultation_completed'"
        )
    ).fetchone()
    if row is not None:
        try:
            variables = json.loads(row.variables_json or "[]")
            if not isinstance(variables, list):
                variables = []
        except Exception:
            variables = []
        changed = False
        for var in ("booking_date", "arrival_time"):
            if var not in variables:
                variables.append(var)
                changed = True
        if changed:
            conn.execute(
                sa.text(
                    "UPDATE communication_templates SET variables_json = :vars WHERE id = :id"
                ),
                {"vars": json.dumps(variables), "id": row.id},
            )


def downgrade() -> None:
    conn = op.get_bind()
    row = conn.execute(
        sa.text(
            "SELECT id, variables_json FROM communication_templates "
            "WHERE channel = 'sms' AND template_key = 'consultation_completed'"
        )
    ).fetchone()
    if row is not None:
        try:
            variables = json.loads(row.variables_json or "[]")
            if not isinstance(variables, list):
                variables = []
        except Exception:
            variables = []
        updated = [v for v in variables if v not in ("booking_date", "arrival_time")]
        if updated != variables:
            conn.execute(
                sa.text(
                    "UPDATE communication_templates SET variables_json = :vars WHERE id = :id"
                ),
                {"vars": json.dumps(updated), "id": row.id},
            )
