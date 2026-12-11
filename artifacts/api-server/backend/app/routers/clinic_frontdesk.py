import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.database import get_db
from app.models import (
    ClinicBranch,
    ClinicDoctor,
    FrontDeskDoctorAssignment,
    FrontDeskUser,
)
from app.routers.clinic_portal import (
    ClinicAuthContext,
    _build_public_origin,
    require_clinic_session,
)
from app.security import hash_password
from app.services.frontdesk_auth_service import (
    FrontDeskAuthError,
    is_doctor_in_branch,
    normalize_front_desk_username,
    revoke_all_front_desk_sessions,
    serialize_front_desk_user,
    validate_front_desk_password,
)

router = APIRouter(prefix="/clinic-portal/front-desk", tags=["clinic-frontdesk"])


class FrontDeskCreateInput(BaseModel):
    displayName: str = Field(..., min_length=2, max_length=160)
    username: str = Field(..., min_length=3, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)
    doctorIds: list[str] = Field(..., min_length=1, max_length=200)
    branchId: str | None = Field(default=None, max_length=64)
    status: Literal["active", "inactive"] = "active"


class FrontDeskUpdateInput(BaseModel):
    displayName: str | None = Field(default=None, min_length=2, max_length=160)
    username: str | None = Field(default=None, min_length=3, max_length=64)
    doctorIds: list[str] | None = Field(default=None, min_length=1, max_length=200)
    branchId: str | None = Field(default=None, max_length=64)
    updateBranch: bool = False
    status: Literal["active", "inactive"] | None = None


class FrontDeskResetPasswordInput(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


def _error_response(exc: FrontDeskAuthError) -> JSONResponse:
    body: dict = {"error": exc.message, "code": exc.code}
    if exc.details:
        body["details"] = exc.details
    return JSONResponse(status_code=exc.status_code, content=body)


def _parse_uuid(raw: str, label: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label} ID.", "code": f"INVALID_{label.upper()}_ID"},
        )


def _front_desk_eager_options():
    return (
        joinedload(FrontDeskUser.branch),
        selectinload(FrontDeskUser.doctor_assignments)
        .joinedload(FrontDeskDoctorAssignment.doctor)
        .selectinload(ClinicDoctor.branch_mappings),
    )


def _resolve_target_branch(
    db: Session,
    *,
    ctx: ClinicAuthContext,
    branch_id_raw: str | None,
) -> ClinicBranch | None:
    if ctx.branch is not None:
        if branch_id_raw and branch_id_raw.strip():
            requested = _parse_uuid(branch_id_raw, "branch")
            if requested != ctx.branch.id:
                raise HTTPException(
                    status_code=403,
                    detail={
                        "error": "Branch admins can only manage Front Desk accounts for their own branch.",
                        "code": "BRANCH_SCOPE_VIOLATION",
                    },
                )
        return ctx.branch

    if ctx.clinic.clinic_type != "group":
        return None

    if not branch_id_raw or not branch_id_raw.strip() or branch_id_raw.strip().lower() == "none":
        return None

    b_uuid = _parse_uuid(branch_id_raw, "branch")
    branch = db.scalar(
        select(ClinicBranch).where(
            ClinicBranch.id == b_uuid,
            ClinicBranch.clinic_id == ctx.clinic.id,
        )
    )
    if branch is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Selected clinic branch was not found.", "code": "BRANCH_NOT_FOUND"},
        )
    return branch


def _resolve_and_validate_doctors(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    target_branch: ClinicBranch | None,
    doctor_ids_raw: list[str],
) -> list[ClinicDoctor]:
    unique_ids: list[uuid.UUID] = []
    seen: set[uuid.UUID] = set()
    for raw in doctor_ids_raw:
        d_uuid = _parse_uuid(raw, "doctor")
        if d_uuid not in seen:
            seen.add(d_uuid)
            unique_ids.append(d_uuid)

    if not unique_ids:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Select at least one doctor for this Front Desk login.",
                "code": "DOCTORS_REQUIRED",
            },
        )

    doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .options(selectinload(ClinicDoctor.branch_mappings))
            .where(
                ClinicDoctor.clinic_id == clinic_id,
                ClinicDoctor.id.in_(unique_ids),
            )
        )
        .unique()
        .all()
    )
    if len(doctors) != len(unique_ids):
        raise HTTPException(
            status_code=400,
            detail={
                "error": "One or more selected doctors do not belong to your clinic.",
                "code": "INVALID_DOCTOR_ASSIGNMENT",
            },
        )

    if target_branch is not None:
        for doc in doctors:
            if not is_doctor_in_branch(doc, target_branch.id):
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Doctor {doc.full_name} is not mapped to branch {target_branch.branch_name}.",
                        "code": "DOCTOR_NOT_IN_BRANCH",
                    },
                )

    return doctors


def _load_scoped_front_desk_user(
    db: Session,
    *,
    ctx: ClinicAuthContext,
    user_id_raw: str,
) -> FrontDeskUser:
    u_uuid = _parse_uuid(user_id_raw, "front desk user")
    user = db.scalar(
        select(FrontDeskUser)
        .options(*_front_desk_eager_options())
        .where(
            FrontDeskUser.id == u_uuid,
            FrontDeskUser.clinic_id == ctx.clinic.id,
        )
    )
    if user is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Front Desk account not found.", "code": "FRONTDESK_USER_NOT_FOUND"},
        )
    if ctx.branch is not None and user.branch_id != ctx.branch.id:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "You can only manage Front Desk accounts for your branch.",
                "code": "BRANCH_SCOPE_VIOLATION",
            },
        )
    return user


@router.get("")
def list_front_desk_users(
    request: Request,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    stmt = (
        select(FrontDeskUser)
        .options(*_front_desk_eager_options())
        .where(FrontDeskUser.clinic_id == ctx.clinic.id)
        .order_by(FrontDeskUser.created_at.desc())
    )
    if ctx.branch is not None:
        stmt = stmt.where(FrontDeskUser.branch_id == ctx.branch.id)

    users = list(db.scalars(stmt).unique().all())
    origin = _build_public_origin(request)
    return {
        "users": [serialize_front_desk_user(u) for u in users],
        "loginPath": "/frontdesk-login",
        "loginUrl": f"{origin}/frontdesk-login",
    }


@router.post("", status_code=201)
def create_front_desk_user(
    payload: FrontDeskCreateInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    display_name = payload.displayName.strip()
    if len(display_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Display name must be at least 2 characters.", "code": "INVALID_DISPLAY_NAME"},
        )

    try:
        username = normalize_front_desk_username(payload.username)
        validate_front_desk_password(payload.password)
    except FrontDeskAuthError as exc:
        return _error_response(exc)

    existing = db.scalar(select(FrontDeskUser.id).where(FrontDeskUser.username == username))
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": f"Username '{username}' is already taken. Choose a different username.",
                "code": "USERNAME_TAKEN",
            },
        )

    target_branch = _resolve_target_branch(db, ctx=ctx, branch_id_raw=payload.branchId)
    doctors = _resolve_and_validate_doctors(
        db,
        clinic_id=ctx.clinic.id,
        target_branch=target_branch,
        doctor_ids_raw=payload.doctorIds,
    )

    user = FrontDeskUser(
        clinic_id=ctx.clinic.id,
        branch_id=target_branch.id if target_branch is not None else None,
        display_name=display_name,
        username=username,
        password_hash=hash_password(payload.password),
        status=payload.status,
    )
    db.add(user)
    db.flush()

    for doc in doctors:
        db.add(
            FrontDeskDoctorAssignment(
                front_desk_user_id=user.id,
                doctor_id=doc.id,
            )
        )
    db.commit()

    created = _load_scoped_front_desk_user(db, ctx=ctx, user_id_raw=str(user.id))
    return {
        "user": serialize_front_desk_user(created),
        "message": f"Front Desk account '{created.username}' created.",
    }


@router.patch("/{user_id}")
def update_front_desk_user(
    user_id: str,
    payload: FrontDeskUpdateInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    user = _load_scoped_front_desk_user(db, ctx=ctx, user_id_raw=user_id)
    prev_status = user.status

    if payload.displayName is not None:
        cleaned_name = payload.displayName.strip()
        if len(cleaned_name) < 2:
            raise HTTPException(
                status_code=400,
                detail={"error": "Display name must be at least 2 characters.", "code": "INVALID_DISPLAY_NAME"},
            )
        user.display_name = cleaned_name

    if payload.username is not None:
        try:
            new_username = normalize_front_desk_username(payload.username)
        except FrontDeskAuthError as exc:
            return _error_response(exc)
        if new_username != user.username:
            conflict = db.scalar(
                select(FrontDeskUser.id).where(
                    FrontDeskUser.username == new_username,
                    FrontDeskUser.id != user.id,
                )
            )
            if conflict is not None:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "error": f"Username '{new_username}' is already taken. Choose a different username.",
                        "code": "USERNAME_TAKEN",
                    },
                )
            user.username = new_username

    target_branch = user.branch
    if payload.updateBranch or payload.branchId is not None:
        target_branch = _resolve_target_branch(db, ctx=ctx, branch_id_raw=payload.branchId)
        user.branch_id = target_branch.id if target_branch is not None else None

    if payload.doctorIds is not None:
        doctors = _resolve_and_validate_doctors(
            db,
            clinic_id=ctx.clinic.id,
            target_branch=target_branch,
            doctor_ids_raw=payload.doctorIds,
        )
        new_ids = {d.id for d in doctors}
        existing_assignments = list(user.doctor_assignments or [])
        existing_ids = {a.doctor_id for a in existing_assignments}

        for assignment in existing_assignments:
            if assignment.doctor_id not in new_ids:
                db.delete(assignment)
        db.flush()

        for doc in doctors:
            if doc.id not in existing_ids:
                db.add(
                    FrontDeskDoctorAssignment(
                        front_desk_user_id=user.id,
                        doctor_id=doc.id,
                    )
                )
    elif target_branch is not None:
        # Ensure existing assigned doctors are valid for the branch if branch changed
        for assignment in list(user.doctor_assignments or []):
            if assignment.doctor is not None and not is_doctor_in_branch(assignment.doctor, target_branch.id):
                raise HTTPException(
                    status_code=400,
                    detail={
                        "error": f"Doctor {assignment.doctor.full_name} is not mapped to branch {target_branch.branch_name}. Update assigned doctors first.",
                        "code": "DOCTOR_NOT_IN_BRANCH",
                    },
                )

    revoked_count = 0
    if payload.status is not None:
        user.status = payload.status
        if payload.status == "inactive" and prev_status != "inactive":
            revoked_count = revoke_all_front_desk_sessions(db, front_desk_user_id=user.id)
        elif payload.status == "active" and prev_status != "active":
            user.failed_login_count = 0
            user.locked_until = None

    db.commit()
    db.expire_all()
    updated = _load_scoped_front_desk_user(db, ctx=ctx, user_id_raw=str(user.id))
    return {
        "user": serialize_front_desk_user(updated),
        "revokedSessionsCount": revoked_count,
        "message": f"Front Desk account '{updated.username}' updated.",
    }


@router.post("/{user_id}/reset-password")
def reset_front_desk_password(
    user_id: str,
    payload: FrontDeskResetPasswordInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    user = _load_scoped_front_desk_user(db, ctx=ctx, user_id_raw=user_id)
    try:
        validate_front_desk_password(payload.password)
    except FrontDeskAuthError as exc:
        return _error_response(exc)

    user.password_hash = hash_password(payload.password)
    user.failed_login_count = 0
    user.locked_until = None
    revoked_count = revoke_all_front_desk_sessions(db, front_desk_user_id=user.id)
    db.commit()

    refreshed = _load_scoped_front_desk_user(db, ctx=ctx, user_id_raw=str(user.id))
    return {
        "user": serialize_front_desk_user(refreshed),
        "revokedSessionsCount": revoked_count,
        "message": f"Password reset for '{refreshed.username}'. Active sessions have been signed out.",
    }
