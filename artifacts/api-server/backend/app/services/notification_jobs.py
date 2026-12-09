"""Bounded background delivery using independent sessions, never request-owned ORM objects."""

import logging
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore

from app.database import SessionLocal

logger = logging.getLogger("digiq.notification_jobs")
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="digiq-notifications")
_capacity = BoundedSemaphore(100)


def _deliver_batch(notifications: list[dict]) -> None:
    from app.services.notification_service import dispatch_template_notifications

    try:
        with SessionLocal() as db:
            for notification in notifications:
                try:
                    # Re-check current channel/template status at delivery time.
                    dispatch_template_notifications(db, **notification)
                except Exception:
                    db.rollback()
                    logger.exception("Background notification delivery failed")
    finally:
        _capacity.release()


def enqueue_template_notifications(notifications: list[dict]) -> bool:
    if not notifications:
        return True
    if not _capacity.acquire(blocking=False):
        logger.error("Notification backlog full; skipped a batch of %s deliveries", len(notifications))
        return False
    try:
        _executor.submit(_deliver_batch, notifications)
        return True
    except Exception:
        _capacity.release()
        logger.exception("Could not schedule notification delivery")
        return False
