"""Split combined sms_whatsapp_notifications plan feature into sms_notifications and waba_notifications.

Revision ID: 0034_split_plan_comm_channels
Revises: 0033_queue_session_started_at
Create Date: 2026-12-10 21:00:00.000000
"""

import json
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0034_split_plan_comm_channels"
down_revision: Union[str, Sequence[str], None] = "0033_queue_session_started_at"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

LEGACY_KEY = "sms_whatsapp_notifications"
SMS_KEY = "sms_notifications"
WABA_KEY = "waba_notifications"


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text("SELECT id, features_json FROM subscription_plans")
    ).fetchall()

    for row in rows:
        plan_id = row[0]
        raw_features = row[1]
        if not isinstance(raw_features, list) or LEGACY_KEY not in raw_features:
            continue

        updated: list[str] = []
        for key in raw_features:
            if key == LEGACY_KEY:
                for replacement in (SMS_KEY, WABA_KEY):
                    if replacement not in updated:
                        updated.append(replacement)
            elif key not in updated:
                updated.append(key)

        bind.execute(
            sa.text(
                "UPDATE subscription_plans SET features_json = CAST(:features AS jsonb) WHERE id = :id"
            ),
            {"features": json.dumps(updated), "id": plan_id},
        )


def downgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text("SELECT id, features_json FROM subscription_plans")
    ).fetchall()

    for row in rows:
        plan_id = row[0]
        raw_features = row[1]
        if not isinstance(raw_features, list):
            continue
        if SMS_KEY not in raw_features and WABA_KEY not in raw_features:
            continue

        updated: list[str] = []
        for key in raw_features:
            if key in (SMS_KEY, WABA_KEY):
                if LEGACY_KEY not in updated:
                    updated.append(LEGACY_KEY)
            elif key not in updated:
                updated.append(key)

        bind.execute(
            sa.text(
                "UPDATE subscription_plans SET features_json = CAST(:features AS jsonb) WHERE id = :id"
            ),
            {"features": json.dumps(updated), "id": plan_id},
        )
