import uuid
from dataclasses import dataclass
from datetime import timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import (
    ClinicBranch,
    ClinicRegistration,
    FrontDeskSession,
    FrontDeskUser,
)
from app.routers.clinic_portal import (
    _build_share_url,
    _serialize_branch,
    _serialize_doctor,
)
from app.security import (
    ClientMetadata,
    constant_time_equals,
    extract_client_metadata,
    is_secure_request,
)
from app.services.clinic_auth_service import serialize_clinic
from app.services.clinic_queue_service import resolve_early_start_buffer_minutes
from app.services.frontdesk_auth_service import (
    FrontDeskAuthError,
    authenticate_front_desk,
    resolve_assigned_doctors,
    revoke_front_desk_session,
    serialize_front_desk_user,
    validate_front_desk_session_token,
)
from app.services.token_code_service import (
    derive_clinic_token_prefix,
    resolve_clinic_doctor_prefixes,
)

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

router = APIRouter(prefix="/frontdesk-auth", tags=["frontdesk-auth"])


class FrontDeskLoginInput(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)
    rememberMe: bool = False


@dataclass
class FrontDeskAuthContext:
    user: FrontDeskUser
    clinic: ClinicRegistration
    branch: ClinicBranch | None
    session: FrontDeskSession
    assigned_doctor_ids: set[uuid.UUID]
    metadata: ClientMetadata


def require_front_desk_session(
    request: Request,
    db: Session = Depends(get_db),
) -> FrontDeskAuthContext:
    metadata = extract_client_metadata(request)
    raw_token = request.cookies.get(settings.front_desk_session_cookie_name)

    if not raw_token:
        raise HTTPException(
            status_code=401,
            detail={"error": "Front Desk authentication required.", "code": "UNAUTHENTICATED"},
        )

    validated = validate_front_desk_session_token(db, raw_token)
    if validated is None:
        raise HTTPException(
            status_code=401,
            detail={
                "error": "Front Desk session is invalid, expired, or revoked.",
                "code": "SESSION_INVALID",
            },
        )

    session, user = validated

    if request.method.upper() in MUTATING_METHODS:
        csrf_header = request.headers.get("x-csrf-token")
        csrf_cookie = request.cookies.get(settings.front_desk_csrf_cookie_name)
        if (
            not constant_time_equals(csrf_header, session.csrf_token)
            or not constant_time_equals(csrf_cookie, session.csrf_token)
        ):
            raise HTTPException(
                status_code=403,
                detail={"error": "Invalid or missing CSRF token.", "code": "CSRF_INVALID"},
            )

    assigned = resolve_assigned_doctors(user)
    return FrontDeskAuthContext(
        user=user,
        clinic=user.clinic,
        branch=user.branch,
        session=session,
        assigned_doctor_ids={d.id for d in assigned},
        metadata=metadata,
    )


def _set_front_desk_auth_cookies(
    response: Response,
    *,
    request: Request,
    raw_token: str,
    csrf_token: str,
    remember_me: bool,
) -> None:
    secure = is_secure_request(request)
    max_age = (
        settings.session_remember_me_days * 86400
        if remember_me
        else settings.session_absolute_timeout_hours * 3600
    )
    response.set_cookie(
        key=settings.front_desk_session_cookie_name,
        value=raw_token,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    response.set_cookie(
        key=settings.front_desk_csrf_cookie_name,
        value=csrf_token,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
        max_age=max_age,
    )


def _clear_front_desk_auth_cookies(response: Response, request: Request) -> None:
    secure = is_secure_request(request)
    response.delete_cookie(
        key=settings.front_desk_session_cookie_name,
        path="/",
        httponly=True,
        secure=secure,
        samesite="lax",
    )
    response.delete_cookie(
        key=settings.front_desk_csrf_cookie_name,
        path="/",
        httponly=False,
        secure=secure,
        samesite="lax",
    )


def _auth_error_response(exc: FrontDeskAuthError) -> JSONResponse:
    body: dict = {
        "error": exc.message,
        "code": exc.code,
        "lockedUntil": exc.locked_until,
        "retryAfterSeconds": exc.retry_after_seconds,
    }
    if exc.remaining_attempts is not None:
        body["remainingAttempts"] = exc.remaining_attempts
    if exc.details:
        body["details"] = exc.details
    headers = {}
    if exc.retry_after_seconds:
        headers["Retry-After"] = str(exc.retry_after_seconds)
    return JSONResponse(status_code=exc.status_code, content=body, headers=headers)


@router.post("/login")
def login_front_desk(
    payload: FrontDeskLoginInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    metadata = extract_client_metadata(request)
    try:
        result = authenticate_front_desk(
            db,
            username_raw=payload.username,
            password=payload.password,
            remember_me=payload.rememberMe,
            metadata=metadata,
        )
    except FrontDeskAuthError as exc:
        return _auth_error_response(exc)

    _set_front_desk_auth_cookies(
        response,
        request=request,
        raw_token=result.raw_token,
        csrf_token=result.csrf_token,
        remember_me=payload.rememberMe,
    )

    return {
        "user": serialize_front_desk_user(result.user),
        "clinic": serialize_clinic(result.clinic),
        "sessionScope": "branch" if result.branch is not None else "clinic",
        "branch": _serialize_branch(result.branch, clinic=result.clinic) if result.branch is not None else None,
        "assignedDoctorIds": sorted(str(d) for d in result.assigned_doctor_ids),
        "sessionId": str(result.session.id),
        "csrfToken": result.csrf_token,
        "message": "Signed in to Front Desk Portal.",
    }


@router.get("/me")
def get_current_front_desk(
    request: Request,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    expires_at = ctx.session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)

    assigned_doctors = resolve_assigned_doctors(ctx.user)
    scope_branch_id = ctx.branch.id if ctx.branch is not None else None
    prefix_map = resolve_clinic_doctor_prefixes(db, clinic_id=ctx.clinic.id)
    serialized_doctors = [
        _serialize_doctor(
            doc,
            clinic_slug=ctx.clinic.slug,
            request=request,
            scope_branch_id=scope_branch_id,
            effective_token_prefix=prefix_map.get(doc.id),
        )
        for doc in assigned_doctors
    ]

    branches_list: list[dict] = []
    if ctx.branch is not None:
        branches_list = [
            _serialize_branch(
                ctx.branch,
                doctor_count=len(assigned_doctors),
                clinic=ctx.clinic,
            )
        ]
    elif ctx.clinic.clinic_type == "group":
        relevant_branch_ids: set[uuid.UUID] = set()
        for doc in assigned_doctors:
            if doc.branch_id is not None:
                relevant_branch_ids.add(doc.branch_id)
            for mapping in doc.branch_mappings or []:
                relevant_branch_ids.add(mapping.branch_id)
        if relevant_branch_ids:
            all_branches = list(
                db.scalars(
                    select(ClinicBranch)
                    .where(
                        ClinicBranch.clinic_id == ctx.clinic.id,
                        ClinicBranch.id.in_(relevant_branch_ids),
                    )
                    .order_by(ClinicBranch.is_primary.desc(), ClinicBranch.branch_name.asc())
                ).all()
            )
            branches_list = [
                _serialize_branch(b, clinic=ctx.clinic) for b in all_branches
            ]

    clinic_data = serialize_clinic(ctx.clinic)
    clinic_data["tokenPrefix"] = ctx.clinic.token_prefix
    clinic_data["effectiveTokenPrefix"] = derive_clinic_token_prefix(ctx.clinic)
    clinic_data["earlyQueueStartBufferMinutes"] = resolve_early_start_buffer_minutes(ctx.clinic)

    share_url = _build_share_url(
        request,
        ctx.clinic.slug,
        str(ctx.branch.id) if ctx.branch is not None else None,
    )

    return {
        "user": serialize_front_desk_user(ctx.user),
        "clinic": clinic_data,
        "sessionScope": "branch" if ctx.branch is not None else "clinic",
        "branch": _serialize_branch(ctx.branch, doctor_count=len(assigned_doctors), clinic=ctx.clinic)
        if ctx.branch is not None
        else None,
        "branches": branches_list,
        "doctors": serialized_doctors,
        "assignedDoctorIds": [str(d.id) for d in assigned_doctors],
        "shareUrl": share_url,
        "stats": {
            "doctorCount": len(assigned_doctors),
            "activeDoctorCount": sum(1 for d in assigned_doctors if d.status == "active"),
            "branchCount": len(branches_list),
            "activeBranchCount": sum(1 for b in branches_list if b.get("status") == "active"),
        },
        "currentSessionId": str(ctx.session.id),
        "csrfToken": ctx.session.csrf_token,
        "sessionExpiresAt": expires_at.isoformat(),
    }


@router.post("/logout")
def logout_front_desk(
    request: Request,
    response: Response,
    ctx: FrontDeskAuthContext = Depends(require_front_desk_session),
    db: Session = Depends(get_db),
):
    revoke_front_desk_session(
        db,
        front_desk_user_id=ctx.user.id,
        session_id=ctx.session.id,
    )
    _clear_front_desk_auth_cookies(response, request)
    return {
        "message": "Signed out of Front Desk Portal.",
        "revokedSessionId": str(ctx.session.id),
    }
