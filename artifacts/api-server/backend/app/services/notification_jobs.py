"""Bounded background delivery using independent sessions, never request-owned ORM objects."""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore, Condition
from typing import Any, Callable

from sqlalchemy.orm import Session

from app.database import SessionLocal

logger = logging.getLogger("digiq.notification_jobs")
_executor = ThreadPoolExecutor(max_workers=6, thread_name_prefix="digiq-notifications")
_capacity = BoundedSemaphore(250)
_pending_lock = Condition()
_pending_batches = 0


def _finish_job() -> None:
    global _pending_batches
    _capacity.release()
    with _pending_lock:
        _pending_batches = max(0, _pending_batches - 1)
        if _pending_batches == 0:
            _pending_lock.notify_all()


def _submit_job(fn: Callable[..., None], *args: Any, label: str = "notification") -> bool:
    global _pending_batches
    if not _capacity.acquire(blocking=False):
        logger.error("Notification backlog full; skipped background %s job", label)
        return False
    with _pending_lock:
        _pending_batches += 1
    try:
        _executor.submit(fn, *args)
        return True
    except Exception:
        with _pending_lock:
            _pending_batches = max(0, _pending_batches - 1)
            if _pending_batches == 0:
                _pending_lock.notify_all()
        _capacity.release()
        logger.exception("Could not schedule background %s job", label)
        return False


def _deliver_single(notification: dict) -> None:
    from app.services.notification_service import dispatch_template_notifications

    try:
        with SessionLocal() as db:
            try:
                # Re-check current channel/template status at delivery time.
                dispatch_template_notifications(db, **notification)
            except Exception:
                db.rollback()
                logger.exception("Background notification delivery failed")
    finally:
        _finish_job()


def enqueue_template_notifications(notifications: list[dict]) -> bool:
    if not notifications:
        return True
    queued_all = True
    for notification in notifications:
        if not _submit_job(_deliver_single, dict(notification), label="template-notification"):
            queued_all = False
    return queued_all


def _deliver_support_ticket_alerts(kwargs: dict[str, Any]) -> None:
    from app.services.notification_service import send_support_ticket_external_alerts

    try:
        with SessionLocal() as db:
            try:
                send_support_ticket_external_alerts(db, **kwargs)
            except Exception:
                db.rollback()
                logger.exception("Background support ticket external alert failed")
    finally:
        _finish_job()


def enqueue_support_ticket_external_alerts(**kwargs: Any) -> bool:
    if not kwargs:
        return True
    return _submit_job(_deliver_support_ticket_alerts, dict(kwargs), label="support-ticket-alert")


def _deliver_direct_templates(deliveries: list[dict[str, Any]]) -> None:
    from app.services import messaging_service
    from app.services.communication_log_service import record_communication_log

    try:
        with SessionLocal() as db:
            for item in deliveries:
                try:
                    channel = item["channel"]
                    template_key = item["template_key"]
                    recipient = item["recipient"]
                    variables = dict(item.get("variables") or {})
                    log_cfg: dict[str, Any] | None = item.get("log")
                    on_result = item.get("on_result")

                    if channel == "email":
                        delivery = messaging_service.send_template_email(
                            db,
                            template_key=template_key,
                            to_email=recipient,
                            variables=variables,
                        )
                    elif channel == "sms":
                        delivery = messaging_service.send_template_sms(
                            db,
                            template_key=template_key,
                            to_phone=recipient,
                            variables=variables,
                        )
                    else:
                        logger.warning("Unknown direct delivery channel: %s", channel)
                        continue

                    if on_result is not None:
                        on_result(db, delivery)

                    if log_cfg is not None:
                        should_log = (
                            not log_cfg.get("log_only_if_attempted")
                            or delivery.attempted
                            or delivery.sent
                        )
                        if should_log:
                            unattempted_status = log_cfg.get("unattempted_status", "failed")
                            status = (
                                "sent"
                                if delivery.sent
                                else ("failed" if delivery.attempted else unattempted_status)
                            )
                            unattempted_provider = log_cfg.get("unattempted_provider")
                            provider = (
                                log_cfg["provider"]
                                if (delivery.attempted or not unattempted_provider)
                                else unattempted_provider
                            )
                            default_error = log_cfg.get(
                                "default_error",
                                "Email delivery failed." if channel == "email" else "SMS delivery failed.",
                            )
                            record_communication_log(
                                db,
                                channel=channel,
                                recipient=recipient,
                                owner_name=log_cfg["owner_name"],
                                owner_type=log_cfg["owner_type"],
                                template_key=template_key,
                                subject=log_cfg.get("subject"),
                                message_preview=log_cfg["message_preview"],
                                provider=provider,
                                status=status,
                                error_message=None if delivery.sent else (delivery.reason or default_error),
                                clinic_id=log_cfg.get("clinic_id"),
                            )

                    db.commit()
                except Exception:
                    db.rollback()
                    logger.exception("Background direct template delivery failed")
    finally:
        _finish_job()


def enqueue_direct_template_deliveries(deliveries: list[dict[str, Any]]) -> bool:
    if not deliveries:
        return True
    return _submit_job(_deliver_direct_templates, list(deliveries), label="direct-template")


def _deliver_raw_email(job: dict[str, Any]) -> None:
    from app.services import messaging_service
    from app.services.communication_log_service import record_communication_log

    try:
        with SessionLocal() as db:
            try:
                delivery = messaging_service.send_raw_email(
                    db,
                    to_email=job["to_email"],
                    subject=job["subject"],
                    html_body=job["html_body"],
                    require_enabled=bool(job.get("require_enabled", True)),
                )
                on_result = job.get("on_result")
                if on_result is not None:
                    on_result(db, delivery)

                log_cfg: dict[str, Any] | None = job.get("log")
                if log_cfg is not None:
                    should_log = (
                        not log_cfg.get("log_only_if_attempted")
                        or delivery.attempted
                        or delivery.sent
                    )
                    if should_log:
                        preview_sent = log_cfg.get("message_preview_sent")
                        preview_failed = log_cfg.get("message_preview_failed")
                        preview = (
                            preview_sent
                            if delivery.sent and preview_sent
                            else (
                                preview_failed
                                if (not delivery.sent) and preview_failed
                                else log_cfg["message_preview"]
                            )
                        )
                        record_communication_log(
                            db,
                            channel="email",
                            recipient=job["to_email"],
                            owner_name=log_cfg["owner_name"],
                            owner_type=log_cfg["owner_type"],
                            template_key=log_cfg["template_key"],
                            subject=job["subject"],
                            message_preview=preview,
                            provider=log_cfg.get("provider", "smtp"),
                            status="sent" if delivery.sent else "failed",
                            error_message=None if delivery.sent else (delivery.reason or "SMTP delivery failed."),
                            clinic_id=log_cfg.get("clinic_id"),
                        )
                db.commit()
            except Exception:
                db.rollback()
                logger.exception("Background raw email delivery failed")
    finally:
        _finish_job()


def enqueue_raw_email_delivery(
    *,
    to_email: str,
    subject: str,
    html_body: str,
    require_enabled: bool = True,
    log: dict[str, Any] | None = None,
    on_result: Callable[[Session, Any], None] | None = None,
) -> bool:
    job = {
        "to_email": to_email,
        "subject": subject,
        "html_body": html_body,
        "require_enabled": require_enabled,
        "log": log,
        "on_result": on_result,
    }
    return _submit_job(_deliver_raw_email, job, label="raw-email")


def wait_for_pending_notifications(timeout: float = 5.0) -> bool:
    """Wait until all currently enqueued notification batches complete, or return False on timeout."""
    deadline = time.monotonic() + timeout
    with _pending_lock:
        while _pending_batches > 0:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            _pending_lock.wait(timeout=remaining)
        return True
