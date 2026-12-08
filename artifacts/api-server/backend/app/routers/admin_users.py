from datetime import timezone
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import asc, select
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.models import AdminRole, AdminUser
from app.schemas import AdminRoleSchema, AdminUserListResponse
from app.services.audit_service import record_audit_log
from app.services.auth_service import serialize_admin_user

router = APIRouter(prefix="/admin-users", tags=["admin"])


class RoleUpdateAttempt(BaseModel):
    roleId: int


@router.get("", response_model=AdminUserListResponse)
def list_admin_users(
    _ctx: AuthContext = Depends(require_superadmin),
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

    return AdminUserListResponse(
        users=[serialize_admin_user(u) for u in users],
        roles=[
            AdminRoleSchema(
                id=r.id,
                roleName=r.role_name,
                description=r.description,
                createdAt=(
                    r.created_at.replace(tzinfo=timezone.utc).isoformat()
                    if r.created_at.tzinfo is None
                    else r.created_at.isoformat()
                ),
            )
            for r in roles
        ],
    )


@router.patch("/{user_id}/role")
def block_role_modification(
    user_id: str,
    payload: RoleUpdateAttempt,
    ctx: AuthContext = Depends(require_superadmin),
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
        reason = "Direct role modification is disabled in this phase."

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
