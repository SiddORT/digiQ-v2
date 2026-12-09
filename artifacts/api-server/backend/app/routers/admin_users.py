import json
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import asc, func, select
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.dependencies import (
    AuthContext,
    require_any_permission,
    require_permission,
)
from app.models import (
    AdminRole,
    AdminRoleClinic,
    AdminRolePermission,
    AdminUser,
    ClinicBranch,
    ClinicRegistration,
    utcnow,
)
from app.routers.auth import build_admin_frontend_url
from app.schemas import (
    AdminClinicScopeSchema,
    AdminRoleSchema,
    AdminUserListResponse,
)
from app.services.audit_service import record_audit_log
from app.services.auth_service import send_admin_invite_email, serialize_admin_user
from app.services.rbac_service import (
    PERMISSION_MODULE_MAP,
    PERMISSION_MODULES,
    resolve_role_clinic_scope,
    resolve_role_permissions,
)
from app.services.session_service import revoke_all_sessions

router = APIRouter(prefix="/admin-users", tags=["admin"])


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_uuid(raw: str, label: str = "identifier") -> uuid.UUID:
    try:
        return uuid.UUID(raw)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": f"Invalid {label}.", "code": "VALIDATION_ERROR"},
        ) from exc


def _serialize_role(
    db: Session,
    role: AdminRole,
    *,
    user_count: int = 0,
) -> AdminRoleSchema:
    scope = resolve_role_clinic_scope(db, role)
    perms = resolve_role_permissions(db, role)
    return AdminRoleSchema(
        id=role.id,
        roleName=role.role_name,
        description=role.description,
        status=role.status,
        isSystem=bool(role.is_system or role.id == 1),
        clinicScope=AdminClinicScopeSchema(**scope),
        permissions=perms,
        userCount=user_count,
        createdAt=_iso(role.created_at) or "",
        updatedAt=_iso(role.updated_at),
    )


def _role_user_counts(db: Session) -> dict[int, int]:
    rows = (
        db.query(AdminUser.role_id, func.count(AdminUser.id))
        .group_by(AdminUser.role_id)
        .all()
    )
    return {int(rid): int(cnt) for rid, cnt in rows}


# ---------------------------------------------------------------------------
# Payloads
# ---------------------------------------------------------------------------


class RoleUpdateAttempt(BaseModel):
    roleId: int


class RoleClinicScopeInput(BaseModel):
    scopeType: Literal["all", "pincode", "city", "custom"] = "all"
    values: list[str] = Field(default_factory=list)
    clinicIds: list[str] = Field(default_factory=list)


class RoleInput(BaseModel):
    roleName: str = Field(..., min_length=2, max_length=64)
    description: str | None = Field(default=None, max_length=500)
    status: Literal["active", "inactive"] = "active"
    clinicScope: RoleClinicScopeInput = Field(default_factory=RoleClinicScopeInput)
    permissions: dict[str, dict[str, bool]] = Field(default_factory=dict)


class RoleStatusInput(BaseModel):
    status: Literal["active", "inactive"]


class AdminUserCreateInput(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: EmailStr
    roleId: int = Field(..., ge=1)


class AdminUserUpdateInput(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: EmailStr
    roleId: int = Field(..., ge=1)


class AdminUserStatusInput(BaseModel):
    status: Literal["active", "inactive", "suspended"]


# ---------------------------------------------------------------------------
# Metadata for Role Master & Admin Users UI
# ---------------------------------------------------------------------------


@router.get("/meta")
def get_admin_rbac_meta(
    _ctx: AuthContext = Depends(
        require_any_permission(("admin_users", "view"), ("role_master", "view"))
    ),
    db: Session = Depends(get_db),
) -> dict:
    clinics = (
        db.query(ClinicRegistration)
        .order_by(ClinicRegistration.clinic_name.asc())
        .all()
    )

    branch_counts_rows = (
        db.query(ClinicBranch.clinic_id, func.count(ClinicBranch.id))
        .group_by(ClinicBranch.clinic_id)
        .all()
    )
    branch_counts = {cid: int(cnt) for cid, cnt in branch_counts_rows}

    cities = sorted(
        {
            (c.city or "").strip()
            for c in clinics
            if (c.city or "").strip()
        },
        key=lambda s: s.lower(),
    )
    pincodes = sorted(
        {
            (c.pincode or "").strip()
            for c in clinics
            if (c.pincode or "").strip()
        }
    )

    clinic_items = [
        {
            "id": str(c.id),
            "clinicName": c.clinic_name,
            "slug": c.slug,
            "clinicType": c.clinic_type,
            "city": c.city or "",
            "state": c.state or "",
            "pincode": c.pincode or "",
            "status": c.status,
            "branchCount": branch_counts.get(c.id, 0) if c.clinic_type == "group" else 0,
        }
        for c in clinics
    ]

    return {
        "modules": PERMISSION_MODULES,
        "cities": cities,
        "pincodes": pincodes,
        "clinics": clinic_items,
    }


# ---------------------------------------------------------------------------
# Role Master Endpoints
# ---------------------------------------------------------------------------


def _apply_role_scope_and_permissions(
    db: Session,
    role: AdminRole,
    *,
    clinic_scope: RoleClinicScopeInput,
    permissions: dict[str, dict[str, bool]],
) -> None:
    scope_type = clinic_scope.scopeType
    role.clinic_scope_type = scope_type

    # Clear existing custom clinics
    db.query(AdminRoleClinic).filter(AdminRoleClinic.role_id == role.id).delete()

    if scope_type == "all":
        role.clinic_scope_values_json = "[]"
    elif scope_type in ("pincode", "city"):
        cleaned = list(
            dict.fromkeys(v.strip() for v in clinic_scope.values if v and v.strip())
        )
        if not cleaned:
            label = "pincode" if scope_type == "pincode" else "city"
            raise HTTPException(
                status_code=400,
                detail={
                    "error": f"Please select at least one {label} for this clinic scope.",
                    "code": "VALIDATION_ERROR",
                },
            )
        role.clinic_scope_values_json = json.dumps(cleaned)
    elif scope_type == "custom":
        role.clinic_scope_values_json = "[]"
        unique_ids: list[uuid.UUID] = []
        seen: set[uuid.UUID] = set()
        for raw_cid in clinic_scope.clinicIds:
            cid = _parse_uuid(raw_cid, "clinic ID")
            if cid not in seen:
                seen.add(cid)
                unique_ids.append(cid)
        if not unique_ids:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "Please select at least one clinic or clinic group for custom clinic scope.",
                    "code": "VALIDATION_ERROR",
                },
            )
        found_ids = set(
            db.scalars(
                select(ClinicRegistration.id).where(ClinicRegistration.id.in_(unique_ids))
            ).all()
        )
        missing = [str(cid) for cid in unique_ids if cid not in found_ids]
        if missing:
            raise HTTPException(
                status_code=400,
                detail={
                    "error": "One or more selected clinics could not be found.",
                    "code": "CLINIC_NOT_FOUND",
                },
            )
        for cid in unique_ids:
            db.add(AdminRoleClinic(role_id=role.id, clinic_id=cid))

    # Replace permissions matrix
    db.query(AdminRolePermission).filter(AdminRolePermission.role_id == role.id).delete()
    now = utcnow()
    for mod in PERMISSION_MODULES:
        key = mod["key"]
        applicable = set(mod["actions"])
        raw_mod = permissions.get(key) or {}
        can_add = bool(raw_mod.get("add")) and ("add" in applicable)
        can_edit = bool(raw_mod.get("edit")) and ("edit" in applicable)
        can_status = bool(raw_mod.get("status")) and ("status" in applicable)
        can_download = bool(raw_mod.get("download")) and ("download" in applicable)
        can_view = (bool(raw_mod.get("view")) and ("view" in applicable)) or any(
            [can_add, can_edit, can_status, can_download]
        )
        if any([can_view, can_add, can_edit, can_status, can_download]):
            db.add(
                AdminRolePermission(
                    role_id=role.id,
                    module_key=key,
                    can_view=can_view,
                    can_add=can_add,
                    can_edit=can_edit,
                    can_status=can_status,
                    can_download=can_download,
                    created_at=now,
                    updated_at=now,
                )
            )


@router.get("/roles")
def list_admin_roles(
    _ctx: AuthContext = Depends(
        require_any_permission(("role_master", "view"), ("admin_users", "view"))
    ),
    db: Session = Depends(get_db),
) -> dict:
    roles = db.scalars(select(AdminRole).order_by(asc(AdminRole.id))).all()
    counts = _role_user_counts(db)
    return {
        "roles": [
            _serialize_role(db, r, user_count=counts.get(r.id, 0))
            for r in roles
        ]
    }


@router.post("/roles", status_code=201)
def create_admin_role(
    payload: RoleInput,
    ctx: AuthContext = Depends(require_permission("role_master", "add")),
    db: Session = Depends(get_db),
) -> dict:
    role_name = payload.roleName.strip()
    if len(role_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Role name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )
    if role_name.lower() in ("superadmin", "super admin"):
        raise HTTPException(
            status_code=400,
            detail={"error": "Super Admin is a reserved system role name.", "code": "ROLE_RESERVED"},
        )

    dup = db.scalar(
        select(AdminRole).where(func.lower(AdminRole.role_name) == role_name.lower())
    )
    if dup is not None:
        raise HTTPException(
            status_code=409,
            detail={"error": f"Role '{role_name}' already exists.", "code": "ROLE_DUPLICATE"},
        )

    now = utcnow()
    role = AdminRole(
        role_name=role_name,
        description=(payload.description or "").strip() or None,
        status=payload.status,
        is_system=False,
        clinic_scope_type=payload.clinicScope.scopeType,
        clinic_scope_values_json="[]",
        created_at=now,
        updated_at=now,
    )
    db.add(role)
    db.flush()

    _apply_role_scope_and_permissions(
        db,
        role,
        clinic_scope=payload.clinicScope,
        permissions=payload.permissions,
    )

    record_audit_log(
        db,
        action="ADMIN_ROLE_CREATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Created custom role '{role.role_name}' (id={role.id}, scope={role.clinic_scope_type}, status={role.status})."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(role)
    return {
        "role": _serialize_role(db, role, user_count=0),
        "message": f"Role '{role.role_name}' created.",
    }


@router.put("/roles/{role_id}")
def update_admin_role(
    role_id: int,
    payload: RoleInput,
    ctx: AuthContext = Depends(require_permission("role_master", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    role = db.get(AdminRole, role_id)
    if role is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Role not found.", "code": "ROLE_NOT_FOUND"},
        )
    if role.id == 1 or role.is_system:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Role ID 1 (Super Admin) is system-protected and cannot be modified.",
                "code": "ROLE_SYSTEM_PROTECTED",
            },
        )

    role_name = payload.roleName.strip()
    if len(role_name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Role name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )
    if role_name.lower() in ("superadmin", "super admin"):
        raise HTTPException(
            status_code=400,
            detail={"error": "Super Admin is a reserved system role name.", "code": "ROLE_RESERVED"},
        )

    dup = db.scalar(
        select(AdminRole).where(
            func.lower(AdminRole.role_name) == role_name.lower(),
            AdminRole.id != role.id,
        )
    )
    if dup is not None:
        raise HTTPException(
            status_code=409,
            detail={"error": f"Another role named '{role_name}' already exists.", "code": "ROLE_DUPLICATE"},
        )

    prev_status = role.status
    role.role_name = role_name
    role.description = (payload.description or "").strip() or None
    role.status = payload.status
    role.updated_at = utcnow()

    _apply_role_scope_and_permissions(
        db,
        role,
        clinic_scope=payload.clinicScope,
        permissions=payload.permissions,
    )

    if prev_status == "active" and role.status == "inactive":
        affected_users = db.scalars(
            select(AdminUser).where(AdminUser.role_id == role.id)
        ).all()
        for affected in affected_users:
            revoke_all_sessions(db, user_id=affected.id, metadata=ctx.metadata)

    record_audit_log(
        db,
        action="ADMIN_ROLE_UPDATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Updated custom role '{role.role_name}' (id={role.id}, scope={role.clinic_scope_type}, status={role.status})."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    db.refresh(role)
    counts = _role_user_counts(db)
    return {
        "role": _serialize_role(db, role, user_count=counts.get(role.id, 0)),
        "message": f"Role '{role.role_name}' updated.",
    }


@router.patch("/roles/{role_id}/status")
def update_admin_role_status(
    role_id: int,
    payload: RoleStatusInput,
    ctx: AuthContext = Depends(require_permission("role_master", "status")),
    db: Session = Depends(get_db),
) -> dict:
    role = db.get(AdminRole, role_id)
    if role is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Role not found.", "code": "ROLE_NOT_FOUND"},
        )
    if role.id == 1 or role.is_system:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Role ID 1 (Super Admin) is system-protected and cannot be deactivated.",
                "code": "ROLE_SYSTEM_PROTECTED",
            },
        )

    prev_status = role.status
    if prev_status != payload.status:
        role.status = payload.status
        role.updated_at = utcnow()
        if payload.status == "inactive":
            affected_users = db.scalars(
                select(AdminUser).where(AdminUser.role_id == role.id)
            ).all()
            for affected in affected_users:
                revoke_all_sessions(db, user_id=affected.id, metadata=ctx.metadata)

        record_audit_log(
            db,
            action="ADMIN_ROLE_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=f"Updated role '{role.role_name}' (id={role.id}) status from '{prev_status}' to '{payload.status}'.",
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(role)

    counts = _role_user_counts(db)
    return {
        "role": _serialize_role(db, role, user_count=counts.get(role.id, 0)),
        "message": f"Role '{role.role_name}' is now {role.status}.",
    }


# ---------------------------------------------------------------------------
# Admin Users Endpoints
# ---------------------------------------------------------------------------


@router.get("", response_model=AdminUserListResponse)
def list_admin_users(
    _ctx: AuthContext = Depends(
        require_any_permission(("admin_users", "view"), ("role_master", "view"))
    ),
    db: Session = Depends(get_db),
) -> AdminUserListResponse:
    users = (
        db.scalars(
            select(AdminUser)
            .options(joinedload(AdminUser.role))
            .order_by(asc(AdminUser.role_id), asc(AdminUser.created_at))
        )
        .unique()
        .all()
    )
    roles = db.scalars(select(AdminRole).order_by(asc(AdminRole.id))).all()
    counts = _role_user_counts(db)

    return AdminUserListResponse(
        users=[serialize_admin_user(u) for u in users],
        roles=[_serialize_role(db, r, user_count=counts.get(r.id, 0)) for r in roles],
    )


@router.post("", status_code=201)
def create_admin_user(
    payload: AdminUserCreateInput,
    request: Request,
    ctx: AuthContext = Depends(require_permission("admin_users", "add")),
    db: Session = Depends(get_db),
) -> dict:
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )
    email = str(payload.email).strip().lower()

    if payload.roleId == 1:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "Role ID 1 (Super Admin) is reserved and cannot be assigned to another user.",
                "code": "ROLE_MODIFICATION_FORBIDDEN",
            },
        )

    role = db.get(AdminRole, payload.roleId)
    if role is None or role.is_system:
        raise HTTPException(
            status_code=400,
            detail={"error": "Selected role is invalid or system-protected.", "code": "INVALID_ROLE"},
        )
    if role.status != "active":
        raise HTTPException(
            status_code=400,
            detail={"error": "Cannot assign an inactive role to a new admin user.", "code": "ROLE_INACTIVE"},
        )

    existing = db.scalar(
        select(AdminUser).where(func.lower(AdminUser.email) == email)
    )
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={"error": f"An admin account with email '{email}' already exists.", "code": "EMAIL_DUPLICATE"},
        )

    now = utcnow()
    user = AdminUser(
        name=name,
        email=email,
        password_hash=None,
        role_id=role.id,
        status="invited",
        invited_at=now,
        invited_by_id=ctx.user.id,
        created_at=now,
        updated_at=now,
    )
    db.add(user)
    db.flush()

    setup_url_base = build_admin_frontend_url(request, "/admin/set-password")
    delivery, _setup_url = send_admin_invite_email(
        db,
        invited_user=user,
        invited_by=ctx.user,
        role_name=role.role_name,
        setup_url_base=setup_url_base,
    )

    record_audit_log(
        db,
        action="ADMIN_USER_INVITED",
        status="success" if delivery.sent else "warning",
        admin_user_id=ctx.user.id,
        description=(
            f"Invited admin user '{user.name}' ({user.email}) with role '{role.role_name}'."
            + ("" if delivery.sent else f" Invite email delivery failed: {delivery.reason}")
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    created = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(AdminUser.id == user.id)
    )
    return {
        "user": serialize_admin_user(created or user),
        "emailSent": delivery.sent,
        "emailError": None if delivery.sent else delivery.reason,
        "message": (
            f"Invitation email sent to {user.email}."
            if delivery.sent
            else f"Admin user created as invited, but email delivery failed ({delivery.reason}). You can resend the invite once SMTP is configured."
        ),
    }


@router.put("/{user_id}")
def update_admin_user(
    user_id: str,
    payload: AdminUserUpdateInput,
    ctx: AuthContext = Depends(require_permission("admin_users", "edit")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(user_id, "admin user ID")
    user = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(AdminUser.id == parsed_id)
    )
    if user is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Admin user not found.", "code": "USER_NOT_FOUND"},
        )

    if user.role_id == 1:
        if payload.roleId != 1:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "Role ID 1 (Super Admin) is immutable and cannot be changed.",
                    "code": "ROLE_MODIFICATION_FORBIDDEN",
                },
            )
        if user.id != ctx.user.id:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "Only the Super Admin can update their own profile.",
                    "code": "FORBIDDEN",
                },
            )
    else:
        if payload.roleId == 1:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "Role ID 1 (Super Admin) is reserved and cannot be assigned to another user.",
                    "code": "ROLE_MODIFICATION_FORBIDDEN",
                },
            )
        if user.id == ctx.user.id and payload.roleId != user.role_id:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "Self role modification is strictly prohibited.",
                    "code": "ROLE_MODIFICATION_FORBIDDEN",
                },
            )
        target_role = db.get(AdminRole, payload.roleId)
        if target_role is None or target_role.is_system:
            raise HTTPException(
                status_code=400,
                detail={"error": "Selected role is invalid.", "code": "INVALID_ROLE"},
            )
        if target_role.status != "active" and payload.roleId != user.role_id:
            raise HTTPException(
                status_code=400,
                detail={"error": "Cannot assign an inactive role.", "code": "ROLE_INACTIVE"},
            )

    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(
            status_code=400,
            detail={"error": "Name must be at least 2 characters.", "code": "VALIDATION_ERROR"},
        )
    email = str(payload.email).strip().lower()
    dup = db.scalar(
        select(AdminUser).where(
            func.lower(AdminUser.email) == email,
            AdminUser.id != user.id,
        )
    )
    if dup is not None:
        raise HTTPException(
            status_code=409,
            detail={"error": f"Another admin user already uses '{email}'.", "code": "EMAIL_DUPLICATE"},
        )

    user.name = name
    user.email = email
    if user.role_id != 1:
        user.role_id = payload.roleId
    user.updated_at = utcnow()

    record_audit_log(
        db,
        action="ADMIN_USER_UPDATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=f"Updated admin user '{user.name}' ({user.email}, role_id={user.role_id}).",
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    updated = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(AdminUser.id == user.id)
    )
    return {
        "user": serialize_admin_user(updated or user),
        "message": f"Admin user '{user.name}' updated.",
    }


@router.patch("/{user_id}/status")
def update_admin_user_status(
    user_id: str,
    payload: AdminUserStatusInput,
    ctx: AuthContext = Depends(require_permission("admin_users", "status")),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(user_id, "admin user ID")
    user = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(AdminUser.id == parsed_id)
    )
    if user is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Admin user not found.", "code": "USER_NOT_FOUND"},
        )
    if user.role_id == 1:
        raise HTTPException(
            status_code=403,
            detail={"error": "Super Admin account status cannot be modified.", "code": "FORBIDDEN"},
        )
    if user.id == ctx.user.id:
        raise HTTPException(
            status_code=403,
            detail={"error": "You cannot change your own account status.", "code": "FORBIDDEN"},
        )
    if payload.status == "active" and not user.password_hash:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Invited user has not set a password yet. Resend the invitation email instead.",
                "code": "PASSWORD_NOT_SET",
            },
        )

    prev_status = user.status
    if prev_status != payload.status:
        user.status = payload.status
        user.updated_at = utcnow()
        if payload.status in ("inactive", "suspended"):
            revoke_all_sessions(db, user_id=user.id, metadata=ctx.metadata)
        record_audit_log(
            db,
            action="ADMIN_USER_STATUS_UPDATED",
            status="success",
            admin_user_id=ctx.user.id,
            description=f"Changed admin user {user.email} status from '{prev_status}' to '{payload.status}'.",
            ip_address=ctx.metadata.ip_address,
            user_agent=ctx.metadata.user_agent,
        )
        db.commit()
        db.refresh(user)

    return {
        "user": serialize_admin_user(user),
        "message": f"Admin user status updated to {user.status}.",
    }


@router.post("/{user_id}/resend-invite")
def resend_admin_user_invite(
    user_id: str,
    request: Request,
    ctx: AuthContext = Depends(
        require_any_permission(("admin_users", "add"), ("admin_users", "edit"))
    ),
    db: Session = Depends(get_db),
) -> dict:
    parsed_id = _parse_uuid(user_id, "admin user ID")
    user = db.scalar(
        select(AdminUser)
        .options(joinedload(AdminUser.role))
        .where(AdminUser.id == parsed_id)
    )
    if user is None:
        raise HTTPException(
            status_code=404,
            detail={"error": "Admin user not found.", "code": "USER_NOT_FOUND"},
        )
    if user.status != "invited":
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Invitations can only be resent to users with 'invited' status.",
                "code": "USER_NOT_INVITED",
            },
        )

    now = utcnow()
    user.invited_at = now
    user.updated_at = now

    setup_url_base = build_admin_frontend_url(request, "/admin/set-password")
    role_name = user.role.role_name if user.role else "Admin"
    delivery, _setup_url = send_admin_invite_email(
        db,
        invited_user=user,
        invited_by=ctx.user,
        role_name=role_name,
        setup_url_base=setup_url_base,
    )

    record_audit_log(
        db,
        action="ADMIN_USER_INVITE_RESENT",
        status="success" if delivery.sent else "warning",
        admin_user_id=ctx.user.id,
        description=(
            f"Resent invitation email to {user.email}."
            if delivery.sent
            else f"Resend invitation attempted for {user.email}, but delivery failed: {delivery.reason}."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()

    return {
        "user": serialize_admin_user(user),
        "emailSent": delivery.sent,
        "emailError": None if delivery.sent else delivery.reason,
        "message": (
            f"Invitation email resent to {user.email}."
            if delivery.sent
            else f"Invite token regenerated, but email delivery failed ({delivery.reason})."
        ),
    }


@router.patch("/{user_id}/role")
def block_role_modification(
    user_id: str,
    payload: RoleUpdateAttempt,
    ctx: AuthContext = Depends(require_permission("admin_users", "edit")),
    db: Session = Depends(get_db),
) -> None:
    """
    Strictly enforce Super Admin role immutability:
    - Users cannot modify their own role.
    - Role ID 1 (superadmin) can never be reassigned or granted to another user.
    """
    if str(ctx.user.id) == user_id:
        reason = "Self role modification is strictly prohibited."
    elif payload.roleId == 1:
        reason = "Role ID 1 (superadmin) is reserved and cannot be assigned to another user."
    else:
        reason = "Use PUT /api/admin-users/{user_id} to update a custom role assignment."

    record_audit_log(
        db,
        action="UNAUTHORIZED_ACCESS",
        status="warning",
        admin_user_id=ctx.user.id,
        description=f"Blocked role modification attempt on user {user_id} -> role_id={payload.roleId}: {reason}",
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    raise HTTPException(
        status_code=403,
        detail={"error": reason, "code": "ROLE_MODIFICATION_FORBIDDEN"},
    )
