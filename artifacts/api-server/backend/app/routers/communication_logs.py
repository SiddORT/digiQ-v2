from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.models import CommunicationLog

router = APIRouter(prefix="/communication-logs", tags=["communication-logs"])


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_iso_dt(value: str | None, field_name: str) -> datetime | None:
    if not value or not value.strip():
        return None
    raw = value.strip()
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid datetime for {field_name}.", "code": "VALIDATION_ERROR"},
        )


def _serialize(row: CommunicationLog) -> dict:
    return {
        "id": str(row.id),
        "channel": row.channel,
        "recipient": row.recipient,
        "ownerName": row.owner_name,
        "ownerType": row.owner_type,
        "templateKey": row.template_key or "",
        "subject": row.subject or "",
        "messagePreview": row.message_preview or "",
        "provider": row.provider or "",
        "status": row.status,
        "errorMessage": row.error_message or "",
        "gatewayResponse": row.gateway_response or "",
        "createdAt": _iso(row.created_at),
    }


@router.get("")
def list_communication_logs(
    channel: Literal["all", "sms", "email"] = Query(default="all"),
    ownerType: Literal["all", "clinic", "patient", "doctor", "admin"] = Query(default="all"),
    status: Literal["all", "sent", "failed", "queued"] = Query(default="all"),
    search: str | None = Query(default=None, max_length=160),
    dateFrom: str | None = Query(default=None),
    dateTo: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=25, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("communication_logs", "view")),
    db: Session = Depends(get_db),
) -> dict:
    dt_from = _parse_iso_dt(dateFrom, "dateFrom")
    dt_to = _parse_iso_dt(dateTo, "dateTo")

    query = db.query(CommunicationLog)
    if channel != "all":
        query = query.filter(CommunicationLog.channel == channel)
    if ownerType != "all":
        query = query.filter(CommunicationLog.owner_type == ownerType)
    if status != "all":
        query = query.filter(CommunicationLog.status == status)
    if dt_from is not None:
        query = query.filter(CommunicationLog.created_at >= dt_from)
    if dt_to is not None:
        query = query.filter(CommunicationLog.created_at <= dt_to)
    if search and search.strip():
        like = f"%{search.strip()}%"
        query = query.filter(
            or_(
                CommunicationLog.recipient.ilike(like),
                CommunicationLog.owner_name.ilike(like),
                CommunicationLog.template_key.ilike(like),
                CommunicationLog.subject.ilike(like),
            )
        )

    total = query.count()
    items = (
        query.order_by(CommunicationLog.created_at.desc())
        .offset((page - 1) * pageSize)
        .limit(pageSize)
        .all()
    )

    total_sent = db.query(func.count(CommunicationLog.id)).filter(CommunicationLog.status == "sent").scalar() or 0
    total_failed = db.query(func.count(CommunicationLog.id)).filter(CommunicationLog.status == "failed").scalar() or 0
    total_sms = db.query(func.count(CommunicationLog.id)).filter(CommunicationLog.channel == "sms").scalar() or 0
    total_email = db.query(func.count(CommunicationLog.id)).filter(CommunicationLog.channel == "email").scalar() or 0

    return {
        "items": [_serialize(r) for r in items],
        "total": total,
        "page": page,
        "pageSize": pageSize,
        "summary": {
            "total": total_sms + total_email,
            "totalSent": total_sent,
            "totalFailed": total_failed,
            "totalSms": total_sms,
            "totalEmail": total_email,
        },
    }
