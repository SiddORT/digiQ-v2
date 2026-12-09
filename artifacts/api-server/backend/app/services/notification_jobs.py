"""Bounded background delivery using independent sessions, never request-owned ORM objects."""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from threading import BoundedSemaphore, Condition

from app.database import SessionLocal

logger = logging.getLogger("digiq.notification_jobs")
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="digiq-notifications")
_capacity = BoundedSemaphore(100)
_pending_lock = Condition()
_pending_batches = 0


def _deliver_batch(notifications: list[dict]) -> None:
    global _pending_batches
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
        with _pending_lock:
            _pending_batches = max(0, _pending_batches - 1)
            if _pending_batches == 0:
                _pending_lock.notify_all()


def enqueue_template_notifications(notifications: list[dict]) -> bool:
    global _pending_batches
    if not notifications:
        return True
    batch = list(notifications)
    if not _capacity.acquire(blocking=False):
        logger.error("Notification backlog full; skipped a batch of %s deliveries", len(batch))
        return False
    with _pending_lock:
        _pending_batches += 1
    try:
        _executor.submit(_deliver_batch, batch)
        return True
    except Exception:
        with _pending_lock:
            _pending_batches = max(0, _pending_batches - 1)
            if _pending_batches == 0:
                _pending_lock.notify_all()
        _capacity.release()
        logger.exception("Could not schedule notification delivery")
        return False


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
