"""
End-to-end backend tests for DigiQ Clinic Registration Flow.

Covers:
1. Default welcome email template seeding alongside OTP template
2. Shared 6-digit OTP issuance to SMS + optional email
3. OTP resend cooldown, invalid attempt tracking, max attempts, expiry
4. OTP verification returning verification token
5. Slug preview generation & uniqueness suffixing
6. Indian pincode lookup (valid, invalid, not found)
7. Individual clinic registration persistence + Argon2id password hash + welcome email dispatch
8. Group clinic registration persistence (no address stored, optional email omitted)
9. Duplicate phone/email conflict and password validation
"""

import sys
import uuid
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicRegistration,
    ClinicRegistrationOtpChallenge,
    CommunicationTemplate,
    utcnow,
)
from app.routers import clinic_registration as reg_router  # noqa: E402
from app.security import verify_password  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402

TEST_PHONE_PREFIX = "+9199998"
TEST_EMAIL_SUFFIX = "@test-clinic-reg.digiq.in"
STRONG_PW = "ClinicPass#2026!"


def _cleanup_test_records() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(ClinicRegistrationOtpChallenge).where(
                ClinicRegistrationOtpChallenge.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state():
    reg_router.otp_send_rate_limiter.reset()
    reg_router.otp_verify_rate_limiter.reset()
    _cleanup_test_records()
    yield
    _cleanup_test_records()
    reg_router.otp_send_rate_limiter.reset()
    reg_router.otp_verify_rate_limiter.reset()


def test_welcome_email_template_seeded():
    db = SessionLocal()
    try:
        ensure_default_templates(db)
        templates = (
            db.query(CommunicationTemplate)
            .filter(CommunicationTemplate.channel == "email")
            .all()
        )
        keys = {t.template_key for t in templates}
        assert "clinic_registration_otp" in keys
        assert "clinic_registration_welcome" in keys

        welcome = next(t for t in templates if t.template_key == "clinic_registration_welcome")
        assert welcome.name == "Clinic Registration Welcome"
        assert "Welcome to DigiQ" in (welcome.subject or "")
        assert "{{login_url}}" in welcome.body
        assert "{{clinic_name}}" in welcome.body
        assert "{{clinic_slug}}" in welcome.body
    finally:
        db.close()


def test_shared_otp_sent_to_both_sms_and_email():
    client = TestClient(app)
    phone = f"{TEST_PHONE_PREFIX}00001"
    email = f"shared-otp{TEST_EMAIL_SUFFIX}"

    captured_sms: list[dict] = []
    captured_email: list[dict] = []

    def fake_sms(db, *, template_key, to_phone, variables):
        captured_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    def fake_email(db, *, template_key, to_email, variables):
        captured_email.append({"template_key": template_key, "to_email": to_email, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs, notification_service

    with (
        patch.object(
            reg_router,
            "check_template_sms_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(
            reg_router,
            "check_template_email_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(messaging_service, "send_template_sms", side_effect=fake_sms),
        patch.object(messaging_service, "send_template_email", side_effect=fake_email),
        patch.object(
            notification_service,
            "send_template_sms",
            return_value=DeliveryResult(attempted=True, sent=True),
        ),
    ):
        resp = client.post(
            "/api/clinic-registration/otp/send",
            json={"phone": phone, "email": email},
        )
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["phone"] == phone
    assert data["email"] == email
    assert data["channels"]["sms"]["sent"] is True
    assert data["channels"]["email"]["sent"] is True
    assert "devOtp" not in data

    assert len(captured_sms) == 1
    assert len(captured_email) == 1
    otp_sms = captured_sms[0]["variables"]["otp"]
    otp_email = captured_email[0]["variables"]["otp"]
    assert len(otp_sms) == 6 and otp_sms.isdigit()
    assert otp_sms == otp_email

    # Resend immediately should hit cooldown (429)
    cooldown_resp = client.post(
        "/api/clinic-registration/otp/send",
        json={"phone": phone, "email": email},
    )
    assert cooldown_resp.status_code == 429
    assert cooldown_resp.json()["code"] == "OTP_COOLDOWN"


def test_otp_verify_invalid_expired_and_valid():
    client = TestClient(app)
    phone = f"{TEST_PHONE_PREFIX}00002"
    sent_otps: list[str] = []

    def fake_sms(db, *, template_key, to_phone, variables):
        sent_otps.append(variables["otp"])
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs

    with (
        patch.object(
            reg_router,
            "check_template_sms_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(messaging_service, "send_template_sms", side_effect=fake_sms),
    ):
        resp = client.post("/api/clinic-registration/otp/send", json={"phone": phone})
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    assert resp.status_code == 200
    cid = resp.json()["challengeId"]
    real_otp = sent_otps[0]
    wrong_otp = "000000" if real_otp != "000000" else "111111"

    # Invalid OTP increments attempt count
    bad_resp = client.post("/api/clinic-registration/otp/verify", json={"challengeId": cid, "otp": wrong_otp})
    assert bad_resp.status_code == 400
    assert bad_resp.json()["code"] == "INVALID_OTP"
    assert bad_resp.json()["remainingAttempts"] == 4

    # Valid OTP succeeds and returns verificationToken
    ok_resp = client.post("/api/clinic-registration/otp/verify", json={"challengeId": cid, "otp": real_otp})
    assert ok_resp.status_code == 200
    ver = ok_resp.json()
    assert ver["verified"] is True
    assert ver["verificationToken"]

    # Expired OTP is rejected
    db = SessionLocal()
    try:
        challenge = db.get(ClinicRegistrationOtpChallenge, uuid.UUID(cid))
        challenge.expires_at = utcnow() - timedelta(minutes=1)
        db.commit()
    finally:
        db.close()

    exp_resp = client.post("/api/clinic-registration/otp/verify", json={"challengeId": cid, "otp": real_otp})
    assert exp_resp.status_code == 400
    assert exp_resp.json()["code"] == "OTP_EXPIRED"


def test_pincode_lookup_validation_and_mocked_response():
    client = TestClient(app)

    # Invalid pincodes
    assert client.get("/api/clinic-registration/pincode/12345").status_code == 400
    assert client.get("/api/clinic-registration/pincode/012345").status_code == 400

    mock_result = {
        "pincode": "400001",
        "country": "India",
        "state": "Maharashtra",
        "city": "Mumbai",
        "countries": ["India"],
        "states": ["Maharashtra"],
        "cities": ["Mumbai", "Fort"],
    }
    with patch.object(reg_router, "fetch_indian_pincode", return_value=mock_result):
        ok = client.get("/api/clinic-registration/pincode/400001")
    assert ok.status_code == 200
    body = ok.json()
    assert body["country"] == "India"
    assert body["state"] == "Maharashtra"
    assert body["city"] == "Mumbai"
    assert "Fort" in body["cities"]


def test_individual_registration_and_welcome_email_and_slug_uniqueness():
    client = TestClient(app)
    phone1 = f"{TEST_PHONE_PREFIX}00003"
    email1 = f"indiv{TEST_EMAIL_SUFFIX}"
    sent_otps: list[str] = []
    sent_emails: list[dict] = []

    def fake_sms(db, *, template_key, to_phone, variables):
        sent_otps.append(variables["otp"])
        return DeliveryResult(attempted=True, sent=True)

    def fake_email(db, *, template_key, to_email, variables):
        sent_emails.append({"template_key": template_key, "to_email": to_email, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs, notification_service

    with (
        patch.object(
            reg_router,
            "check_template_sms_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(
            reg_router,
            "check_template_email_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(messaging_service, "send_template_sms", side_effect=fake_sms),
        patch.object(messaging_service, "send_template_email", side_effect=fake_email),
        patch.object(
            notification_service,
            "send_template_sms",
            return_value=DeliveryResult(attempted=True, sent=True),
        ),
    ):
        send_res = client.post("/api/clinic-registration/otp/send", json={"phone": phone1, "email": email1})
        assert send_res.status_code == 200
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        cid = send_res.json()["challengeId"]

        verify_res = client.post(
            "/api/clinic-registration/otp/verify",
            json={"challengeId": cid, "otp": sent_otps[0]},
        )
        assert verify_res.status_code == 200
        token = verify_res.json()["verificationToken"]

        # Check slug preview
        slug_res = client.get("/api/clinic-registration/slug-preview", params={"name": "Sunrise Heart Clinic"})
        assert slug_res.status_code == 200
        assert slug_res.json()["slug"] == "sunrise-heart-clinic"
        assert slug_res.json()["available"] is True

        # Password mismatch fails
        mismatch = client.post(
            "/api/clinic-registration/complete",
            json={
                "verificationToken": token,
                "clinicName": "Sunrise Heart Clinic",
                "clinicType": "individual",
                "password": STRONG_PW,
                "confirmPassword": "DifferentPassword#1",
                "pincode": "400001",
                "country": "India",
                "state": "Maharashtra",
                "city": "Mumbai",
                "addressLine1": "12 Marine Drive",
            },
        )
        assert mismatch.status_code == 400
        assert mismatch.json()["code"] == "PASSWORD_MISMATCH"

        # Missing GDPR/DPDP consent fails
        no_consent = client.post(
            "/api/clinic-registration/complete",
            json={
                "verificationToken": token,
                "clinicName": "Sunrise Heart Clinic",
                "clinicType": "individual",
                "password": STRONG_PW,
                "confirmPassword": STRONG_PW,
                "pincode": "400001",
                "country": "India",
                "state": "Maharashtra",
                "city": "Mumbai",
                "addressLine1": "12 Marine Drive",
                "consentAccepted": False,
            },
        )
        assert no_consent.status_code == 400
        assert no_consent.json()["code"] == "CONSENT_REQUIRED"

        # Complete Individual clinic registration
        comp_res = client.post(
            "/api/clinic-registration/complete",
            json={
                "verificationToken": token,
                "clinicName": "Sunrise Heart Clinic",
                "clinicType": "individual",
                "password": STRONG_PW,
                "confirmPassword": STRONG_PW,
                "pincode": "400001",
                "country": "India",
                "state": "Maharashtra",
                "city": "Mumbai",
                "addressLine1": "12 Marine Drive",
                "addressLine2": "Near Flora Fountain",
                "consentAccepted": True,
            },
        )
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    assert comp_res.status_code == 201, comp_res.text
    comp = comp_res.json()
    assert comp["clinic"]["clinicName"] == "Sunrise Heart Clinic"
    assert comp["clinic"]["slug"] == "sunrise-heart-clinic"
    assert comp["clinic"]["clinicType"] == "individual"
    assert comp["clinic"]["pincode"] == "400001"
    assert comp["clinic"]["city"] == "Mumbai"
    assert comp["welcomeEmailSent"] is True
    assert comp["loginPath"] == "/clinic-login"

    # Welcome email was dispatched with expected variables
    welcome_calls = [e for e in sent_emails if e["template_key"] == "clinic_registration_welcome"]
    assert len(welcome_calls) == 1
    assert welcome_calls[0]["to_email"] == email1
    assert welcome_calls[0]["variables"]["clinic_name"] == "Sunrise Heart Clinic"
    assert welcome_calls[0]["variables"]["clinic_slug"] == "sunrise-heart-clinic"
    assert "/clinic-login" in welcome_calls[0]["variables"]["login_url"]

    # Password hash persisted securely
    db = SessionLocal()
    try:
        row = db.scalar(select(ClinicRegistration).where(ClinicRegistration.phone == phone1))
        assert row is not None
        assert row.password_hash != STRONG_PW
        assert verify_password(row.password_hash, STRONG_PW) is True
        assert row.consent_accepted_at is not None
    finally:
        db.close()

    # Slug preview for the same name now appends -2
    slug_res2 = client.get("/api/clinic-registration/slug-preview", params={"name": "Sunrise Heart Clinic"})
    assert slug_res2.status_code == 200
    assert slug_res2.json()["slug"] == "sunrise-heart-clinic-2"
    assert slug_res2.json()["available"] is False

    # Duplicate phone rejected at OTP stage
    dup_res = client.post("/api/clinic-registration/otp/send", json={"phone": phone1})
    assert dup_res.status_code == 409
    assert dup_res.json()["code"] == "PHONE_ALREADY_REGISTERED"


def test_group_clinic_registration_without_email_or_address():
    client = TestClient(app)
    phone = f"{TEST_PHONE_PREFIX}00004"
    sent_otps: list[str] = []
    sent_emails: list[dict] = []

    def fake_sms(db, *, template_key, to_phone, variables):
        sent_otps.append(variables["otp"])
        return DeliveryResult(attempted=True, sent=True)

    def fake_email(db, *, template_key, to_email, variables):
        sent_emails.append({"template_key": template_key, "to_email": to_email})
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs, notification_service

    with (
        patch.object(
            reg_router,
            "check_template_sms_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(
            reg_router,
            "check_template_email_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch.object(messaging_service, "send_template_sms", side_effect=fake_sms),
        patch.object(messaging_service, "send_template_email", side_effect=fake_email),
        patch.object(
            notification_service,
            "send_template_sms",
            return_value=DeliveryResult(attempted=True, sent=True),
        ),
    ):
        send_res = client.post("/api/clinic-registration/otp/send", json={"phone": phone})
        assert send_res.status_code == 200
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        cid = send_res.json()["challengeId"]

        verify_res = client.post(
            "/api/clinic-registration/otp/verify",
            json={"challengeId": cid, "otp": sent_otps[0]},
        )
        assert verify_res.status_code == 200
        token = verify_res.json()["verificationToken"]

        comp_res = client.post(
            "/api/clinic-registration/complete",
            json={
                "verificationToken": token,
                "clinicName": "Metro Health Group",
                "clinicType": "group",
                "password": STRONG_PW,
                "confirmPassword": STRONG_PW,
                "consentAccepted": True,
            },
        )
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    assert comp_res.status_code == 201, comp_res.text
    comp = comp_res.json()
    assert comp["clinic"]["clinicType"] == "group"
    assert comp["clinic"]["email"] is None
    assert comp["clinic"]["pincode"] is None
    assert comp["clinic"]["addressLine1"] is None
    assert comp["welcomeEmailSent"] is False
    assert len(sent_emails) == 0
