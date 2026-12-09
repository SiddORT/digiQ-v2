from sqlalchemy.orm import Session

from app.models import CommunicationLog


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
) -> CommunicationLog:
    entry = CommunicationLog(
        channel=channel,
        recipient=recipient.strip()[:255],
        owner_name=(owner_name or "Unknown").strip()[:160],
        owner_type=owner_type if owner_type in ("clinic", "patient", "doctor", "admin") else "admin",
        template_key=template_key[:80] if template_key else None,
        subject=subject[:255] if subject else None,
        message_preview=message_preview[:2000] if message_preview else None,
        provider=provider[:64] if provider else None,
        status=status if status in ("sent", "failed", "queued") else "failed",
        error_message=error_message[:2000] if error_message else None,
        gateway_response=gateway_response[:2000] if gateway_response else None,
    )
    db.add(entry)
    return entry
