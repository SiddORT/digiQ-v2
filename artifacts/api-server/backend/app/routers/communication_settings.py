import json
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.models import CommunicationChannelSetting
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/communication-settings", tags=["communication-settings"])

ChannelKey = Literal["sms", "waba", "smtp"]


DEFAULT_KIT_SMS_URL = "https://api.keepintouch.life/kitversion01/api/DripMaster/SendSMS"


class SmsSettingsPayload(BaseModel):
    enabled: bool = False
    provider: str = Field(default="kit_api", max_length=64)
    senderId: str = Field(default="", max_length=32)
    dltEntityId: str = Field(default="", max_length=64)
    apiBaseUrl: str = Field(default=DEFAULT_KIT_SMS_URL, max_length=255)
    defaultCountryCode: str = Field(default="+91", max_length=12)
    bearerToken: str | None = Field(default=None, max_length=2048)
    clientKey: str | None = Field(default=None, max_length=512)
    apiKey: str | None = Field(default=None, max_length=512)


class WabaSettingsPayload(BaseModel):
    enabled: bool = False
    provider: str = Field(default="meta_cloud", max_length=64)
    phoneNumberId: str = Field(default="", max_length=128)
    businessAccountId: str = Field(default="", max_length=128)
    apiVersion: str = Field(default="v21.0", max_length=32)
    displayPhoneNumber: str = Field(default="", max_length=32)
    accessToken: str | None = Field(default=None, max_length=1024)
    webhookVerifyToken: str | None = Field(default=None, max_length=512)


class SmtpSettingsPayload(BaseModel):
    enabled: bool = False
    host: str = Field(default="", max_length=255)
    port: int = Field(default=587, ge=1, le=65535)
    encryption: Literal["starttls", "ssl_tls", "none"] = "starttls"
    username: str = Field(default="", max_length=255)
    password: str | None = Field(default=None, max_length=512)
    fromName: str = Field(default="DigiQ Doctors", max_length=120)
    fromEmail: str = Field(default="", max_length=255)
    replyToEmail: str = Field(default="", max_length=255)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _load_json(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _serialize_sms(row: CommunicationChannelSetting | None) -> dict:
    cfg = _load_json(row.config_json if row else None)
    sec = _load_json(row.secret_json if row else None)
    provider = cfg.get("provider", "kit_api")
    api_base_url = cfg.get("apiBaseUrl", "")
    if not api_base_url and provider == "kit_api":
        api_base_url = DEFAULT_KIT_SMS_URL
    return {
        "enabled": bool(row.enabled) if row else False,
        "provider": provider,
        "senderId": cfg.get("senderId", ""),
        "dltEntityId": cfg.get("dltEntityId", ""),
        "apiBaseUrl": api_base_url,
        "defaultCountryCode": cfg.get("defaultCountryCode", "+91"),
        "hasBearerToken": bool(sec.get("bearerToken")),
        "hasClientKey": bool(sec.get("clientKey")),
        "hasApiKey": bool(sec.get("apiKey")),
        "updatedAt": _iso(row.updated_at) if row else None,
    }


def _serialize_waba(row: CommunicationChannelSetting | None) -> dict:
    cfg = _load_json(row.config_json if row else None)
    sec = _load_json(row.secret_json if row else None)
    return {
        "enabled": bool(row.enabled) if row else False,
        "provider": cfg.get("provider", "meta_cloud"),
        "phoneNumberId": cfg.get("phoneNumberId", ""),
        "businessAccountId": cfg.get("businessAccountId", ""),
        "apiVersion": cfg.get("apiVersion", "v21.0"),
        "displayPhoneNumber": cfg.get("displayPhoneNumber", ""),
        "hasAccessToken": bool(sec.get("accessToken")),
        "hasWebhookVerifyToken": bool(sec.get("webhookVerifyToken")),
        "updatedAt": _iso(row.updated_at) if row else None,
    }


def _serialize_smtp(row: CommunicationChannelSetting | None) -> dict:
    cfg = _load_json(row.config_json if row else None)
    sec = _load_json(row.secret_json if row else None)
    return {
        "enabled": bool(row.enabled) if row else False,
        "host": cfg.get("host", ""),
        "port": int(cfg.get("port", 587)),
        "encryption": cfg.get("encryption", "starttls"),
        "username": cfg.get("username", ""),
        "fromName": cfg.get("fromName", "DigiQ Doctors"),
        "fromEmail": cfg.get("fromEmail", ""),
        "replyToEmail": cfg.get("replyToEmail", ""),
        "hasPassword": bool(sec.get("password")),
        "updatedAt": _iso(row.updated_at) if row else None,
    }


@router.get("")
def get_communication_settings(
    ctx: AuthContext = Depends(require_permission("communication_settings", "view")),
    db: Session = Depends(get_db),
) -> dict:
    rows = {
        r.channel: r
        for r in db.query(CommunicationChannelSetting).all()
    }
    return {
        "sms": _serialize_sms(rows.get("sms")),
        "waba": _serialize_waba(rows.get("waba")),
        "smtp": _serialize_smtp(rows.get("smtp")),
    }


@router.put("/sms")
def update_sms_settings(
    payload: SmsSettingsPayload,
    ctx: AuthContext = Depends(require_permission("communication_settings", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(CommunicationChannelSetting, "sms")
    existing_secrets = _load_json(row.secret_json if row else None)
    if payload.bearerToken is not None and payload.bearerToken.strip():
        existing_secrets["bearerToken"] = payload.bearerToken.strip()
    if payload.clientKey is not None and payload.clientKey.strip():
        existing_secrets["clientKey"] = payload.clientKey.strip()
    if payload.apiKey is not None and payload.apiKey.strip():
        existing_secrets["apiKey"] = payload.apiKey.strip()

    provider = payload.provider.strip() or "kit_api"
    api_base_url = payload.apiBaseUrl.strip()
    if not api_base_url and provider == "kit_api":
        api_base_url = DEFAULT_KIT_SMS_URL

    config = {
        "provider": provider,
        "senderId": payload.senderId.strip(),
        "dltEntityId": payload.dltEntityId.strip(),
        "apiBaseUrl": api_base_url,
        "defaultCountryCode": payload.defaultCountryCode.strip() or "+91",
    }

    now = datetime.now(timezone.utc)
    if row is None:
        row = CommunicationChannelSetting(
            channel="sms",
            enabled=payload.enabled,
            config_json=json.dumps(config),
            secret_json=json.dumps(existing_secrets),
            updated_by_id=ctx.user.id,
            updated_at=now,
        )
        db.add(row)
    else:
        row.enabled = payload.enabled
        row.config_json = json.dumps(config)
        row.secret_json = json.dumps(existing_secrets)
        row.updated_by_id = ctx.user.id
        row.updated_at = now

    record_audit_log(
        db,
        action="COMMUNICATION_SETTINGS_UPDATED",
        status="success",
        description=f"Updated SMS gateway settings (provider={config['provider']}, enabled={payload.enabled}).",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(row)
    return {"message": "SMS settings saved.", "channel": "sms", "settings": _serialize_sms(row)}


@router.put("/waba")
def update_waba_settings(
    payload: WabaSettingsPayload,
    ctx: AuthContext = Depends(require_permission("communication_settings", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(CommunicationChannelSetting, "waba")
    existing_secrets = _load_json(row.secret_json if row else None)
    if payload.accessToken is not None and payload.accessToken.strip():
        existing_secrets["accessToken"] = payload.accessToken.strip()
    if payload.webhookVerifyToken is not None and payload.webhookVerifyToken.strip():
        existing_secrets["webhookVerifyToken"] = payload.webhookVerifyToken.strip()

    config = {
        "provider": payload.provider.strip(),
        "phoneNumberId": payload.phoneNumberId.strip(),
        "businessAccountId": payload.businessAccountId.strip(),
        "apiVersion": payload.apiVersion.strip() or "v21.0",
        "displayPhoneNumber": payload.displayPhoneNumber.strip(),
    }

    now = datetime.now(timezone.utc)
    if row is None:
        row = CommunicationChannelSetting(
            channel="waba",
            enabled=payload.enabled,
            config_json=json.dumps(config),
            secret_json=json.dumps(existing_secrets),
            updated_by_id=ctx.user.id,
            updated_at=now,
        )
        db.add(row)
    else:
        row.enabled = payload.enabled
        row.config_json = json.dumps(config)
        row.secret_json = json.dumps(existing_secrets)
        row.updated_by_id = ctx.user.id
        row.updated_at = now

    record_audit_log(
        db,
        action="COMMUNICATION_SETTINGS_UPDATED",
        status="success",
        description=f"Updated WABA settings (provider={config['provider']}, enabled={payload.enabled}).",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(row)
    return {"message": "WABA settings saved.", "channel": "waba", "settings": _serialize_waba(row)}


@router.put("/smtp")
def update_smtp_settings(
    payload: SmtpSettingsPayload,
    ctx: AuthContext = Depends(require_permission("communication_settings", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    if payload.enabled and not payload.host.strip():
        raise HTTPException(
            status_code=400,
            detail={"error": "SMTP host is required when SMTP is enabled.", "code": "VALIDATION_ERROR"},
        )

    row = db.get(CommunicationChannelSetting, "smtp")
    existing_secrets = _load_json(row.secret_json if row else None)
    if payload.password is not None and payload.password.strip():
        existing_secrets["password"] = payload.password.strip()

    config = {
        "host": payload.host.strip(),
        "port": payload.port,
        "encryption": payload.encryption,
        "username": payload.username.strip(),
        "fromName": payload.fromName.strip() or "DigiQ Doctors",
        "fromEmail": payload.fromEmail.strip(),
        "replyToEmail": payload.replyToEmail.strip(),
    }

    now = datetime.now(timezone.utc)
    if row is None:
        row = CommunicationChannelSetting(
            channel="smtp",
            enabled=payload.enabled,
            config_json=json.dumps(config),
            secret_json=json.dumps(existing_secrets),
            updated_by_id=ctx.user.id,
            updated_at=now,
        )
        db.add(row)
    else:
        row.enabled = payload.enabled
        row.config_json = json.dumps(config)
        row.secret_json = json.dumps(existing_secrets)
        row.updated_by_id = ctx.user.id
        row.updated_at = now

    record_audit_log(
        db,
        action="COMMUNICATION_SETTINGS_UPDATED",
        status="success",
        description=f"Updated SMTP settings (host={config['host'] or 'unset'}, port={config['port']}, enabled={payload.enabled}).",
        admin_user_id=ctx.user.id,
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(row)
    return {"message": "SMTP settings saved.", "channel": "smtp", "settings": _serialize_smtp(row)}
