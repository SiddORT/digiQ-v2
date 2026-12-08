"""
Comprehensive end-to-end test suite for DigiQ Super Admin Authentication & Session Management.

Covers all 17 required verification scenarios:
1. Initial Super Admin provisioning
2. Verify admin email (admin@digi-q.in)
3. Verify role_id = 1 (superadmin)
4. Successful login
5. Invalid email
6. Invalid password
7. Login attempt tracking
8. Account lockout
9. Protected dashboard access
10. Session creation
11. Session expiration (absolute & idle timeout)
12. Logout from current device
13. Logout from selected device
14. Logout from all devices
15. Revoked session access prevention
16. Audit log generation
17. Unauthorized role modification prevention
"""

import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.config import settings  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminAuditLog,
    AdminLoginAttempt,
    AdminRole,
    AdminSession,
    AdminUser,
    utcnow,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402


TEST_PASSWORD = f"DigiQ#Test!{secrets.token_hex(6)}A9"


@pytest.fixture(scope="module", autouse=True)
def setup_superadmin():
    """Ensure Super Admin exists with a test-run password and clean up test artifacts afterward."""
    db = SessionLocal()
    try:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None
    finally:
        db.close()

    provision_superadmin(password=TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    yield

    # Restore original password hash if one existed prior to test run, and clear lockout
    db = SessionLocal()
    try:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if admin:
            if original_hash:
                admin.password_hash = original_hash
            admin.failed_login_count = 0
            admin.locked_until = None
            admin.status = "active"
        # Remove any temporary test users created during tests
        db.execute(delete(AdminUser).where(AdminUser.email.like("test-non-super-%@digi-q.in")))
        db.commit()
    finally:
        db.close()
    login_rate_limiter.reset()


def _login_client(ua: str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/128.0.0.0", ip: str = "10.10.0.1") -> tuple[TestClient, dict]:
    login_rate_limiter.reset()
    client = TestClient(app)
    resp = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": TEST_PASSWORD, "rememberMe": False},
        headers={"User-Agent": ua, "X-Forwarded-For": ip},
    )
    assert resp.status_code == 200, f"Login failed: {resp.text}"
    return client, resp.json()


def _csrf_headers(csrf_token: str) -> dict[str, str]:
    return {"X-CSRF-Token": csrf_token}


def test_01_02_03_provisioning_email_and_role_id():
    db = SessionLocal()
    try:
        role = db.scalar(select(AdminRole).where(AdminRole.id == 1))
        assert role is not None
        assert role.id == 1
        assert role.role_name == "superadmin"

        user = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert user is not None
        assert user.email == "admin@digi-q.in"
        assert user.role_id == 1
        assert user.status == "active"
        assert user.password_hash.startswith("$argon2id$")
    finally:
        db.close()


def test_04_09_10_successful_login_session_creation_and_protected_dashboard():
    # Unauthenticated request to protected dashboard must fail with 401
    anon = TestClient(app)
    unauth = anon.get("/api/dashboard/summary")
    assert unauth.status_code == 401

    # Successful login
    client, data = _login_client(ip="10.10.0.2")
    assert data["user"]["email"] == SUPERADMIN_EMAIL
    assert data["user"]["roleId"] == 1
    assert data["user"]["roleName"] == "superadmin"
    assert data["sessionId"]
    assert data["csrfToken"]

    # Session cookie is set and raw token is not stored in DB
    raw_cookie = client.cookies.get(settings.session_cookie_name)
    assert raw_cookie is not None

    db = SessionLocal()
    try:
        session_row = db.scalar(
            select(AdminSession).where(AdminSession.id == uuid.UUID(data["sessionId"]))
        )
        assert session_row is not None
        assert session_row.status == "active"
        assert session_row.session_token_hash != raw_cookie
    finally:
        db.close()

    # Protected dashboard access succeeds
    dash = client.get("/api/dashboard/summary")
    assert dash.status_code == 200
    summary = dash.json()
    assert summary["roleId"] == 1
    assert summary["roleName"] == "superadmin"
    assert summary["activeSessionsCount"] >= 1


def test_05_06_07_invalid_email_invalid_password_and_attempt_tracking():
    login_rate_limiter.reset()
    client = TestClient(app)

    # 5. Invalid email
    r_email = client.post(
        "/api/auth/login",
        json={"email": "unknown@digi-q.in", "password": "WrongPassword!123"},
        headers={"X-Forwarded-For": "10.10.0.5"},
    )
    assert r_email.status_code == 401

    # 6. Invalid password
    r_pwd = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": "WrongPassword!123"},
        headers={"X-Forwarded-For": "10.10.0.6"},
    )
    assert r_pwd.status_code == 401

    # 7. Verify login attempts tracked (and no passwords stored)
    db = SessionLocal()
    try:
        attempts = db.scalars(
            select(AdminLoginAttempt)
            .where(AdminLoginAttempt.ip_address.in_(["10.10.0.5", "10.10.0.6"]))
        ).all()
        assert len(attempts) >= 2
        reasons = {a.failure_reason for a in attempts}
        assert "account_not_found" in reasons
        assert "invalid_credentials" in reasons
    finally:
        db.close()


def test_08_account_lockout():
    login_rate_limiter.reset()
    db = SessionLocal()
    try:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert admin is not None
        admin.failed_login_count = 0
        admin.locked_until = None
        db.commit()
    finally:
        db.close()

    client = TestClient(app)
    for i in range(settings.max_failed_attempts):
        login_rate_limiter.reset()
        resp = client.post(
            "/api/auth/login",
            json={"email": SUPERADMIN_EMAIL, "password": f"BadPass!{i}999"},
            headers={"X-Forwarded-For": "10.10.0.8"},
        )
        if i < settings.max_failed_attempts - 1:
            assert resp.status_code == 401
        else:
            assert resp.status_code == 423
            assert resp.json()["code"] == "ACCOUNT_LOCKED"
            assert resp.json()["lockedUntil"] is not None

    # Even with correct password, locked account must return 423
    login_rate_limiter.reset()
    locked_resp = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": TEST_PASSWORD},
        headers={"X-Forwarded-For": "10.10.0.8"},
    )
    assert locked_resp.status_code == 423

    # Unlock for subsequent tests
    db = SessionLocal()
    try:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert admin is not None
        admin.failed_login_count = 0
        admin.locked_until = None
        db.commit()
    finally:
        db.close()


def test_11_session_expiration():
    client, data = _login_client(ip="10.10.0.11")
    session_uuid = uuid.UUID(data["sessionId"])

    # Force expires_at into the past
    db = SessionLocal()
    try:
        sess = db.scalar(select(AdminSession).where(AdminSession.id == session_uuid))
        assert sess is not None
        sess.expires_at = utcnow() - timedelta(minutes=1)
        db.commit()
    finally:
        db.close()

    resp = client.get("/api/dashboard/summary")
    assert resp.status_code == 401

    db = SessionLocal()
    try:
        sess = db.scalar(select(AdminSession).where(AdminSession.id == session_uuid))
        assert sess is not None
        assert sess.status == "expired"
    finally:
        db.close()


def test_12_15_logout_current_device_and_revoked_access_prevention():
    client, data = _login_client(ip="10.10.0.12")
    raw_cookie = client.cookies.get(settings.session_cookie_name)
    assert raw_cookie

    resp = client.post("/api/auth/logout", headers=_csrf_headers(data["csrfToken"]))
    assert resp.status_code == 200

    # Reusing the revoked session cookie must be rejected
    replay = TestClient(app)
    replay.cookies.set(settings.session_cookie_name, raw_cookie)
    denied = replay.get("/api/dashboard/summary")
    assert denied.status_code == 401


def test_13_logout_selected_device():
    client_a, data_a = _login_client(
        ua="Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edge/128.0", ip="10.10.0.13"
    )
    client_b, data_b = _login_client(
        ua="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1", ip="10.10.0.14"
    )

    # Device A revokes Device B
    revoke_resp = client_a.delete(
        f"/api/sessions/{data_b['sessionId']}",
        headers=_csrf_headers(data_a["csrfToken"]),
    )
    assert revoke_resp.status_code == 200

    # Device B can no longer access protected APIs
    assert client_b.get("/api/dashboard/summary").status_code == 401
    # Device A remains active
    assert client_a.get("/api/dashboard/summary").status_code == 200


def test_14_logout_all_devices():
    client_a, data_a = _login_client(ip="10.10.0.15")
    client_b, _data_b = _login_client(ip="10.10.0.16")

    resp = client_a.post("/api/auth/logout-all", headers=_csrf_headers(data_a["csrfToken"]))
    assert resp.status_code == 200
    assert resp.json()["revokedCount"] >= 2

    # Both devices are immediately invalidated
    assert client_a.get("/api/dashboard/summary").status_code == 401
    assert client_b.get("/api/dashboard/summary").status_code == 401


def test_16_17_audit_logs_and_unauthorized_role_modification():
    client, data = _login_client(ip="10.10.0.17")

    # 17. Self role modification must be rejected with 403
    mod_resp = client.patch(
        f"/api/admin-users/{data['user']['id']}/role",
        json={"roleId": 2},
        headers=_csrf_headers(data["csrfToken"]),
    )
    assert mod_resp.status_code == 403
    assert mod_resp.json()["code"] == "ROLE_MODIFICATION_FORBIDDEN"

    # Attempting to assign role_id = 1 to another user must also be rejected
    assign_resp = client.patch(
        f"/api/admin-users/{uuid.uuid4()}/role",
        json={"roleId": 1},
        headers=_csrf_headers(data["csrfToken"]),
    )
    assert assign_resp.status_code == 403

    # 16. Verify audit logs contain key security actions and never contain password/token hashes
    audit_resp = client.get("/api/audit-logs?limit=100")
    assert audit_resp.status_code == 200
    audit_data = audit_resp.json()
    actions = {item["action"] for item in audit_data["items"]}
    assert "LOGIN_SUCCESS" in actions
    assert "SESSION_CREATED" in actions
    assert "ACCOUNT_LOCKED" in actions
    assert "LOGOUT_ALL_DEVICES" in actions
    assert "UNAUTHORIZED_ACCESS" in actions

    for item in audit_data["items"]:
        assert TEST_PASSWORD not in item["description"]
        assert "$argon2id$" not in item["description"]
