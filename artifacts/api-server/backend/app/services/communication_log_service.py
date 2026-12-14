import logging
import uuid
from sqlalchemy.orm import Session

from app.models import CommunicationLog

logger = logging.getLogger("digiq.communication_log")

# System-generated quota and expiry alert emails must never count against a clinic's monthly quota.
UNMETERED_QUOTA_TEMPLATE_KEYS: frozenset[str] = frozenset(
    {
        "clinic_quota_warning",
        "clinic_quota_exceeded",
        "admin_clinic_quota_warning",
        "admin_clinic_quota_exceeded",
        "clinic_plan_expiry_reminder",
        "admin_clinic_plan_expiry_alert",
        "clinic_plan_expired",
        "admin_clinic_plan_expired_alert",
    }
)


def _coerce_clinic_uuid(raw: uuid.UUID | str | None) -> uuid.UUID | None:
    if raw is None:
        return None
    if isinstance(raw, uuid.UUID):
        return raw
    try:
        return uuid.UUID(str(raw).strip())
    except (ValueError, TypeError):
        return None


def record_communication_log(
    db: Session,
    *,
    channel: str,
    recipient: str,
    owner_name: str,
    owner_type: str,
    status: str,
    template_key: str | None = None,
    subject: str | None = None,
    message_preview: str | None = None,
    provider: str | None = None,
    error_message: str | None = None,
    gateway_response: str | None = None,
    clinic_id: uuid.UUID | str | None = None,
    meter_quota: bool = True,
) -> CommunicationLog:
    parsed_clinic_id = _coerce_clinic_uuid(clinic_id)
    normalized_status = status if status in ("sent", "failed", "queued") else "failed"
    entry = CommunicationLog(
        clinic_id=parsed_clinic_id,
        channel=channel,
        recipient=recipient.strip()[:255],
        owner_name=(owner_name or "Unknown").strip()[:160],
        owner_type=owner_type if owner_type in ("clinic", "patient", "doctor", "admin") else "admin",
        template_key=template_key[:80] if template_key else None,
        subject=subject[:255] if subject else None,
        message_preview=message_preview[:2000] if message_preview else None,
        provider=provider[:64] if provider else None,
        status=normalized_status,
        error_message=error_message[:2000] if error_message else None,
        gateway_response=gateway_response[:2000] if gateway_response else None,
    )
    db.add(entry)

    should_meter = (
        meter_quota
        and parsed_clinic_id is not None
        and normalized_status == "sent"
        and channel in ("sms", "email")
        and (template_key or "") not in UNMETERED_QUOTA_TEMPLATE_KEYS
    )
    if should_meter:
        try:
            from app.services.clinic_quota_service import record_clinic_messaging_usage

            record_clinic_messaging_usage(
                db,
                clinic_id=parsed_clinic_id,
                channel=channel,
                count=1,
            )
        except Exception:
            logger.exception(
                "Failed to record monthly %s quota usage for clinic %s",
                channel,
                parsed_clinic_id,
            )

    return entry
