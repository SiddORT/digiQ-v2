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

import secrets
import sys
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
    AdminUser,
    ClinicAuthChallenge,
    ClinicRegistration,
    ClinicSession,
    CommunicationTemplate,
)
from app.security import (  # noqa: E402
    clinic_login_rate_limiter,
    clinic_otp_send_rate_limiter,
    clinic_otp_verify_rate_limiter,
    hash_password,
    login_rate_limiter,
)
from app.services import clinic_auth_service, messaging_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402

TEST_PHONE_PREFIX = "+9199997"
STRONG_PW = "ClinicPortal#2026!"
SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"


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
            db.execute(delete(ClinicAuthChallenge).where(ClinicAuthChallenge.clinic_id.in_(clinic_ids)))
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
def clean_state(monkeypatch):
    clinic_login_rate_limiter.reset()
    clinic_otp_send_rate_limiter.reset()
    clinic_otp_verify_rate_limiter.reset()
    login_rate_limiter.reset()

    class _BlockedTransport:
        def __init__(self, *args, **kwargs):
            raise AssertionError("Outbound messaging transport must be isolated in tests")

    monkeypatch.setattr(messaging_service.httpx, "Client", _BlockedTransport)
    monkeypatch.setattr(messaging_service.smtplib, "SMTP", _BlockedTransport)
    monkeypatch.setattr(messaging_service.smtplib, "SMTP_SSL", _BlockedTransport)

    _cleanup()
    yield
    _cleanup()
    clinic_login_rate_limiter.reset()
    clinic_otp_send_rate_limiter.reset()
    clinic_otp_verify_rate_limiter.reset()
    login_rate_limiter.reset()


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


def test_clinic_login_otp_sends_both_sms_and_email(monkeypatch):
    _seed_clinic(
        phone="+919999700010",
        email="clinic.otp@test-clinic-auth.digiq.in",
        clinic_name="Lotus Care Clinic",
        slug="lotus-care-otp-test",
    )

    captured_sms: list[dict] = []
    captured_email: list[dict] = []

    def fake_sms(db, *, template_key: str, to_phone: str, variables: dict):
        captured_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    def fake_email(db, *, template_key: str, to_email: str, variables: dict):
        captured_email.append({"template_key": template_key, "to_email": to_email, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs

    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_sms", fake_sms)
    monkeypatch.setattr(messaging_service, "send_template_email", fake_email)

    client = TestClient(app)
    res = client.post("/api/clinic-auth/otp/send", json={"phone": "9999700010"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    assert len(captured_sms) == 1
    assert len(captured_email) == 1
    assert captured_sms[0]["template_key"] == "clinic_login_otp"
    assert captured_sms[0]["to_phone"] == "+919999700010"
    assert captured_email[0]["template_key"] == "clinic_login_otp"
    assert captured_email[0]["to_email"] == "clinic.otp@test-clinic-auth.digiq.in"
    assert captured_sms[0]["variables"]["otp"] == captured_email[0]["variables"]["otp"]
    assert captured_email[0]["variables"]["clinic_name"] == "Lotus Care Clinic"
    assert captured_email[0]["variables"]["expiry_minutes"] == str(clinic_auth_service.CLINIC_OTP_EXPIRY_MINUTES)

    assert body["phone"] == "+919999700010"
    assert body["maskedEmail"] == "cl•••p@test-clinic-auth.digiq.in"
    assert body["channels"]["sms"] == {"attempted": True, "sent": True, "reason": None}
    assert body["channels"]["email"] == {"attempted": True, "sent": True, "reason": None}
    assert "SMS" in body["message"] and "email" in body["message"]
    assert body["maskedEmail"] in body["message"]
    assert "devOtp" not in body

    # Verify login works with the emailed/SMS'd OTP
    verify_res = client.post(
        "/api/clinic-auth/otp/verify",
        json={"challengeId": body["challengeId"], "otp": captured_email[0]["variables"]["otp"]},
    )
    assert verify_res.status_code == 200, verify_res.text
    assert verify_res.json()["clinic"]["slug"] == "lotus-care-otp-test"


def test_clinic_login_otp_email_only_hides_dev_otp(monkeypatch):
    _seed_clinic(
        phone="+919999700011",
        email="emailonly@test-clinic-auth.digiq.in",
        slug="email-only-otp-test",
    )

    from app.services import messaging_service, notification_jobs

    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(
            ready=False, reason="SMS channel is disabled."
        ),
    )
    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_email",
        lambda db, **kwargs: DeliveryResult(attempted=True, sent=True),
    )

    client = TestClient(app)
    res = client.post("/api/clinic-auth/otp/send", json={"phone": "+919999700011"})
    assert res.status_code == 200, res.text
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    body = res.json()

    assert body["channels"]["sms"]["sent"] is False
    assert body["channels"]["email"]["sent"] is True
    assert "via email" in body["message"]
    assert "devOtp" not in body


def test_clinic_login_otp_missing_email_and_both_failed_fallback(monkeypatch):
    _seed_clinic(
        phone="+919999700012",
        email=None,
        slug="no-email-otp-test",
    )

    email_called = False

    def fake_email(db, **kwargs):
        nonlocal email_called
        email_called = True
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service

    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(
            ready=False, reason="KIT SMS is not configured."
        ),
    )
    monkeypatch.setattr(messaging_service, "send_template_email", fake_email)

    client = TestClient(app)
    res = client.post("/api/clinic-auth/otp/send", json={"phone": "+919999700012"})
    assert res.status_code == 200, res.text
    body = res.json()

    assert email_called is False
    assert body["maskedEmail"] is None
    assert body["channels"]["sms"]["sent"] is False
    assert body["channels"]["email"] == {
        "attempted": False,
        "sent": False,
        "reason": "No email address on file.",
    }
    assert body["message"] == "Login OTP generated for +919999700012."
    assert len(body["devOtp"]) == 6


def test_clinic_login_otp_inactive_email_template_skips_gracefully(monkeypatch):
    _seed_clinic(
        phone="+919999700013",
        email="inactive-tpl@test-clinic-auth.digiq.in",
        slug="inactive-tpl-otp-test",
    )

    from app.services import messaging_service, notification_jobs

    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_sms",
        lambda db, **kwargs: DeliveryResult(attempted=True, sent=True),
    )

    with SessionLocal() as db:
        ensure_default_templates(db)
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "clinic_login_otp",
            )
        )
        assert tpl is not None
        orig_active = tpl.is_active
        tpl.is_active = False
        db.commit()

    try:
        client = TestClient(app)
        res = client.post("/api/clinic-auth/otp/send", json={"phone": "+919999700013"})
        assert res.status_code == 200, res.text
        body = res.json()

        assert body["channels"]["sms"]["sent"] is True
        assert body["channels"]["email"]["attempted"] is False
        assert body["channels"]["email"]["sent"] is False
        assert "not active" in (body["channels"]["email"]["reason"] or "").lower()
        assert "via SMS" in body["message"]
        assert "devOtp" not in body
    finally:
        with SessionLocal() as db:
            tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "email",
                    CommunicationTemplate.template_key == "clinic_login_otp",
                )
            )
            if tpl is not None:
                tpl.is_active = orig_active
                db.commit()


def test_clinic_login_otp_email_template_in_catalog():
    provision_superadmin(password=SUPERADMIN_TEST_PASSWORD)
    with SessionLocal() as db:
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert sa is not None
        sa.password_hash = hash_password(SUPERADMIN_TEST_PASSWORD)
        sa.status = "active"
        sa.failed_login_count = 0
        sa.locked_until = None
        db.commit()

    client = TestClient(app)
    login_res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": SUPERADMIN_TEST_PASSWORD, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})

    res = client.get("/api/communication-templates?channel=email")
    assert res.status_code == 200, res.text
    target = next(
        (item for item in res.json()["items"] if item["templateKey"] == "clinic_login_otp"),
        None,
    )
    assert target is not None
    assert target["isActive"] is True
    assert target["eventAvailable"] is True
    assert target["eventUnavailableReason"] is None
    assert target["variables"] == ["clinic_name", "otp", "expiry_minutes"]
    assert "{{otp}}" in target["body"]
    assert "{{clinic_name}}" in target["body"]
    assert "{{expiry_minutes}}" in target["body"]


def test_clinic_login_otp_requested_by_case_insensitive_email(monkeypatch):
    _seed_clinic(
        phone="+919999700014",
        email="frontdesk.otp@test-clinic-auth.digiq.in",
        clinic_name="Sunrise Care Clinic",
        slug="sunrise-email-otp-test",
    )

    captured_sms: list[dict] = []
    captured_email: list[dict] = []

    def fake_sms(db, *, template_key: str, to_phone: str, variables: dict):
        captured_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    def fake_email(db, *, template_key: str, to_email: str, variables: dict):
        captured_email.append({"template_key": template_key, "to_email": to_email, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs

    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_sms", fake_sms)
    monkeypatch.setattr(messaging_service, "send_template_email", fake_email)

    client = TestClient(app)
    res = client.post(
        "/api/clinic-auth/otp/send",
        json={"identifier": "  FrontDesk.OTP@Test-Clinic-Auth.digiq.in  "},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    assert len(captured_sms) == 1
    assert len(captured_email) == 1
    assert captured_sms[0]["to_phone"] == "+919999700014"
    assert captured_email[0]["to_email"] == "frontdesk.otp@test-clinic-auth.digiq.in"
    assert captured_sms[0]["variables"]["otp"] == captured_email[0]["variables"]["otp"]
    assert body["phone"] == "+919999700014"
    assert body["maskedEmail"] == "fr•••p@test-clinic-auth.digiq.in"
    assert body["channels"]["sms"]["sent"] is True
    assert body["channels"]["email"]["sent"] is True

    verify_res = client.post(
        "/api/clinic-auth/otp/verify",
        json={"challengeId": body["challengeId"], "otp": captured_email[0]["variables"]["otp"]},
    )
    assert verify_res.status_code == 200, verify_res.text
    assert verify_res.json()["clinic"]["slug"] == "sunrise-email-otp-test"


def test_clinic_login_otp_requested_by_phone_identifier_and_validation(monkeypatch):
    _seed_clinic(
        phone="+919999700015",
        email="phoneid.otp@test-clinic-auth.digiq.in",
        slug="phone-id-otp-test",
    )

    from app.services import messaging_service, notification_jobs

    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        clinic_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_sms",
        lambda db, **kwargs: DeliveryResult(attempted=True, sent=True),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_email",
        lambda db, **kwargs: DeliveryResult(attempted=True, sent=True),
    )

    client = TestClient(app)

    # Phone via identifier field
    res = client.post("/api/clinic-auth/otp/send", json={"identifier": "9999700015"})
    assert res.status_code == 200, res.text
    assert res.json()["phone"] == "+919999700015"

    # Unknown email -> 404
    not_found = client.post(
        "/api/clinic-auth/otp/send",
        json={"identifier": "missing@test-clinic-auth.digiq.in"},
    )
    assert not_found.status_code == 404, not_found.text
    assert not_found.json()["code"] == "CLINIC_NOT_FOUND"

    # Malformed email -> 400
    bad_email = client.post(
        "/api/clinic-auth/otp/send",
        json={"identifier": "not-an-email@"},
    )
    assert bad_email.status_code == 400, bad_email.text
    assert bad_email.json()["code"] == "INVALID_EMAIL"

    # Empty payload -> 400 VALIDATION_ERROR
    empty = client.post("/api/clinic-auth/otp/send", json={})
    assert empty.status_code == 400, empty.text
    assert empty.json()["code"] == "VALIDATION_ERROR"

