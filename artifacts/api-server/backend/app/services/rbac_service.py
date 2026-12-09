import json
import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AdminRole, AdminRoleClinic, AdminRolePermission, AdminUser, ClinicRegistration

ACTION_KEYS = ("view", "add", "edit", "status", "download")

PERMISSION_MODULES: list[dict[str, Any]] = [
    {
        "key": "dashboard",
        "label": "Dashboard",
        "group": "operations",
        "route": "/dashboard",
        "actions": ["view"],
    },
    {
        "key": "clinics",
        "label": "Clinics",
        "group": "operations",
        "route": "/clinics",
        "actions": ["view", "add", "edit", "status", "download"],
    },
    {
        "key": "doctors",
        "label": "Doctors",
        "group": "operations",
        "route": "/doctors",
        "actions": ["view", "add", "edit", "status", "download"],
    },
    {
        "key": "specializations",
        "label": "Specializations",
        "group": "operations",
        "route": "/specializations",
        "actions": ["view", "add", "edit", "status"],
    },
    {
        "key": "support_tickets",
        "label": "Support Tickets",
        "group": "operations",
        "route": "/support-tickets",
        "actions": ["view", "edit", "status"],
    },
    {
        "key": "email_templates",
        "label": "Email Templates",
        "group": "communications",
        "route": "/email-templates",
        "actions": ["view", "edit", "status"],
    },
    {
        "key": "sms_templates",
        "label": "SMS Templates",
        "group": "communications",
        "route": "/sms-templates",
        "actions": ["view", "edit", "status"],
    },
    {
        "key": "communication_settings",
        "label": "Communication Settings",
        "group": "communications",
        "route": "/communication-settings",
        "actions": ["view", "edit"],
    },
    {
        "key": "communication_logs",
        "label": "Communication Logs",
        "group": "communications",
        "route": "/communication-logs",
        "actions": ["view", "download"],
    },
    {
        "key": "notifications",
        "label": "Notifications",
        "group": "communications",
        "route": "/notifications",
        "actions": ["view", "edit"],
    },
    {
        "key": "audit_logs",
        "label": "Audit Logs",
        "group": "governance",
        "route": "/audit-logs",
        "actions": ["view", "download"],
    },
    {
        "key": "sessions",
        "label": "Active Sessions",
        "group": "governance",
        "route": "/sessions",
        "actions": ["view", "status"],
    },
    {
        "key": "admin_users",
        "label": "Admin Users",
        "group": "governance",
        "route": "/admin-users",
        "actions": ["view", "add", "edit", "status"],
    },
    {
        "key": "role_master",
        "label": "Role Master",
        "group": "governance",
        "route": "/admin-users",
        "actions": ["view", "add", "edit", "status"],
    },
    {
        "key": "reports_analytics",
        "label": "Reports & Analytics",
        "group": "governance",
        "route": "/reports-analytics",
        "actions": ["view", "download"],
    },
    {
        "key": "settings",
        "label": "Settings",
        "group": "governance",
        "route": "/settings",
        "actions": ["view", "edit"],
    },
]

PERMISSION_MODULE_MAP: dict[str, dict[str, Any]] = {
    m["key"]: m for m in PERMISSION_MODULES
}


def is_superadmin(user: AdminUser) -> bool:
    return (
        user.role_id == 1
        and user.role is not None
        and user.role.role_name == "superadmin"
    )


def _empty_module_perms() -> dict[str, bool]:
    return {a: False for a in ACTION_KEYS}


def full_superadmin_permissions() -> dict[str, dict[str, bool]]:
    result: dict[str, dict[str, bool]] = {}
    for mod in PERMISSION_MODULES:
        applicable = set(mod["actions"])
        result[mod["key"]] = {a: (a in applicable) for a in ACTION_KEYS}
    return result


def resolve_role_permissions(db: Session, role: AdminRole) -> dict[str, dict[str, bool]]:
    if role.id == 1 or role.is_system and role.role_name == "superadmin":
        return full_superadmin_permissions()

    rows = db.scalars(
        select(AdminRolePermission).where(AdminRolePermission.role_id == role.id)
    ).all()
    by_module = {r.module_key: r for r in rows}

    result: dict[str, dict[str, bool]] = {}
    for mod in PERMISSION_MODULES:
        key = mod["key"]
        applicable = set(mod["actions"])
        row = by_module.get(key)
        if row is None:
            result[key] = _empty_module_perms()
        else:
            perms = {
                "view": bool(row.can_view) and ("view" in applicable),
                "add": bool(row.can_add) and ("add" in applicable),
                "edit": bool(row.can_edit) and ("edit" in applicable),
                "status": bool(row.can_status) and ("status" in applicable),
                "download": bool(row.can_download) and ("download" in applicable),
            }
            if any(perms[a] for a in ("add", "edit", "status", "download")):
                perms["view"] = True
            result[key] = perms
    return result


def resolve_user_permissions(db: Session, user: AdminUser) -> dict[str, dict[str, bool]]:
    if is_superadmin(user):
        return full_superadmin_permissions()
    if user.role is None or user.role.status != "active":
        return {m["key"]: _empty_module_perms() for m in PERMISSION_MODULES}
    return resolve_role_permissions(db, user.role)


def has_permission(
    permissions: dict[str, dict[str, bool]],
    module_key: str,
    action: str,
) -> bool:
    return bool(permissions.get(module_key, {}).get(action, False))


def parse_scope_values(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(v).strip() for v in parsed if str(v).strip()]
    except Exception:
        pass
    return []


def resolve_role_clinic_scope(db: Session, role: AdminRole) -> dict[str, Any]:
    if role.id == 1 or role.clinic_scope_type == "all":
        return {
            "scopeType": "all",
            "values": [],
            "clinicIds": [],
        }
    if role.clinic_scope_type in ("pincode", "city"):
        return {
            "scopeType": role.clinic_scope_type,
            "values": parse_scope_values(role.clinic_scope_values_json),
            "clinicIds": [],
        }
    # custom
    clinic_rows = db.scalars(
        select(AdminRoleClinic.clinic_id).where(AdminRoleClinic.role_id == role.id)
    ).all()
    return {
        "scopeType": "custom",
        "values": [],
        "clinicIds": [str(cid) for cid in clinic_rows],
    }


def get_scoped_clinic_ids(db: Session, user: AdminUser) -> set[uuid.UUID] | None:
    """
    Returns None when the user has unrestricted access to all clinics (Super Admin or scopeType == 'all').
    Otherwise returns the exact set of ClinicRegistration UUIDs accessible to the user's role.
    Note: group clinics are always matched at the ClinicRegistration level so entire groups are included together.
    """
    if is_superadmin(user):
        return None
    role = user.role
    if role is None:
        return set()
    if role.clinic_scope_type == "all":
        return None

    if role.clinic_scope_type == "custom":
        rows = db.scalars(
            select(AdminRoleClinic.clinic_id).where(AdminRoleClinic.role_id == role.id)
        ).all()
        return set(rows)

    values = [v.lower() for v in parse_scope_values(role.clinic_scope_values_json)]
    if not values:
        return set()

    if role.clinic_scope_type == "pincode":
        rows = db.scalars(
            select(ClinicRegistration.id).where(
                ClinicRegistration.pincode.is_not(None),
                func.lower(func.trim(ClinicRegistration.pincode)).in_(values),
            )
        ).all()
        return set(rows)

    if role.clinic_scope_type == "city":
        rows = db.scalars(
            select(ClinicRegistration.id).where(
                ClinicRegistration.city.is_not(None),
                func.lower(func.trim(ClinicRegistration.city)).in_(values),
            )
        ).all()
        return set(rows)

    return set()


def is_clinic_in_scope(
    db: Session, user: AdminUser, clinic_id: uuid.UUID | None
) -> bool:
    scoped = get_scoped_clinic_ids(db, user)
    if scoped is None:
        return True
    if clinic_id is None:
        return False
    return clinic_id in scoped
