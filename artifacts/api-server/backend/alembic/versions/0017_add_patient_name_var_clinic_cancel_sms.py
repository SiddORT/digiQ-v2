"""Add patient_name variable to appointment_cancelled_by_clinic SMS template."""

import json
from alembic import op
import sqlalchemy as sa

revision = "0017_add_patient_name_cancel"
down_revision = "0016_add_reason_var_cancel_sms"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    row = conn.execute(
        sa.text(
            "SELECT id, variables_json FROM communication_templates "
            "WHERE channel = 'sms' AND template_key = 'appointment_cancelled_by_clinic'"
        )
    ).fetchone()
    if row is not None:
        try:
            variables = json.loads(row.variables_json or "[]")
            if not isinstance(variables, list):
                variables = []
        except Exception:
            variables = []
        if "patient_name" not in variables:
            variables.insert(0, "patient_name")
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
            "WHERE channel = 'sms' AND template_key = 'appointment_cancelled_by_clinic'"
        )
    ).fetchone()
    if row is not None:
        try:
            variables = json.loads(row.variables_json or "[]")
            if not isinstance(variables, list):
                variables = []
        except Exception:
            variables = []
        if "patient_name" in variables:
            variables = [v for v in variables if v != "patient_name"]
            conn.execute(
                sa.text(
                    "UPDATE communication_templates SET variables_json = :vars WHERE id = :id"
                ),
                {"vars": json.dumps(variables), "id": row.id},
            )
