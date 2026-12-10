"""Scheduled end-of-day OPD & token summary aggregation and email dispatch."""

import asyncio
import hashlib
import html
import logging
import os
import re
import sys
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.config import settings
from app.database import SessionLocal
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationTemplate,
    DailySummaryDispatch,
    DoctorAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.services.doctor_name_service import format_doctor
from app.services.messaging_service import ensure_default_templates
from app.services.notification_service import (
    build_portal_url,
    dispatch_template_notifications,
    notify_super_admin_daily_summary_failed,
)
from app.services.patient_booking_service import IST

logger = logging.getLogger("digiq.daily_summary")

CLINIC_DAILY_SUMMARY_KEY = "clinic_daily_summary"
CLINIC_GROUP_DAILY_SUMMARY_KEY = "clinic_group_daily_summary"
DOCTOR_DAILY_SUMMARY_KEY = "doctor_daily_summary"

ACTIVE_TOKEN_STATUSES = frozenset({"booked", "checked_in", "in_consultation"})
MISSED_TOKEN_STATUSES = frozenset({"missed", "no_show"})


@dataclass
class TokenCounters:
    total: int = 0
    completed: int = 0
    active: int = 0
    missed: int = 0
    cancelled: int = 0

    def add(self, status: str) -> None:
        self.total += 1
        if status == "completed":
            self.completed += 1
        elif status in ACTIVE_TOKEN_STATUSES:
            self.active += 1
        elif status in MISSED_TOKEN_STATUSES:
            self.missed += 1
        elif status == "cancelled":
            self.cancelled += 1


@dataclass
class DoctorDigestGroup:
    recipient_id: str
    display_name: str
    email: str
    daily_summary_enabled: bool = True
    daily_summary_hour_ist: int | None = None
    clinic_doctor_ids: set[uuid.UUID] = field(default_factory=set)
    assigned_locations: set[tuple[uuid.UUID, uuid.UUID | None]] = field(default_factory=set)


def resolve_daily_summary_hour_ist(preferred_hour: int | None) -> int:
    """Return a valid 0..23 IST hour, falling back to the global default."""
    if preferred_hour is not None and 0 <= preferred_hour <= 23:
        return preferred_hour
    return settings.daily_summary_hour_ist


def _check_recipient_eligibility(
    *,
    enabled: bool,
    preferred_hour: int | None,
    now_ist: datetime,
    enforce_hour: bool,
) -> str | None:
    """Return skip reason ('opted_out' or 'not_due'), or None if eligible to dispatch."""
    if not enabled:
        return "opted_out"
    if enforce_hour and now_ist.hour < resolve_daily_summary_hour_ist(preferred_hour):
        return "not_due"
    return None


def _strip_dr_prefix(name: str) -> str:
    cleaned = re.sub(r"^\s*dr\.?\s+", "", (name or "").strip(), flags=re.IGNORECASE)
    return cleaned or (name or "").strip() or "Doctor"


def _format_summary_date(d: date) -> str:
    return d.strftime("%d %b %Y")


def _format_doctor_label(name: str) -> str:
    cleaned = (name or "").strip()
    return cleaned or "Doctor"


def _render_four_col_rows(
    rows: list[tuple[str, int, int, int]],
    *,
    empty_message: str,
) -> str:
    if not rows:
        return (
            f'<tr><td colspan="4" style="padding:12px;text-align:center;color:#64748B;font-size:12px;">'
            f"{html.escape(empty_message)}</td></tr>"
        )
    parts: list[str] = []
    last_idx = len(rows) - 1
    for idx, (label, opds, total, completed) in enumerate(rows):
        border = "border-bottom:1px solid #EDF2FA;" if idx < last_idx else ""
        parts.append(
            "<tr>"
            f'<td style="padding:9px 12px;{border}color:#172B4D;font-weight:600;">{html.escape(label)}</td>'
            f'<td align="right" style="padding:9px 10px;{border}color:#4A5975;">{opds}</td>'
            f'<td align="right" style="padding:9px 10px;{border}color:#172B4D;font-weight:600;">{total}</td>'
            f'<td align="right" style="padding:9px 12px;{border}color:#0F766E;font-weight:600;">{completed}</td>'
            "</tr>"
        )
    return "".join(parts)


def _render_branch_rows(
    rows: list[tuple[str, int, int, int, int]],
    *,
    empty_message: str,
) -> str:
    if not rows:
        return (
            f'<tr><td colspan="5" style="padding:12px;text-align:center;color:#64748B;font-size:12px;">'
            f"{html.escape(empty_message)}</td></tr>"
        )
    parts: list[str] = []
    last_idx = len(rows) - 1
    for idx, (label, opds, doctors, total, completed) in enumerate(rows):
        border = "border-bottom:1px solid #EDF2FA;" if idx < last_idx else ""
        parts.append(
            "<tr>"
            f'<td style="padding:9px 10px;{border}color:#172B4D;font-weight:600;">{html.escape(label)}</td>'
            f'<td align="right" style="padding:9px 8px;{border}color:#4A5975;">{opds}</td>'
            f'<td align="right" style="padding:9px 8px;{border}color:#4A5975;">{doctors}</td>'
            f'<td align="right" style="padding:9px 8px;{border}color:#172B4D;font-weight:600;">{total}</td>'
            f'<td align="right" style="padding:9px 10px;{border}color:#0F766E;font-weight:600;">{completed}</td>'
            "</tr>"
        )
    return "".join(parts)


def _template_active_map(db: Session) -> dict[str, bool]:
    ensure_default_templates(db)
    keys = (
        CLINIC_DAILY_SUMMARY_KEY,
        CLINIC_GROUP_DAILY_SUMMARY_KEY,
        DOCTOR_DAILY_SUMMARY_KEY,
    )
    rows = db.scalars(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "email",
            CommunicationTemplate.template_key.in_(keys),
        )
    ).all()
    active_map = {k: False for k in keys}
    for row in rows:
        active_map[row.template_key] = bool(row.is_active)
    return active_map


def _active_summary_templates(db: Session) -> dict[str, bool]:
    active_map = _template_active_map(db)
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    if smtp_row is None or not smtp_row.enabled:
        return {
            CLINIC_DAILY_SUMMARY_KEY: False,
            CLINIC_GROUP_DAILY_SUMMARY_KEY: False,
            DOCTOR_DAILY_SUMMARY_KEY: False,
        }
    return active_map


def get_daily_summary_status(db: Session, *, summary_date: date) -> dict:
    """Return SMTP/template readiness and dispatch status counts for a given summary date."""
    template_active = _template_active_map(db)
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    smtp_enabled = bool(smtp_row and smtp_row.enabled)

    dispatches = db.scalars(
        select(DailySummaryDispatch)
        .where(DailySummaryDispatch.summary_date == summary_date)
        .order_by(DailySummaryDispatch.dispatched_at.desc())
    ).all()

    sent_count = 0
    failed_count = 0
    claimed_count = 0
    failed_items: list[dict] = []
    for d in dispatches:
        if d.status == "sent":
            sent_count += 1
        elif d.status == "failed":
            failed_count += 1
            if len(failed_items) < 25:
                dt = d.dispatched_at
                if dt is not None and dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                failed_items.append(
                    {
                        "id": str(d.id),
                        "recipientType": d.recipient_type,
                        "recipientEmail": d.recipient_email,
                        "templateKey": d.template_key,
                        "errorMessage": d.error_message or "Email delivery failed.",
                        "dispatchedAt": dt.isoformat() if dt else None,
                    }
                )
        elif d.status == "claimed":
            claimed_count += 1

    any_template_active = any(template_active.values())
    return {
        "summaryDate": summary_date.isoformat(),
        "smtpEnabled": smtp_enabled,
        "templatesActive": template_active,
        "anyTemplateActive": any_template_active,
        "ready": smtp_enabled and any_template_active,
        "counts": {
            "total": len(dispatches),
            "sent": sent_count,
            "failed": failed_count,
            "claimed": claimed_count,
        },
        "failedDispatches": failed_items,
    }


def _claim_dispatch(
    db: Session,
    *,
    summary_date: date,
    recipient_type: str,
    recipient_id: str,
    recipient_email: str,
    template_key: str,
    now_utc: datetime,
    retry_failed: bool = False,
    retry_only: bool = False,
) -> uuid.UUID | None:
    """
    Atomically claim a daily summary dispatch slot; returns row ID or None if not claimable.

    - Default (`retry_failed=False, retry_only=False`): inserts a new `claimed` row only if none exists.
    - `retry_failed=True, retry_only=False`: inserts a new `claimed` row OR atomically re-claims an
      existing `failed` row. Existing `sent` or in-flight `claimed` rows are never overwritten.
    - `retry_only=True`: only atomically re-claims an existing `failed` row; unsent, `sent`, and
      in-flight `claimed` recipients are left untouched.
    """
    if retry_only:
        stmt = (
            update(DailySummaryDispatch)
            .where(
                DailySummaryDispatch.summary_date == summary_date,
                DailySummaryDispatch.recipient_type == recipient_type,
                DailySummaryDispatch.recipient_id == recipient_id,
                DailySummaryDispatch.status == "failed",
            )
            .values(
                recipient_email=recipient_email,
                template_key=template_key,
                status="claimed",
                error_message=None,
                dispatched_at=now_utc,
            )
            .returning(DailySummaryDispatch.id)
        )
        claimed_id = db.execute(stmt).scalar_one_or_none()
        db.commit()
        return claimed_id

    insert_stmt = pg_insert(DailySummaryDispatch).values(
        id=uuid.uuid4(),
        summary_date=summary_date,
        recipient_type=recipient_type,
        recipient_id=recipient_id,
        recipient_email=recipient_email,
        template_key=template_key,
        status="claimed",
        error_message=None,
        dispatched_at=now_utc,
        created_at=now_utc,
    )
    if retry_failed:
        stmt = insert_stmt.on_conflict_do_update(
            constraint="uq_daily_summary_dispatches_date_type_recipient",
            set_={
                "recipient_email": recipient_email,
                "template_key": template_key,
                "status": "claimed",
                "error_message": None,
                "dispatched_at": now_utc,
            },
            where=(DailySummaryDispatch.status == "failed"),
        ).returning(DailySummaryDispatch.id)
    else:
        stmt = insert_stmt.on_conflict_do_nothing(
            constraint="uq_daily_summary_dispatches_date_type_recipient"
        ).returning(DailySummaryDispatch.id)
    claimed_id = db.execute(stmt).scalar_one_or_none()
    db.commit()
    return claimed_id


def _finalize_dispatch(
    db: Session,
    dispatch_id: uuid.UUID,
    *,
    sent: bool,
    error_message: str | None = None,
) -> None:
    db.execute(
        update(DailySummaryDispatch)
        .where(DailySummaryDispatch.id == dispatch_id)
        .values(
            status="sent" if sent else "failed",
            error_message=None if sent else (error_message or "Email delivery failed."),
        )
    )
    db.commit()


def _dispatch_and_finalize(
    db: Session,
    dispatch_id: uuid.UUID,
    *,
    template_key: str,
    owner_type: str,
    owner_name: str,
    to_email: str,
    variables: dict[str, str],
) -> bool:
    try:
        result = dispatch_template_notifications(
            db,
            template_key=template_key,
            owner_type=owner_type,
            owner_name=owner_name,
            to_email=to_email,
            variables=variables,
            send_email=True,
            send_sms=False,
        )
        sent = bool(result["email"]["sent"])
        reason = result["email"].get("reason")
    except Exception as exc:
        db.rollback()
        logger.exception("Daily summary email dispatch error for %s (%s)", to_email, template_key)
        sent = False
        reason = str(exc) or "Email delivery failed."
    _finalize_dispatch(db, dispatch_id, sent=sent, error_message=reason)
    return sent


def _build_clinic_summary_variables(
    *,
    clinic_label: str,
    summary_date: date,
    bookings: list[QueueBooking],
    sessions: list[QueueSession],
    doctor_names: dict[uuid.UUID, str],
    portal_url: str,
) -> dict[str, str]:
    counters = TokenCounters()
    opd_keys: set[tuple[uuid.UUID, str, str]] = set()
    doctor_opds: dict[uuid.UUID, set[tuple[str, str]]] = defaultdict(set)
    doctor_counters: dict[uuid.UUID, TokenCounters] = defaultdict(TokenCounters)

    for s in sessions:
        opd_keys.add((s.doctor_id, s.slot_start_time, s.slot_end_time))
        doctor_opds[s.doctor_id].add((s.slot_start_time, s.slot_end_time))

    for b in bookings:
        counters.add(b.status)
        opd_keys.add((b.doctor_id, b.slot_start_time, b.slot_end_time))
        doctor_opds[b.doctor_id].add((b.slot_start_time, b.slot_end_time))
        doctor_counters[b.doctor_id].add(b.status)

    active_doctor_ids = set(doctor_opds.keys()) | set(doctor_counters.keys())
    breakdown_data: list[tuple[str, int, int, int]] = []
    for doc_id in active_doctor_ids:
        doc_c = doctor_counters[doc_id]
        doc_label = _format_doctor_label(doctor_names.get(doc_id, "Doctor"))
        breakdown_data.append((doc_label, len(doctor_opds[doc_id]), doc_c.total, doc_c.completed))
    breakdown_data.sort(key=lambda r: (-r[2], -r[1], r[0].lower()))

    return {
        "clinic_name": clinic_label,
        "summary_date": _format_summary_date(summary_date),
        "opds_run": str(len(opd_keys)),
        "doctors_on_duty": str(len(active_doctor_ids)),
        "total_tokens": str(counters.total),
        "completed_tokens": str(counters.completed),
        "active_tokens": str(counters.active),
        "missed_tokens": str(counters.missed),
        "cancelled_tokens": str(counters.cancelled),
        "doctor_breakdown_rows": _render_four_col_rows(
            breakdown_data,
            empty_message="No OPD activity recorded for this day.",
        ),
        "portal_url": portal_url,
    }


def _build_group_summary_variables(
    *,
    group_name: str,
    summary_date: date,
    active_branches: list[ClinicBranch],
    bookings: list[QueueBooking],
    sessions: list[QueueSession],
    branch_names_by_id: dict[uuid.UUID, str],
    portal_url: str,
) -> dict[str, str]:
    counters = TokenCounters()
    opd_keys: set[tuple[uuid.UUID | None, uuid.UUID, str, str]] = set()
    active_doctors: set[uuid.UUID] = set()

    branch_opds: dict[uuid.UUID | None, set[tuple[uuid.UUID, str, str]]] = defaultdict(set)
    branch_doctors: dict[uuid.UUID | None, set[uuid.UUID]] = defaultdict(set)
    branch_counters: dict[uuid.UUID | None, TokenCounters] = defaultdict(TokenCounters)

    for s in sessions:
        opd_keys.add((s.branch_id, s.doctor_id, s.slot_start_time, s.slot_end_time))
        active_doctors.add(s.doctor_id)
        branch_opds[s.branch_id].add((s.doctor_id, s.slot_start_time, s.slot_end_time))
        branch_doctors[s.branch_id].add(s.doctor_id)

    for b in bookings:
        counters.add(b.status)
        opd_keys.add((b.branch_id, b.doctor_id, b.slot_start_time, b.slot_end_time))
        active_doctors.add(b.doctor_id)
        branch_opds[b.branch_id].add((b.doctor_id, b.slot_start_time, b.slot_end_time))
        branch_doctors[b.branch_id].add(b.doctor_id)
        branch_counters[b.branch_id].add(b.status)

    # Show all active branches plus any branch_id (including None) that had activity today
    branch_ids_to_show: list[uuid.UUID | None] = [br.id for br in active_branches]
    seen_ids = set(branch_ids_to_show)
    for bid in set(branch_opds.keys()) | set(branch_counters.keys()):
        if bid not in seen_ids:
            branch_ids_to_show.append(bid)
            seen_ids.add(bid)

    breakdown_data: list[tuple[str, int, int, int, int]] = []
    for bid in branch_ids_to_show:
        label = branch_names_by_id.get(bid, "Main / Direct") if bid is not None else "Main / Direct"
        br_c = branch_counters[bid]
        breakdown_data.append(
            (label, len(branch_opds[bid]), len(branch_doctors[bid]), br_c.total, br_c.completed)
        )
    breakdown_data.sort(key=lambda r: (-r[3], -r[1], r[0].lower()))

    return {
        "group_name": group_name,
        "summary_date": _format_summary_date(summary_date),
        "active_branches": str(len(active_branches)),
        "opds_run": str(len(opd_keys)),
        "active_doctors": str(len(active_doctors)),
        "total_tokens": str(counters.total),
        "completed_tokens": str(counters.completed),
        "active_tokens": str(counters.active),
        "missed_tokens": str(counters.missed),
        "cancelled_tokens": str(counters.cancelled),
        "branch_breakdown_rows": _render_branch_rows(
            breakdown_data,
            empty_message="No active branches or OPD activity recorded for this day.",
        ),
        "portal_url": portal_url,
    }


def _collect_doctor_digest_groups(
    db: Session,
    *,
    active_clinic_ids: set[uuid.UUID],
    active_doctor_ids_from_day: set[uuid.UUID],
) -> list[DoctorDigestGroup]:
    all_clinic_doctors = db.scalars(
        select(ClinicDoctor).order_by(ClinicDoctor.updated_at.desc())
    ).all()

    relevant_docs: list[ClinicDoctor] = [
        doc
        for doc in all_clinic_doctors
        if (
            (doc.status == "active" and doc.clinic_id in active_clinic_ids)
            or doc.id in active_doctor_ids_from_day
        )
    ]
    if not relevant_docs:
        return []

    account_ids = {doc.doctor_account_id for doc in relevant_docs if doc.doctor_account_id is not None}
    accounts_by_id: dict[uuid.UUID, DoctorAccount] = {}
    if account_ids:
        for acc in db.scalars(select(DoctorAccount).where(DoctorAccount.id.in_(account_ids))).all():
            accounts_by_id[acc.id] = acc

    by_account: dict[uuid.UUID, DoctorDigestGroup] = {}
    account_id_by_email: dict[str, uuid.UUID] = {}

    # 1. Group account-linked doctors first so multi-clinic doctors get one consolidated digest
    linked_docs_by_account: dict[uuid.UUID, list[ClinicDoctor]] = defaultdict(list)
    standalone_docs: list[ClinicDoctor] = []
    for doc in relevant_docs:
        if doc.doctor_account_id is not None and doc.doctor_account_id in accounts_by_id:
            acc = accounts_by_id[doc.doctor_account_id]
            if acc.status == "suspended":
                continue
            linked_docs_by_account[acc.id].append(doc)
        else:
            standalone_docs.append(doc)

    for acc_id, docs in linked_docs_by_account.items():
        acc = accounts_by_id[acc_id]
        email = (acc.email or "").strip()
        if not email:
            for d in docs:
                candidate = (d.email or "").strip()
                if candidate:
                    email = candidate
                    break
        if not email:
            continue

        norm_email = email.lower()
        group = DoctorDigestGroup(
            recipient_id=f"account:{acc.id}",
            display_name=format_doctor(acc) if (acc.full_name or "").strip() else format_doctor(docs[0]),
            email=email,
            daily_summary_enabled=bool(acc.daily_summary_enabled),
            daily_summary_hour_ist=acc.daily_summary_hour_ist,
        )
        for d in docs:
            group.clinic_doctor_ids.add(d.id)
            if d.clinic_id is not None:
                group.assigned_locations.add((d.clinic_id, d.branch_id))
        by_account[acc_id] = group
        account_id_by_email[norm_email] = acc_id

    # 2. Merge standalone ClinicDoctor rows into matching email groups (or create email-keyed groups)
    standalone_by_email: dict[str, DoctorDigestGroup] = {}
    for d in standalone_docs:
        email = (d.email or "").strip()
        if not email:
            continue
        norm_email = email.lower()
        if norm_email in account_id_by_email:
            target = by_account[account_id_by_email[norm_email]]
        else:
            target = standalone_by_email.get(norm_email)
            if target is None:
                digest = hashlib.sha256(norm_email.encode("utf-8")).hexdigest()[:32]
                target = DoctorDigestGroup(
                    recipient_id=f"email:{digest}",
                    display_name=format_doctor(d),
                    email=email,
                )
                standalone_by_email[norm_email] = target
        target.clinic_doctor_ids.add(d.id)
        if d.clinic_id is not None:
            target.assigned_locations.add((d.clinic_id, d.branch_id))

    return list(by_account.values()) + list(standalone_by_email.values())


def _build_doctor_summary_variables(
    *,
    group: DoctorDigestGroup,
    summary_date: date,
    bookings: list[QueueBooking],
    sessions: list[QueueSession],
    clinic_names: dict[uuid.UUID, str],
    branch_names: dict[uuid.UUID, str],
    portal_url: str,
) -> dict[str, str]:
    counters = TokenCounters()
    opd_keys: set[tuple[uuid.UUID, uuid.UUID | None, uuid.UUID, str, str]] = set()
    loc_opds: dict[tuple[uuid.UUID, uuid.UUID | None], set[tuple[uuid.UUID, str, str]]] = defaultdict(set)
    loc_counters: dict[tuple[uuid.UUID, uuid.UUID | None], TokenCounters] = defaultdict(TokenCounters)

    for s in sessions:
        loc = (s.clinic_id, s.branch_id)
        opd_keys.add((s.clinic_id, s.branch_id, s.doctor_id, s.slot_start_time, s.slot_end_time))
        loc_opds[loc].add((s.doctor_id, s.slot_start_time, s.slot_end_time))

    for b in bookings:
        loc = (b.clinic_id, b.branch_id)
        counters.add(b.status)
        opd_keys.add((b.clinic_id, b.branch_id, b.doctor_id, b.slot_start_time, b.slot_end_time))
        loc_opds[loc].add((b.doctor_id, b.slot_start_time, b.slot_end_time))
        loc_counters[loc].add(b.status)

    active_locations = set(loc_opds.keys()) | set(loc_counters.keys())
    breakdown_data: list[tuple[str, int, int, int]] = []
    for clinic_id, branch_id in active_locations:
        c_name = clinic_names.get(clinic_id, "Clinic")
        if branch_id is not None and branch_id in branch_names:
            label = f"{c_name} — {branch_names[branch_id]}"
        else:
            label = c_name
        loc_c = loc_counters[(clinic_id, branch_id)]
        breakdown_data.append(
            (label, len(loc_opds[(clinic_id, branch_id)]), loc_c.total, loc_c.completed)
        )
    breakdown_data.sort(key=lambda r: (-r[2], -r[1], r[0].lower()))

    clinics_count = len(active_locations) if active_locations else len(group.assigned_locations)

    return {
        "doctor_name": group.display_name,
        "summary_date": _format_summary_date(summary_date),
        "opds_run": str(len(opd_keys)),
        "clinics_count": str(clinics_count),
        "total_tokens": str(counters.total),
        "completed_tokens": str(counters.completed),
        "active_tokens": str(counters.active),
        "missed_tokens": str(counters.missed),
        "cancelled_tokens": str(counters.cancelled),
        "clinic_breakdown_rows": _render_four_col_rows(
            breakdown_data,
            empty_message="No OPD activity recorded for this day.",
        ),
        "portal_url": portal_url,
    }


def process_daily_summaries(
    db: Session,
    *,
    summary_date: date | None = None,
    now: datetime | None = None,
    force: bool = False,
    retry_failed: bool = False,
    retry_only: bool = False,
    notify_on_failure: bool = True,
) -> dict[str, int]:
    """
    Aggregate the day's OPD, token, and doctor metrics and dispatch end-of-day summary emails
    for individual clinics/branches, clinic groups, and doctors.

    Idempotent per `(summary_date, recipient_type, recipient_id)` via `daily_summary_dispatches`.
    - When `retry_failed=True` (and `retry_only=False`), unsent recipients are dispatched AND
      previously `failed` dispatches are re-attempted; already-`sent` recipients are never duplicated.
    - When `retry_only=True`, only previously `failed` dispatches for `summary_date` are re-attempted.
    """
    now_utc = now if now is not None else utcnow()
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)
    else:
        now_utc = now_utc.astimezone(timezone.utc)
    now_ist = now_utc.astimezone(IST)

    stats = {
        "clinics_sent": 0,
        "branches_sent": 0,
        "groups_sent": 0,
        "doctors_sent": 0,
        "skipped_duplicate": 0,
        "skipped_opted_out": 0,
        "skipped_not_due": 0,
        "failed": 0,
    }

    if summary_date is None:
        target_date = now_ist.date()
        enforce_hour = not force
    else:
        target_date = summary_date
        enforce_hour = False

    active_templates = _active_summary_templates(db)
    if not any(active_templates.values()):
        return stats

    if retry_only:
        has_failed = db.scalar(
            select(DailySummaryDispatch.id)
            .where(
                DailySummaryDispatch.summary_date == target_date,
                DailySummaryDispatch.status == "failed",
            )
            .limit(1)
        )
        if has_failed is None:
            return stats

    # Load day's bookings and sessions once
    day_bookings = db.scalars(
        select(QueueBooking).where(QueueBooking.booking_date == target_date)
    ).all()
    day_sessions = db.scalars(
        select(QueueSession).where(QueueSession.queue_date == target_date)
    ).all()

    bookings_by_clinic: dict[uuid.UUID, list[QueueBooking]] = defaultdict(list)
    bookings_by_branch: dict[tuple[uuid.UUID, uuid.UUID], list[QueueBooking]] = defaultdict(list)
    bookings_by_doctor: dict[uuid.UUID, list[QueueBooking]] = defaultdict(list)
    for b in day_bookings:
        bookings_by_clinic[b.clinic_id].append(b)
        if b.branch_id is not None:
            bookings_by_branch[(b.clinic_id, b.branch_id)].append(b)
        bookings_by_doctor[b.doctor_id].append(b)

    sessions_by_clinic: dict[uuid.UUID, list[QueueSession]] = defaultdict(list)
    sessions_by_branch: dict[tuple[uuid.UUID, uuid.UUID], list[QueueSession]] = defaultdict(list)
    sessions_by_doctor: dict[uuid.UUID, list[QueueSession]] = defaultdict(list)
    for s in day_sessions:
        sessions_by_clinic[s.clinic_id].append(s)
        if s.branch_id is not None:
            sessions_by_branch[(s.clinic_id, s.branch_id)].append(s)
        sessions_by_doctor[s.doctor_id].append(s)

    all_clinics = db.scalars(select(ClinicRegistration)).all()
    active_clinics = [c for c in all_clinics if c.status == "active"]
    active_clinic_ids = {c.id for c in active_clinics}
    clinic_names = {c.id: c.clinic_name for c in all_clinics}

    all_branches = db.scalars(select(ClinicBranch)).all()
    branch_names = {br.id: br.branch_name for br in all_branches}
    active_branches_by_clinic: dict[uuid.UUID, list[ClinicBranch]] = defaultdict(list)
    for br in all_branches:
        if br.status == "active":
            active_branches_by_clinic[br.clinic_id].append(br)

    all_doctors = db.scalars(select(ClinicDoctor)).all()
    doctor_names = {d.id: format_doctor(d) for d in all_doctors}

    clinic_portal_url = build_portal_url("/clinic-portal/dashboard")
    doctor_portal_url = build_portal_url("/doctor-portal/dashboard")

    # 1. Individual clinics & group branches with their own email
    if active_templates[CLINIC_DAILY_SUMMARY_KEY]:
        for clinic in active_clinics:
            if clinic.clinic_type == "individual":
                to_email = (clinic.email or "").strip()
                if not to_email:
                    continue
                skip_reason = _check_recipient_eligibility(
                    enabled=bool(clinic.daily_summary_enabled),
                    preferred_hour=clinic.daily_summary_hour_ist,
                    now_ist=now_ist,
                    enforce_hour=enforce_hour,
                )
                if skip_reason == "opted_out":
                    stats["skipped_opted_out"] += 1
                    continue
                if skip_reason == "not_due":
                    stats["skipped_not_due"] += 1
                    continue
                claimed_id = _claim_dispatch(
                    db,
                    summary_date=target_date,
                    recipient_type="clinic",
                    recipient_id=str(clinic.id),
                    recipient_email=to_email,
                    template_key=CLINIC_DAILY_SUMMARY_KEY,
                    now_utc=now_utc,
                    retry_failed=retry_failed,
                    retry_only=retry_only,
                )
                if claimed_id is None:
                    if not retry_only:
                        stats["skipped_duplicate"] += 1
                    continue
                variables = _build_clinic_summary_variables(
                    clinic_label=clinic.clinic_name,
                    summary_date=target_date,
                    bookings=bookings_by_clinic.get(clinic.id, []),
                    sessions=sessions_by_clinic.get(clinic.id, []),
                    doctor_names=doctor_names,
                    portal_url=clinic_portal_url,
                )
                sent = _dispatch_and_finalize(
                    db,
                    claimed_id,
                    template_key=CLINIC_DAILY_SUMMARY_KEY,
                    owner_type="clinic",
                    owner_name=clinic.clinic_name,
                    to_email=to_email,
                    variables=variables,
                )
                if sent:
                    stats["clinics_sent"] += 1
                else:
                    stats["failed"] += 1
            elif clinic.clinic_type == "group":
                group_email_norm = (clinic.email or "").strip().lower()
                for br in active_branches_by_clinic.get(clinic.id, []):
                    br_email = (br.email or "").strip()
                    if not br_email or br_email.lower() == group_email_norm:
                        continue
                    skip_reason = _check_recipient_eligibility(
                        enabled=bool(br.daily_summary_enabled),
                        preferred_hour=br.daily_summary_hour_ist,
                        now_ist=now_ist,
                        enforce_hour=enforce_hour,
                    )
                    if skip_reason == "opted_out":
                        stats["skipped_opted_out"] += 1
                        continue
                    if skip_reason == "not_due":
                        stats["skipped_not_due"] += 1
                        continue
                    claimed_id = _claim_dispatch(
                        db,
                        summary_date=target_date,
                        recipient_type="branch",
                        recipient_id=str(br.id),
                        recipient_email=br_email,
                        template_key=CLINIC_DAILY_SUMMARY_KEY,
                        now_utc=now_utc,
                        retry_failed=retry_failed,
                        retry_only=retry_only,
                    )
                    if claimed_id is None:
                        if not retry_only:
                            stats["skipped_duplicate"] += 1
                        continue
                    branch_label = f"{clinic.clinic_name} — {br.branch_name}"
                    variables = _build_clinic_summary_variables(
                        clinic_label=branch_label,
                        summary_date=target_date,
                        bookings=bookings_by_branch.get((clinic.id, br.id), []),
                        sessions=sessions_by_branch.get((clinic.id, br.id), []),
                        doctor_names=doctor_names,
                        portal_url=clinic_portal_url,
                    )
                    sent = _dispatch_and_finalize(
                        db,
                        claimed_id,
                        template_key=CLINIC_DAILY_SUMMARY_KEY,
                        owner_type="clinic",
                        owner_name=branch_label,
                        to_email=br_email,
                        variables=variables,
                    )
                    if sent:
                        stats["branches_sent"] += 1
                    else:
                        stats["failed"] += 1

    # 2. Clinic groups
    if active_templates[CLINIC_GROUP_DAILY_SUMMARY_KEY]:
        for clinic in active_clinics:
            if clinic.clinic_type != "group":
                continue
            to_email = (clinic.email or "").strip()
            if not to_email:
                continue
            skip_reason = _check_recipient_eligibility(
                enabled=bool(clinic.daily_summary_enabled),
                preferred_hour=clinic.daily_summary_hour_ist,
                now_ist=now_ist,
                enforce_hour=enforce_hour,
            )
            if skip_reason == "opted_out":
                stats["skipped_opted_out"] += 1
                continue
            if skip_reason == "not_due":
                stats["skipped_not_due"] += 1
                continue
            claimed_id = _claim_dispatch(
                db,
                summary_date=target_date,
                recipient_type="clinic_group",
                recipient_id=str(clinic.id),
                recipient_email=to_email,
                template_key=CLINIC_GROUP_DAILY_SUMMARY_KEY,
                now_utc=now_utc,
                retry_failed=retry_failed,
                retry_only=retry_only,
            )
            if claimed_id is None:
                if not retry_only:
                    stats["skipped_duplicate"] += 1
                continue
            variables = _build_group_summary_variables(
                group_name=clinic.clinic_name,
                summary_date=target_date,
                active_branches=active_branches_by_clinic.get(clinic.id, []),
                bookings=bookings_by_clinic.get(clinic.id, []),
                sessions=sessions_by_clinic.get(clinic.id, []),
                branch_names_by_id=branch_names,
                portal_url=clinic_portal_url,
            )
            sent = _dispatch_and_finalize(
                db,
                claimed_id,
                template_key=CLINIC_GROUP_DAILY_SUMMARY_KEY,
                owner_type="clinic",
                owner_name=clinic.clinic_name,
                to_email=to_email,
                variables=variables,
            )
            if sent:
                stats["groups_sent"] += 1
            else:
                stats["failed"] += 1

    # 3. Doctors (deduplicated across multi-clinic associations)
    if active_templates[DOCTOR_DAILY_SUMMARY_KEY]:
        active_doctor_ids_from_day = set(bookings_by_doctor.keys()) | set(sessions_by_doctor.keys())
        doctor_groups = _collect_doctor_digest_groups(
            db,
            active_clinic_ids=active_clinic_ids,
            active_doctor_ids_from_day=active_doctor_ids_from_day,
        )
        for group in doctor_groups:
            skip_reason = _check_recipient_eligibility(
                enabled=group.daily_summary_enabled,
                preferred_hour=group.daily_summary_hour_ist,
                now_ist=now_ist,
                enforce_hour=enforce_hour,
            )
            if skip_reason == "opted_out":
                stats["skipped_opted_out"] += 1
                continue
            if skip_reason == "not_due":
                stats["skipped_not_due"] += 1
                continue
            claimed_id = _claim_dispatch(
                db,
                summary_date=target_date,
                recipient_type="doctor",
                recipient_id=group.recipient_id,
                recipient_email=group.email,
                template_key=DOCTOR_DAILY_SUMMARY_KEY,
                now_utc=now_utc,
                retry_failed=retry_failed,
                retry_only=retry_only,
            )
            if claimed_id is None:
                if not retry_only:
                    stats["skipped_duplicate"] += 1
                continue

            doc_bookings: list[QueueBooking] = []
            doc_sessions: list[QueueSession] = []
            for cd_id in group.clinic_doctor_ids:
                doc_bookings.extend(bookings_by_doctor.get(cd_id, []))
                doc_sessions.extend(sessions_by_doctor.get(cd_id, []))

            variables = _build_doctor_summary_variables(
                group=group,
                summary_date=target_date,
                bookings=doc_bookings,
                sessions=doc_sessions,
                clinic_names=clinic_names,
                branch_names=branch_names,
                portal_url=doctor_portal_url,
            )
            sent = _dispatch_and_finalize(
                db,
                claimed_id,
                template_key=DOCTOR_DAILY_SUMMARY_KEY,
                owner_type="doctor",
                owner_name=group.display_name,
                to_email=group.email,
                variables=variables,
            )
            if sent:
                stats["doctors_sent"] += 1
            else:
                stats["failed"] += 1

    if notify_on_failure and stats["failed"] > 0:
        total_sent = (
            stats["clinics_sent"]
            + stats["branches_sent"]
            + stats["groups_sent"]
            + stats["doctors_sent"]
        )
        notif = notify_super_admin_daily_summary_failed(
            db,
            summary_date=target_date,
            failed_count=stats["failed"],
            sent_count=total_sent,
            clinics_sent=stats["clinics_sent"],
            branches_sent=stats["branches_sent"],
            groups_sent=stats["groups_sent"],
            doctors_sent=stats["doctors_sent"],
        )
        if notif is not None:
            try:
                db.commit()
            except Exception:
                db.rollback()
                logger.exception(
                    "Failed to commit daily summary failure notification for %s",
                    target_date.isoformat(),
                )

    return stats


def run_daily_summary_sweep(
    *,
    summary_date: date | None = None,
    now: datetime | None = None,
    force: bool = False,
    retry_failed: bool = False,
    retry_only: bool = False,
    notify_on_failure: bool = True,
) -> dict[str, int]:
    """Run a single daily summary sweep using an independent database session."""
    with SessionLocal() as db:
        return process_daily_summaries(
            db,
            summary_date=summary_date,
            now=now,
            force=force,
            retry_failed=retry_failed,
            retry_only=retry_only,
            notify_on_failure=notify_on_failure,
        )


def should_run_daily_summary_scheduler() -> bool:
    if not settings.daily_summary_enabled:
        return False
    if settings.environment.lower() == "test":
        return False
    if os.getenv("PYTEST_CURRENT_TEST") or "pytest" in sys.modules:
        return False
    return True


async def daily_summary_scheduler_loop(stop_event: asyncio.Event) -> None:
    poll_seconds = settings.daily_summary_poll_seconds
    logger.info(
        "Daily summary scheduler started (hour_ist=%s:00, interval=%ss)",
        settings.daily_summary_hour_ist,
        poll_seconds,
    )
    while not stop_event.is_set():
        try:
            stats = await asyncio.to_thread(run_daily_summary_sweep)
            total_sent = (
                stats.get("clinics_sent", 0)
                + stats.get("branches_sent", 0)
                + stats.get("groups_sent", 0)
                + stats.get("doctors_sent", 0)
            )
            if total_sent > 0 or stats.get("failed", 0) > 0:
                logger.info(
                    "Daily summary sweep dispatched (clinics=%s, branches=%s, groups=%s, doctors=%s, failed=%s)",
                    stats["clinics_sent"],
                    stats["branches_sent"],
                    stats["groups_sent"],
                    stats["doctors_sent"],
                    stats["failed"],
                )
        except Exception:
            logger.exception("Daily summary sweep failed")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=poll_seconds)
        except asyncio.TimeoutError:
            continue
    logger.info("Daily summary scheduler stopped")
