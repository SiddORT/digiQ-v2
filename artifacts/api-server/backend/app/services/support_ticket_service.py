import math
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, or_, select, and_, update
from sqlalchemy.orm import Session, defer, joinedload, selectinload

from app.models import (
    AdminUser,
    ClinicBranch,
    ClinicRegistration,
    PatientAccount,
    QueueBooking,
    SubscriptionPlan,
    SubscriptionPlanTopupPack,
    SupportTicket,
    SupportTicketAttachment,
    SupportTicketReply,
    utcnow,
)
from app.services.audit_service import record_audit_log
from app.services.doctor_name_service import format_doctor
from app.services.notification_jobs import (
    enqueue_support_ticket_external_alerts,
    enqueue_template_notifications,
)
from app.services.notification_service import (
    EVENT_SUPPORT_TICKET_CREATED,
    EVENT_SUPPORT_TICKET_REOPENED,
    EVENT_SUPPORT_TICKET_REPLIED,
    EVENT_SUPPORT_TICKET_RESOLVED,
    SCOPE_CLINIC,
    SCOPE_PATIENT,
    SCOPE_SUPER_ADMIN,
    build_portal_url,
    create_notification,
)

# ---------------------------------------------------------------------------
# Predefined Category Catalog
# ---------------------------------------------------------------------------

PATIENT_TO_CLINIC_CATEGORIES: list[dict[str, str]] = [
    {"key": "appointment_slot", "label": "Appointment & Slot Issue"},
    {"key": "queue_wait_time", "label": "Queue / Wait Time"},
    {"key": "doctor_availability", "label": "Doctor Availability"},
    {"key": "cancellation_reschedule", "label": "Cancellation / Reschedule"},
    {"key": "clinic_feedback", "label": "Clinic Feedback"},
    {"key": "other", "label": "Other"},
]

PATIENT_TO_SYSTEM_CATEGORIES: list[dict[str, str]] = [
    {"key": "login_otp", "label": "Login / OTP Issue"},
    {"key": "booking_token", "label": "Booking / Token Issue"},
    {"key": "account_profile", "label": "Account / Profile"},
    {"key": "notifications", "label": "Notifications"},
    {"key": "system_feedback", "label": "System Feedback"},
    {"key": "other", "label": "Other"},
]

CLINIC_TO_SYSTEM_CATEGORIES: list[dict[str, str]] = [
    {"key": "account_profile", "label": "Account & Profile"},
    {"key": "branch_group_management", "label": "Branch & Group Management"},
    {"key": "doctor_schedule_setup", "label": "Doctor & Schedule Setup"},
    {"key": "queue_token_system", "label": "Queue & Token System"},
    {"key": "technical_bug", "label": "Technical / Bug Report"},
    {"key": "onboarding_billing", "label": "Onboarding / Billing"},
    {"key": "other", "label": "Other"},
]

CATEGORY_MAPS: dict[str, dict[str, str]] = {
    "patient_to_clinic": {c["key"]: c["label"] for c in PATIENT_TO_CLINIC_CATEGORIES},
    "patient_to_system": {c["key"]: c["label"] for c in PATIENT_TO_SYSTEM_CATEGORIES},
    "clinic_to_system": {c["key"]: c["label"] for c in CLINIC_TO_SYSTEM_CATEGORIES},
}


class SupportTicketError(Exception):
    def __init__(self, message: str, status_code: int = 400, code: str = "SUPPORT_TICKET_ERROR"):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _normalize_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _is_clinic_system_ticket(ticket: SupportTicket) -> bool:
    return ticket.requester_type == "clinic" and ticket.target_type == "system"


def _unread_admin_reply_count_for_ticket(ticket: SupportTicket) -> int:
    if not _is_clinic_system_ticket(ticket):
        return 0
    replies = ticket.replies or []
    last_read = _normalize_utc(ticket.clinic_last_read_at)
    count = 0
    for r in replies:
        if r.sender_type != "super_admin":
            continue
        reply_ts = _normalize_utc(r.created_at)
        if last_read is None or (reply_ts is not None and reply_ts > last_read):
            count += 1
    return count


def _clinic_read_timestamp(ticket: SupportTicket, now: datetime | None = None) -> datetime:
    read_at = _normalize_utc(now or utcnow())
    assert read_at is not None
    for r in ticket.replies or []:
        reply_ts = _normalize_utc(r.created_at)
        if reply_ts is not None and reply_ts > read_at:
            read_at = reply_ts
    last_reply_ts = _normalize_utc(ticket.last_reply_at)
    if last_reply_ts is not None and last_reply_ts > read_at:
        read_at = last_reply_ts
    return read_at


def _parse_uuid(raw: str | None, *, field_name: str) -> uuid.UUID | None:
    if raw is None or not str(raw).strip():
        return None
    try:
        return uuid.UUID(str(raw).strip())
    except ValueError as exc:
        raise SupportTicketError(
            f"Invalid {field_name}.", status_code=400, code="INVALID_IDENTIFIER"
        ) from exc


def _generate_ticket_number(db: Session) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(10):
        suffix = "".join(secrets.choice(alphabet) for _ in range(6))
        candidate = f"TKT-{suffix}"
        exists = db.scalar(
            select(SupportTicket.id).where(SupportTicket.ticket_number == candidate)
        )
        if not exists:
            return candidate
    return f"TKT-{uuid.uuid4().hex[:8].upper()}"


MAX_ATTACHMENTS_PER_MESSAGE = 5
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024  # 5 MB
ALLOWED_ATTACHMENT_TYPES: frozenset[str] = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "application/pdf",
    }
)
EXTENSION_TO_MIME: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".pdf": "application/pdf",
}
MIME_TO_DEFAULT_EXT: dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "application/pdf": ".pdf",
}


@dataclass(frozen=True)
class ValidatedAttachment:
    file_name: str
    content_type: str
    file_size: int
    content: bytes


def _sanitize_filename(raw_name: str | None, content_type: str) -> str:
    candidate = (raw_name or "").replace("\\", "/")
    base = PurePosixPath(candidate).name if candidate else ""
    base = re.sub(r"[\x00-\x1f\x7f\"<>|:*?]+", "_", base).strip(" .")
    if not base:
        ext = MIME_TO_DEFAULT_EXT.get(content_type, "")
        return f"attachment{ext}"
    if len(base) > 200:
        stem = PurePosixPath(base).stem[:180]
        suffix = PurePosixPath(base).suffix[:20]
        base = f"{stem}{suffix}" or f"attachment{MIME_TO_DEFAULT_EXT.get(content_type, '')}"
    return base


def validate_attachment_payloads(
    raw_files: list[tuple[str | None, str | None, bytes]] | None,
) -> list[ValidatedAttachment]:
    if not raw_files:
        return []
    if len(raw_files) > MAX_ATTACHMENTS_PER_MESSAGE:
        raise SupportTicketError(
            f"You can attach up to {MAX_ATTACHMENTS_PER_MESSAGE} files at a time.",
            status_code=400,
            code="TOO_MANY_ATTACHMENTS",
        )

    validated: list[ValidatedAttachment] = []
    for raw_name, raw_mime, data in raw_files:
        display_name = PurePosixPath((raw_name or "file").replace("\\", "/")).name or "file"
        mime = (raw_mime or "").split(";", 1)[0].strip().lower()
        if mime == "image/jpg":
            mime = "image/jpeg"
        ext = PurePosixPath(display_name).suffix.lower()
        if not mime or mime == "application/octet-stream":
            mime = EXTENSION_TO_MIME.get(ext, "")

        if mime not in ALLOWED_ATTACHMENT_TYPES:
            raise SupportTicketError(
                f"'{display_name}' is not a supported file type. Allowed formats: PNG, JPG, WebP, GIF, and PDF.",
                status_code=400,
                code="INVALID_ATTACHMENT_TYPE",
            )
        if not data:
            raise SupportTicketError(
                f"'{display_name}' is empty and cannot be attached.",
                status_code=400,
                code="ATTACHMENT_EMPTY",
            )
        if len(data) > MAX_ATTACHMENT_BYTES:
            raise SupportTicketError(
                f"'{display_name}' exceeds the 5 MB file size limit.",
                status_code=400,
                code="ATTACHMENT_TOO_LARGE",
            )
        safe_name = _sanitize_filename(display_name, mime)
        validated.append(
            ValidatedAttachment(
                file_name=safe_name,
                content_type=mime,
                file_size=len(data),
                content=data,
            )
        )
    return validated


def _validate_reply_message(message: str | None, *, has_attachments: bool) -> str:
    clean = (message or "").strip()
    if not clean:
        if has_attachments:
            return ""
        raise SupportTicketError(
            "Please enter a message or attach at least one file.",
            status_code=400,
            code="VALIDATION_ERROR",
        )
    if len(clean) > 4000:
        raise SupportTicketError(
            "Reply cannot exceed 4000 characters.",
            status_code=400,
            code="VALIDATION_ERROR",
        )
    return clean


def _reply_preview_text(clean_msg: str, attachment_count: int) -> str:
    if clean_msg:
        return clean_msg
    return f"Sent {attachment_count} attachment{'s' if attachment_count != 1 else ''}"


def _persist_attachments(
    db: Session,
    *,
    ticket_id: uuid.UUID,
    reply_id: uuid.UUID | None,
    attachments: list[ValidatedAttachment] | None,
    created_at: datetime,
) -> None:
    if not attachments:
        return
    for att in attachments:
        db.add(
            SupportTicketAttachment(
                ticket_id=ticket_id,
                reply_id=reply_id,
                file_name=att.file_name,
                content_type=att.content_type,
                file_size=att.file_size,
                content=att.content,
                created_at=created_at,
            )
        )


def _ticket_query_with_relations():
    return (
        select(SupportTicket)
        .execution_options(populate_existing=True)
        .options(
            joinedload(SupportTicket.requester_patient),
            joinedload(SupportTicket.requester_clinic),
            joinedload(SupportTicket.requester_branch),
            joinedload(SupportTicket.target_clinic),
            joinedload(SupportTicket.target_branch),
            joinedload(SupportTicket.booking).joinedload(QueueBooking.doctor),
            selectinload(SupportTicket.attachments).defer(SupportTicketAttachment.content),
            selectinload(SupportTicket.replies)
            .selectinload(SupportTicketReply.attachments)
            .defer(SupportTicketAttachment.content),
        )
    )


def _serialize_attachment(att: SupportTicketAttachment) -> dict[str, Any]:
    return {
        "id": str(att.id),
        "ticketId": str(att.ticket_id),
        "replyId": str(att.reply_id) if att.reply_id else None,
        "fileName": att.file_name,
        "contentType": att.content_type,
        "fileSize": att.file_size,
        "isImage": att.content_type.startswith("image/"),
        "createdAt": _iso(att.created_at),
    }


def _serialize_reply(reply: SupportTicketReply) -> dict[str, Any]:
    return {
        "id": str(reply.id),
        "ticketId": str(reply.ticket_id),
        "senderType": reply.sender_type,
        "senderLabel": reply.sender_label,
        "message": reply.message,
        "attachments": [_serialize_attachment(a) for a in (reply.attachments or [])],
        "createdAt": _iso(reply.created_at),
    }


_LEGACY_USAGE_MONTH_RE = re.compile(r"^Usage Month:\s*(.+?)\s*\((\d{4}-\d{2})\)\s*$", re.MULTILINE)
_LEGACY_CHANNEL_RE = re.compile(r"^Channel:\s*(SMS|Email)\s*$", re.MULTILINE | re.IGNORECASE)
_LEGACY_PACK_RE = re.compile(
    r"^Requested Pack:\s*(.+?)\s*\(\+([\d,]+)\s+(?:SMS|Email)\s+messages(?:,\s*₹([\d,]+(?:\.\d+)?))?\)\s*$",
    re.MULTILINE | re.IGNORECASE,
)
_LEGACY_PLAN_RE = re.compile(r"^Plan:\s*(.+?)\s*$", re.MULTILINE)
_LEGACY_NOTE_RE = re.compile(r"^Clinic Note:\s*(.+)$", re.MULTILINE | re.DOTALL)


def _extract_topup_request(ticket: SupportTicket) -> dict[str, Any] | None:
    raw_meta = ticket.metadata_json if isinstance(ticket.metadata_json, dict) else {}
    topup = raw_meta.get("topupRequest")
    if isinstance(topup, dict) and topup.get("channel") in ("sms", "email") and topup.get("quantity"):
        return {
            "channel": str(topup["channel"]).lower(),
            "usageMonth": str(topup.get("usageMonth") or ""),
            "usageMonthLabel": str(topup.get("usageMonthLabel") or topup.get("usageMonth") or ""),
            "topupPackId": topup.get("topupPackId"),
            "packLabel": str(topup.get("packLabel") or "Top-Up Pack"),
            "isCustomQuantity": bool(topup.get("isCustomQuantity", topup.get("topupPackId") is None)),
            "quantity": int(topup["quantity"]),
            "estimatedAmount": (
                round(float(topup["estimatedAmount"]), 2)
                if topup.get("estimatedAmount") is not None
                else None
            ),
            "currency": str(topup.get("currency") or "INR"),
            "planId": topup.get("planId"),
            "planName": topup.get("planName"),
            "note": topup.get("note"),
            "status": "credited" if topup.get("status") == "credited" else "pending",
            "creditedCreditId": topup.get("creditedCreditId"),
            "creditedAt": topup.get("creditedAt"),
            "creditedByAdminId": topup.get("creditedByAdminId"),
            "creditedByLabel": topup.get("creditedByLabel"),
            "creditedQuantity": (
                int(topup["creditedQuantity"]) if topup.get("creditedQuantity") is not None else None
            ),
            "creditedAmount": (
                round(float(topup["creditedAmount"]), 2)
                if topup.get("creditedAmount") is not None
                else None
            ),
        }

    # Graceful fallback for legacy top-up request tickets created before metadata_json existed
    if (
        ticket.requester_type == "clinic"
        and ticket.target_type == "system"
        and ticket.category_key == "onboarding_billing"
        and ticket.description
    ):
        ch_match = _LEGACY_CHANNEL_RE.search(ticket.description)
        month_match = _LEGACY_USAGE_MONTH_RE.search(ticket.description)
        pack_match = _LEGACY_PACK_RE.search(ticket.description)
        if ch_match and month_match and pack_match:
            channel = ch_match.group(1).strip().lower()
            month_label = month_match.group(1).strip()
            usage_month = month_match.group(2).strip()
            pack_label = pack_match.group(1).strip()
            qty = int(pack_match.group(2).replace(",", ""))
            amt_raw = pack_match.group(3)
            est_amount = round(float(amt_raw.replace(",", "")), 2) if amt_raw else None
            plan_match = _LEGACY_PLAN_RE.search(ticket.description)
            note_match = _LEGACY_NOTE_RE.search(ticket.description)
            return {
                "channel": channel,
                "usageMonth": usage_month,
                "usageMonthLabel": month_label,
                "topupPackId": None,
                "packLabel": pack_label,
                "isCustomQuantity": pack_label.lower() == "custom quantity",
                "quantity": qty,
                "estimatedAmount": est_amount,
                "currency": "INR",
                "planId": None,
                "planName": plan_match.group(1).strip() if plan_match else None,
                "note": note_match.group(1).strip() if note_match else None,
                "status": "pending",
                "creditedCreditId": None,
                "creditedAt": None,
                "creditedByAdminId": None,
                "creditedByLabel": None,
                "creditedQuantity": None,
                "creditedAmount": None,
            }

    return None


def _extract_plan_request(ticket: SupportTicket) -> dict[str, Any] | None:
    raw_meta = ticket.metadata_json if isinstance(ticket.metadata_json, dict) else {}
    plan_req = raw_meta.get("planRequest")
    if not isinstance(plan_req, dict) or not plan_req.get("requestedPlanId"):
        return None

    req_type = str(plan_req.get("requestType") or "").strip().lower()
    if req_type not in ("plan_switch", "plan_enquiry"):
        req_type = "plan_switch" if plan_req.get("currentPlanId") else "plan_enquiry"

    billing_cycle = str(plan_req.get("billingCycle") or "monthly").strip().lower()
    if billing_cycle not in ("monthly", "quarterly", "yearly"):
        billing_cycle = "monthly"

    pricing_model = str(plan_req.get("pricingModel") or "per_patient_tiered").strip().lower()
    if pricing_model not in ("per_patient_tiered", "fixed_monthly_quota"):
        pricing_model = "per_patient_tiered"

    clinic_current_plan_id: str | None = None
    if ticket.requester_clinic is not None and ticket.requester_clinic.subscription_plan_id is not None:
        clinic_current_plan_id = str(ticket.requester_clinic.subscription_plan_id)

    return {
        "requestType": req_type,
        "requestedPlanId": str(plan_req["requestedPlanId"]),
        "requestedPlanName": str(plan_req.get("requestedPlanName") or "Subscription Plan"),
        "requestedPlanCode": plan_req.get("requestedPlanCode"),
        "billingCycle": billing_cycle,
        "pricingModel": pricing_model,
        "currency": str(plan_req.get("currency") or "INR"),
        "baseAmount": (
            round(float(plan_req["baseAmount"]), 2)
            if plan_req.get("baseAmount") is not None
            else None
        ),
        "monthlySmsQuota": (
            int(plan_req["monthlySmsQuota"])
            if plan_req.get("monthlySmsQuota") is not None
            else None
        ),
        "monthlyEmailQuota": (
            int(plan_req["monthlyEmailQuota"])
            if plan_req.get("monthlyEmailQuota") is not None
            else None
        ),
        "currentPlanId": plan_req.get("currentPlanId"),
        "currentPlanName": plan_req.get("currentPlanName"),
        "currentPlanCode": plan_req.get("currentPlanCode"),
        "clinicCurrentPlanId": clinic_current_plan_id,
        "status": "assigned" if plan_req.get("status") == "assigned" else "pending",
        "assignedPlanId": plan_req.get("assignedPlanId"),
        "assignedPlanName": plan_req.get("assignedPlanName"),
        "assignedPlanCode": plan_req.get("assignedPlanCode"),
        "assignedAt": plan_req.get("assignedAt"),
        "assignedByAdminId": plan_req.get("assignedByAdminId"),
        "assignedByLabel": plan_req.get("assignedByLabel"),
        "assignedPlanStartedAt": plan_req.get("assignedPlanStartedAt"),
        "assignedPlanExpiresAt": plan_req.get("assignedPlanExpiresAt"),
        "assignedPlanExpiryDisplay": plan_req.get("assignedPlanExpiryDisplay"),
    }


def serialize_ticket(ticket: SupportTicket, *, include_replies: bool = False) -> dict[str, Any]:
    replies = list(ticket.replies or [])
    requester_name = "Unknown"
    requester_phone = None
    requester_email = None
    requester_branch_name = None

    if ticket.requester_type == "patient" and ticket.requester_patient is not None:
        requester_name = ticket.requester_patient.full_name
        requester_phone = ticket.requester_patient.phone
        requester_email = ticket.requester_patient.email
    elif ticket.requester_type == "clinic" and ticket.requester_clinic is not None:
        requester_name = ticket.requester_clinic.clinic_name
        requester_phone = ticket.requester_clinic.phone
        requester_email = ticket.requester_clinic.email
        if ticket.requester_branch is not None:
            requester_branch_name = ticket.requester_branch.branch_name

    target_clinic_name = ticket.target_clinic.clinic_name if ticket.target_clinic else None
    target_branch_name = ticket.target_branch.branch_name if ticket.target_branch else None

    booking_summary = None
    if ticket.booking is not None:
        booking_summary = {
            "id": str(ticket.booking.id),
            "tokenCode": ticket.booking.token_code,
            "bookingDate": ticket.booking.booking_date.isoformat() if ticket.booking.booking_date else None,
            "doctorName": format_doctor(ticket.booking.doctor) if ticket.booking.doctor else None,
        }

    data: dict[str, Any] = {
        "id": str(ticket.id),
        "ticketNumber": ticket.ticket_number,
        "requesterType": ticket.requester_type,
        "targetType": ticket.target_type,
        "categoryKey": ticket.category_key,
        "categoryLabel": ticket.category_label,
        "subject": ticket.subject,
        "description": ticket.description,
        "status": ticket.status,
        "requester": {
            "type": ticket.requester_type,
            "id": str(
                ticket.requester_patient_id
                if ticket.requester_type == "patient"
                else ticket.requester_clinic_id
            ),
            "name": requester_name,
            "phone": requester_phone,
            "email": requester_email,
            "branchId": str(ticket.requester_branch_id) if ticket.requester_branch_id else None,
            "branchName": requester_branch_name,
        },
        "target": {
            "type": ticket.target_type,
            "clinicId": str(ticket.target_clinic_id) if ticket.target_clinic_id else None,
            "clinicName": target_clinic_name,
            "branchId": str(ticket.target_branch_id) if ticket.target_branch_id else None,
            "branchName": target_branch_name,
        },
        "booking": booking_summary,
        "topupRequest": _extract_topup_request(ticket),
        "attachmentCount": len(ticket.attachments or []),
        "planRequest": _extract_plan_request(ticket),
        "replyCount": len(replies),
        "unreadAdminReplyCount": _unread_admin_reply_count_for_ticket(ticket),
        "lastReplyAt": _iso(ticket.last_reply_at),
        "resolvedAt": _iso(ticket.resolved_at),
        "resolvedByType": ticket.resolved_by_type,
        "resolvedByLabel": ticket.resolved_by_label,
        "createdAt": _iso(ticket.created_at),
        "updatedAt": _iso(ticket.updated_at),
    }
    if include_replies:
        data["attachments"] = [_serialize_attachment(a) for a in (ticket.attachments or [])]
        data["replies"] = [_serialize_reply(r) for r in replies]
    return data


def get_category_catalog() -> dict[str, list[dict[str, str]]]:
    return {
        "patientToClinic": PATIENT_TO_CLINIC_CATEGORIES,
        "patientToSystem": PATIENT_TO_SYSTEM_CATEGORIES,
        "clinicToSystem": CLINIC_TO_SYSTEM_CATEGORIES,
    }


def _validate_category(flow_key: str, category_key: str) -> tuple[str, str]:
    clean_key = (category_key or "").strip()
    mapping = CATEGORY_MAPS.get(flow_key, {})
    if clean_key not in mapping:
        raise SupportTicketError(
            "Please select a valid support category.",
            status_code=400,
            code="INVALID_CATEGORY",
        )
    return clean_key, mapping[clean_key]


def _validate_text(value: str, *, field_label: str, min_len: int, max_len: int) -> str:
    clean = (value or "").strip()
    if len(clean) < min_len:
        raise SupportTicketError(
            f"{field_label} must be at least {min_len} characters.",
            status_code=400,
            code="VALIDATION_ERROR",
        )
    if len(clean) > max_len:
        raise SupportTicketError(
            f"{field_label} cannot exceed {max_len} characters.",
            status_code=400,
            code="VALIDATION_ERROR",
        )
    return clean


# ---------------------------------------------------------------------------
# Notification Emitters
# ---------------------------------------------------------------------------

def _notify_ticket_event(
    db: Session,
    *,
    recipient_scope: str,
    event_type: str,
    title: str,
    message: str,
    ticket: SupportTicket,
    link_target: str,
    clinic_id: uuid.UUID | None = None,
    branch_id: uuid.UUID | None = None,
    patient_id: uuid.UUID | None = None,
    extra_metadata: dict[str, Any] | None = None,
) -> None:
    meta: dict[str, Any] = {
        "ticketId": str(ticket.id),
        "ticketNumber": ticket.ticket_number,
        "categoryKey": ticket.category_key,
        "categoryLabel": ticket.category_label,
        "subject": ticket.subject,
        "ticketStatus": ticket.status,
        "requesterType": ticket.requester_type,
        "targetType": ticket.target_type,
        "linkTarget": link_target,
    }
    if extra_metadata:
        meta.update(extra_metadata)
    create_notification(
        db,
        recipient_scope=recipient_scope,
        event_type=event_type,
        title=title,
        message=message,
        clinic_id=clinic_id,
        branch_id=branch_id,
        patient_id=patient_id,
        metadata=meta,
    )


# ---------------------------------------------------------------------------
# Patient Support Operations
# ---------------------------------------------------------------------------

def list_patient_target_clinics(db: Session, *, patient: PatientAccount) -> list[dict[str, Any]]:
    booked_clinic_ids = set(
        db.scalars(
            select(QueueBooking.clinic_id)
            .where(
                or_(
                    QueueBooking.patient_id == patient.id,
                    QueueBooking.patient_phone == patient.phone,
                )
            )
            .distinct()
        ).all()
    )
    clinics = db.scalars(
        select(ClinicRegistration)
        .options(selectinload(ClinicRegistration.branches))
        .where(ClinicRegistration.status == "active")
        .order_by(ClinicRegistration.clinic_name.asc())
    ).all()

    items: list[dict[str, Any]] = []
    for c in clinics:
        active_branches = [
            {
                "id": str(b.id),
                "branchName": b.branch_name,
                "city": b.city,
                "isPrimary": bool(b.is_primary),
            }
            for b in sorted(
                (br for br in (c.branches or []) if br.status == "active"),
                key=lambda br: (not br.is_primary, br.branch_name.lower()),
            )
        ]
        items.append(
            {
                "id": str(c.id),
                "clinicName": c.clinic_name,
                "slug": c.slug,
                "clinicType": c.clinic_type,
                "city": c.city,
                "hasVisited": c.id in booked_clinic_ids,
                "branches": active_branches,
            }
        )

    items.sort(key=lambda item: (not item["hasVisited"], item["clinicName"].lower()))
    return items


def create_patient_ticket(
    db: Session,
    *,
    patient: PatientAccount,
    target_type: str,
    category_key: str,
    subject: str,
    description: str,
    clinic_id_raw: str | None = None,
    branch_id_raw: str | None = None,
    booking_id_raw: str | None = None,
    attachments: list[ValidatedAttachment] | None = None,
) -> dict[str, Any]:
    if target_type not in ("clinic", "system"):
        raise SupportTicketError("Invalid ticket target.", status_code=400, code="INVALID_TARGET")

    flow_key = "patient_to_clinic" if target_type == "clinic" else "patient_to_system"
    clean_cat_key, clean_cat_label = _validate_category(flow_key, category_key)
    clean_subject = _validate_text(subject, field_label="Subject", min_len=3, max_len=200)
    clean_description = _validate_text(description, field_label="Message", min_len=5, max_len=4000)

    target_clinic: ClinicRegistration | None = None
    target_branch: ClinicBranch | None = None
    booking: QueueBooking | None = None

    if target_type == "clinic":
        clinic_uuid = _parse_uuid(clinic_id_raw, field_name="clinicId")
        if clinic_uuid is None:
            raise SupportTicketError(
                "Please select a clinic for your query.",
                status_code=400,
                code="CLINIC_REQUIRED",
            )
        target_clinic = db.scalar(
            select(ClinicRegistration).where(
                ClinicRegistration.id == clinic_uuid,
                ClinicRegistration.status == "active",
            )
        )
        if target_clinic is None:
            raise SupportTicketError(
                "Selected clinic was not found or is inactive.",
                status_code=404,
                code="CLINIC_NOT_FOUND",
            )
        branch_uuid = _parse_uuid(branch_id_raw, field_name="branchId")
        if branch_uuid is not None:
            target_branch = db.scalar(
                select(ClinicBranch).where(
                    ClinicBranch.id == branch_uuid,
                    ClinicBranch.clinic_id == target_clinic.id,
                )
            )
            if target_branch is None:
                raise SupportTicketError(
                    "Selected branch does not belong to this clinic.",
                    status_code=400,
                    code="INVALID_BRANCH",
                )

    booking_uuid = _parse_uuid(booking_id_raw, field_name="bookingId")
    if booking_uuid is not None:
        booking = db.scalar(
            select(QueueBooking).where(
                QueueBooking.id == booking_uuid,
                or_(
                    QueueBooking.patient_id == patient.id,
                    QueueBooking.patient_phone == patient.phone,
                ),
            )
        )
        if booking is None:
            raise SupportTicketError(
                "Referenced appointment was not found.",
                status_code=404,
                code="BOOKING_NOT_FOUND",
            )

    now = utcnow()
    ticket = SupportTicket(
        ticket_number=_generate_ticket_number(db),
        requester_type="patient",
        target_type=target_type,
        category_key=clean_cat_key,
        category_label=clean_cat_label,
        subject=clean_subject,
        description=clean_description,
        status="open",
        requester_patient_id=patient.id,
        target_clinic_id=target_clinic.id if target_clinic else None,
        target_branch_id=target_branch.id if target_branch else None,
        booking_id=booking.id if booking else None,
        created_at=now,
        updated_at=now,
    )
    db.add(ticket)
    db.flush()
    _persist_attachments(
        db,
        ticket_id=ticket.id,
        reply_id=None,
        attachments=attachments,
        created_at=now,
    )

    if target_type == "clinic" and target_clinic is not None:
        branch_suffix = f" · {target_branch.branch_name}" if target_branch else ""
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=target_clinic.id,
            branch_id=target_branch.id if target_branch else None,
            event_type=EVENT_SUPPORT_TICKET_CREATED,
            title=f"New patient query {ticket.ticket_number}: {clean_subject}",
            message=(
                f"{patient.full_name} raised a {clean_cat_label} query"
                f"{branch_suffix}: \"{clean_description[:160]}\""
            ),
            ticket=ticket,
            link_target="/clinic-portal/support",
            extra_metadata={
                "patientName": patient.full_name,
                "patientPhone": patient.phone,
                "clinicName": target_clinic.clinic_name,
                "branchName": target_branch.branch_name if target_branch else None,
            },
        )
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            event_type=EVENT_SUPPORT_TICKET_CREATED,
            title=f"New patient support ticket {ticket.ticket_number}",
            message=(
                f"{patient.full_name} ({patient.phone}) raised a system ticket "
                f"[{clean_cat_label}]: {clean_subject}"
            ),
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={
                "patientName": patient.full_name,
                "patientPhone": patient.phone,
            },
        )

    db.commit()
    enqueue_template_notifications(
        [
            {
                "template_key": "support_ticket_created",
                "owner_type": "patient",
                "owner_name": patient.full_name,
                "to_email": patient.email,
                "to_phone": patient.phone,
                "variables": {
                    "recipient_name": patient.full_name,
                    "ticket_number": ticket.ticket_number,
                    "ticket_subject": clean_subject,
                    "category_label": clean_cat_label,
                    "portal_url": build_portal_url("/my-tokens?tab=support"),
                },
            }
        ]
    )
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def list_patient_tickets(
    db: Session,
    *,
    patient: PatientAccount,
    target_type: str = "all",
    status: str = "all",
) -> dict[str, Any]:
    clauses = [
        SupportTicket.requester_type == "patient",
        SupportTicket.requester_patient_id == patient.id,
    ]
    base_rows = db.scalars(
        _ticket_query_with_relations()
        .where(*clauses)
        .order_by(SupportTicket.updated_at.desc(), SupportTicket.created_at.desc())
    ).all()

    summary = {
        "total": len(base_rows),
        "open": sum(1 for t in base_rows if t.status == "open"),
        "replied": sum(1 for t in base_rows if t.status == "replied"),
        "resolved": sum(1 for t in base_rows if t.status == "resolved"),
    }

    filtered = base_rows
    if target_type in ("clinic", "system"):
        filtered = [t for t in filtered if t.target_type == target_type]
    if status in ("open", "replied", "resolved"):
        filtered = [t for t in filtered if t.status == status]

    return {
        "tickets": [serialize_ticket(t, include_replies=False) for t in filtered],
        "summary": summary,
    }


def _get_patient_ticket_or_404(
    db: Session, *, patient: PatientAccount, ticket_id_raw: str
) -> SupportTicket:
    ticket_uuid = _parse_uuid(ticket_id_raw, field_name="ticketId")
    ticket = db.scalar(
        _ticket_query_with_relations().where(
            SupportTicket.id == ticket_uuid,
            SupportTicket.requester_type == "patient",
            SupportTicket.requester_patient_id == patient.id,
        )
    )
    if ticket is None:
        raise SupportTicketError("Support ticket not found.", status_code=404, code="TICKET_NOT_FOUND")
    return ticket


def get_patient_ticket_detail(
    db: Session, *, patient: PatientAccount, ticket_id_raw: str
) -> dict[str, Any]:
    ticket = _get_patient_ticket_or_404(db, patient=patient, ticket_id_raw=ticket_id_raw)
    return serialize_ticket(ticket, include_replies=True)


def reply_patient_ticket(
    db: Session,
    *,
    patient: PatientAccount,
    ticket_id_raw: str,
    message: str,
    attachments: list[ValidatedAttachment] | None = None,
) -> dict[str, Any]:
    ticket = _get_patient_ticket_or_404(db, patient=patient, ticket_id_raw=ticket_id_raw)
    if ticket.status == "resolved":
        raise SupportTicketError(
            "This ticket is already resolved and cannot accept new replies.",
            status_code=400,
            code="TICKET_RESOLVED",
        )
    att_list = attachments or []
    clean_msg = _validate_reply_message(message, has_attachments=bool(att_list))
    preview_msg = _reply_preview_text(clean_msg, len(att_list))
    now = utcnow()
    reply = SupportTicketReply(
        ticket_id=ticket.id,
        sender_type="patient",
        sender_label=patient.full_name,
        message=clean_msg,
        created_at=now,
    )
    db.add(reply)
    db.flush()
    _persist_attachments(
        db,
        ticket_id=ticket.id,
        reply_id=reply.id,
        attachments=att_list,
        created_at=now,
    )
    ticket.status = "open"
    ticket.last_reply_at = now
    ticket.updated_at = now

    if ticket.target_type == "clinic" and ticket.target_clinic_id is not None:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ticket.target_clinic_id,
            branch_id=ticket.target_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"Patient replied on {ticket.ticket_number}",
            message=f"{patient.full_name} replied on \"{ticket.subject}\": \"{preview_msg[:160]}\"",
            ticket=ticket,
            link_target="/clinic-portal/support",
            extra_metadata={
                "patientName": patient.full_name,
                "branchName": ticket.target_branch.branch_name if ticket.target_branch else None,
            },
        )
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"Patient replied on {ticket.ticket_number}",
            message=f"{patient.full_name} replied on \"{ticket.subject}\": \"{preview_msg[:160]}\"",
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={"patientName": patient.full_name},
        )

    db.commit()
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def resolve_patient_ticket(
    db: Session, *, patient: PatientAccount, ticket_id_raw: str
) -> dict[str, Any]:
    ticket = _get_patient_ticket_or_404(db, patient=patient, ticket_id_raw=ticket_id_raw)
    if ticket.status == "resolved":
        return serialize_ticket(ticket, include_replies=True)

    now = utcnow()
    ticket.status = "resolved"
    ticket.resolved_at = now
    ticket.resolved_by_type = "patient"
    ticket.resolved_by_label = patient.full_name
    ticket.updated_at = now

    if ticket.target_type == "clinic" and ticket.target_clinic_id is not None:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ticket.target_clinic_id,
            branch_id=ticket.target_branch_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Ticket {ticket.ticket_number} marked resolved by patient",
            message=f"{patient.full_name} marked \"{ticket.subject}\" as resolved.",
            ticket=ticket,
            link_target="/clinic-portal/support",
            extra_metadata={"patientName": patient.full_name},
        )
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Ticket {ticket.ticket_number} marked resolved by patient",
            message=f"{patient.full_name} marked \"{ticket.subject}\" as resolved.",
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={"patientName": patient.full_name},
        )

    db.commit()
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def reopen_patient_ticket(
    db: Session, *, patient: PatientAccount, ticket_id_raw: str
) -> dict[str, Any]:
    ticket = _get_patient_ticket_or_404(db, patient=patient, ticket_id_raw=ticket_id_raw)
    if ticket.status != "resolved":
        return serialize_ticket(ticket, include_replies=True)

    now = utcnow()
    ticket.status = "open"
    ticket.resolved_at = None
    ticket.resolved_by_type = None
    ticket.resolved_by_label = None
    ticket.updated_at = now

    if ticket.target_type == "clinic" and ticket.target_clinic_id is not None:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ticket.target_clinic_id,
            branch_id=ticket.target_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REOPENED,
            title=f"Ticket {ticket.ticket_number} reopened by patient",
            message=f"{patient.full_name} reopened \"{ticket.subject}\".",
            ticket=ticket,
            link_target="/clinic-portal/support",
            extra_metadata={"patientName": patient.full_name},
        )
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            event_type=EVENT_SUPPORT_TICKET_REOPENED,
            title=f"Ticket {ticket.ticket_number} reopened by patient",
            message=f"{patient.full_name} reopened \"{ticket.subject}\".",
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={"patientName": patient.full_name},
        )

    db.commit()
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


# ---------------------------------------------------------------------------
# Clinic & Clinic Group / Branch Support Operations
# ---------------------------------------------------------------------------

def _clinic_actor_label(clinic: ClinicRegistration, branch: ClinicBranch | None) -> str:
    if branch is not None:
        return f"{clinic.clinic_name} · {branch.branch_name}"
    return clinic.clinic_name


def _clinic_summary(rows: list[SupportTicket]) -> dict[str, int]:
    return {
        "total": len(rows),
        "open": sum(1 for t in rows if t.status == "open"),
        "replied": sum(1 for t in rows if t.status == "replied"),
        "resolved": sum(1 for t in rows if t.status == "resolved"),
    }


def _filter_ticket_rows(
    rows: list[SupportTicket],
    *,
    status: str = "all",
    category: str | None = None,
    search: str | None = None,
) -> list[SupportTicket]:
    result = rows
    if status in ("open", "replied", "resolved"):
        result = [t for t in result if t.status == status]
    if category and category != "all":
        result = [t for t in result if t.category_key == category]
    q = (search or "").strip().lower()
    if q:
        filtered: list[SupportTicket] = []
        for t in result:
            haystack_parts = [
                t.ticket_number,
                t.subject,
                t.description,
                t.category_label,
                t.requester_patient.full_name if t.requester_patient else "",
                t.requester_patient.phone if t.requester_patient else "",
                t.requester_clinic.clinic_name if t.requester_clinic else "",
                t.requester_branch.branch_name if t.requester_branch else "",
                t.target_clinic.clinic_name if t.target_clinic else "",
                t.target_branch.branch_name if t.target_branch else "",
            ]
            if q in " ".join(haystack_parts).lower():
                filtered.append(t)
        result = filtered
    return result


def list_clinic_patient_tickets(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None = None,
    status: str = "all",
    category: str | None = None,
    search: str | None = None,
) -> dict[str, Any]:
    clauses = [
        SupportTicket.target_type == "clinic",
        SupportTicket.target_clinic_id == clinic.id,
    ]
    if branch is not None:
        clauses.append(SupportTicket.target_branch_id == branch.id)

    base_rows = db.scalars(
        _ticket_query_with_relations()
        .where(*clauses)
        .order_by(SupportTicket.updated_at.desc(), SupportTicket.created_at.desc())
    ).all()

    filtered = _filter_ticket_rows(base_rows, status=status, category=category, search=search)
    return {
        "tickets": [serialize_ticket(t, include_replies=False) for t in filtered],
        "summary": _clinic_summary(base_rows),
    }


def list_clinic_system_tickets(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None = None,
    status: str = "all",
    category: str | None = None,
    search: str | None = None,
) -> dict[str, Any]:
    clauses = [
        SupportTicket.requester_type == "clinic",
        SupportTicket.target_type == "system",
        SupportTicket.requester_clinic_id == clinic.id,
    ]
    if branch is not None:
        clauses.append(SupportTicket.requester_branch_id == branch.id)

    base_rows = db.scalars(
        _ticket_query_with_relations()
        .where(*clauses)
        .order_by(SupportTicket.updated_at.desc(), SupportTicket.created_at.desc())
    ).all()

    filtered = _filter_ticket_rows(base_rows, status=status, category=category, search=search)
    summary = _clinic_summary(base_rows)
    summary["unreadAdminReplies"] = sum(
        _unread_admin_reply_count_for_ticket(t) for t in base_rows
    )
    return {
        "tickets": [serialize_ticket(t, include_replies=False) for t in filtered],
        "summary": summary,
    }


def get_clinic_support_unread_count(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None = None,
) -> dict[str, int]:
    clauses = [
        SupportTicket.requester_type == "clinic",
        SupportTicket.target_type == "system",
        SupportTicket.requester_clinic_id == clinic.id,
        SupportTicketReply.sender_type == "super_admin",
        or_(
            SupportTicket.clinic_last_read_at.is_(None),
            SupportTicketReply.created_at > SupportTicket.clinic_last_read_at,
        ),
    ]
    if branch is not None:
        clauses.append(SupportTicket.requester_branch_id == branch.id)

    unread_count = db.scalar(
        select(func.count(SupportTicketReply.id))
        .join(SupportTicket, SupportTicket.id == SupportTicketReply.ticket_id)
        .where(*clauses)
    )
    return {"unreadCount": int(unread_count or 0)}


def create_clinic_system_ticket(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None = None,
    category_key: str,
    subject: str,
    description: str,
    metadata: dict[str, Any] | None = None,
    requested_plan_id_raw: str | None = None,
    plan_request_type: str | None = None,
    attachments: list[ValidatedAttachment] | None = None,
) -> dict[str, Any]:
    clean_cat_key, clean_cat_label = _validate_category("clinic_to_system", category_key)
    clean_subject = _validate_text(subject, field_label="Subject", min_len=3, max_len=200)
    clean_description = _validate_text(description, field_label="Message", min_len=5, max_len=4000)

    resolved_metadata: dict[str, Any] = dict(metadata) if metadata else {}
    requested_plan_uuid = _parse_uuid(requested_plan_id_raw, field_name="requestedPlanId")
    if requested_plan_uuid is not None:
        requested_plan = db.get(SubscriptionPlan, requested_plan_uuid)
        if requested_plan is None:
            raise SupportTicketError(
                "Requested subscription plan was not found.",
                status_code=404,
                code="PLAN_NOT_FOUND",
            )
        if requested_plan.status != "active":
            raise SupportTicketError(
                f"Subscription plan '{requested_plan.name}' is inactive and cannot be requested.",
                status_code=400,
                code="PLAN_INACTIVE",
            )
        if requested_plan.pricing_model == "free_plan":
            raise SupportTicketError(
                "The built-in Free Plan is automatically granted on registration and cannot be requested as a paid subscription.",
                status_code=400,
                code="FREE_PLAN_NOT_ASSIGNABLE",
            )

        current_plan: SubscriptionPlan | None = None
        if clinic.subscription_plan_id is not None:
            current_plan = db.get(SubscriptionPlan, clinic.subscription_plan_id)

        req_type = (plan_request_type or "").strip().lower()
        if req_type not in ("plan_switch", "plan_enquiry"):
            req_type = "plan_switch" if current_plan is not None else "plan_enquiry"

        resolved_metadata["planRequest"] = {
            "requestType": req_type,
            "requestedPlanId": str(requested_plan.id),
            "requestedPlanName": requested_plan.name,
            "requestedPlanCode": requested_plan.plan_code,
            "billingCycle": requested_plan.billing_cycle,
            "pricingModel": requested_plan.pricing_model,
            "currency": requested_plan.currency,
            "baseAmount": round(float(requested_plan.base_amount), 2),
            "monthlySmsQuota": requested_plan.monthly_sms_quota,
            "monthlyEmailQuota": requested_plan.monthly_email_quota,
            "currentPlanId": str(current_plan.id) if current_plan else None,
            "currentPlanName": current_plan.name if current_plan else None,
            "currentPlanCode": current_plan.plan_code if current_plan else None,
            "status": "pending",
            "assignedPlanId": None,
            "assignedPlanName": None,
            "assignedPlanCode": None,
            "assignedAt": None,
            "assignedByAdminId": None,
            "assignedByLabel": None,
            "assignedPlanStartedAt": None,
            "assignedPlanExpiresAt": None,
            "assignedPlanExpiryDisplay": None,
        }

    now = utcnow()
    ticket = SupportTicket(
        ticket_number=_generate_ticket_number(db),
        requester_type="clinic",
        target_type="system",
        category_key=clean_cat_key,
        category_label=clean_cat_label,
        subject=clean_subject,
        description=clean_description,
        status="open",
        requester_clinic_id=clinic.id,
        requester_branch_id=branch.id if branch else None,
        clinic_last_read_at=now,
        metadata_json=resolved_metadata,
        created_at=now,
        updated_at=now,
    )
    db.add(ticket)
    db.flush()
    _persist_attachments(
        db,
        ticket_id=ticket.id,
        reply_id=None,
        attachments=attachments,
        created_at=now,
    )

    actor_label = _clinic_actor_label(clinic, branch)
    _notify_ticket_event(
        db,
        recipient_scope=SCOPE_SUPER_ADMIN,
        clinic_id=clinic.id,
        branch_id=branch.id if branch else None,
        event_type=EVENT_SUPPORT_TICKET_CREATED,
        title=f"New clinic support ticket {ticket.ticket_number}",
        message=f"{actor_label} raised a system ticket [{clean_cat_label}]: {clean_subject}",
        ticket=ticket,
        link_target=_admin_support_ticket_link_target(ticket),
        extra_metadata={
            "clinicId": str(clinic.id),
            "clinicName": clinic.clinic_name,
            "branchId": str(branch.id) if branch else None,
            "branchName": branch.branch_name if branch else None,
        },
    )

    db.commit()
    recipient_email = (branch.email if branch and branch.email else None) or clinic.email
    recipient_phone = (branch.phone if branch and branch.phone else None) or clinic.phone
    enqueue_template_notifications(
        [
            {
                "template_key": "support_ticket_created",
                "owner_type": "clinic",
                "owner_name": actor_label,
                "to_email": recipient_email,
                "to_phone": recipient_phone,
                "variables": {
                    "recipient_name": actor_label,
                    "ticket_number": ticket.ticket_number,
                    "ticket_subject": clean_subject,
                    "category_label": clean_cat_label,
                    "portal_url": build_portal_url("/clinic-portal/support"),
                },
            }
        ]
    )
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def _get_clinic_scoped_ticket_or_404(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    ticket_id_raw: str,
) -> SupportTicket:
    ticket_uuid = _parse_uuid(ticket_id_raw, field_name="ticketId")
    ticket = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket_uuid))
    if ticket is None:
        raise SupportTicketError("Support ticket not found.", status_code=404, code="TICKET_NOT_FOUND")

    is_incoming_patient = (
        ticket.target_type == "clinic"
        and ticket.target_clinic_id == clinic.id
        and (branch is None or ticket.target_branch_id == branch.id)
    )
    is_outgoing_system = (
        ticket.requester_type == "clinic"
        and ticket.target_type == "system"
        and ticket.requester_clinic_id == clinic.id
        and (branch is None or ticket.requester_branch_id == branch.id)
    )
    if not (is_incoming_patient or is_outgoing_system):
        raise SupportTicketError("Support ticket not found.", status_code=404, code="TICKET_NOT_FOUND")
    return ticket


def get_clinic_ticket_detail(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    ticket_id_raw: str,
) -> dict[str, Any]:
    ticket = _get_clinic_scoped_ticket_or_404(
        db, clinic=clinic, branch=branch, ticket_id_raw=ticket_id_raw
    )
    if _is_clinic_system_ticket(ticket) and (
        _unread_admin_reply_count_for_ticket(ticket) > 0 or ticket.clinic_last_read_at is None
    ):
        read_at = _clinic_read_timestamp(ticket)
        db.execute(
            update(SupportTicket)
            .where(SupportTicket.id == ticket.id)
            .values(clinic_last_read_at=read_at, updated_at=ticket.updated_at)
        )
        db.commit()
        ticket = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(ticket, include_replies=True)


def reply_clinic_ticket(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    ticket_id_raw: str,
    message: str,
    attachments: list[ValidatedAttachment] | None = None,
) -> dict[str, Any]:
    ticket = _get_clinic_scoped_ticket_or_404(
        db, clinic=clinic, branch=branch, ticket_id_raw=ticket_id_raw
    )
    if ticket.status == "resolved":
        raise SupportTicketError(
            "This ticket is already resolved and cannot accept new replies.",
            status_code=400,
            code="TICKET_RESOLVED",
        )
    att_list = attachments or []
    clean_msg = _validate_reply_message(message, has_attachments=bool(att_list))
    preview_msg = _reply_preview_text(clean_msg, len(att_list))
    actor_label = _clinic_actor_label(clinic, branch)
    now = utcnow()
    reply = SupportTicketReply(
        ticket_id=ticket.id,
        sender_type="clinic",
        sender_label=actor_label,
        message=clean_msg,
        created_at=now,
    )
    db.add(reply)
    db.flush()
    _persist_attachments(
        db,
        ticket_id=ticket.id,
        reply_id=reply.id,
        attachments=att_list,
        created_at=now,
    )
    ticket.last_reply_at = now
    ticket.updated_at = now
    if _is_clinic_system_ticket(ticket):
        ticket.clinic_last_read_at = _clinic_read_timestamp(ticket, now)

    external_alert_kwargs: dict[str, Any] | None = None
    if ticket.target_type == "clinic" and ticket.requester_patient_id is not None:
        # Clinic replying to a patient's query
        ticket.status = "replied"
        link_target = f"/my-tokens?tab=support&ticket={ticket.id}"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ticket.requester_patient_id,
            clinic_id=clinic.id,
            branch_id=ticket.target_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"{actor_label} replied to {ticket.ticket_number}",
            message=f"New reply on \"{ticket.subject}\": \"{preview_msg[:160]}\"",
            ticket=ticket,
            link_target=link_target,
            extra_metadata={"clinicName": clinic.clinic_name},
        )
        patient = ticket.requester_patient
        if patient is not None:
            external_alert_kwargs = {
                "event_type": EVENT_SUPPORT_TICKET_REPLIED,
                "owner_type": "patient",
                "recipient_name": patient.full_name,
                "recipient_email": patient.email,
                "recipient_phone": patient.phone,
                "responder_name": actor_label,
                "ticket_number": ticket.ticket_number,
                "ticket_subject": ticket.subject,
                "category_label": ticket.category_label,
                "link_target": link_target,
                "reply_message": preview_msg,
            }
    else:
        # Clinic following up on its system ticket to Super Admin
        ticket.status = "open"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            clinic_id=clinic.id,
            branch_id=branch.id if branch else ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"{actor_label} replied on {ticket.ticket_number}",
            message=f"Follow-up on \"{ticket.subject}\": \"{preview_msg[:160]}\"",
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={"clinicName": clinic.clinic_name},
        )

    db.commit()
    if external_alert_kwargs is not None:
        enqueue_support_ticket_external_alerts(**external_alert_kwargs)
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def resolve_clinic_ticket(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    ticket_id_raw: str,
) -> dict[str, Any]:
    ticket = _get_clinic_scoped_ticket_or_404(
        db, clinic=clinic, branch=branch, ticket_id_raw=ticket_id_raw
    )
    if ticket.status == "resolved":
        if _is_clinic_system_ticket(ticket) and _unread_admin_reply_count_for_ticket(ticket) > 0:
            read_at = _clinic_read_timestamp(ticket)
            db.execute(
                update(SupportTicket)
                .where(SupportTicket.id == ticket.id)
                .values(clinic_last_read_at=read_at)
            )
            db.commit()
            ticket = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
        return serialize_ticket(ticket, include_replies=True)

    actor_label = _clinic_actor_label(clinic, branch)
    now = utcnow()
    ticket.status = "resolved"
    ticket.resolved_at = now
    ticket.resolved_by_type = "clinic"
    ticket.resolved_by_label = actor_label
    ticket.updated_at = now
    if _is_clinic_system_ticket(ticket):
        ticket.clinic_last_read_at = _clinic_read_timestamp(ticket, now)

    external_alert_kwargs: dict[str, Any] | None = None
    if ticket.target_type == "clinic" and ticket.requester_patient_id is not None:
        link_target = f"/my-tokens?tab=support&ticket={ticket.id}"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ticket.requester_patient_id,
            clinic_id=clinic.id,
            branch_id=ticket.target_branch_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Ticket {ticket.ticket_number} resolved by {actor_label}",
            message=f"Your query \"{ticket.subject}\" has been marked as resolved.",
            ticket=ticket,
            link_target=link_target,
            extra_metadata={"clinicName": clinic.clinic_name},
        )
        patient = ticket.requester_patient
        if patient is not None:
            external_alert_kwargs = {
                "event_type": EVENT_SUPPORT_TICKET_RESOLVED,
                "owner_type": "patient",
                "recipient_name": patient.full_name,
                "recipient_email": patient.email,
                "recipient_phone": patient.phone,
                "responder_name": actor_label,
                "ticket_number": ticket.ticket_number,
                "ticket_subject": ticket.subject,
                "category_label": ticket.category_label,
                "link_target": link_target,
            }
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            clinic_id=clinic.id,
            branch_id=branch.id if branch else ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Ticket {ticket.ticket_number} marked resolved by {actor_label}",
            message=f"{actor_label} marked \"{ticket.subject}\" as resolved.",
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={"clinicName": clinic.clinic_name},
        )

    db.commit()
    if external_alert_kwargs is not None:
        enqueue_support_ticket_external_alerts(**external_alert_kwargs)
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def reopen_clinic_ticket(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    ticket_id_raw: str,
) -> dict[str, Any]:
    ticket = _get_clinic_scoped_ticket_or_404(
        db, clinic=clinic, branch=branch, ticket_id_raw=ticket_id_raw
    )
    if ticket.status != "resolved":
        return serialize_ticket(ticket, include_replies=True)

    actor_label = _clinic_actor_label(clinic, branch)
    now = utcnow()
    ticket.status = "open"
    ticket.resolved_at = None
    ticket.resolved_by_type = None
    ticket.resolved_by_label = None
    ticket.updated_at = now

    if ticket.target_type == "clinic" and ticket.requester_patient_id is not None:
        link_target = f"/my-tokens?tab=support&ticket={ticket.id}"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ticket.requester_patient_id,
            clinic_id=clinic.id,
            branch_id=ticket.target_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REOPENED,
            title=f"Ticket {ticket.ticket_number} reopened by {actor_label}",
            message=f"Your query \"{ticket.subject}\" has been reopened.",
            ticket=ticket,
            link_target=link_target,
            extra_metadata={"clinicName": clinic.clinic_name},
        )
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_SUPER_ADMIN,
            clinic_id=clinic.id,
            branch_id=branch.id if branch else ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REOPENED,
            title=f"Ticket {ticket.ticket_number} reopened by {actor_label}",
            message=f"{actor_label} reopened \"{ticket.subject}\".",
            ticket=ticket,
            link_target=_admin_support_ticket_link_target(ticket),
            extra_metadata={"clinicName": clinic.clinic_name},
        )

    db.commit()
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


# ---------------------------------------------------------------------------
# Super Admin Support Operations (all system-targeted tickets)
# ---------------------------------------------------------------------------

def _ticket_in_clinic_scope(ticket: SupportTicket, scoped_clinic_ids: set[uuid.UUID] | None) -> bool:
    if scoped_clinic_ids is None:
        return True
    if ticket.requester_clinic_id is not None and ticket.requester_clinic_id in scoped_clinic_ids:
        return True
    if ticket.target_clinic_id is not None and ticket.target_clinic_id in scoped_clinic_ids:
        return True
    return False


def _is_pending_topup_ticket(ticket: SupportTicket) -> bool:
    if ticket.status == "resolved":
        return False
    topup = _extract_topup_request(ticket)
    return topup is not None and topup.get("status") == "pending"


def _admin_support_ticket_link_target(ticket: SupportTicket) -> str:
    if _is_pending_topup_ticket(ticket):
        return f"/support-tickets?topup=pending&ticket={ticket.id}"
    return f"/support-tickets?ticket={ticket.id}"


def _is_credited_topup_ticket(ticket: SupportTicket) -> bool:
    topup = _extract_topup_request(ticket)
    return topup is not None and topup.get("status") == "credited"


def _admin_visible_ticket_clause():
    return or_(
        SupportTicket.target_type == "system",
        and_(
            SupportTicket.target_type == "clinic",
            SupportTicket.requester_type == "patient",
        ),
    )


def list_admin_system_tickets(
    db: Session,
    *,
    source: str = "all",
    status: str = "all",
    topup: str = "all",
    category: str | None = None,
    search: str | None = None,
    page: int = 1,
    page_size: int = 20,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict[str, Any]:
    page = max(1, page)
    page_size = max(1, min(page_size, 100))

    base_rows = db.scalars(
        _ticket_query_with_relations()
        .where(_admin_visible_ticket_clause())
        .order_by(SupportTicket.updated_at.desc(), SupportTicket.created_at.desc())
    ).all()

    if scoped_clinic_ids is not None:
        base_rows = [t for t in base_rows if _ticket_in_clinic_scope(t, scoped_clinic_ids)]

    summary = {
        "total": len(base_rows),
        "open": sum(1 for t in base_rows if t.status == "open"),
        "replied": sum(1 for t in base_rows if t.status == "replied"),
        "resolved": sum(1 for t in base_rows if t.status == "resolved"),
        "fromPatients": sum(1 for t in base_rows if t.requester_type == "patient"),
        "fromClinics": sum(1 for t in base_rows if t.requester_type == "clinic"),
        "pendingTopups": sum(1 for t in base_rows if _is_pending_topup_ticket(t)),
        "creditedTopups": sum(1 for t in base_rows if _is_credited_topup_ticket(t)),
    }

    rows = base_rows
    if source in ("patient", "clinic"):
        rows = [t for t in rows if t.requester_type == source]
    if topup == "pending":
        rows = [t for t in rows if _is_pending_topup_ticket(t)]
    elif topup == "credited":
        rows = [t for t in rows if _is_credited_topup_ticket(t)]
    rows = _filter_ticket_rows(rows, status=status, category=category, search=search)

    total = len(rows)
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    offset = (page - 1) * page_size
    page_rows = rows[offset : offset + page_size]

    return {
        "items": [serialize_ticket(t, include_replies=False) for t in page_rows],
        "summary": summary,
        "total": total,
        "page": page,
        "pageSize": page_size,
        "totalPages": total_pages,
    }


def _get_admin_system_ticket_or_404(
    db: Session,
    *,
    ticket_id_raw: str,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> SupportTicket:
    ticket_uuid = _parse_uuid(ticket_id_raw, field_name="ticketId")
    ticket = db.scalar(
        _ticket_query_with_relations().where(
            SupportTicket.id == ticket_uuid,
            _admin_visible_ticket_clause(),
        )
    )
    if ticket is None:
        raise SupportTicketError("Support ticket not found.", status_code=404, code="TICKET_NOT_FOUND")
    if not _ticket_in_clinic_scope(ticket, scoped_clinic_ids):
        raise SupportTicketError(
            "This support ticket belongs to a clinic outside your assigned scope.",
            status_code=403,
            code="CLINIC_OUT_OF_SCOPE",
        )
    return ticket


def get_admin_ticket_detail(
    db: Session,
    *,
    ticket_id_raw: str,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict[str, Any]:
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    return serialize_ticket(ticket, include_replies=True)


def reply_admin_ticket(
    db: Session,
    *,
    admin_user: AdminUser,
    ticket_id_raw: str,
    message: str,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
    attachments: list[ValidatedAttachment] | None = None,
) -> dict[str, Any]:
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    if ticket.status == "resolved":
        raise SupportTicketError(
            "This ticket is already resolved and cannot accept new replies.",
            status_code=400,
            code="TICKET_RESOLVED",
        )
    att_list = attachments or []
    clean_msg = _validate_reply_message(message, has_attachments=bool(att_list))
    preview_msg = _reply_preview_text(clean_msg, len(att_list))
    actor_label = admin_user.name or "DigiQ Support"
    now = utcnow()
    reply = SupportTicketReply(
        ticket_id=ticket.id,
        sender_type="super_admin",
        sender_label=actor_label,
        message=clean_msg,
        created_at=now,
    )
    db.add(reply)
    db.flush()
    _persist_attachments(
        db,
        ticket_id=ticket.id,
        reply_id=reply.id,
        attachments=att_list,
        created_at=now,
    )
    ticket.status = "replied"
    ticket.last_reply_at = now
    ticket.updated_at = now

    external_alert_kwargs: dict[str, Any] | None = None
    if ticket.requester_type == "patient" and ticket.requester_patient_id is not None:
        link_target = f"/my-tokens?tab=support&ticket={ticket.id}"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ticket.requester_patient_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"DigiQ Support replied to {ticket.ticket_number}",
            message=f"New reply on \"{ticket.subject}\": \"{preview_msg[:160]}\"",
            ticket=ticket,
            link_target=link_target,
        )
        patient = ticket.requester_patient
        if patient is not None:
            external_alert_kwargs = {
                "event_type": EVENT_SUPPORT_TICKET_REPLIED,
                "owner_type": "patient",
                "recipient_name": patient.full_name,
                "recipient_email": patient.email,
                "recipient_phone": patient.phone,
                "responder_name": actor_label,
                "ticket_number": ticket.ticket_number,
                "ticket_subject": ticket.subject,
                "category_label": ticket.category_label,
                "link_target": link_target,
                "reply_message": preview_msg,
            }
        if ticket.target_type == "clinic" and ticket.target_clinic_id is not None:
            _notify_ticket_event(
                db,
                recipient_scope=SCOPE_CLINIC,
                clinic_id=ticket.target_clinic_id,
                branch_id=ticket.target_branch_id,
                event_type=EVENT_SUPPORT_TICKET_REPLIED,
                title=f"DigiQ Support replied to {ticket.ticket_number}",
                message=f"DigiQ Support replied on \"{ticket.subject}\": \"{clean_msg[:160]}\"",
                ticket=ticket,
                link_target="/clinic-portal/support",
            )
    elif ticket.requester_type == "clinic" and ticket.requester_clinic_id is not None:
        link_target = "/clinic-portal/support"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ticket.requester_clinic_id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"DigiQ Support replied to {ticket.ticket_number}",
            message=f"New reply on \"{ticket.subject}\": \"{preview_msg[:160]}\"",
            ticket=ticket,
            link_target=link_target,
        )
        req_clinic = ticket.requester_clinic
        req_branch = ticket.requester_branch
        if req_clinic is not None:
            recipient_email = (
                req_branch.email if req_branch is not None and req_branch.email else req_clinic.email
            )
            recipient_phone = (
                req_branch.phone if req_branch is not None and req_branch.phone else req_clinic.phone
            )
            external_alert_kwargs = {
                "event_type": EVENT_SUPPORT_TICKET_REPLIED,
                "owner_type": "clinic",
                "recipient_name": _clinic_actor_label(req_clinic, req_branch),
                "recipient_email": recipient_email,
                "recipient_phone": recipient_phone,
                "responder_name": actor_label,
                "ticket_number": ticket.ticket_number,
                "ticket_subject": ticket.subject,
                "category_label": ticket.category_label,
                "link_target": link_target,
                "reply_message": preview_msg,
            }

    db.commit()
    if external_alert_kwargs is not None:
        enqueue_support_ticket_external_alerts(**external_alert_kwargs)
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def resolve_admin_ticket(
    db: Session,
    *,
    admin_user: AdminUser,
    ticket_id_raw: str,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict[str, Any]:
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    if ticket.status == "resolved":
        return serialize_ticket(ticket, include_replies=True)

    actor_label = admin_user.name or "DigiQ Support"
    now = utcnow()
    ticket.status = "resolved"
    ticket.resolved_at = now
    ticket.resolved_by_type = "super_admin"
    ticket.resolved_by_label = actor_label
    ticket.updated_at = now

    external_alert_kwargs: dict[str, Any] | None = None
    if ticket.requester_type == "patient" and ticket.requester_patient_id is not None:
        link_target = f"/my-tokens?tab=support&ticket={ticket.id}"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ticket.requester_patient_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Ticket {ticket.ticket_number} marked resolved",
            message=f"DigiQ Support marked your ticket \"{ticket.subject}\" as resolved.",
            ticket=ticket,
            link_target=link_target,
        )
        patient = ticket.requester_patient
        if patient is not None:
            external_alert_kwargs = {
                "event_type": EVENT_SUPPORT_TICKET_RESOLVED,
                "owner_type": "patient",
                "recipient_name": patient.full_name,
                "recipient_email": patient.email,
                "recipient_phone": patient.phone,
                "responder_name": actor_label,
                "ticket_number": ticket.ticket_number,
                "ticket_subject": ticket.subject,
                "category_label": ticket.category_label,
                "link_target": link_target,
            }
        if ticket.target_type == "clinic" and ticket.target_clinic_id is not None:
            _notify_ticket_event(
                db,
                recipient_scope=SCOPE_CLINIC,
                clinic_id=ticket.target_clinic_id,
                branch_id=ticket.target_branch_id,
                event_type=EVENT_SUPPORT_TICKET_RESOLVED,
                title=f"Ticket {ticket.ticket_number} marked resolved",
                message=f"DigiQ Support marked \"{ticket.subject}\" as resolved.",
                ticket=ticket,
                link_target="/clinic-portal/support",
            )
    elif ticket.requester_type == "clinic" and ticket.requester_clinic_id is not None:
        link_target = "/clinic-portal/support"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ticket.requester_clinic_id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Ticket {ticket.ticket_number} marked resolved",
            message=f"DigiQ Support marked your ticket \"{ticket.subject}\" as resolved.",
            ticket=ticket,
            link_target=link_target,
        )
        req_clinic = ticket.requester_clinic
        req_branch = ticket.requester_branch
        if req_clinic is not None:
            recipient_email = (
                req_branch.email if req_branch is not None and req_branch.email else req_clinic.email
            )
            recipient_phone = (
                req_branch.phone if req_branch is not None and req_branch.phone else req_clinic.phone
            )
            external_alert_kwargs = {
                "event_type": EVENT_SUPPORT_TICKET_RESOLVED,
                "owner_type": "clinic",
                "recipient_name": _clinic_actor_label(req_clinic, req_branch),
                "recipient_email": recipient_email,
                "recipient_phone": recipient_phone,
                "responder_name": actor_label,
                "ticket_number": ticket.ticket_number,
                "ticket_subject": ticket.subject,
                "category_label": ticket.category_label,
                "link_target": link_target,
            }

    db.commit()
    if external_alert_kwargs is not None:
        enqueue_support_ticket_external_alerts(**external_alert_kwargs)
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def reopen_admin_ticket(
    db: Session,
    *,
    admin_user: AdminUser,
    ticket_id_raw: str,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict[str, Any]:
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    if ticket.status != "resolved":
        return serialize_ticket(ticket, include_replies=True)

    now = utcnow()
    ticket.status = "open"
    ticket.resolved_at = None
    ticket.resolved_by_type = None
    ticket.resolved_by_label = None
    ticket.updated_at = now

    if ticket.requester_type == "patient" and ticket.requester_patient_id is not None:
        link_target = f"/my-tokens?tab=support&ticket={ticket.id}"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_PATIENT,
            patient_id=ticket.requester_patient_id,
            event_type=EVENT_SUPPORT_TICKET_REOPENED,
            title=f"Ticket {ticket.ticket_number} reopened",
            message=f"DigiQ Support reopened your ticket \"{ticket.subject}\".",
            ticket=ticket,
            link_target=link_target,
        )
        if ticket.target_type == "clinic" and ticket.target_clinic_id is not None:
            _notify_ticket_event(
                db,
                recipient_scope=SCOPE_CLINIC,
                clinic_id=ticket.target_clinic_id,
                branch_id=ticket.target_branch_id,
                event_type=EVENT_SUPPORT_TICKET_REOPENED,
                title=f"Ticket {ticket.ticket_number} reopened",
                message=f"DigiQ Support reopened \"{ticket.subject}\".",
                ticket=ticket,
                link_target="/clinic-portal/support",
            )
    elif ticket.requester_type == "clinic" and ticket.requester_clinic_id is not None:
        link_target = "/clinic-portal/support"
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=ticket.requester_clinic_id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REOPENED,
            title=f"Ticket {ticket.ticket_number} reopened",
            message=f"DigiQ Support reopened your ticket \"{ticket.subject}\".",
            ticket=ticket,
            link_target=link_target,
        )

    db.commit()
    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    return serialize_ticket(loaded, include_replies=True)


def credit_admin_ticket_topup(
    db: Session,
    *,
    admin_user: AdminUser,
    ticket_id_raw: str,
    quantity: int | None = None,
    amount: float | None = None,
    note: str | None = None,
    reply_message: str | None = None,
    resolve_ticket: bool = True,
    can_reply: bool = True,
    can_resolve: bool = True,
    ip_address: str | None = None,
    user_agent: str | None = None,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict[str, Any]:
    """Credit a clinic's requested SMS/Email top-up directly from a Support Ticket, optionally replying and resolving."""
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    topup_req = _extract_topup_request(ticket)
    if (
        topup_req is None
        or ticket.requester_type != "clinic"
        or ticket.requester_clinic_id is None
    ):
        raise SupportTicketError(
            "This support ticket does not contain a clinic top-up request.",
            status_code=400,
            code="NOT_A_TOPUP_TICKET",
        )

    if topup_req.get("status") == "credited" or topup_req.get("creditedCreditId"):
        raise SupportTicketError(
            "This top-up request has already been credited.",
            status_code=409,
            code="TOPUP_ALREADY_CREDITED",
        )

    clean_reply = (reply_message or "").strip()
    if clean_reply:
        if not can_reply:
            raise SupportTicketError(
                "You do not have permission to reply to support tickets.",
                status_code=403,
                code="FORBIDDEN",
            )
        clean_reply = _validate_text(clean_reply, field_label="Reply", min_len=1, max_len=4000)

    should_resolve = bool(resolve_ticket and ticket.status != "resolved")
    if should_resolve and not can_resolve:
        raise SupportTicketError(
            "You do not have permission to resolve support tickets.",
            status_code=403,
            code="FORBIDDEN",
        )

    clinic = db.get(ClinicRegistration, ticket.requester_clinic_id)
    if clinic is None:
        raise SupportTicketError(
            "Requesting clinic was not found.",
            status_code=404,
            code="CLINIC_NOT_FOUND",
        )

    from app.services.clinic_quota_service import (
        coerce_uuid,
        credit_clinic_topup,
        format_usage_month_label,
        get_clinic_quota_usage,
        serialize_topup_credit,
    )

    req_channel = topup_req["channel"]
    req_month = topup_req["usageMonth"]
    req_qty = int(topup_req["quantity"])
    effective_qty = int(quantity) if quantity is not None else req_qty
    effective_amount = (
        float(amount)
        if amount is not None
        else (
            float(topup_req["estimatedAmount"])
            if topup_req.get("estimatedAmount") is not None
            else None
        )
    )

    effective_pack_id: str | None = None
    raw_pack_id = topup_req.get("topupPackId")
    if raw_pack_id and effective_qty == req_qty:
        parsed_pack_id = coerce_uuid(raw_pack_id)
        if parsed_pack_id is not None:
            existing_pack = db.get(SubscriptionPlanTopupPack, parsed_pack_id)
            if existing_pack is not None and existing_pack.channel == req_channel:
                effective_pack_id = str(existing_pack.id)

    effective_note = (note or "").strip() or f"Credited via Support Ticket {ticket.ticket_number}"

    try:
        credit = credit_clinic_topup(
            db,
            clinic=clinic,
            channel=req_channel,
            usage_month=req_month,
            topup_pack_id=effective_pack_id,
            quantity=effective_qty,
            amount=effective_amount,
            label=topup_req.get("packLabel"),
            note=effective_note,
            admin_user_id=admin_user.id,
        )
    except HTTPException as exc:
        detail = exc.detail
        err_msg = detail.get("error") if isinstance(detail, dict) else str(detail)
        err_code = detail.get("code") if isinstance(detail, dict) else "TOPUP_CREDIT_FAILED"
        raise SupportTicketError(
            err_msg or "Failed to credit top-up.",
            status_code=exc.status_code,
            code=err_code or "TOPUP_CREDIT_FAILED",
        ) from exc

    now = utcnow()
    actor_label = admin_user.name or "DigiQ Support"
    ch_label = "SMS" if credit.channel == "sms" else "Email"
    month_label = format_usage_month_label(credit.usage_month)

    record_audit_log(
        db,
        action="CLINIC_QUOTA_TOPUP_CREDITED",
        status="success",
        admin_user_id=admin_user.id,
        description=(
            f"Credited {credit.quantity:,} {ch_label} top-up balance to '{clinic.clinic_name}' "
            f"for {credit.usage_month} via Support Ticket {ticket.ticket_number} "
            f"({credit.label or 'Top-up'})."
        ),
        ip_address=ip_address,
        user_agent=user_agent,
    )

    updated_topup_req = dict(topup_req)
    updated_topup_req.update(
        {
            "status": "credited",
            "creditedCreditId": str(credit.id),
            "creditedAt": _iso(now),
            "creditedByAdminId": str(admin_user.id),
            "creditedByLabel": actor_label,
            "creditedQuantity": int(credit.quantity),
            "creditedAmount": round(float(credit.amount), 2) if credit.amount is not None else None,
        }
    )
    new_meta = dict(ticket.metadata_json or {})
    new_meta["topupRequest"] = updated_topup_req
    ticket.metadata_json = new_meta
    ticket.updated_at = now

    posted_reply = False
    if clean_reply and ticket.status != "resolved":
        reply = SupportTicketReply(
            ticket_id=ticket.id,
            sender_type="super_admin",
            sender_label=actor_label,
            message=clean_reply,
            created_at=now,
        )
        db.add(reply)
        ticket.last_reply_at = now
        posted_reply = True
        if not should_resolve:
            ticket.status = "replied"

    if should_resolve:
        ticket.status = "resolved"
        ticket.resolved_at = now
        ticket.resolved_by_type = "super_admin"
        ticket.resolved_by_label = actor_label

    link_target = "/clinic-portal/support"
    req_branch = ticket.requester_branch
    recipient_email = (
        req_branch.email if req_branch is not None and req_branch.email else clinic.email
    )
    recipient_phone = (
        req_branch.phone if req_branch is not None and req_branch.phone else clinic.phone
    )
    external_alert_kwargs: dict[str, Any] | None = None

    if should_resolve:
        notif_msg = (
            f"+{credit.quantity:,} {ch_label} messages credited for {month_label}."
            + (f" Reply: \"{clean_reply[:140]}\"" if posted_reply else "")
        )
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=clinic.id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"{ch_label} top-up credited & {ticket.ticket_number} resolved",
            message=notif_msg,
            ticket=ticket,
            link_target=link_target,
            extra_metadata={
                "clinicName": clinic.clinic_name,
                "creditedQuantity": int(credit.quantity),
                "channel": credit.channel,
                "usageMonth": credit.usage_month,
            },
        )
        external_alert_kwargs = {
            "event_type": EVENT_SUPPORT_TICKET_RESOLVED,
            "owner_type": "clinic",
            "recipient_name": _clinic_actor_label(clinic, req_branch),
            "recipient_email": recipient_email,
            "recipient_phone": recipient_phone,
            "responder_name": actor_label,
            "ticket_number": ticket.ticket_number,
            "ticket_subject": ticket.subject,
            "category_label": ticket.category_label,
            "link_target": link_target,
        }
    elif posted_reply:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=clinic.id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"{ch_label} top-up credited on {ticket.ticket_number}",
            message=(
                f"+{credit.quantity:,} {ch_label} messages credited for {month_label}. "
                f"Reply: \"{clean_reply[:140]}\""
            ),
            ticket=ticket,
            link_target=link_target,
            extra_metadata={
                "clinicName": clinic.clinic_name,
                "creditedQuantity": int(credit.quantity),
                "channel": credit.channel,
                "usageMonth": credit.usage_month,
            },
        )
        external_alert_kwargs = {
            "event_type": EVENT_SUPPORT_TICKET_REPLIED,
            "owner_type": "clinic",
            "recipient_name": _clinic_actor_label(clinic, req_branch),
            "recipient_email": recipient_email,
            "recipient_phone": recipient_phone,
            "responder_name": actor_label,
            "ticket_number": ticket.ticket_number,
            "ticket_subject": ticket.subject,
            "category_label": ticket.category_label,
            "link_target": link_target,
            "reply_message": clean_reply,
        }
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=clinic.id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"{ch_label} top-up credited on {ticket.ticket_number}",
            message=f"+{credit.quantity:,} {ch_label} messages have been credited to your {month_label} allowance.",
            ticket=ticket,
            link_target=link_target,
            extra_metadata={
                "clinicName": clinic.clinic_name,
                "creditedQuantity": int(credit.quantity),
                "channel": credit.channel,
                "usageMonth": credit.usage_month,
            },
        )

    db.commit()
    db.refresh(credit)
    if external_alert_kwargs is not None:
        enqueue_support_ticket_external_alerts(**external_alert_kwargs)

    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    action_suffix = " and ticket resolved" if should_resolve else ""
    return {
        "ticket": serialize_ticket(loaded, include_replies=True),
        "credit": serialize_topup_credit(credit),
        "quotaUsage": get_clinic_quota_usage(db, clinic, usage_month=credit.usage_month),
        "message": (
            f"Credited +{credit.quantity:,} {ch_label} messages to {clinic.clinic_name} "
            f"for {month_label}{action_suffix}."
        ),
    }


# ---------------------------------------------------------------------------
# Scoped Attachment Downloads
# ---------------------------------------------------------------------------


def _load_ticket_attachment_or_404(
    db: Session, *, ticket_id: uuid.UUID, attachment_id_raw: str
) -> SupportTicketAttachment:
    attachment_uuid = _parse_uuid(attachment_id_raw, field_name="attachmentId")
    attachment = db.scalar(
        select(SupportTicketAttachment).where(
            SupportTicketAttachment.id == attachment_uuid,
            SupportTicketAttachment.ticket_id == ticket_id,
        )
    )
    if attachment is None:
        raise SupportTicketError(
            "Attachment not found.", status_code=404, code="ATTACHMENT_NOT_FOUND"
        )
    return attachment


def assign_admin_ticket_plan(
    db: Session,
    *,
    admin_user: AdminUser,
    ticket_id_raw: str,
    plan_id: str | None = None,
    plan_started_at: str | None = None,
    plan_expires_at: str | None = None,
    reply_message: str | None = None,
    resolve_ticket: bool = True,
    can_reply: bool = True,
    can_resolve: bool = True,
    ip_address: str | None = None,
    user_agent: str | None = None,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict[str, Any]:
    """Assign or switch a clinic's subscription plan directly from a plan-switch/enquiry Support Ticket."""
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    if ticket.requester_type != "clinic" or ticket.requester_clinic_id is None:
        raise SupportTicketError(
            "This support ticket is not associated with a clinic account.",
            status_code=400,
            code="NOT_A_PLAN_TICKET",
        )

    plan_req = _extract_plan_request(ticket)
    target_plan_id_raw = (plan_id or "").strip() or (
        plan_req.get("requestedPlanId") if plan_req else ""
    )
    if not target_plan_id_raw:
        raise SupportTicketError(
            "This support ticket does not contain a requested subscription plan.",
            status_code=400,
            code="NOT_A_PLAN_TICKET",
        )

    if plan_req is not None and plan_req.get("status") == "assigned" and plan_req.get("assignedAt"):
        raise SupportTicketError(
            "A subscription plan has already been assigned from this ticket.",
            status_code=409,
            code="PLAN_ALREADY_ASSIGNED",
        )

    clean_reply = (reply_message or "").strip()
    if clean_reply:
        if not can_reply:
            raise SupportTicketError(
                "You do not have permission to reply to support tickets.",
                status_code=403,
                code="FORBIDDEN",
            )
        clean_reply = _validate_text(clean_reply, field_label="Reply", min_len=1, max_len=4000)

    should_resolve = bool(resolve_ticket and ticket.status != "resolved")
    if should_resolve and not can_resolve:
        raise SupportTicketError(
            "You do not have permission to resolve support tickets.",
            status_code=403,
            code="FORBIDDEN",
        )

    clinic = db.get(ClinicRegistration, ticket.requester_clinic_id)
    if clinic is None:
        raise SupportTicketError(
            "Requesting clinic was not found.",
            status_code=404,
            code="CLINIC_NOT_FOUND",
        )

    parsed_plan_id = _parse_uuid(target_plan_id_raw, field_name="planId")
    if parsed_plan_id is None:
        raise SupportTicketError(
            "Invalid subscription plan ID format.",
            status_code=400,
            code="INVALID_PLAN_ID",
        )

    plan = db.get(SubscriptionPlan, parsed_plan_id)
    if plan is None:
        raise SupportTicketError(
            "Subscription plan not found.",
            status_code=404,
            code="PLAN_NOT_FOUND",
        )
    if plan.status != "active":
        raise SupportTicketError(
            f"Subscription plan '{plan.name}' is inactive and cannot be assigned.",
            status_code=400,
            code="PLAN_INACTIVE",
        )
    if plan.pricing_model == "free_plan":
        raise SupportTicketError(
            "The built-in Free Plan is automatically granted to newly registered clinics and cannot be assigned as a paid subscription.",
            status_code=400,
            code="FREE_PLAN_NOT_ASSIGNABLE",
        )

    from app.services.clinic_quota_service import (
        add_billing_cycle,
        archive_and_reset_monthly_usage_on_plan_change,
        evaluate_clinic_quota_alerts_for_month,
        format_date_ist,
        get_clinic_quota_usage,
        parse_plan_datetime_input,
    )

    now = utcnow()
    try:
        started_at = (
            parse_plan_datetime_input(
                plan_started_at, field_name="planStartedAt", end_of_day_ist=False
            )
            or now
        )
        expires_at = (
            parse_plan_datetime_input(
                plan_expires_at, field_name="planExpiresAt", end_of_day_ist=True
            )
            or add_billing_cycle(started_at, plan.billing_cycle)
        )
    except HTTPException as exc:
        detail = exc.detail
        err_msg = detail.get("error") if isinstance(detail, dict) else str(detail)
        err_code = detail.get("code") if isinstance(detail, dict) else "INVALID_PLAN_DATE"
        raise SupportTicketError(
            err_msg or "Invalid plan start or expiry date.",
            status_code=exc.status_code,
            code=err_code or "INVALID_PLAN_DATE",
        ) from exc

    if expires_at <= started_at:
        raise SupportTicketError(
            "Plan expiry date must be after the plan start date.",
            status_code=400,
            code="INVALID_PLAN_EXPIRY",
        )

    previous_plan_id = clinic.subscription_plan_id
    previous_plan = db.get(SubscriptionPlan, previous_plan_id) if previous_plan_id else None
    archive_and_reset_monthly_usage_on_plan_change(
        db,
        clinic=clinic,
        previous_plan=previous_plan,
        new_plan=plan,
        admin_user_id=admin_user.id,
        now=now,
    )

    clinic.subscription_plan_id = plan.id
    clinic.plan_assigned_at = now
    clinic.plan_started_at = started_at
    clinic.plan_expires_at = expires_at
    if clinic.trial_status in ("active", "expired"):
        clinic.trial_status = "converted"
    clinic.updated_at = now
    db.flush()

    evaluate_clinic_quota_alerts_for_month(db, clinic=clinic, now=now)

    actor_label = admin_user.name or "DigiQ Support"
    expiry_display = format_date_ist(expires_at)

    record_audit_log(
        db,
        action="CLINIC_PLAN_ASSIGNED",
        status="success",
        admin_user_id=admin_user.id,
        description=(
            f"Assigned subscription plan '{plan.name}' ({plan.pricing_model}) to clinic "
            f"'{clinic.clinic_name}' via Support Ticket {ticket.ticket_number} "
            f"(valid until {expiry_display})."
        ),
        ip_address=ip_address,
        user_agent=user_agent,
    )

    updated_plan_req = dict(plan_req) if plan_req else {
        "requestType": "plan_switch" if previous_plan_id is not None else "plan_enquiry",
        "requestedPlanId": str(plan.id),
        "requestedPlanName": plan.name,
        "requestedPlanCode": plan.plan_code,
        "billingCycle": plan.billing_cycle,
        "pricingModel": plan.pricing_model,
        "currency": plan.currency,
        "baseAmount": round(float(plan.base_amount), 2),
        "monthlySmsQuota": plan.monthly_sms_quota,
        "monthlyEmailQuota": plan.monthly_email_quota,
        "currentPlanId": str(previous_plan_id) if previous_plan_id else None,
        "currentPlanName": None,
        "currentPlanCode": None,
    }
    updated_plan_req.pop("clinicCurrentPlanId", None)
    updated_plan_req.update(
        {
            "status": "assigned",
            "assignedPlanId": str(plan.id),
            "assignedPlanName": plan.name,
            "assignedPlanCode": plan.plan_code,
            "assignedAt": _iso(now),
            "assignedByAdminId": str(admin_user.id),
            "assignedByLabel": actor_label,
            "assignedPlanStartedAt": _iso(started_at),
            "assignedPlanExpiresAt": _iso(expires_at),
            "assignedPlanExpiryDisplay": expiry_display,
        }
    )
    new_meta = dict(ticket.metadata_json or {})
    new_meta["planRequest"] = updated_plan_req
    ticket.metadata_json = new_meta
    ticket.updated_at = now

    posted_reply = False
    if clean_reply and ticket.status != "resolved":
        reply = SupportTicketReply(
            ticket_id=ticket.id,
            sender_type="super_admin",
            sender_label=actor_label,
            message=clean_reply,
            created_at=now,
        )
        db.add(reply)
        ticket.last_reply_at = now
        posted_reply = True
        if not should_resolve:
            ticket.status = "replied"

    if should_resolve:
        ticket.status = "resolved"
        ticket.resolved_at = now
        ticket.resolved_by_type = "super_admin"
        ticket.resolved_by_label = actor_label

    link_target = "/clinic-portal/support"
    req_branch = ticket.requester_branch
    recipient_email = (
        req_branch.email if req_branch is not None and req_branch.email else clinic.email
    )
    recipient_phone = (
        req_branch.phone if req_branch is not None and req_branch.phone else clinic.phone
    )
    external_alert_kwargs: dict[str, Any] | None = None

    if should_resolve:
        notif_msg = (
            f"Subscription plan '{plan.name}' has been assigned (valid until {expiry_display})."
            + (f" Reply: \"{clean_reply[:140]}\"" if posted_reply else "")
        )
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=clinic.id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_RESOLVED,
            title=f"Plan '{plan.name}' assigned & {ticket.ticket_number} resolved",
            message=notif_msg,
            ticket=ticket,
            link_target=link_target,
            extra_metadata={
                "clinicName": clinic.clinic_name,
                "assignedPlanId": str(plan.id),
                "assignedPlanName": plan.name,
                "planExpiresAt": _iso(expires_at),
            },
        )
        external_alert_kwargs = {
            "event_type": EVENT_SUPPORT_TICKET_RESOLVED,
            "owner_type": "clinic",
            "recipient_name": _clinic_actor_label(clinic, req_branch),
            "recipient_email": recipient_email,
            "recipient_phone": recipient_phone,
            "responder_name": actor_label,
            "ticket_number": ticket.ticket_number,
            "ticket_subject": ticket.subject,
            "category_label": ticket.category_label,
            "link_target": link_target,
        }
    elif posted_reply:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=clinic.id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"Plan '{plan.name}' assigned on {ticket.ticket_number}",
            message=(
                f"Subscription plan '{plan.name}' has been assigned (valid until {expiry_display}). "
                f"Reply: \"{clean_reply[:140]}\""
            ),
            ticket=ticket,
            link_target=link_target,
            extra_metadata={
                "clinicName": clinic.clinic_name,
                "assignedPlanId": str(plan.id),
                "assignedPlanName": plan.name,
                "planExpiresAt": _iso(expires_at),
            },
        )
        external_alert_kwargs = {
            "event_type": EVENT_SUPPORT_TICKET_REPLIED,
            "owner_type": "clinic",
            "recipient_name": _clinic_actor_label(clinic, req_branch),
            "recipient_email": recipient_email,
            "recipient_phone": recipient_phone,
            "responder_name": actor_label,
            "ticket_number": ticket.ticket_number,
            "ticket_subject": ticket.subject,
            "category_label": ticket.category_label,
            "link_target": link_target,
            "reply_message": clean_reply,
        }
    else:
        _notify_ticket_event(
            db,
            recipient_scope=SCOPE_CLINIC,
            clinic_id=clinic.id,
            branch_id=ticket.requester_branch_id,
            event_type=EVENT_SUPPORT_TICKET_REPLIED,
            title=f"Plan '{plan.name}' assigned on {ticket.ticket_number}",
            message=(
                f"Subscription plan '{plan.name}' has been assigned to your clinic "
                f"(valid until {expiry_display})."
            ),
            ticket=ticket,
            link_target=link_target,
            extra_metadata={
                "clinicName": clinic.clinic_name,
                "assignedPlanId": str(plan.id),
                "assignedPlanName": plan.name,
                "planExpiresAt": _iso(expires_at),
            },
        )

    db.commit()
    db.refresh(clinic)
    if external_alert_kwargs is not None:
        enqueue_support_ticket_external_alerts(**external_alert_kwargs)

    loaded = db.scalar(_ticket_query_with_relations().where(SupportTicket.id == ticket.id))
    action_suffix = " and ticket resolved" if should_resolve else ""
    return {
        "ticket": serialize_ticket(loaded, include_replies=True),
        "plan": {
            "id": str(plan.id),
            "name": plan.name,
            "planCode": plan.plan_code,
            "billingCycle": plan.billing_cycle,
            "pricingModel": plan.pricing_model,
            "planStartedAt": _iso(started_at),
            "planExpiresAt": _iso(expires_at),
            "planExpiryDateDisplay": expiry_display,
        },
        "quotaUsage": get_clinic_quota_usage(db, clinic),
        "message": (
            f"Assigned '{plan.name}' to {clinic.clinic_name} "
            f"(valid until {expiry_display}){action_suffix}."
        ),
    }


def get_patient_ticket_attachment(
    db: Session,
    *,
    patient: PatientAccount,
    ticket_id_raw: str,
    attachment_id_raw: str,
) -> SupportTicketAttachment:
    ticket = _get_patient_ticket_or_404(db, patient=patient, ticket_id_raw=ticket_id_raw)
    return _load_ticket_attachment_or_404(
        db, ticket_id=ticket.id, attachment_id_raw=attachment_id_raw
    )


def get_clinic_ticket_attachment(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    ticket_id_raw: str,
    attachment_id_raw: str,
) -> SupportTicketAttachment:
    ticket = _get_clinic_scoped_ticket_or_404(
        db, clinic=clinic, branch=branch, ticket_id_raw=ticket_id_raw
    )
    return _load_ticket_attachment_or_404(
        db, ticket_id=ticket.id, attachment_id_raw=attachment_id_raw
    )


def get_admin_ticket_attachment(
    db: Session,
    *,
    ticket_id_raw: str,
    attachment_id_raw: str,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> SupportTicketAttachment:
    ticket = _get_admin_system_ticket_or_404(
        db, ticket_id_raw=ticket_id_raw, scoped_clinic_ids=scoped_clinic_ids
    )
    return _load_ticket_attachment_or_404(
        db, ticket_id=ticket.id, attachment_id_raw=attachment_id_raw
    )
