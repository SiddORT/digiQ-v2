"""
End-to-end backend tests for DigiQ Clinic Portal Authentication.

Covers:
1. Clinic login via mobile number (10-digit, +91, spaced) and email (case-insensitive)
2. Argon2id password verification & current-clinic session endpoint (/api/clinic-auth/me)
3. CSRF-protected logout (/api/clinic-auth/logout) and session revocation
4. Invalid credentials (unknown account, wrong password) returning 401
5. Temporary account lockout (423) after repeated failed attempts
6. Suspended / pending clinic account rejection (403)
7. Sliding-window rate limiting returning 429 with Retry-After header
"""

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import ClinicRegistration, ClinicSession  # noqa: E402
from app.security import clinic_login_rate_limiter, hash_password  # noqa: E402

TEST_PHONE_PREFIX = "+9199997"
STRONG_PW = "ClinicPortal#2026!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
        clinic_ids = [
            row[0]
            for row in db.query(ClinicRegistration.id)
            .filter(ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%"))
            .all()
        ]
        if clinic_ids:
            db.execute(delete(ClinicSession).where(ClinicSession.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id.in_(clinic_ids)))
            db.commit()
    finally:
        db.close()


def _seed_clinic(
    *,
    phone: str = "+919999700001",
    email: str | None = "desk@test-clinic-auth.digiq.in",
    clinic_name: str = "Apex Heart Care",
    slug: str = "apex-heart-care-auth-test",
    clinic_type: str = "individual",
    status: str = "active",
    password: str = STRONG_PW,
) -> ClinicRegistration:
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=clinic_name,
            slug=slug,
            clinic_type=clinic_type,
            password_hash=hash_password(password),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="12 MG Road",
            status=status,
        )
        db.add(clinic)
        db.commit()
        db.refresh(clinic)
        return clinic
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state():
    clinic_login_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()
    clinic_login_rate_limiter.reset()


def test_clinic_login_with_mobile_me_and_logout():
    _seed_clinic(phone="+919999700001", email="care@test-clinic-auth.digiq.in")
    client = TestClient(app)

    # Unauthenticated /me returns 401
    assert client.get("/api/clinic-auth/me").status_code == 401

    # Login with 10-digit mobile number (without +91)
    res = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "9999700001", "password": STRONG_PW, "rememberMe": True},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["clinic"]["clinicName"] == "Apex Heart Care"
    assert body["clinic"]["phone"] == "+919999700001"
    assert body["clinic"]["lastLoginAt"] is not None
    assert body["csrfToken"]
    assert settings.clinic_session_cookie_name in res.cookies
    assert settings.clinic_csrf_cookie_name in res.cookies

    # /me returns the authenticated clinic
    me = client.get("/api/clinic-auth/me")
    assert me.status_code == 200
    me_body = me.json()
    assert me_body["clinic"]["slug"] == "apex-heart-care-auth-test"
    assert me_body["currentSessionId"] == body["sessionId"]

    # Logout without CSRF header is rejected with 403
    bad_logout = client.post("/api/clinic-auth/logout")
    assert bad_logout.status_code == 403
    assert bad_logout.json()["code"] == "CSRF_INVALID"

    # Logout with valid CSRF header succeeds and revokes session
    logout = client.post(
        "/api/clinic-auth/logout",
        headers={"X-CSRF-Token": body["csrfToken"]},
    )
    assert logout.status_code == 200
    assert logout.json()["revokedSessionId"] == body["sessionId"]

    # Subsequent /me is rejected
    assert client.get("/api/clinic-auth/me").status_code == 401


def test_clinic_login_with_email_case_insensitive():
    _seed_clinic(phone="+919999700002", email="admin@test-clinic-auth.digiq.in", slug="email-clinic-test")
    client = TestClient(app)

    res = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "  ADMIN@Test-Clinic-Auth.Digiq.in  ", "password": STRONG_PW},
    )
    assert res.status_code == 200
    assert res.json()["clinic"]["slug"] == "email-clinic-test"


def test_invalid_credentials_and_lockout():
    _seed_clinic(phone="+919999700003", email="lock@test-clinic-auth.digiq.in", slug="lock-clinic-test")
    client = TestClient(app)

    # Unknown identifier returns 401
    unknown = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "unknown@test-clinic-auth.digiq.in", "password": STRONG_PW},
    )
    assert unknown.status_code == 401
    assert unknown.json()["code"] == "INVALID_CREDENTIALS"

    # Wrong password up to max_failed_attempts - 1 returns 401, then 423 lockout
    for i in range(settings.max_failed_attempts - 1):
        clinic_login_rate_limiter.reset()
        r = client.post(
            "/api/clinic-auth/login",
            json={"identifier": "+91 99997 00003", "password": f"WrongPass#{i}!"},
        )
        assert r.status_code == 401
        assert r.json()["code"] == "INVALID_CREDENTIALS"

    clinic_login_rate_limiter.reset()
    locked = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999700003", "password": "WrongFinalPassword!"},
    )
    assert locked.status_code == 423
    assert locked.json()["code"] == "ACCOUNT_LOCKED"
    assert locked.json()["lockedUntil"] is not None

    # Even correct password is blocked while locked
    clinic_login_rate_limiter.reset()
    still_locked = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999700003", "password": STRONG_PW},
    )
    assert still_locked.status_code == 423
    assert still_locked.json()["code"] == "ACCOUNT_LOCKED"


def test_suspended_and_pending_clinics_rejected():
    _seed_clinic(
        phone="+919999700004",
        email="suspended@test-clinic-auth.digiq.in",
        slug="suspended-clinic-test",
        status="suspended",
    )
    _seed_clinic(
        phone="+919999700005",
        email="pending@test-clinic-auth.digiq.in",
        slug="pending-clinic-test",
        status="pending",
    )
    client = TestClient(app)

    r1 = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "suspended@test-clinic-auth.digiq.in", "password": STRONG_PW},
    )
    assert r1.status_code == 403
    assert r1.json()["code"] == "CLINIC_SUSPENDED"

    r2 = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "pending@test-clinic-auth.digiq.in", "password": STRONG_PW},
    )
    assert r2.status_code == 403
    assert r2.json()["code"] == "CLINIC_INACTIVE"


def test_clinic_login_rate_limiting():
    client = TestClient(app)
    for _ in range(settings.rate_limit_per_minute):
        r = client.post(
            "/api/clinic-auth/login",
            json={"identifier": "ratelimit@test-clinic-auth.digiq.in", "password": "wrong"},
        )
        assert r.status_code == 401

    limited = client.post(
        "/api/clinic-auth/login",
        json={"identifier": "ratelimit@test-clinic-auth.digiq.in", "password": "wrong"},
    )
    assert limited.status_code == 429
    body = limited.json()
    assert body["code"] == "RATE_LIMITED"
    assert body["retryAfterSeconds"] >= 1
    assert "Retry-After" in limited.headers
