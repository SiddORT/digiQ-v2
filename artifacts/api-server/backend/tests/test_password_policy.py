"""Boundary tests for the 8-character minimum password policy across validator, schemas, and endpoints."""

import secrets
import sys
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminAuditLog,
    AdminEmailToken,
    AdminRole,
    AdminRolePermission,
    AdminSession,
    AdminUser,
)
from app.schemas import ChangePasswordInput  # noqa: E402
from app.security import hash_password, login_rate_limiter, validate_password_strength  # noqa: E402
from app.services import notification_service  # noqa: E402
from app.services.auth_service import create_admin_email_token  # noqa: E402
from app.services.messaging_service import DeliveryResult  # noqa: E402


def _isolate_transports(monkeypatch):
    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict):
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)


def test_validate_password_strength_length_boundaries():
    # 7-character password with all required character classes must be rejected
    seven_char_errors = validate_password_strength("Ab1!xyz")
    assert seven_char_errors == ["Password must be at least 8 characters long."]

    # 8-character password meeting all complexity rules must be accepted
    assert validate_password_strength("Ab1!wxyz") == []

    # Complexity rules remain enforced for 8-character passwords
    assert any("uppercase" in e for e in validate_password_strength("ab1!wxyz"))
    assert any("lowercase" in e for e in validate_password_strength("AB1!WXYZ"))
    assert any("number" in e for e in validate_password_strength("Abc!wxyz"))
    assert any("special" in e for e in validate_password_strength("Ab12wxyz"))


def test_change_password_schema_min_length():
    with pytest.raises(ValidationError):
        ChangePasswordInput(currentPassword="OldPassword#1", newPassword="Ab1!xyz")

    valid = ChangePasswordInput(currentPassword="OldPassword#1", newPassword="Ab1!wxyz")
    assert valid.newPassword == "Ab1!wxyz"


def test_admin_change_and_reset_password_endpoints_enforce_8_char_minimum(monkeypatch):
    _isolate_transports(monkeypatch)
    login_rate_limiter.reset()

    suffix = secrets.token_hex(4)
    email = f"pw-policy-{suffix}@digi-q.in"
    initial_pw = "InitPass#1"
    eight_char_change_pw = "Chg1!xyz"  # 8 chars, meets all complexity rules
    eight_char_reset_pw = "Rst2@abc"   # 8 chars, meets all complexity rules
    user_id = None
    role_id = None

    try:
        with SessionLocal() as db:
            role = AdminRole(
                role_name=f"pw_policy_role_{suffix}",
                description="Temporary role for password policy boundary tests",
                status="active",
                is_system=False,
                clinic_scope_type="all",
            )
            db.add(role)
            db.flush()
            role_id = role.id

            db.add(
                AdminRolePermission(
                    role_id=role.id,
                    module_key="settings",
                    can_view=True,
                    can_edit=True,
                )
            )
            user = AdminUser(
                name="Password Policy Test Admin",
                email=email,
                password_hash=hash_password(initial_pw),
                role_id=role.id,
                status="active",
            )
            db.add(user)
            db.commit()
            db.refresh(user)
            user_id = user.id

        client = TestClient(app)
        login_res = client.post(
            "/api/auth/login",
            json={"email": email, "password": initial_pw, "rememberMe": False},
        )
        assert login_res.status_code == 200, login_res.text
        csrf_token = login_res.json()["csrfToken"]
        headers = {"X-CSRF-Token": csrf_token}

        # 7-char password rejected at schema level (400 VALIDATION_ERROR)
        res_7 = client.post(
            "/api/auth/change-password",
            json={"currentPassword": initial_pw, "newPassword": "Ab1!xyz"},
            headers=headers,
        )
        assert res_7.status_code == 400, res_7.text
        assert "at least 8 characters" in res_7.json()["error"]

        # 8-char password missing special char rejected by strength validator (400 WEAK_PASSWORD)
        res_weak_8 = client.post(
            "/api/auth/change-password",
            json={"currentPassword": initial_pw, "newPassword": "Ab12wxyz"},
            headers=headers,
        )
        assert res_weak_8.status_code == 400, res_weak_8.text
        assert res_weak_8.json()["code"] == "WEAK_PASSWORD"

        # Valid 8-char password accepted
        res_8 = client.post(
            "/api/auth/change-password",
            json={"currentPassword": initial_pw, "newPassword": eight_char_change_pw},
            headers=headers,
        )
        assert res_8.status_code == 200, res_8.text

        # Can log in with the new 8-char password
        login_rate_limiter.reset()
        relogin = TestClient(app).post(
            "/api/auth/login",
            json={"email": email, "password": eight_char_change_pw, "rememberMe": False},
        )
        assert relogin.status_code == 200, relogin.text

        # Test reset-password token flow with 7-char rejection and 8-char acceptance
        with SessionLocal() as db:
            user = db.scalar(select(AdminUser).where(AdminUser.id == user_id))
            assert user is not None
            _, raw_token = create_admin_email_token(
                db,
                admin_user=user,
                purpose="password_reset",
                expires_delta=timedelta(hours=1),
            )
            db.commit()

        reset_client = TestClient(app)
        res_reset_7 = reset_client.post(
            "/api/auth/reset-password",
            json={
                "token": raw_token,
                "password": "Ab1!xyz",
                "confirmPassword": "Ab1!xyz",
            },
        )
        assert res_reset_7.status_code == 400, res_reset_7.text
        assert "at least 8 characters" in res_reset_7.json()["error"]

        res_reset_8 = reset_client.post(
            "/api/auth/reset-password",
            json={
                "token": raw_token,
                "password": eight_char_reset_pw,
                "confirmPassword": eight_char_reset_pw,
            },
        )
        assert res_reset_8.status_code == 200, res_reset_8.text

        login_rate_limiter.reset()
        relogin_reset = TestClient(app).post(
            "/api/auth/login",
            json={"email": email, "password": eight_char_reset_pw, "rememberMe": False},
        )
        assert relogin_reset.status_code == 200, relogin_reset.text
    finally:
        with SessionLocal() as db:
            if user_id is not None:
                db.execute(delete(AdminEmailToken).where(AdminEmailToken.admin_user_id == user_id))
                db.execute(delete(AdminSession).where(AdminSession.admin_user_id == user_id))
                db.execute(delete(AdminAuditLog).where(AdminAuditLog.admin_user_id == user_id))
                db.execute(delete(AdminUser).where(AdminUser.id == user_id))
            if role_id is not None:
                db.execute(delete(AdminRolePermission).where(AdminRolePermission.role_id == role_id))
                db.execute(delete(AdminRole).where(AdminRole.id == role_id))
            db.commit()
        login_rate_limiter.reset()
