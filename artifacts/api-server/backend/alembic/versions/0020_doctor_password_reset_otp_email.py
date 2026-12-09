"""Update doctor_password_reset_link email template to deliver a 6-digit OTP."""

import json

from alembic import op
import sqlalchemy as sa

revision = "0020_doctor_pw_reset_otp_email"
down_revision = "0020_doctor_login_otp"
branch_labels = None
depends_on = None

NEW_NAME = "Doctor Password Reset OTP"
NEW_DESCRIPTION = "Sent to a doctor's email with a 6-digit OTP to reset their Doctor Portal password."
NEW_SUBJECT = "Your DigiQ Doctor Portal password reset OTP"
NEW_VARIABLES = ["doctor_name", "otp", "expiry_minutes"]

OLD_NAME = "Doctor Password Reset Link"
OLD_DESCRIPTION = "Sent to a doctor's email with a one-time link to reset their Doctor Portal password."
OLD_SUBJECT = "Reset your DigiQ Doctor Portal password"
OLD_VARIABLES = ["doctor_name", "reset_url", "expiry_minutes"]


def upgrade() -> None:
    from app.services.messaging_service import DEFAULT_DOCTOR_PASSWORD_RESET_LINK_EMAIL_HTML

    conn = op.get_bind()
    row = conn.execute(
        sa.text(
            "SELECT id, subject, body FROM communication_templates "
            "WHERE channel = 'email' AND template_key = 'doctor_password_reset_link'"
        )
    ).fetchone()
    if row is None:
        return

    update_fields: dict[str, object] = {
        "id": row.id,
        "name": NEW_NAME,
        "description": NEW_DESCRIPTION,
        "variables_json": json.dumps(NEW_VARIABLES),
    }
    set_clauses = [
        "name = :name",
        "description = :description",
        "variables_json = :variables_json",
        "is_active = TRUE",
    ]
    if (row.subject or "").strip() in ("", OLD_SUBJECT):
        update_fields["subject"] = NEW_SUBJECT
        set_clauses.append("subject = :subject")
    if not row.body or "{{reset_url}}" in row.body:
        update_fields["body"] = DEFAULT_DOCTOR_PASSWORD_RESET_LINK_EMAIL_HTML
        set_clauses.append("body = :body")

    conn.execute(
        sa.text(
            f"UPDATE communication_templates SET {', '.join(set_clauses)} WHERE id = :id"
        ),
        update_fields,
    )


def downgrade() -> None:
    conn = op.get_bind()
    row = conn.execute(
        sa.text(
            "SELECT id FROM communication_templates "
            "WHERE channel = 'email' AND template_key = 'doctor_password_reset_link'"
        )
    ).fetchone()
    if row is None:
        return

    conn.execute(
        sa.text(
            "UPDATE communication_templates "
            "SET name = :name, description = :description, subject = :subject, "
            "variables_json = :variables_json, is_active = FALSE "
            "WHERE id = :id"
        ),
        {
            "id": row.id,
            "name": OLD_NAME,
            "description": OLD_DESCRIPTION,
            "subject": OLD_SUBJECT,
            "variables_json": json.dumps(OLD_VARIABLES),
        },
    )
