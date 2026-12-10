"""Add salutation column to clinic_doctors and doctor_accounts with backfill.

Revision ID: 0032_doctor_salutations
Revises: 0031_room_daily_token_uq
Create Date: 2026-12-10 18:00:00.000000
"""

from typing import Sequence, Union
import re

import sqlalchemy as sa
from alembic import op

revision: str = "0032_doctor_salutations"
down_revision: Union[str, Sequence[str], None] = "0031_room_daily_token_uq"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_CANONICAL_BY_KEY: dict[str, str] = {
    "dr": "Dr.",
    "dr.": "Dr.",
    "prof": "Prof.",
    "prof.": "Prof.",
    "prof dr": "Prof. Dr.",
    "prof. dr": "Prof. Dr.",
    "prof dr.": "Prof. Dr.",
    "prof. dr.": "Prof. Dr.",
    "mr": "Mr.",
    "mr.": "Mr.",
    "mrs": "Mrs.",
    "mrs.": "Mrs.",
    "ms": "Ms.",
    "ms.": "Ms.",
}

_LEADING_SALUTATION_RE = re.compile(
    r"^(prof\.?\s+dr\.?|dr\.?|prof\.?|mrs\.?|ms\.?|mr\.?)(?:\s+|$)(.*)$",
    flags=re.IGNORECASE,
)


def _extract_leading_salutation(full_name: str | None) -> tuple[str | None, str]:
    cleaned = " ".join((full_name or "").strip().split())
    if not cleaned:
        return None, ""
    first_salutation: str | None = None
    remaining = cleaned
    while True:
        match = _LEADING_SALUTATION_RE.match(remaining)
        if not match:
            break
        raw_prefix = " ".join(match.group(1).strip().split()).lower()
        tail = match.group(2).strip()
        if not tail:
            break
        canonical = _CANONICAL_BY_KEY.get(raw_prefix)
        if canonical is None:
            break
        if first_salutation is None:
            first_salutation = canonical
        elif first_salutation == "Prof." and canonical == "Dr.":
            first_salutation = "Prof. Dr."
        remaining = tail
    return first_salutation, remaining


def upgrade() -> None:
    op.add_column(
        "doctor_accounts",
        sa.Column("salutation", sa.String(length=24), nullable=True),
    )
    op.create_check_constraint(
        "ck_doctor_accounts_salutation",
        "doctor_accounts",
        "salutation IS NULL OR salutation IN ('Dr.', 'Prof.', 'Prof. Dr.', 'Mr.', 'Mrs.', 'Ms.')",
    )

    op.add_column(
        "clinic_doctors",
        sa.Column("salutation", sa.String(length=24), nullable=True),
    )
    op.create_check_constraint(
        "ck_clinic_doctors_salutation",
        "clinic_doctors",
        "salutation IS NULL OR salutation IN ('Dr.', 'Prof.', 'Prof. Dr.', 'Mr.', 'Mrs.', 'Ms.')",
    )

    conn = op.get_bind()

    for table_name in ("doctor_accounts", "clinic_doctors"):
        rows = conn.execute(
            sa.text(f"SELECT id, full_name FROM {table_name} WHERE full_name IS NOT NULL")
        ).fetchall()
        for row_id, raw_name in rows:
            salutation, clean_name = _extract_leading_salutation(raw_name)
            if salutation is not None and clean_name:
                conn.execute(
                    sa.text(
                        f"UPDATE {table_name} SET salutation = :sal, full_name = :name WHERE id = :id"
                    ),
                    {"sal": salutation, "name": clean_name, "id": row_id},
                )

    # Remove hardcoded "Dr. " immediately before {{doctor_name}} in stored templates
    # so {{doctor_name}} can carry each doctor's configured salutation cleanly.
    tpl_rows = conn.execute(
        sa.text(
            "SELECT id, subject, body FROM communication_templates "
            "WHERE subject LIKE '%doctor_name%' OR body LIKE '%doctor_name%'"
        )
    ).fetchall()
    dr_placeholder_re = re.compile(r"\bDr\.\s+(\{\{\s*doctor_name\s*\}\})")
    for tpl_id, subject, body in tpl_rows:
        new_subject = dr_placeholder_re.sub(r"\1", subject) if subject else subject
        new_body = dr_placeholder_re.sub(r"\1", body) if body else body
        if new_subject != subject or new_body != body:
            conn.execute(
                sa.text(
                    "UPDATE communication_templates SET subject = :subject, body = :body WHERE id = :id"
                ),
                {"subject": new_subject, "body": new_body, "id": tpl_id},
            )


def downgrade() -> None:
    conn = op.get_bind()
    for table_name in ("clinic_doctors", "doctor_accounts"):
        rows = conn.execute(
            sa.text(
                f"SELECT id, salutation, full_name FROM {table_name} WHERE salutation IS NOT NULL"
            )
        ).fetchall()
        for row_id, salutation, full_name in rows:
            combined = f"{salutation} {full_name}".strip()[:160]
            conn.execute(
                sa.text(f"UPDATE {table_name} SET full_name = :name WHERE id = :id"),
                {"name": combined, "id": row_id},
            )

    op.drop_constraint("ck_clinic_doctors_salutation", "clinic_doctors", type_="check")
    op.drop_column("clinic_doctors", "salutation")
    op.drop_constraint("ck_doctor_accounts_salutation", "doctor_accounts", type_="check")
    op.drop_column("doctor_accounts", "salutation")
