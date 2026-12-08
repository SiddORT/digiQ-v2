"""
End-to-end backend tests for Super Admin Clinic Management (/api/clinics).

Covers:
1. Unauthenticated access rejected with 401
2. Listing clinics with summary counts and never exposing password_hash
3. Filtering by clinicType (individual/group), status (active/pending/suspended), and search
4. Fetching single clinic details (valid, invalid UUID, not found)
5. Updating clinic status with CSRF enforcement and Super Admin audit log recording
"""

import secrets
import sys
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AdminAuditLog, AdminUser, ClinicRegistration  # noqa: E402
from app.security import hash_password, login_rate_limiter  # noqa: E402

TEST_PASSWORD = f"DigiQ#Clinics!{secrets.token_hex(6)}A9"
TEST_PHONE_PREFIX = "+9199997"
TEST_EMAIL_SUFFIX = "@test-superadmin-clinics.digiq.in"


@pytest.fixture(scope="module", autouse=True)
def setup_superadmin():
    db = SessionLocal()
    try:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None
    finally:
        db.close()

    provision_superadmin(password=TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    yield

    db = SessionLocal()
    try:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if admin:
            if original_hash:
                admin.password_hash = original_hash
            admin.failed_login_count = 0
            admin.locked_until = None
            admin.status = "active"
        db.commit()
    finally:
        db.close()
    login_rate_limiter.reset()


def _cleanup_test_clinics() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.action == "CLINIC_STATUS_UPDATED",
                AdminAuditLog.description.like("%test-sa-clinic-%"),
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_clinics():
    _cleanup_test_clinics()
    yield
    _cleanup_test_clinics()


def _login_superadmin() -> tuple[TestClient, str]:
    login_rate_limiter.reset()
    client = TestClient(app)
    resp = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": TEST_PASSWORD, "rememberMe": False},
        headers={"User-Agent": "Mozilla/5.0 Chrome/128.0.0.0", "X-Forwarded-For": "10.20.0.1"},
    )
    assert resp.status_code == 200, f"Login failed: {resp.text}"
    csrf_token = client.cookies.get("digiq_csrf_token")
    assert csrf_token
    return client, csrf_token


def _seed_sample_clinics() -> list[ClinicRegistration]:
    db = SessionLocal()
    try:
        pw_hash = hash_password("ClinicPass#2026!")
        c1 = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email=f"alpha{TEST_EMAIL_SUFFIX}",
            clinic_name="Alpha Heart Clinic",
            slug="test-sa-clinic-alpha-heart",
            clinic_type="individual",
            password_hash=pw_hash,
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="12 MG Road",
            status="active",
        )
        c2 = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00002",
            email=None,
            clinic_name="Metro Health Group",
            slug="test-sa-clinic-metro-group",
            clinic_type="group",
            password_hash=pw_hash,
            status="pending",
        )
        c3 = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00003",
            email=f"zenith{TEST_EMAIL_SUFFIX}",
            clinic_name="Zenith Dental Studio",
            slug="test-sa-clinic-zenith-dental",
            clinic_type="individual",
            password_hash=pw_hash,
            pincode="400001",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="44 Marine Drive",
            status="suspended",
        )
        db.add_all([c1, c2, c3])
        db.commit()
        for c in (c1, c2, c3):
            db.refresh(c)
        return [c1, c2, c3]
    finally:
        db.close()


def test_clinics_endpoints_require_superadmin_auth():
    client = TestClient(app)
    assert client.get("/api/clinics").status_code == 401
    assert client.get(f"/api/clinics/{uuid.uuid4()}").status_code == 401
    assert (
        client.patch(
            f"/api/clinics/{uuid.uuid4()}/status",
            json={"status": "suspended"},
        ).status_code
        == 401
    )


def test_list_search_and_filter_clinics():
    seeded = _seed_sample_clinics()
    client, _ = _login_superadmin()

    resp = client.get("/api/clinics", params={"search": "test-sa-clinic-"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 3
    assert len(body["items"]) == 3
    for item in body["items"]:
        assert "password_hash" not in item
        assert "passwordHash" not in item

    # Filter by group type
    resp_group = client.get(
        "/api/clinics",
        params={"search": "test-sa-clinic-", "clinicType": "group"},
    )
    assert resp_group.status_code == 200
    assert resp_group.json()["total"] == 1
    assert resp_group.json()["items"][0]["slug"] == "test-sa-clinic-metro-group"

    # Filter by status=suspended
    resp_susp = client.get(
        "/api/clinics",
        params={"search": "test-sa-clinic-", "status": "suspended"},
    )
    assert resp_susp.status_code == 200
    assert resp_susp.json()["total"] == 1
    assert resp_susp.json()["items"][0]["slug"] == "test-sa-clinic-zenith-dental"

    # Search by city
    resp_city = client.get("/api/clinics", params={"search": "Bengaluru"})
    assert resp_city.status_code == 200
    slugs = [i["slug"] for i in resp_city.json()["items"]]
    assert "test-sa-clinic-alpha-heart" in slugs

    # Single clinic detail
    detail_resp = client.get(f"/api/clinics/{seeded[0].id}")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["clinic"]["clinicName"] == "Alpha Heart Clinic"
    assert detail_resp.json()["clinic"]["city"] == "Bengaluru"

    # Invalid UUID and not found
    assert client.get("/api/clinics/not-a-uuid").status_code == 400
    assert client.get(f"/api/clinics/{uuid.uuid4()}").status_code == 404


def test_update_clinic_status_enforces_csrf_and_writes_audit_log():
    seeded = _seed_sample_clinics()
    target = seeded[0]
    client, csrf = _login_superadmin()

    # Missing CSRF header should fail with 403
    no_csrf = client.patch(
        f"/api/clinics/{target.id}/status",
        json={"status": "suspended", "reason": "Missing CSRF test"},
    )
    assert no_csrf.status_code == 403

    # Valid status update: active -> suspended
    res = client.patch(
        f"/api/clinics/{target.id}/status",
        json={"status": "suspended", "reason": "Compliance verification required"},
        headers={"X-CSRF-Token": csrf},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["clinic"]["status"] == "suspended"

    # Re-activate: suspended -> active
    res_activate = client.patch(
        f"/api/clinics/{target.id}/status",
        json={"status": "active", "reason": "Documents verified"},
        headers={"X-CSRF-Token": csrf},
    )
    assert res_activate.status_code == 200
    assert res_activate.json()["clinic"]["status"] == "active"

    # Verify DB state and audit logs
    db = SessionLocal()
    try:
        refreshed = db.get(ClinicRegistration, target.id)
        assert refreshed is not None
        assert refreshed.status == "active"

        logs = (
            db.scalars(
                select(AdminAuditLog)
                .where(
                    AdminAuditLog.action == "CLINIC_STATUS_UPDATED",
                    AdminAuditLog.description.like(f"%{target.slug}%"),
                )
                .order_by(AdminAuditLog.created_at.desc())
            )
            .all()
        )
        assert len(logs) == 2
        assert any("Compliance verification required" in l.description for l in logs)
        assert any("Documents verified" in l.description for l in logs)
    finally:
        db.close()
