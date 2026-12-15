from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.routers.clinic_portal import ClinicAuthContext, require_clinic_session
from app.routers.patient_booking import PatientAuthContext, require_patient_session
from app.services.rbac_service import get_scoped_clinic_ids
from app.services.support_ticket_service import (
    SupportTicketError,
    assign_admin_ticket_plan,
    create_clinic_system_ticket,
    create_patient_ticket,
    credit_admin_ticket_topup,
    get_admin_ticket_detail,
    get_category_catalog,
    get_clinic_support_unread_count,
    get_clinic_ticket_detail,
    get_patient_ticket_detail,
    list_admin_system_tickets,
    list_clinic_patient_tickets,
    list_clinic_system_tickets,
    list_patient_target_clinics,
    list_patient_tickets,
    reopen_admin_ticket,
    reopen_clinic_ticket,
    reopen_patient_ticket,
    reply_admin_ticket,
    reply_clinic_ticket,
    reply_patient_ticket,
    resolve_admin_ticket,
    resolve_clinic_ticket,
    resolve_patient_ticket,
    MAX_ATTACHMENT_BYTES,
    MAX_ATTACHMENTS_PER_MESSAGE,
    ValidatedAttachment,
    get_admin_ticket_attachment,
    get_clinic_ticket_attachment,
    get_patient_ticket_attachment,
    validate_attachment_payloads,
)

from urllib.parse import quote
from starlette.datastructures import UploadFile as StarletteUploadFile

router = APIRouter(tags=["support-tickets"])


class CreatePatientTicketInput(BaseModel):
    targetType: Literal["clinic", "system"]
    categoryKey: str = Field(..., min_length=1, max_length=64)
    subject: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=5, max_length=4000)
    clinicId: str | None = Field(default=None, max_length=64)
    branchId: str | None = Field(default=None, max_length=64)
    bookingId: str | None = Field(default=None, max_length=64)


class CreateClinicSystemTicketInput(BaseModel):
    categoryKey: str = Field(..., min_length=1, max_length=64)
    subject: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=5, max_length=4000)
    requestedPlanId: str | None = Field(default=None, max_length=64)
    planRequestType: Literal["plan_switch", "plan_enquiry"] | None = Field(default=None)


class TicketReplyInput(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)


class CreditTicketTopupInput(BaseModel):
    quantity: int | None = Field(default=None, ge=1, le=10_000_000)
    amount: float | None = Field(default=None, ge=0, le=100_000_000)
    note: str | None = Field(default=None, max_length=500)
    replyMessage: str | None = Field(default=None, max_length=4000)
    resolveTicket: bool = Field(default=True)


class AssignTicketPlanInput(BaseModel):
    planId: str | None = Field(default=None, max_length=64)
    planStartedAt: str | None = Field(default=None, max_length=40)
    planExpiresAt: str | None = Field(default=None, max_length=40)
    replyMessage: str | None = Field(default=None, max_length=4000)
    resolveTicket: bool = Field(default=True)


def _error_response(exc: SupportTicketError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.message, "code": exc.code},
    )


async def _extract_form_uploads(form) -> list[ValidatedAttachment]:
    uploads: list[StarletteUploadFile] = []
    for key in ("files", "file", "attachments"):
        for item in form.getlist(key):
            if isinstance(item, StarletteUploadFile):
                uploads.append(item)
    if not uploads:
        return []
    if len(uploads) > MAX_ATTACHMENTS_PER_MESSAGE:
        raise SupportTicketError(
            f"You can attach up to {MAX_ATTACHMENTS_PER_MESSAGE} files at a time.",
            status_code=400,
            code="TOO_MANY_ATTACHMENTS",
        )
    raw_files: list[tuple[str | None, str | None, bytes]] = []
    for up in uploads:
        data = await up.read(MAX_ATTACHMENT_BYTES + 1)
        await up.close()
        raw_files.append((up.filename, up.content_type, data))
    return validate_attachment_payloads(raw_files)


def _form_str(form, key: str) -> str | None:
    val = form.get(key)
    if isinstance(val, str):
        cleaned = val.strip()
        return cleaned if cleaned != "" else None
    return None


async def _parse_reply_request(request: Request) -> tuple[str, list[ValidatedAttachment]]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type or "application/x-www-form-urlencoded" in content_type:
        form = await request.form()
        raw_msg = form.get("message")
        message = raw_msg if isinstance(raw_msg, str) else ""
        attachments = await _extract_form_uploads(form)
        return message, attachments

    try:
        body = await request.json()
    except Exception as exc:
        raise SupportTicketError(
            "Invalid request payload.", status_code=400, code="INVALID_PAYLOAD"
        ) from exc
    if not isinstance(body, dict):
        raise SupportTicketError("Invalid request payload.", status_code=400, code="INVALID_PAYLOAD")
    raw_msg = body.get("message")
    if raw_msg is None:
        return "", []
    if not isinstance(raw_msg, str):
        raise SupportTicketError("Invalid reply message.", status_code=400, code="VALIDATION_ERROR")
    return raw_msg, []


async def _parse_patient_create_request(
    request: Request,
) -> tuple[CreatePatientTicketInput, list[ValidatedAttachment]]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type or "application/x-www-form-urlencoded" in content_type:
        form = await request.form()
        attachments = await _extract_form_uploads(form)
        raw_data = {
            "targetType": _form_str(form, "targetType") or "",
            "categoryKey": _form_str(form, "categoryKey") or "",
            "subject": (form.get("subject") if isinstance(form.get("subject"), str) else ""),
            "description": (
                form.get("description") if isinstance(form.get("description"), str) else ""
            ),
            "clinicId": _form_str(form, "clinicId"),
            "branchId": _form_str(form, "branchId"),
            "bookingId": _form_str(form, "bookingId"),
        }
        try:
            payload = CreatePatientTicketInput.model_validate(raw_data)
        except ValidationError as exc:
            first_msg = exc.errors()[0].get("msg", "Invalid ticket input.") if exc.errors() else "Invalid ticket input."
            raise SupportTicketError(first_msg, status_code=400, code="VALIDATION_ERROR") from exc
        return payload, attachments

    try:
        body = await request.json()
        payload = CreatePatientTicketInput.model_validate(body)
    except ValidationError as exc:
        first_msg = exc.errors()[0].get("msg", "Invalid ticket input.") if exc.errors() else "Invalid ticket input."
        raise SupportTicketError(first_msg, status_code=400, code="VALIDATION_ERROR") from exc
    except Exception as exc:
        raise SupportTicketError(
            "Invalid request payload.", status_code=400, code="INVALID_PAYLOAD"
        ) from exc
    return payload, []


async def _parse_clinic_create_request(
    request: Request,
) -> tuple[CreateClinicSystemTicketInput, list[ValidatedAttachment]]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type or "application/x-www-form-urlencoded" in content_type:
        form = await request.form()
        attachments = await _extract_form_uploads(form)
        raw_data = {
            "categoryKey": _form_str(form, "categoryKey") or "",
            "subject": (form.get("subject") if isinstance(form.get("subject"), str) else ""),
            "description": (
                form.get("description") if isinstance(form.get("description"), str) else ""
            ),
            "requestedPlanId": _form_str(form, "requestedPlanId"),
            "planRequestType": _form_str(form, "planRequestType"),
        }
        try:
            payload = CreateClinicSystemTicketInput.model_validate(raw_data)
        except ValidationError as exc:
            first_msg = exc.errors()[0].get("msg", "Invalid ticket input.") if exc.errors() else "Invalid ticket input."
            raise SupportTicketError(first_msg, status_code=400, code="VALIDATION_ERROR") from exc
        return payload, attachments

    try:
        body = await request.json()
        payload = CreateClinicSystemTicketInput.model_validate(body)
    except ValidationError as exc:
        first_msg = exc.errors()[0].get("msg", "Invalid ticket input.") if exc.errors() else "Invalid ticket input."
        raise SupportTicketError(first_msg, status_code=400, code="VALIDATION_ERROR") from exc
    except Exception as exc:
        raise SupportTicketError(
            "Invalid request payload.", status_code=400, code="INVALID_PAYLOAD"
        ) from exc
    return payload, []


def _attachment_response(attachment, *, download: bool = False) -> Response:
    disposition = "attachment" if download else "inline"
    ascii_fallback = "".join(
        ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\", ";"} else "_"
        for ch in (attachment.file_name or "attachment")
    ) or "attachment"
    encoded_name = quote(attachment.file_name or "attachment", safe="")
    headers = {
        "Content-Disposition": f'{disposition}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded_name}',
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=300",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    }
    return Response(
        content=attachment.content,
        media_type=attachment.content_type,
        headers=headers,
    )


# ---------------------------------------------------------------------------
# Patient Support Endpoints
# ---------------------------------------------------------------------------


@router.get("/patient/support/meta")
def patient_support_meta(
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    catalog = get_category_catalog()
    clinics = list_patient_target_clinics(db, patient=ctx.patient)
    return {
        "categories": {
            "clinic": catalog["patientToClinic"],
            "system": catalog["patientToSystem"],
        },
        "clinics": clinics,
    }


@router.get("/patient/support/tickets")
def patient_list_tickets(
    targetType: Literal["all", "clinic", "system"] = Query(default="all"),
    status: Literal["all", "open", "replied", "resolved"] = Query(default="all"),
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_patient_tickets(
        db,
        patient=ctx.patient,
        target_type=targetType,
        status=status,
    )


@router.post("/patient/support/tickets", status_code=201)
async def patient_create_ticket(
    request: Request,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        payload, attachments = await _parse_patient_create_request(request)
        ticket = create_patient_ticket(
            db,
            patient=ctx.patient,
            target_type=payload.targetType,
            category_key=payload.categoryKey,
            subject=payload.subject,
            description=payload.description,
            clinic_id_raw=payload.clinicId,
            branch_id_raw=payload.branchId,
            booking_id_raw=payload.bookingId,
            attachments=attachments,
        )
        return {"ticket": ticket, "message": f"Support ticket {ticket['ticketNumber']} created."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.get("/patient/support/tickets/{ticket_id}")
def patient_get_ticket(
    ticket_id: str,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        ticket = get_patient_ticket_detail(db, patient=ctx.patient, ticket_id_raw=ticket_id)
        return {"ticket": ticket}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.get("/patient/support/tickets/{ticket_id}/attachments/{attachment_id}")
def patient_download_attachment(
    ticket_id: str,
    attachment_id: str,
    download: bool = Query(default=False),
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        attachment = get_patient_ticket_attachment(
            db,
            patient=ctx.patient,
            ticket_id_raw=ticket_id,
            attachment_id_raw=attachment_id,
        )
        return _attachment_response(attachment, download=download)
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/patient/support/tickets/{ticket_id}/replies", status_code=201)
async def patient_reply_ticket(
    ticket_id: str,
    request: Request,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        message, attachments = await _parse_reply_request(request)
        ticket = reply_patient_ticket(
            db,
            patient=ctx.patient,
            ticket_id_raw=ticket_id,
            message=message,
            attachments=attachments,
        )
        return {"ticket": ticket, "message": "Reply posted."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/patient/support/tickets/{ticket_id}/resolve")
def patient_resolve_ticket(
    ticket_id: str,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        ticket = resolve_patient_ticket(db, patient=ctx.patient, ticket_id_raw=ticket_id)
        return {"ticket": ticket, "message": "Ticket marked as resolved."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/patient/support/tickets/{ticket_id}/reopen")
def patient_reopen_ticket(
    ticket_id: str,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        ticket = reopen_patient_ticket(db, patient=ctx.patient, ticket_id_raw=ticket_id)
        return {"ticket": ticket, "message": "Ticket reopened."}
    except SupportTicketError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Clinic Portal Support Endpoints (branch-scoped for branch sessions)
# ---------------------------------------------------------------------------


@router.get("/clinic-portal/support/unread-count")
def clinic_support_unread_count(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_clinic_support_unread_count(
        db,
        clinic=ctx.clinic,
        branch=ctx.branch,
    )


@router.get("/clinic-portal/support/meta")
def clinic_support_meta(
    _ctx: ClinicAuthContext = Depends(require_clinic_session),
) -> dict:
    catalog = get_category_catalog()
    return {
        "categories": {
            "patientToClinic": catalog["patientToClinic"],
            "clinicToSystem": catalog["clinicToSystem"],
        }
    }


@router.get("/clinic-portal/support/patient-tickets")
def clinic_list_patient_tickets(
    status: Literal["all", "open", "replied", "resolved"] = Query(default="all"),
    category: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_clinic_patient_tickets(
        db,
        clinic=ctx.clinic,
        branch=ctx.branch,
        status=status,
        category=category,
        search=search,
    )


@router.get("/clinic-portal/support/system-tickets")
def clinic_list_system_tickets(
    status: Literal["all", "open", "replied", "resolved"] = Query(default="all"),
    category: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_clinic_system_tickets(
        db,
        clinic=ctx.clinic,
        branch=ctx.branch,
        status=status,
        category=category,
        search=search,
    )


@router.post("/clinic-portal/support/system-tickets", status_code=201)
async def clinic_create_system_ticket(
    request: Request,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        payload, attachments = await _parse_clinic_create_request(request)
        ticket = create_clinic_system_ticket(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            category_key=payload.categoryKey,
            subject=payload.subject,
            description=payload.description,
            requested_plan_id_raw=payload.requestedPlanId,
            plan_request_type=payload.planRequestType,
            attachments=attachments,
        )
        return {"ticket": ticket, "message": f"Support ticket {ticket['ticketNumber']} created."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.get("/clinic-portal/support/tickets/{ticket_id}")
def clinic_get_ticket(
    ticket_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        ticket = get_clinic_ticket_detail(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            ticket_id_raw=ticket_id,
        )
        return {"ticket": ticket}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.get("/clinic-portal/support/tickets/{ticket_id}/attachments/{attachment_id}")
def clinic_download_attachment(
    ticket_id: str,
    attachment_id: str,
    download: bool = Query(default=False),
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        attachment = get_clinic_ticket_attachment(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            ticket_id_raw=ticket_id,
            attachment_id_raw=attachment_id,
        )
        return _attachment_response(attachment, download=download)
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/clinic-portal/support/tickets/{ticket_id}/replies", status_code=201)
async def clinic_reply_ticket(
    ticket_id: str,
    request: Request,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        message, attachments = await _parse_reply_request(request)
        ticket = reply_clinic_ticket(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            ticket_id_raw=ticket_id,
            message=message,
            attachments=attachments,
        )
        return {"ticket": ticket, "message": "Reply posted."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/clinic-portal/support/tickets/{ticket_id}/resolve")
def clinic_resolve_ticket(
    ticket_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        ticket = resolve_clinic_ticket(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            ticket_id_raw=ticket_id,
        )
        return {"ticket": ticket, "message": "Ticket marked as resolved."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/clinic-portal/support/tickets/{ticket_id}/reopen")
def clinic_reopen_ticket(
    ticket_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        ticket = reopen_clinic_ticket(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            ticket_id_raw=ticket_id,
        )
        return {"ticket": ticket, "message": "Ticket reopened."}
    except SupportTicketError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Super Admin Support Endpoints
# ---------------------------------------------------------------------------


@router.get("/admin/support/meta")
def admin_support_meta(
    _ctx: AuthContext = Depends(require_permission("support_tickets", "view")),
) -> dict:
    catalog = get_category_catalog()
    return {
        "categories": {
            "patientToClinic": catalog["patientToClinic"],
            "patientToSystem": catalog["patientToSystem"],
            "clinicToSystem": catalog["clinicToSystem"],
        }
    }


@router.get("/admin/support/tickets")
def admin_list_tickets(
    source: Literal["all", "patient", "clinic"] = Query(default="all"),
    status: Literal["all", "open", "replied", "resolved"] = Query(default="all"),
    topup: Literal["all", "pending", "credited"] = Query(default="all"),
    category: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    pageSize: int = Query(default=20, ge=1, le=100),
    ctx: AuthContext = Depends(require_permission("support_tickets", "view")),
    db: Session = Depends(get_db),
) -> dict:
    scoped_ids = get_scoped_clinic_ids(db, ctx.user)
    return list_admin_system_tickets(
        db,
        source=source,
        status=status,
        topup=topup,
        category=category,
        search=search,
        page=page,
        page_size=pageSize,
        scoped_clinic_ids=scoped_ids,
    )


@router.get("/admin/support/tickets/{ticket_id}")
def admin_get_ticket(
    ticket_id: str,
    ctx: AuthContext = Depends(require_permission("support_tickets", "view")),
    db: Session = Depends(get_db),
):
    try:
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        ticket = get_admin_ticket_detail(
            db, ticket_id_raw=ticket_id, scoped_clinic_ids=scoped_ids
        )
        return {"ticket": ticket}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.get("/admin/support/tickets/{ticket_id}/attachments/{attachment_id}")
def admin_download_attachment(
    ticket_id: str,
    attachment_id: str,
    download: bool = Query(default=False),
    ctx: AuthContext = Depends(require_permission("support_tickets", "view")),
    db: Session = Depends(get_db),
):
    try:
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        attachment = get_admin_ticket_attachment(
            db,
            ticket_id_raw=ticket_id,
            attachment_id_raw=attachment_id,
            scoped_clinic_ids=scoped_ids,
        )
        return _attachment_response(attachment, download=download)
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/admin/support/tickets/{ticket_id}/replies", status_code=201)
async def admin_reply_ticket(
    ticket_id: str,
    request: Request,
    ctx: AuthContext = Depends(require_permission("support_tickets", "edit")),
    db: Session = Depends(get_db),
):
    try:
        message, attachments = await _parse_reply_request(request)
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        ticket = reply_admin_ticket(
            db,
            admin_user=ctx.user,
            ticket_id_raw=ticket_id,
            message=message,
            scoped_clinic_ids=scoped_ids,
            attachments=attachments,
        )
        return {"ticket": ticket, "message": "Reply posted."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/admin/support/tickets/{ticket_id}/resolve")
def admin_resolve_ticket(
    ticket_id: str,
    ctx: AuthContext = Depends(require_permission("support_tickets", "status")),
    db: Session = Depends(get_db),
):
    try:
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        ticket = resolve_admin_ticket(
            db,
            admin_user=ctx.user,
            ticket_id_raw=ticket_id,
            scoped_clinic_ids=scoped_ids,
        )
        return {"ticket": ticket, "message": "Ticket marked as resolved."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/admin/support/tickets/{ticket_id}/reopen")
def admin_reopen_ticket(
    ticket_id: str,
    ctx: AuthContext = Depends(require_permission("support_tickets", "status")),
    db: Session = Depends(get_db),
):
    try:
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        ticket = reopen_admin_ticket(
            db,
            admin_user=ctx.user,
            ticket_id_raw=ticket_id,
            scoped_clinic_ids=scoped_ids,
        )
        return {"ticket": ticket, "message": "Ticket reopened."}
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/admin/support/tickets/{ticket_id}/credit-topup", status_code=201)
def admin_credit_ticket_topup(
    ticket_id: str,
    payload: CreditTicketTopupInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    if not ctx.can("support_tickets", "view"):
        return JSONResponse(
            status_code=403,
            content={
                "error": "You do not have permission to view support tickets.",
                "code": "FORBIDDEN",
            },
        )
    try:
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        return credit_admin_ticket_topup(
            db,
            admin_user=ctx.user,
            ticket_id_raw=ticket_id,
            quantity=payload.quantity,
            amount=payload.amount,
            note=payload.note,
            reply_message=payload.replyMessage,
            resolve_ticket=payload.resolveTicket,
            can_reply=ctx.can("support_tickets", "edit"),
            can_resolve=ctx.can("support_tickets", "status"),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
            scoped_clinic_ids=scoped_ids,
        )
    except SupportTicketError as exc:
        return _error_response(exc)


@router.post("/admin/support/tickets/{ticket_id}/assign-plan")
def admin_assign_ticket_plan(
    ticket_id: str,
    payload: AssignTicketPlanInput,
    ctx: AuthContext = Depends(require_permission("clinics", "edit")),
    db: Session = Depends(get_db),
):
    if not ctx.can("support_tickets", "view"):
        return JSONResponse(
            status_code=403,
            content={
                "error": "You do not have permission to view support tickets.",
                "code": "FORBIDDEN",
            },
        )
    try:
        scoped_ids = get_scoped_clinic_ids(db, ctx.user)
        return assign_admin_ticket_plan(
            db,
            admin_user=ctx.user,
            ticket_id_raw=ticket_id,
            plan_id=payload.planId,
            plan_started_at=payload.planStartedAt,
            plan_expires_at=payload.planExpiresAt,
            reply_message=payload.replyMessage,
            resolve_ticket=payload.resolveTicket,
            can_reply=ctx.can("support_tickets", "edit"),
            can_resolve=ctx.can("support_tickets", "status"),
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
            scoped_clinic_ids=scoped_ids,
        )
    except SupportTicketError as exc:
        return _error_response(exc)
