import html
import re
import secrets
import time
import uuid
from collections import defaultdict, deque
from datetime import date, datetime, timedelta, timezone
from threading import Lock
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.csv_utils import build_csv_response, format_csv_datetime_ist, safe_filename_slug
from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.models import (
    SubscriptionPlan,
    WebsiteEnquiry,
    WebsiteEnquiryReply,
    utcnow,
)
from app.services.audit_service import record_audit_log
from app.services.communication_log_service import record_communication_log
from app.services.messaging_service import check_smtp_channel_ready
from app.services.notification_jobs import enqueue_raw_email_delivery
from app.services.patient_booking_service import today_ist

public_router = APIRouter(prefix="/public/enquiries", tags=["public-enquiries"])
router = APIRouter(prefix="/enquiries", tags=["enquiries"])

EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_DATE_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_IST = timezone(timedelta(hours=5, minutes=30))


class _EnquiryRateLimiter:
    """In-memory sliding-window IP rate limiter for public enquiry submissions."""

    def __init__(self, max_requests: int = 10, window_seconds: int = 900) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def check_and_record(self, key: str) -> bool:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._hits[key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= self.max_requests:
                return False
            q.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


enquiry_rate_limiter = _EnquiryRateLimiter(max_requests=10, window_seconds=900)

INQUIRY_TYPE_LABELS: dict[str, str] = {
    "demo": "Product Demo",
    "pricing": "Pricing & Plans",
    "onboarding": "Clinic Onboarding",
    "enterprise": "Multi-Branch / Enterprise",
    "support": "General Support",
    "other": "Other Enquiry",
}

STATUS_LABELS: dict[str, str] = {
    "new": "New",
    "in_review": "In Review",
    "replied": "Replied",
    "converted": "Converted",
    "closed": "Closed",
}


class PublicEnquiryInput(BaseModel):
    fullName: str = Field(..., min_length=2, max_length=140)
    email: str = Field(..., min_length=5, max_length=255)
    phone: str | None = Field(default=None, max_length=24)
    clinicName: str | None = Field(default=None, max_length=180)
    clinicType: Literal["individual", "group", "hospital", "other"] | None = None
    state: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=120)
    inquiryType: Literal["demo", "pricing", "onboarding", "enterprise", "support", "other"] = "demo"
    planId: str | None = Field(default=None, max_length=64)
    message: str = Field(..., min_length=5, max_length=3000)


class AdminEnquiryUpdateInput(BaseModel):
    status: Literal["new", "in_review", "replied", "converted", "closed"] | None = None
    adminNotes: str | None = Field(default=None, max_length=4000)


class AdminEnquiryReplyInput(BaseModel):
    subject: str = Field(..., min_length=2, max_length=200)
    body: str = Field(..., min_length=2, max_length=5000)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_optional_date(raw: str | None, label: str) -> date | None:
    if raw is None:
        return None
    clean = raw.strip()
    if not clean:
        return None
    if not _DATE_ISO_RE.match(clean):
        raise HTTPException(
            status_code=400,
            detail={"error": f"{label} must use YYYY-MM-DD format.", "code": "INVALID_DATE"},
        )
    try:
        return date.fromisoformat(clean)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label.lower()}.", "code": "INVALID_DATE"},
        )


def _parse_optional_date_range(
    start_date: str | None,
    end_date: str | None,
) -> tuple[date | None, date | None]:
    parsed_start = _parse_optional_date(start_date, "Start date")
    parsed_end = _parse_optional_date(end_date, "End date")
    if parsed_start and parsed_end and parsed_end < parsed_start:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "End date must be on or after the start date.",
                "code": "INVALID_DATE_RANGE",
            },
        )
    return parsed_start, parsed_end


def _apply_enquiry_filters(
    stmt,
    *,
    status: str,
    inquiry_type: str,
    state: str | None,
    city: str | None = None,
    search: str | None,
    start_date: date | None = None,
    end_date: date | None = None,
):
    if status != "all":
        stmt = stmt.where(WebsiteEnquiry.status == status)
    if inquiry_type != "all":
        stmt = stmt.where(WebsiteEnquiry.inquiry_type == inquiry_type)
    if state and state.strip() and state.strip().lower() != "all":
        stmt = stmt.where(func.lower(WebsiteEnquiry.state) == state.strip().lower())
    if city and city.strip() and city.strip().lower() != "all":
        stmt = stmt.where(func.lower(WebsiteEnquiry.city) == city.strip().lower())
    if start_date is not None:
        start_bound_utc = datetime(
            start_date.year, start_date.month, start_date.day, 0, 0, 0, tzinfo=_IST
        ).astimezone(timezone.utc)
        stmt = stmt.where(WebsiteEnquiry.created_at >= start_bound_utc)
    if end_date is not None:
        end_exclusive_utc = (
            datetime(end_date.year, end_date.month, end_date.day, 0, 0, 0, tzinfo=_IST)
            + timedelta(days=1)
        ).astimezone(timezone.utc)
        stmt = stmt.where(WebsiteEnquiry.created_at < end_exclusive_utc)
    if search and search.strip():
        like = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                WebsiteEnquiry.enquiry_number.ilike(like),
                WebsiteEnquiry.full_name.ilike(like),
                WebsiteEnquiry.email.ilike(like),
                WebsiteEnquiry.phone.ilike(like),
                WebsiteEnquiry.clinic_name.ilike(like),
                WebsiteEnquiry.state.ilike(like),
                WebsiteEnquiry.city.ilike(like),
                WebsiteEnquiry.plan_name.ilike(like),
                WebsiteEnquiry.message.ilike(like),
            )
        )
    return stmt


def _clean_optional(val: str | None) -> str | None:
    if val is None:
        return None
    trimmed = val.strip()
    return trimmed or None


def _parse_uuid(raw: str, code: str = "INVALID_ID", label: str = "ID") -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} format.", "code": code},
        )


def _generate_enquiry_number(db: Session) -> str:
    date_part = utcnow().strftime("%Y%m%d")
    for _ in range(10):
        suffix = secrets.token_hex(2).upper()
        candidate = f"ENQ-{date_part}-{suffix}"
        exists = db.scalar(
            select(WebsiteEnquiry.id).where(WebsiteEnquiry.enquiry_number == candidate)
        )
        if exists is None:
            return candidate
    return f"ENQ-{date_part}-{secrets.token_hex(4).upper()}"


def _client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    if request.client and request.client.host:
        return request.client.host[:64]
    return None


def _build_branded_email_html(
    *,
    heading: str,
    greeting: str,
    body_paragraphs_html: str,
    enquiry_number: str,
    footer_note: str,
) -> str:
    safe_heading = html.escape(heading)
    safe_greeting = html.escape(greeting)
    safe_ref = html.escape(enquiry_number)
    safe_footer = html.escape(footer_note)
    return f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#F2F6FC;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F2F6FC;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #DCE6F7;box-shadow:0 12px 32px rgba(16,35,93,0.08);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 48%,#087DE5 85%,#12BFD0 100%);padding:26px 32px;color:#FFFFFF;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;opacity:0.85;">DigiQ Healthcare Platform</div>
              <h1 style="margin:8px 0 0;font-size:21px;font-weight:800;line-height:1.3;color:#FFFFFF;">{safe_heading}</h1>
              <div style="margin-top:8px;display:inline-block;background:rgba(255,255,255,0.16);border:1px solid rgba(255,255,255,0.28);border-radius:999px;padding:3px 12px;font-size:11px;font-weight:700;letter-spacing:0.06em;">Ref: {safe_ref}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;font-size:14px;line-height:1.65;color:#1F2D4A;">
              <p style="margin:0 0 14px;font-weight:600;color:#172B4D;">{safe_greeting}</p>
              {body_paragraphs_html}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px;background-color:#F7FAFF;border-top:1px solid #E5EEF9;font-size:12px;color:#64748B;line-height:1.5;">
              <div>{safe_footer}</div>
              <div style="margin-top:6px;font-weight:600;color:#172C83;">DigiQ Doctors &middot; Know. Plan. Arrive. Consult.</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""


def _plain_to_html_paragraphs(text: str) -> str:
    escaped = html.escape(text.strip())
    paragraphs = [p.strip() for p in escaped.split("\n\n") if p.strip()]
    if not paragraphs:
        return ""
    return "".join(
        f'<p style="margin:0 0 14px;">{p.replace(chr(10), "<br />")}</p>'
        for p in paragraphs
    )


def _serialize_reply(reply: WebsiteEnquiryReply) -> dict:
    return {
        "id": str(reply.id),
        "enquiryId": str(reply.enquiry_id),
        "senderAdminId": str(reply.sender_admin_id) if reply.sender_admin_id else None,
        "senderName": reply.sender_name,
        "senderEmail": reply.sender_email,
        "toEmail": reply.to_email,
        "subject": reply.subject,
        "body": reply.body,
        "deliveryStatus": reply.delivery_status,
        "errorMessage": reply.error_message,
        "createdAt": _iso(reply.created_at),
    }


def _serialize_enquiry(enquiry: WebsiteEnquiry, *, include_replies: bool = False) -> dict:
    data = {
        "id": str(enquiry.id),
        "enquiryNumber": enquiry.enquiry_number,
        "fullName": enquiry.full_name,
        "email": enquiry.email,
        "phone": enquiry.phone,
        "clinicName": enquiry.clinic_name,
        "clinicType": enquiry.clinic_type,
        "state": enquiry.state,
        "city": enquiry.city,
        "inquiryType": enquiry.inquiry_type,
        "inquiryTypeLabel": INQUIRY_TYPE_LABELS.get(enquiry.inquiry_type, enquiry.inquiry_type),
        "planId": str(enquiry.plan_id) if enquiry.plan_id else None,
        "planName": enquiry.plan_name,
        "message": enquiry.message,
        "source": enquiry.source,
        "status": enquiry.status,
        "statusLabel": STATUS_LABELS.get(enquiry.status, enquiry.status),
        "adminNotes": enquiry.admin_notes,
        "ackEmailStatus": enquiry.ack_email_status,
        "ackEmailError": enquiry.ack_email_error,
        "lastRepliedAt": _iso(enquiry.last_replied_at),
        "lastRepliedByName": enquiry.last_replied_by.name if enquiry.last_replied_by else None,
        "replyCount": len(enquiry.replies) if enquiry.replies is not None else 0,
        "createdAt": _iso(enquiry.created_at),
        "updatedAt": _iso(enquiry.updated_at),
    }
    if include_replies:
        ordered = sorted(
            enquiry.replies or [],
            key=lambda r: r.created_at or utcnow(),
            reverse=True,
        )
        data["replies"] = [_serialize_reply(r) for r in ordered]
    return data


def _get_enquiry_or_404(db: Session, enquiry_id: str) -> WebsiteEnquiry:
    parsed = _parse_uuid(enquiry_id, code="INVALID_ENQUIRY_ID", label="enquiry ID")
    enquiry = db.scalar(
        select(WebsiteEnquiry)
        .options(
            selectinload(WebsiteEnquiry.replies),
            selectinload(WebsiteEnquiry.last_replied_by),
        )
        .where(WebsiteEnquiry.id == parsed)
    )
    if enquiry is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Enquiry not found.", "code": "ENQUIRY_NOT_FOUND"},
        )
    return enquiry


@public_router.post("", status_code=201)
def submit_public_enquiry(
    payload: PublicEnquiryInput,
    request: Request,
    db: Session = Depends(get_db),
) -> dict:
    client_ip = _client_ip(request) or "unknown"
    if not enquiry_rate_limiter.check_and_record(client_ip):
        raise HTTPException(
            status_code=429,
            detail={
                "error": "Too many enquiries submitted recently. Please wait a few minutes and try again.",
                "code": "RATE_LIMITED",
            },
        )

    full_name = payload.fullName.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter your full name.", "code": "VALIDATION_ERROR"},
        )

    email = payload.email.strip().lower()
    if not EMAIL_REGEX.match(email):
        raise HTTPException(
            status_code=400,
            detail={"error": "Please enter a valid email address.", "code": "INVALID_EMAIL"},
        )

    message = payload.message.strip()
    if len(message) < 5:
        raise HTTPException(
            status_code=400,
            detail={"error": "Please provide a brief message (at least 5 characters).", "code": "VALIDATION_ERROR"},
        )

    plan_uuid: uuid.UUID | None = None
    plan_name: str | None = None
    if payload.planId and payload.planId.strip():
        plan_uuid = _parse_uuid(payload.planId.strip(), code="INVALID_PLAN_ID", label="plan ID")
        plan = db.scalar(
            select(SubscriptionPlan).where(
                SubscriptionPlan.id == plan_uuid,
                SubscriptionPlan.status == "active",
            )
        )
        if plan is not None:
            plan_name = plan.name
        else:
            plan_uuid = None

    enquiry_number = _generate_enquiry_number(db)
    enquiry = WebsiteEnquiry(
        enquiry_number=enquiry_number,
        full_name=full_name,
        email=email,
        phone=_clean_optional(payload.phone),
        clinic_name=_clean_optional(payload.clinicName),
        clinic_type=payload.clinicType,
        state=_clean_optional(payload.state),
        city=_clean_optional(payload.city),
        inquiry_type=payload.inquiryType,
        plan_id=plan_uuid,
        plan_name=plan_name,
        message=message,
        source="website",
        status="new",
        ip_address=_client_ip(request),
    )
    db.add(enquiry)
    db.flush()

    # Non-blocking acknowledgement email via configured SMTP
    inquiry_label = INQUIRY_TYPE_LABELS.get(enquiry.inquiry_type, enquiry.inquiry_type)
    ack_subject = f"We received your DigiQ enquiry ({enquiry.enquiry_number})"
    plan_line = (
        f'<p style="margin:0 0 12px;"><strong>Selected Plan:</strong> {html.escape(plan_name)}</p>'
        if plan_name
        else ""
    )
    clinic_line = (
        f'<p style="margin:0 0 12px;"><strong>Clinic / Practice:</strong> {html.escape(enquiry.clinic_name)}</p>'
        if enquiry.clinic_name
        else ""
    )
    ack_body_html = (
        f'<p style="margin:0 0 14px;">Thank you for reaching out to <strong>DigiQ</strong>. '
        f"Our onboarding and clinic success team has received your <strong>{html.escape(inquiry_label)}</strong> request and will respond shortly.</p>"
        f'<div style="background:#F7FAFF;border:1px solid #DCE6F7;border-radius:12px;padding:14px 16px;margin:16px 0;">'
        f'<p style="margin:0 0 8px;"><strong>Reference ID:</strong> {html.escape(enquiry.enquiry_number)}</p>'
        f"{clinic_line}{plan_line}"
        f'<p style="margin:0;"><strong>Your Message:</strong><br />{html.escape(enquiry.message).replace(chr(10), "<br />")}</p>'
        f"</div>"
        f'<p style="margin:0;">If you need to add more details, simply reply to this email once our team reaches out.</p>'
    )
    full_ack_html = _build_branded_email_html(
        heading="Thank You for Contacting DigiQ",
        greeting=f"Hello {enquiry.full_name},",
        body_paragraphs_html=ack_body_html,
        enquiry_number=enquiry.enquiry_number,
        footer_note="This is an automated acknowledgement of your website enquiry.",
    )

    smtp_readiness = check_smtp_channel_ready(db, require_enabled=True)
    ack_queued = False
    if smtp_readiness.ready:
        enquiry.ack_email_status = None
        enquiry.ack_email_error = None
    else:
        enquiry.ack_email_status = "skipped"
        enquiry.ack_email_error = smtp_readiness.reason

    db.commit()
    db.refresh(enquiry)

    if smtp_readiness.ready:
        enquiry_uuid = enquiry.id
        owner_name = enquiry.clinic_name or enquiry.full_name
        owner_type = "clinic" if enquiry.clinic_name else "admin"
        enq_number = enquiry.enquiry_number

        def _update_ack_status(worker_db: Session, delivery) -> None:
            row = worker_db.get(WebsiteEnquiry, enquiry_uuid)
            if row is None:
                return
            if delivery.sent:
                row.ack_email_status = "sent"
                row.ack_email_error = None
            elif delivery.attempted:
                row.ack_email_status = "failed"
                row.ack_email_error = delivery.reason
            else:
                row.ack_email_status = "skipped"
                row.ack_email_error = delivery.reason

        ack_queued = enqueue_raw_email_delivery(
            to_email=enquiry.email,
            subject=ack_subject,
            html_body=full_ack_html,
            require_enabled=True,
            on_result=_update_ack_status,
            log={
                "owner_name": owner_name,
                "owner_type": owner_type,
                "template_key": "website_enquiry_ack",
                "message_preview": f"Acknowledgement sent for {enq_number} ({inquiry_label}).",
                "message_preview_sent": f"Acknowledgement sent for {enq_number} ({inquiry_label}).",
                "message_preview_failed": f"Acknowledgement failed for {enq_number}.",
                "provider": "smtp",
                "log_only_if_attempted": True,
            },
        )
        if not ack_queued:
            enquiry.ack_email_status = "failed"
            enquiry.ack_email_error = "Notification queue is full."
            db.commit()
            db.refresh(enquiry)

    return {
        "enquiry": {
            "id": str(enquiry.id),
            "enquiryNumber": enquiry.enquiry_number,
            "fullName": enquiry.full_name,
            "email": enquiry.email,
            "state": enquiry.state,
            "city": enquiry.city,
            "inquiryType": enquiry.inquiry_type,
            "planName": enquiry.plan_name,
            "createdAt": _iso(enquiry.created_at),
        },
        "acknowledgementEmailSent": bool(ack_queued),
        "message": "Thank you! Your enquiry has been received. Our team will get back to you soon.",
    }


@router.get("")
def list_enquiries(
    status: Literal["all", "new", "in_review", "replied", "converted", "closed"] = Query(default="all"),
    inquiryType: Literal["all", "demo", "pricing", "onboarding", "enterprise", "support", "other"] = Query(
        default="all"
    ),
    state: str | None = Query(default=None, max_length=120),
    city: str | None = Query(default=None, max_length=120),
    search: str | None = Query(default=None, max_length=120),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    page: int = Query(default=1, ge=1, le=500),
    pageSize: int = Query(default=20, ge=5, le=100),
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    parsed_start, parsed_end = _parse_optional_date_range(startDate, endDate)

    stmt = select(WebsiteEnquiry).options(
        selectinload(WebsiteEnquiry.replies),
        selectinload(WebsiteEnquiry.last_replied_by),
    )
    count_stmt = select(func.count(WebsiteEnquiry.id))

    stmt = _apply_enquiry_filters(
        stmt,
        status=status,
        inquiry_type=inquiryType,
        state=state,
        city=city,
        search=search,
        start_date=parsed_start,
        end_date=parsed_end,
    )
    count_stmt = _apply_enquiry_filters(
        count_stmt,
        status=status,
        inquiry_type=inquiryType,
        state=state,
        city=city,
        search=search,
        start_date=parsed_start,
        end_date=parsed_end,
    )

    total = int(db.scalar(count_stmt) or 0)
    total_pages = max(1, (total + pageSize - 1) // pageSize)
    offset = (page - 1) * pageSize

    items = (
        db.scalars(
            stmt.order_by(WebsiteEnquiry.created_at.desc()).offset(offset).limit(pageSize)
        )
        .unique()
        .all()
    )

    # Summary counts across all enquiries
    status_rows = db.execute(
        select(WebsiteEnquiry.status, func.count(WebsiteEnquiry.id)).group_by(WebsiteEnquiry.status)
    ).all()
    counts = {row[0]: int(row[1]) for row in status_rows}
    total_all = sum(counts.values())

    # Distinct submitted cities for the selected state (so custom city names can be filtered cleanly)
    submitted_cities: list[str] = []
    if state and state.strip() and state.strip().lower() != "all":
        raw_cities = db.scalars(
            select(WebsiteEnquiry.city)
            .where(
                func.lower(WebsiteEnquiry.state) == state.strip().lower(),
                WebsiteEnquiry.city.is_not(None),
            )
            .distinct()
        ).all()
        seen_lower: dict[str, str] = {}
        for raw_city in raw_cities:
            cleaned = (raw_city or "").strip()
            if not cleaned:
                continue
            key = cleaned.lower()
            if key not in seen_lower:
                seen_lower[key] = cleaned
        submitted_cities = sorted(seen_lower.values(), key=str.lower)

    return {
        "items": [_serialize_enquiry(item, include_replies=False) for item in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "totalPages": total_pages,
        "submittedCities": submitted_cities,
        "summary": {
            "total": total_all,
            "new": counts.get("new", 0),
            "inReview": counts.get("in_review", 0),
            "replied": counts.get("replied", 0),
            "converted": counts.get("converted", 0),
            "closed": counts.get("closed", 0),
        },
    }


@router.get("/export")
def export_enquiries_csv(
    status: Literal["all", "new", "in_review", "replied", "converted", "closed"] = Query(default="all"),
    inquiryType: Literal["all", "demo", "pricing", "onboarding", "enterprise", "support", "other"] = Query(
        default="all"
    ),
    state: str | None = Query(default=None, max_length=120),
    city: str | None = Query(default=None, max_length=120),
    search: str | None = Query(default=None, max_length=120),
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> Response:
    parsed_start, parsed_end = _parse_optional_date_range(startDate, endDate)

    stmt = _apply_enquiry_filters(
        select(WebsiteEnquiry),
        status=status,
        inquiry_type=inquiryType,
        state=state,
        city=city,
        search=search,
        start_date=parsed_start,
        end_date=parsed_end,
    )
    items = db.scalars(stmt.order_by(WebsiteEnquiry.created_at.desc())).all()

    headers = [
        "Reference Number",
        "Contact Name",
        "Email",
        "Phone",
        "Clinic Name",
        "Clinic Type",
        "State",
        "City",
        "Enquiry Type",
        "Interested Plan",
        "Status",
        "Message",
        "Created Date (IST)",
    ]

    rows: list[list[object]] = [
        [
            item.enquiry_number,
            item.full_name,
            item.email,
            item.phone or "",
            item.clinic_name or "",
            item.clinic_type or "",
            item.state or "",
            item.city or "",
            INQUIRY_TYPE_LABELS.get(item.inquiry_type, item.inquiry_type),
            item.plan_name or "",
            STATUS_LABELS.get(item.status, item.status),
            item.message or "",
            format_csv_datetime_ist(item.created_at),
        ]
        for item in items
    ]

    state_slug = (
        safe_filename_slug(state, max_length=48, lowercase=True)
        if state and state.strip() and state.strip().lower() != "all"
        else ""
    )
    filename_parts = ["digiq-enquiries"]
    if state_slug:
        filename_parts.append(state_slug)
    if parsed_start and parsed_end:
        if parsed_start == parsed_end:
            filename_parts.append(parsed_start.isoformat())
        else:
            filename_parts.append(f"{parsed_start.isoformat()}-to-{parsed_end.isoformat()}")
    elif parsed_start:
        filename_parts.append(f"from-{parsed_start.isoformat()}")
    elif parsed_end:
        filename_parts.append(f"until-{parsed_end.isoformat()}")
    else:
        filename_parts.append(today_ist().isoformat())
    filename = f"{'-'.join(filename_parts)}.csv"

    return build_csv_response(headers, rows, filename)


@router.get("/{enquiry_id}")
def get_enquiry_detail(
    enquiry_id: str,
    _ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    enquiry = _get_enquiry_or_404(db, enquiry_id)
    return {"enquiry": _serialize_enquiry(enquiry, include_replies=True)}


@router.patch("/{enquiry_id}")
def update_enquiry(
    enquiry_id: str,
    payload: AdminEnquiryUpdateInput,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    enquiry = _get_enquiry_or_404(db, enquiry_id)
    changes: list[str] = []

    if payload.status is not None and payload.status != enquiry.status:
        old_status = enquiry.status
        enquiry.status = payload.status
        changes.append(f"status '{old_status}' -> '{payload.status}'")

    if payload.adminNotes is not None:
        cleaned_notes = _clean_optional(payload.adminNotes)
        if cleaned_notes != enquiry.admin_notes:
            enquiry.admin_notes = cleaned_notes
            changes.append("updated internal notes")

    if changes:
        enquiry.updated_at = utcnow()
        record_audit_log(
            db,
            action="WEBSITE_ENQUIRY_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=f"Updated enquiry {enquiry.enquiry_number} ({', '.join(changes)}).",
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(enquiry)

    return {
        "enquiry": _serialize_enquiry(enquiry, include_replies=True),
        "message": "Enquiry updated successfully.",
    }


@router.post("/{enquiry_id}/reply")
def reply_to_enquiry(
    enquiry_id: str,
    payload: AdminEnquiryReplyInput,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    enquiry = _get_enquiry_or_404(db, enquiry_id)

    subject = payload.subject.strip()
    body = payload.body.strip()
    if len(subject) < 2 or len(body) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Subject and reply message are required.", "code": "VALIDATION_ERROR"},
        )

    body_html = _plain_to_html_paragraphs(body)
    full_html = _build_branded_email_html(
        heading=subject,
        greeting=f"Hello {enquiry.full_name},",
        body_paragraphs_html=body_html,
        enquiry_number=enquiry.enquiry_number,
        footer_note=f"Sent by {ctx.user.name} from the DigiQ Team in response to your enquiry.",
    )

    smtp_readiness = check_smtp_channel_ready(db, require_enabled=True)
    reply_queued = False

    if smtp_readiness.ready:
        reply = WebsiteEnquiryReply(
            enquiry_id=enquiry.id,
            sender_admin_id=ctx.user.id,
            sender_name=ctx.user.name,
            sender_email=ctx.user.email,
            to_email=enquiry.email,
            subject=subject,
            body=body,
            delivery_status="sent",
            error_message=None,
        )
        db.add(reply)
        enquiry.status = "replied"
        enquiry.last_replied_at = utcnow()
        enquiry.last_replied_by_id = ctx.user.id
        enquiry.updated_at = utcnow()
        record_audit_log(
            db,
            action="WEBSITE_ENQUIRY_REPLIED",
            status="success",
            admin_user_id=ctx.user.id,
            description=(
                f"Queued email reply to {enquiry.email} for enquiry {enquiry.enquiry_number} (subject: '{subject}')."
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(reply)

        reply_uuid = reply.id
        owner_name = enquiry.clinic_name or enquiry.full_name
        owner_type = "clinic" if enquiry.clinic_name else "admin"

        def _update_reply_status(worker_db: Session, delivery) -> None:
            row = worker_db.get(WebsiteEnquiryReply, reply_uuid)
            if row is None:
                return
            row.delivery_status = "sent" if delivery.sent else "failed"
            row.error_message = None if delivery.sent else delivery.reason

        reply_queued = enqueue_raw_email_delivery(
            to_email=enquiry.email,
            subject=subject,
            html_body=full_html,
            require_enabled=True,
            on_result=_update_reply_status,
            log={
                "owner_name": owner_name,
                "owner_type": owner_type,
                "template_key": "website_enquiry_reply",
                "message_preview": body[:500],
                "provider": "smtp",
            },
        )
        if not reply_queued:
            reply.delivery_status = "failed"
            reply.error_message = "Notification queue is full."
            db.commit()
            db.refresh(reply)
    else:
        reply = WebsiteEnquiryReply(
            enquiry_id=enquiry.id,
            sender_admin_id=ctx.user.id,
            sender_name=ctx.user.name,
            sender_email=ctx.user.email,
            to_email=enquiry.email,
            subject=subject,
            body=body,
            delivery_status="failed",
            error_message=smtp_readiness.reason,
        )
        db.add(reply)
        record_communication_log(
            db,
            channel="email",
            recipient=enquiry.email,
            owner_name=enquiry.clinic_name or enquiry.full_name,
            owner_type="clinic" if enquiry.clinic_name else "admin",
            status="failed",
            template_key="website_enquiry_reply",
            subject=subject,
            message_preview=body[:500],
            provider="smtp",
            error_message=smtp_readiness.reason,
        )
        record_audit_log(
            db,
            action="WEBSITE_ENQUIRY_REPLIED",
            status="failure",
            admin_user_id=ctx.user.id,
            description=(
                f"Failed to send email reply to {enquiry.email} for enquiry {enquiry.enquiry_number}: {smtp_readiness.reason}"
            ),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(reply)

    db.expire_all()
    enquiry = _get_enquiry_or_404(db, enquiry_id)
    error_reason = None if reply_queued else (reply.error_message or smtp_readiness.reason or "Failed to send email.")

    return {
        "enquiry": _serialize_enquiry(enquiry, include_replies=True),
        "reply": _serialize_reply(reply),
        "delivered": bool(reply_queued),
        "error": error_reason,
        "message": (
            f"Reply sent to {enquiry.email} and status updated to Replied."
            if reply_queued
            else f"Email could not be delivered: {error_reason or 'SMTP error'}. Reply logged as failed."
        ),
    }
