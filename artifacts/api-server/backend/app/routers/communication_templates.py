import json
import re
import smtplib
import ssl
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.models import CommunicationChannelSetting, CommunicationTemplate
from app.services.audit_service import record_audit_log
from app.services.communication_log_service import record_communication_log

router = APIRouter(prefix="/communication-templates", tags=["communication-templates"])

DEFAULT_CLINIC_REG_EMAIL_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DigiQ Clinic Registration OTP</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctors</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Clinic Onboarding Verification</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#172B4D;">Hello <strong>{{clinic_name}}</strong>,</p>
              <p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#4A5975;">
                Thank you for starting your clinic registration on <strong>DigiQ Doctors</strong>. Use the one-time verification code below to confirm your email address and continue onboarding.
              </p>
              <div style="margin:0 0 24px;padding:20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Your Verification OTP</div>
                <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:0.24em;color:#10235D;">{{otp}}</div>
              </div>
              <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#4A5975;">
                This code is valid for <strong>{{expiry_minutes}} minutes</strong>. For your security, please do not share this OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#718096;">
                If you did not request this clinic registration, you can safely ignore this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""

DEFAULT_CLINIC_REG_SMS_BODY = (
    "Your DigiQ Clinic Registration OTP is {{otp}}. "
    "Valid for {{expiry_minutes}} minutes. Do not share this code with anyone. - DigiQ Doctors"
)

DEFAULT_TEMPLATES = [
    {
        "channel": "email",
        "template_key": "clinic_registration_otp",
        "name": "Clinic Registration OTP",
        "description": "Sent to a clinic's contact email with a one-time passcode during clinic registration.",
        "subject": "Verify your DigiQ Clinic Registration — OTP {{otp}}",
        "body": DEFAULT_CLINIC_REG_EMAIL_HTML,
        "dlt_template_id": None,
        "variables": ["clinic_name", "otp", "expiry_minutes"],
    },
    {
        "channel": "sms",
        "template_key": "clinic_registration_otp",
        "name": "Clinic Registration OTP",
        "description": "DLT-approved SMS sent via KIT API with the clinic registration verification OTP.",
        "subject": None,
        "body": DEFAULT_CLINIC_REG_SMS_BODY,
        "dlt_template_id": "",
        "variables": ["clinic_name", "otp", "expiry_minutes"],
    },
]


class UpdateTemplatePayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=500)
    subject: str | None = Field(default=None, max_length=255)
    body: str = Field(default="", max_length=50000)
    dltTemplateId: str | None = Field(default=None, max_length=128)
    isActive: bool = True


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
        "createdAt": _iso(t.created_at),
        "updatedAt": _iso(t.updated_at),
    }


def ensure_default_templates(db: Session) -> None:
    created_any = False
    for spec in DEFAULT_TEMPLATES:
        exists = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == spec["channel"],
                CommunicationTemplate.template_key == spec["template_key"],
            )
            .first()
        )
        if not exists:
            db.add(
                CommunicationTemplate(
                    channel=spec["channel"],
                    template_key=spec["template_key"],
                    name=spec["name"],
                    description=spec["description"],
                    subject=spec["subject"],
                    body=spec["body"],
                    dlt_template_id=spec["dlt_template_id"],
                    variables_json=json.dumps(spec["variables"]),
                    is_active=True,
                )
            )
            created_any = True
    if created_any:
        db.commit()


@router.get("")
def list_templates(
    channel: Literal["email", "sms"] | None = Query(default=None),
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    ensure_default_templates(db)
    query = db.query(CommunicationTemplate)
    if channel:
        query = query.filter(CommunicationTemplate.channel == channel)
    items = query.order_by(CommunicationTemplate.created_at.asc()).all()
    return {"items": [_serialize(item) for item in items]}


@router.put("/{template_id}")
def update_template(
    template_id: str,
    payload: UpdateTemplatePayload,
    ctx: AuthContext = Depends(require_superadmin),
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

    if template.channel == "email" and not (payload.subject or "").strip():
        raise HTTPException(
            status_code=400,
            detail={"error": "Email subject is required.", "code": "VALIDATION_ERROR"},
        )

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


class TestEmailPayload(BaseModel):
    toEmail: EmailStr
    subject: str | None = Field(default=None, max_length=255)
    body: str | None = Field(default=None, max_length=50000)


SAMPLE_OTP_DATA = {
    "clinic_name": "Apex Care Clinic",
    "otp": "482916",
    "expiry_minutes": "10",
}


def _render_sample(text: str) -> str:
    return re.sub(
        r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}",
        lambda m: SAMPLE_OTP_DATA.get(m.group(1), m.group(0)),
        text or "",
    )


def _strip_html(html: str) -> str:
    text = re.sub(r"<style[^>]*>.*?</style>", " ", html, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</(p|div|tr|h[1-6])>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text)
    return text.strip()


@router.post("/{template_id}/test-email")
def send_test_email(
    template_id: str,
    payload: TestEmailPayload,
    ctx: AuthContext = Depends(require_superadmin),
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

    try:
        cfg = json.loads(smtp_row.config_json or "{}")
        sec = json.loads(smtp_row.secret_json or "{}")
    except Exception:
        cfg, sec = {}, {}

    host = (cfg.get("host") or "").strip()
    port = int(cfg.get("port") or 587)
    encryption = (cfg.get("encryption") or "starttls").lower()
    username = (cfg.get("username") or "").strip()
    password = (sec.get("password") or "").strip()
    from_name = (cfg.get("fromName") or "DigiQ Doctors").strip()
    from_email = (cfg.get("fromEmail") or username).strip()
    reply_to = (cfg.get("replyToEmail") or "").strip()

    if not host or not from_email:
        raise HTTPException(
            status_code=400,
            detail={"error": "SMTP host and From Email are required in Communication Settings.", "code": "SMTP_INCOMPLETE"},
        )

    raw_subject = payload.subject if payload.subject is not None else (template.subject or "")
    raw_body = payload.body if payload.body is not None else (template.body or "")
    rendered_subject = _render_sample(raw_subject)
    rendered_html = _render_sample(raw_body)
    rendered_text = _strip_html(rendered_html)

    msg = MIMEMultipart("alternative")
    msg["Subject"] = rendered_subject
    msg["From"] = formataddr((from_name, from_email))
    msg["To"] = str(payload.toEmail)
    if reply_to:
        msg["Reply-To"] = reply_to

    msg.attach(MIMEText(rendered_text, "plain", "utf-8"))
    msg.attach(MIMEText(rendered_html, "html", "utf-8"))

    try:
        if encryption == "ssl_tls":
            context = ssl.create_default_context()
            with smtplib.SMTP_SSL(host, port, timeout=15, context=context) as server:
                if username and password:
                    server.login(username, password)
                server.sendmail(from_email, [str(payload.toEmail)], msg.as_string())
        else:
            with smtplib.SMTP(host, port, timeout=15) as server:
                server.ehlo()
                if encryption == "starttls":
                    context = ssl.create_default_context()
                    server.starttls(context=context)
                    server.ehlo()
                if username and password:
                    server.login(username, password)
                server.sendmail(from_email, [str(payload.toEmail)], msg.as_string())
    except Exception as exc:
        record_communication_log(
            db,
            channel="email",
            recipient=str(payload.toEmail),
            owner_name=ctx.user.name,
            owner_type="admin",
            template_key=template.template_key,
            subject=rendered_subject,
            message_preview=rendered_text,
            provider=f"smtp:{host}",
            status="failed",
            error_message=str(exc),
        )
        record_audit_log(
            db,
            action="COMMUNICATION_TEMPLATE_TEST_SENT",
            status="failure",
            description=f"Test email failed for '{template.name}' to {payload.toEmail}: {exc}",
            admin_user_id=ctx.user.id,
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        raise HTTPException(
            status_code=502,
            detail={"error": f"SMTP send failed: {exc}", "code": "SMTP_SEND_FAILED"},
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
        provider=f"smtp:{host}",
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
    ctx: AuthContext = Depends(require_superadmin),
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
    rendered_message = _render_sample(raw_body).strip()

    if not rendered_message:
        raise HTTPException(
            status_code=400,
            detail={"error": "SMS message body cannot be empty.", "code": "VALIDATION_ERROR"},
        )

    request_body = {
        "clientId": client_key,
        "apiKey": api_key,
        "senderId": sender_id,
        "countryCode": country_code,
        "mobile": mobile,
        "message": rendered_message,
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
        with urllib.request.urlopen(req, timeout=15) as resp:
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
