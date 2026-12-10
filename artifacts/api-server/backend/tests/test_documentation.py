"""Tests for the authenticated Admin API Documentation endpoint."""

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
from app.models import AdminRole, AdminSession, AdminUser  # noqa: E402
from app.security import hash_password, login_rate_limiter  # noqa: E402

SUPERADMIN_PASSWORD = f"DigiQ#Docs!{secrets.token_hex(6)}A9"
STANDARD_ADMIN_PASSWORD = f"DigiQ#Staff!{secrets.token_hex(6)}B8"


@pytest.fixture(scope="module")
def seeded_docs_users():
    db = SessionLocal()
    try:
        existing_sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing_sa.password_hash if existing_sa else None
    finally:
        db.close()

    provision_superadmin(password=SUPERADMIN_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    suffix = secrets.token_hex(4)
    role_id: int | None = None
    staff_id = uuid.uuid4()
    staff_email = f"docs-staff-{suffix}@digi-q.in"

    db = SessionLocal()
    try:
        role = AdminRole(
            role_name=f"DocsViewer_{suffix}",
            description="Custom active role for documentation endpoint test",
            status="active",
            is_system=False,
            clinic_scope_type="all",
        )
        db.add(role)
        db.flush()
        role_id = role.id

        staff_user = AdminUser(
            id=staff_id,
            name=f"Docs Staff {suffix}",
            email=staff_email,
            password_hash=hash_password(STANDARD_ADMIN_PASSWORD),
            role_id=role.id,
            status="active",
        )
        db.add(staff_user)
        db.commit()
    finally:
        db.close()

    yield {"staff_email": staff_email}

    db = SessionLocal()
    try:
        db.execute(delete(AdminSession).where(AdminSession.admin_user_id == staff_id))
        db.execute(delete(AdminUser).where(AdminUser.id == staff_id))
        if role_id is not None:
            db.execute(delete(AdminRole).where(AdminRole.id == role_id))
        if original_hash is not None:
            sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
            if sa is not None:
                sa.password_hash = original_hash
        db.commit()
    finally:
        db.close()


def _login(client: TestClient, email: str, password: str) -> None:
    login_rate_limiter.reset()
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text


def test_documentation_requires_authentication():
    client = TestClient(app)
    resp = client.get("/api/admin/documentation/openapi")
    assert resp.status_code == 401
    body = resp.json()
    assert body.get("code") == "UNAUTHENTICATED"


def test_superadmin_can_fetch_live_openapi_documentation(seeded_docs_users):
    client = TestClient(app)
    _login(client, SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD)

    resp = client.get("/api/admin/documentation/openapi")
    assert resp.status_code == 200, resp.text
    assert "no-store" in resp.headers.get("cache-control", "")

    data = resp.json()
    assert data["generatedAt"]
    meta = data["metadata"]
    assert meta["baseUrl"] == "/api"
    assert meta["version"] == "1.0.0"
    assert len(meta["authentication"]) == 4
    assert meta["csrf"]["headerName"] == "X-CSRF-Token"
    assert len(meta["errorFormat"]["commonCodes"]) >= 5

    summary = data["summary"]
    assert summary["totalPaths"] > 20
    assert summary["totalOperations"] >= summary["totalPaths"]
    assert "documentation" in summary["tagCounts"]

    spec = data["openapi"]
    assert spec["openapi"].startswith("3.")
    assert "/api/admin/documentation/openapi" in spec["paths"]
    assert "/api/auth/login" in spec["paths"]


def test_standard_active_admin_can_fetch_documentation(seeded_docs_users):
    client = TestClient(app)
    _login(client, seeded_docs_users["staff_email"], STANDARD_ADMIN_PASSWORD)

    resp = client.get("/api/admin/documentation/openapi")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["openapi"]["paths"]


def test_documentation_works_when_public_openapi_url_is_disabled(seeded_docs_users, monkeypatch):
    client = TestClient(app)
    _login(client, SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD)

    monkeypatch.setattr(app, "openapi_url", None)
    resp = client.get("/api/admin/documentation/openapi")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["metadata"]["publicDocsEnabled"] is False
    assert data["openapi"]["openapi"].startswith("3.")
    assert "/api/admin/documentation/openapi" in data["openapi"]["paths"]
