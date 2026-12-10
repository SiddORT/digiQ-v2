import json
import re
import urllib.error
import urllib.request
import uuid
from datetime import date, datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_admin, require_permission
from app.models import CommunicationChannelSetting, CommunicationTemplate
from app.services.audit_service import record_audit_log
from app.services.communication_log_service import record_communication_log
from app.services.daily_summary_service import (
    get_daily_summary_status,
    process_daily_summaries,
)
from app.services.patient_booking_service import IST
from app.services.messaging_service import (
    DEFAULT_CLINIC_LOGIN_SMS_BODY,
    DEFAULT_CLINIC_PASSWORD_RESET_EMAIL_HTML,
    DEFAULT_CLINIC_PASSWORD_RESET_SMS_BODY,
    DEFAULT_CLINIC_REG_EMAIL_HTML,
    DEFAULT_CLINIC_REG_SMS_BODY,
    DEFAULT_CLINIC_WELCOME_EMAIL_HTML,
    DEFAULT_TEMPLATES,
    SAMPLE_TEMPLATE_DATA,
    ensure_default_templates,
    render_sms_template_text,
    render_template_text,
    send_raw_email,
    strip_html,
    template_event_unavailable_reason,
)

router = APIRouter(prefix="/communication-templates", tags=["communication-templates"])

__all__ = [
    "router",
    "DEFAULT_CLINIC_LOGIN_SMS_BODY",
    "DEFAULT_CLINIC_PASSWORD_RESET_EMAIL_HTML",
    "DEFAULT_CLINIC_PASSWORD_RESET_SMS_BODY",
    "DEFAULT_CLINIC_REG_EMAIL_HTML",
    "DEFAULT_CLINIC_REG_SMS_BODY",
    "DEFAULT_CLINIC_WELCOME_EMAIL_HTML",
    "DEFAULT_TEMPLATES",
    "ensure_default_templates",
]


class UpdateTemplatePayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=500)
    subject: str | None = Field(default=None, max_length=255)
    body: str = Field(default="", max_length=50000)
    dltTemplateId: str | None = Field(default=None, max_length=128)
    isActive: bool = True


class UpdateTemplateStatusPayload(BaseModel):
    isActive: bool


class DailySummaryDispatchPayload(BaseModel):
    summaryDate: date | None = None
    mode: Literal["send_and_retry", "retry_failed_only"] = "send_and_retry"


def _require_available_event(template: CommunicationTemplate) -> None:
    reason = template_event_unavailable_reason(template.channel, template.template_key)
    if reason:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"{reason} You can still edit, preview, and test this template.",
                "code": "TEMPLATE_EVENT_UNAVAILABLE",
            },
        )


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_vars(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return [str(x) for x in parsed] if isinstance(parsed, list) else []
    except Exception:
        return []


def _serialize(t: CommunicationTemplate) -> dict:
    return {
        "id": str(t.id),
        "channel": t.channel,
        "templateKey": t.template_key,
        "name": t.name,
        "description": t.description or "",
        "subject": t.subject or "",
        "body": t.body or "",
        "dltTemplateId": t.dlt_template_id or "",
        "variables": _parse_vars(t.variables_json),
        "isActive": bool(t.is_active),
        "eventAvailable": template_event_unavailable_reason(t.channel, t.template_key) is None,
        "eventUnavailableReason": template_event_unavailable_reason(t.channel, t.template_key),
        "createdAt": _iso(t.created_at),
        "updatedAt": _iso(t.updated_at),
    }


@router.get("")
def list_templates(
    channel: Literal["email", "sms"] | None = Query(default=None),
    ctx: AuthContext = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    can_email = ctx.can("email_templates", "view")
    can_sms = ctx.can("sms_templates", "view")
    if channel == "email" and not can_email:
        raise HTTPException(
            status_code=403,
            detail={"error": "You do not have permission to view email templates.", "code": "PERMISSION_DENIED"},
        )
    if channel == "sms" and not can_sms:
        raise HTTPException(
            status_code=403,
            detail={"error": "You do not have permission to view SMS templates.", "code": "PERMISSION_DENIED"},
        )
    if channel is None and not (can_email or can_sms):
        raise HTTPException(
            status_code=403,
            detail={"error": "You do not have permission to view communication templates.", "code": "PERMISSION_DENIED"},
        )
    ensure_default_templates(db)
    query = db.query(CommunicationTemplate)
    if channel:
        query = query.filter(CommunicationTemplate.channel == channel)
    else:
        allowed_channels = []
        if can_email:
            allowed_channels.append("email")
        if can_sms:
            allowed_channels.append("sms")
        query = query.filter(CommunicationTemplate.channel.in_(allowed_channels))
    items = query.order_by(CommunicationTemplate.created_at.asc()).all()
    return {"items": [_serialize(item) for item in items]}


@router.get("/daily-summaries/status")
def daily_summary_dispatch_status(
    summaryDate: date | None = Query(default=None),
    _ctx: AuthContext = Depends(require_permission("email_templates", "view")),
    db: Session = Depends(get_db),
) -> dict:
    target_date = summaryDate or datetime.now(IST).date()
    return get_daily_summary_status(db, summary_date=target_date)


@router.post("/daily-summaries/dispatch")
def trigger_daily_summary_dispatch(
    payload: DailySummaryDispatchPayload,
    ctx: AuthContext = Depends(require_permission("email_templates", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    today_ist = datetime.now(IST).date()
    target_date = payload.summaryDate or today_ist

    if target_date > today_ist:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Cannot dispatch daily summaries for a future date.",
                "code": "VALIDATION_ERROR",
            },
        )

    pre_status = get_daily_summary_status(db, summary_date=target_date)
    if not pre_status["smtpEnabled"]:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "SMTP is disabled or not configured. Enable SMTP in Communication Settings first.",
                "code": "SMTP_DISABLED",
            },
        )
    if not pre_status["anyTemplateActive"]:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "All daily summary email templates are currently inactive. Activate at least one template first.",
                "code": "NO_ACTIVE_SUMMARY_TEMPLATES",
            },
        )

    retry_only = payload.mode == "retry_failed_only"
    raw_stats = process_daily_summaries(
        db,
        summary_date=target_date,
        force=True,
        retry_failed=True,
        retry_only=retry_only,
        notify_on_failure=False,
    )
    total_sent = (
        raw_stats["clinics_sent"]
        + raw_stats["branches_sent"]
        + raw_stats["groups_sent"]
        + raw_stats["doctors_sent"]
    )
    failed_count = raw_stats["failed"]
    skipped_count = raw_stats["skipped_duplicate"]

    mode_label = "retry failed only" if retry_only else "send unsent & retry failed"
    audit_status = "success" if failed_count == 0 else ("warning" if total_sent > 0 else "failure")
    record_audit_log(
        db,
        action="DAILY_SUMMARY_MANUAL_DISPATCH",
        status=audit_status,
        description=(
            f"Manual daily summary dispatch ({mode_label}) for {target_date.isoformat()}: "
            f"{total_sent} sent, {failed_count} failed, {skipped_count} already sent."
        ),
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    post_status = get_daily_summary_status(db, summary_date=target_date)

    if total_sent == 0 and failed_count == 0:
        if retry_only:
            message = f"No failed daily summary dispatches found for {target_date.isoformat()}."
        else:
            message = f"All eligible recipients for {target_date.isoformat()} have already been sent."
    elif failed_count == 0:
        message = f"Sent {total_sent} daily summary email{'s' if total_sent != 1 else ''} for {target_date.isoformat()}."
    else:
        message = (
            f"Sent {total_sent} daily summary email{'s' if total_sent != 1 else ''} for {target_date.isoformat()}, "
            f"with {failed_count} failure{'s' if failed_count != 1 else ''}."
        )

    return {
        "message": message,
        "summaryDate": target_date.isoformat(),
        "mode": payload.mode,
        "stats": {
            "clinicsSent": raw_stats["clinics_sent"],
            "branchesSent": raw_stats["branches_sent"],
            "groupsSent": raw_stats["groups_sent"],
            "doctorsSent": raw_stats["doctors_sent"],
            "totalSent": total_sent,
            "skippedDuplicate": skipped_count,
            "failed": failed_count,
        },
        "status": post_status,
    }


@router.put("/{template_id}")
def update_template(
    template_id: str,
    payload: UpdateTemplatePayload,
    ctx: AuthContext = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid template ID.", "code": "VALIDATION_ERROR"},
        )

    template = db.get(CommunicationTemplate, tid)
    if not template:
        raise HTTPException(
            status_code=404,
            detail={"error": "Template not found.", "code": "NOT_FOUND"},
        )

    module_key = "email_templates" if template.channel == "email" else "sms_templates"
    status_changed = bool(template.is_active) != bool(payload.isActive)
    content_changed = (
        (payload.name.strip() != (template.name or ""))
        or ((payload.subject or "").strip() != (template.subject or ""))
        or (payload.body != (template.body or ""))
        or ((payload.dltTemplateId or "").strip() != (template.dlt_template_id or ""))
    )
    if content_changed and not ctx.can(module_key, "edit"):
        raise HTTPException(
            status_code=403,
            detail={"error": f"You do not have permission to edit {module_key.replace('_', ' ')}.", "code": "PERMISSION_DENIED"},
        )
    if status_changed and not (ctx.can(module_key, "status") or ctx.can(module_key, "edit")):
        raise HTTPException(
            status_code=403,
            detail={"error": f"You do not have permission to change status for {module_key.replace('_', ' ')}.", "code": "PERMISSION_DENIED"},
        )
    if not content_changed and not status_changed and not ctx.can(module_key, "edit"):
        raise HTTPException(
            status_code=403,
            detail={"error": f"You do not have permission to edit {module_key.replace('_', ' ')}.", "code": "PERMISSION_DENIED"},
        )

    if template.channel == "email" and not (payload.subject or "").strip():
        raise HTTPException(
            status_code=400,
            detail={"error": "Email subject is required.", "code": "VALIDATION_ERROR"},
        )

    if payload.isActive and not template.is_active:
        _require_available_event(template)

    template.name = payload.name.strip()
    if payload.description is not None:
        template.description = payload.description.strip()
    if template.channel == "email":
        template.subject = (payload.subject or "").strip()
    else:
        template.dlt_template_id = (payload.dltTemplateId or "").strip()
    template.body = payload.body
    template.is_active = payload.isActive
    template.updated_by_id = ctx.user.id
    template.updated_at = datetime.now(timezone.utc)

    record_audit_log(
        db,
        action="COMMUNICATION_TEMPLATE_UPDATED",
        status="success",
        description=f"Updated {template.channel.upper()} template '{template.name}' ({template.template_key}).",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(template)
    return {"message": f"{template.channel.upper()} template saved.", "template": _serialize(template)}


@router.patch("/{template_id}/status")
def toggle_template_status(
    template_id: str,
    payload: UpdateTemplateStatusPayload,
    ctx: AuthContext = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid template ID.", "code": "VALIDATION_ERROR"},
        )

    template = db.get(CommunicationTemplate, tid)
    if not template:
        raise HTTPException(
            status_code=404,
            detail={"error": "Template not found.", "code": "NOT_FOUND"},
        )

    module_key = "email_templates" if template.channel == "email" else "sms_templates"
    if not (ctx.can(module_key, "status") or ctx.can(module_key, "edit")):
        raise HTTPException(
            status_code=403,
            detail={
                "error": f"You do not have permission to change status for {module_key.replace('_', ' ')}.",
                "code": "PERMISSION_DENIED",
            },
        )

    new_active = bool(payload.isActive)
    if new_active:
        _require_available_event(template)
    template.is_active = new_active
    template.updated_by_id = ctx.user.id
    template.updated_at = datetime.now(timezone.utc)

    state_word = "Activated" if new_active else "Deactivated"
    record_audit_log(
        db,
        action="COMMUNICATION_TEMPLATE_STATUS_UPDATED",
        status="success",
        description=f"{state_word} {template.channel.upper()} template '{template.name}' ({template.template_key}).",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(template)
    return {
        "message": (
            f"'{template.name}' activated — will fire on its triggering event."
            if new_active
            else f"'{template.name}' deactivated — will not fire until reactivated."
        ),
        "template": _serialize(template),
    }


class TestEmailPayload(BaseModel):
    toEmail: EmailStr
    subject: str | None = Field(default=None, max_length=255)
    body: str | None = Field(default=None, max_length=50000)


@router.post("/{template_id}/test-email")
def send_test_email(
    template_id: str,
    payload: TestEmailPayload,
    ctx: AuthContext = Depends(require_permission("email_templates", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid template ID.", "code": "VALIDATION_ERROR"},
        )

    template = db.get(CommunicationTemplate, tid)
    if not template or template.channel != "email":
        raise HTTPException(
            status_code=404,
            detail={"error": "Email template not found.", "code": "NOT_FOUND"},
        )

    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    if not smtp_row:
        raise HTTPException(
            status_code=400,
            detail={"error": "SMTP is not configured yet. Configure SMTP in Communication Settings first.", "code": "SMTP_NOT_CONFIGURED"},
        )

    raw_subject = payload.subject if payload.subject is not None else (template.subject or "")
    raw_body = payload.body if payload.body is not None else (template.body or "")
    rendered_subject = render_template_text(raw_subject, SAMPLE_TEMPLATE_DATA)
    rendered_html = render_template_text(raw_body, SAMPLE_TEMPLATE_DATA)
    rendered_text = strip_html(rendered_html)

    try:
        smtp_cfg = json.loads(smtp_row.config_json or "{}")
    except Exception:
        smtp_cfg = {}
    smtp_host = (smtp_cfg.get("host") or "").strip()

    result = send_raw_email(
        db,
        to_email=str(payload.toEmail),
        subject=rendered_subject,
        html_body=rendered_html,
        require_enabled=False,
    )

    if not result.attempted:
        raise HTTPException(
            status_code=400,
            detail={
                "error": result.reason or "SMTP host and From Email are required in Communication Settings.",
                "code": "SMTP_INCOMPLETE",
            },
        )

    if not result.sent:
        record_communication_log(
            db,
            channel="email",
            recipient=str(payload.toEmail),
            owner_name=ctx.user.name,
            owner_type="admin",
            template_key=template.template_key,
            subject=rendered_subject,
            message_preview=rendered_text,
            provider=f"smtp:{smtp_host}" if smtp_host else "smtp",
            status="failed",
            error_message=result.reason or "SMTP send failed.",
        )
        record_audit_log(
            db,
            action="COMMUNICATION_TEMPLATE_TEST_SENT",
            status="failure",
            description=f"Test email failed for '{template.name}' to {payload.toEmail}: {result.reason}",
            admin_user_id=ctx.user.id,
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=502,
            detail={"error": result.reason or "SMTP send failed.", "code": "SMTP_SEND_FAILED"},
        )

    record_communication_log(
        db,
        channel="email",
        recipient=str(payload.toEmail),
        owner_name=ctx.user.name,
        owner_type="admin",
        template_key=template.template_key,
        subject=rendered_subject,
        message_preview=rendered_text,
        provider=f"smtp:{smtp_host}" if smtp_host else "smtp",
        status="sent",
    )
    record_audit_log(
        db,
        action="COMMUNICATION_TEMPLATE_TEST_SENT",
        status="success",
        description=f"Sent test email for '{template.name}' to {payload.toEmail}.",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return {"message": f"Test email sent to {payload.toEmail}."}


class TestSmsPayload(BaseModel):
    toPhone: str = Field(..., min_length=7, max_length=20)
    body: str | None = Field(default=None, max_length=2000)
    dltTemplateId: str | None = Field(default=None, max_length=128)


DEFAULT_KIT_SMS_URL = "https://api.keepintouch.life/kitversion01/api/DripMaster/SendSMS"


@router.post("/{template_id}/test-sms")
def send_test_sms(
    template_id: str,
    payload: TestSmsPayload,
    ctx: AuthContext = Depends(require_permission("sms_templates", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": "Invalid template ID.", "code": "VALIDATION_ERROR"},
        )

    template = db.get(CommunicationTemplate, tid)
    if not template or template.channel != "sms":
        raise HTTPException(
            status_code=404,
            detail={"error": "SMS template not found.", "code": "NOT_FOUND"},
        )

    sms_row = db.get(CommunicationChannelSetting, "sms")
    if not sms_row:
        raise HTTPException(
            status_code=400,
            detail={"error": "SMS gateway is not configured yet. Configure KIT API in Communication Settings first.", "code": "SMS_NOT_CONFIGURED"},
        )

    try:
        cfg = json.loads(sms_row.config_json or "{}")
        sec = json.loads(sms_row.secret_json or "{}")
    except Exception:
        cfg, sec = {}, {}

    api_url = (cfg.get("apiBaseUrl") or DEFAULT_KIT_SMS_URL).strip()
    sender_id = (cfg.get("senderId") or "").strip()
    bearer_token = (sec.get("bearerToken") or "").strip()
    client_key = (sec.get("clientKey") or "").strip()
    api_key = (sec.get("apiKey") or "").strip()

    missing = [
        label
        for label, val in [
            ("Bearer Token", bearer_token),
            ("Client Key", client_key),
            ("API Key", api_key),
            ("Sender ID", sender_id),
        ]
        if not val
    ]
    if missing:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Missing SMS gateway settings: {', '.join(missing)}. Update them in Communication Settings.", "code": "SMS_INCOMPLETE"},
        )

    digits = re.sub(r"\D+", "", payload.toPhone.strip())
    if len(digits) == 10:
        country_code, mobile = "91", digits
    elif len(digits) > 10:
        country_code, mobile = digits[:-10], digits[-10:]
    else:
        country_code, mobile = "91", digits
    phone = f"+{country_code}{mobile}"

    raw_body = payload.body if payload.body is not None else (template.body or "")
    dlt_id = (payload.dltTemplateId if payload.dltTemplateId is not None else (template.dlt_template_id or "")).strip()
    rendered_message = render_sms_template_text(raw_body, SAMPLE_TEMPLATE_DATA).strip()

    if not rendered_message:
        raise HTTPException(
            status_code=400,
            detail={"error": "SMS message body cannot be empty.", "code": "VALIDATION_ERROR"},
        )

    request_body = {
        "countryCode": country_code,
        "mobile": mobile,
        "senderId": sender_id,
        "message": rendered_message,
        "apiKey": api_key,
        "clientId": client_key,
        "templateId": dlt_id,
    }

    req = urllib.request.Request(
        api_url,
        data=json.dumps(request_body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {bearer_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )

    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            raw_resp = resp.read().decode("utf-8", errors="replace").strip()
            status_code = resp.status
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace").strip()
        detail_msg = f"KIT API returned HTTP {exc.code}: {err_body[:300] or exc.reason}"
        record_communication_log(
            db,
            channel="sms",
            recipient=phone,
            owner_name=ctx.user.name,
            owner_type="admin",
            template_key=template.template_key,
            message_preview=rendered_message,
            provider=cfg.get("provider") or "kit_api",
            status="failed",
            error_message=detail_msg,
            gateway_response=err_body[:1000] if err_body else None,
        )
        record_audit_log(
            db,
            action="COMMUNICATION_TEMPLATE_TEST_SENT",
            status="failure",
            description=f"Test SMS failed for '{template.name}' to {phone}: {detail_msg}",
            admin_user_id=ctx.user.id,
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=502,
            detail={"error": detail_msg, "code": "SMS_SEND_FAILED"},
        )
    except Exception as exc:
        detail_msg = f"SMS gateway request failed: {exc}"
        record_communication_log(
            db,
            channel="sms",
            recipient=phone,
            owner_name=ctx.user.name,
            owner_type="admin",
            template_key=template.template_key,
            message_preview=rendered_message,
            provider=cfg.get("provider") or "kit_api",
            status="failed",
            error_message=detail_msg,
        )
        record_audit_log(
            db,
            action="COMMUNICATION_TEMPLATE_TEST_SENT",
            status="failure",
            description=f"Test SMS failed for '{template.name}' to {phone}: {detail_msg}",
            admin_user_id=ctx.user.id,
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=502,
            detail={"error": detail_msg, "code": "SMS_SEND_FAILED"},
        )

    # KIT API returns HTTP 200 even when the carrier/gateway rejects the SMS,
    # e.g. {"Success": false, "Message": "REJECTD"}. Check the JSON body.
    kit_rejected_msg: str | None = None
    try:
        parsed_resp = json.loads(raw_resp) if raw_resp else {}
        if isinstance(parsed_resp, dict):
            success_flag = parsed_resp.get("Success")
            if success_flag is None:
                success_flag = parsed_resp.get("success")
            if success_flag is False:
                kit_msg = parsed_resp.get("Message") or parsed_resp.get("message") or raw_resp
                kit_rejected_msg = f"KIT API rejected SMS: {kit_msg}"
    except Exception:
        pass

    if kit_rejected_msg:
        record_communication_log(
            db,
            channel="sms",
            recipient=phone,
            owner_name=ctx.user.name,
            owner_type="admin",
            template_key=template.template_key,
            message_preview=rendered_message,
            provider=cfg.get("provider") or "kit_api",
            status="failed",
            error_message=kit_rejected_msg,
            gateway_response=raw_resp[:1000] if raw_resp else None,
        )
        record_audit_log(
            db,
            action="COMMUNICATION_TEMPLATE_TEST_SENT",
            status="failure",
            description=f"Test SMS rejected for '{template.name}' to {phone}: {kit_rejected_msg}",
            admin_user_id=ctx.user.id,
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=502,
            detail={"error": kit_rejected_msg, "code": "SMS_GATEWAY_REJECTED"},
        )

    record_communication_log(
        db,
        channel="sms",
        recipient=phone,
        owner_name=ctx.user.name,
        owner_type="admin",
        template_key=template.template_key,
        message_preview=rendered_message,
        provider=cfg.get("provider") or "kit_api",
        status="sent",
        gateway_response=raw_resp[:1000] if raw_resp else f"HTTP {status_code}",
    )
    record_audit_log(
        db,
        action="COMMUNICATION_TEMPLATE_TEST_SENT",
        status="success",
        description=f"Sent test SMS for '{template.name}' to {phone} (HTTP {status_code}).",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return {
        "message": f"Test SMS sent to {phone}.",
        "gatewayStatus": status_code,
        "gatewayResponse": raw_resp[:300],
    }
