"""
Backend tests for Doctor Portal Mobile OTP sign-in and `doctor_login_otp` template catalog unlock.
"""

import secrets
import sys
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
    AdminUser,
    CommunicationLog,
    CommunicationTemplate,
    DoctorAccount,
    DoctorAuthChallenge,
    DoctorSession,
    utcnow,
)
from app.security import (  # noqa: E402
    doctor_login_rate_limiter,
    doctor_otp_send_rate_limiter,
    doctor_otp_verify_rate_limiter,
    hash_password,
    login_rate_limiter,
)
from app.services import doctor_auth_service, messaging_service, notification_jobs  # noqa: E402
from app.services.messaging_service import ChannelReadiness, DeliveryResult, ensure_default_templates  # noqa: E402

TEST_PHONE_PREFIX = "+9198887"
STRONG_PW = "DoctorOtpTest#2026!"
SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"


def _cleanup() -> None:
    with SessionLocal() as db:
        acct_ids = [
            row[0]
            for row in db.query(DoctorAccount.id)
            .filter(DoctorAccount.phone.like(f"{TEST_PHONE_PREFIX}%"))
            .all()
        ]
        if acct_ids:
            db.execute(
                delete(DoctorAuthChallenge).where(
                    DoctorAuthChallenge.doctor_account_id.in_(acct_ids)
                )
            )
            db.execute(
                delete(DoctorSession).where(
                    DoctorSession.doctor_account_id.in_(acct_ids)
                )
            )
            db.execute(delete(DoctorAccount).where(DoctorAccount.id.in_(acct_ids)))
        db.execute(
            delete(CommunicationLog).where(
                (CommunicationLog.recipient.like(f"{TEST_PHONE_PREFIX}%"))
                | (CommunicationLog.recipient.like("%@doctor.test.digiq.in"))
            )
        )
        db.commit()


def _seed_doctor(
    phone: str,
    *,
    full_name: str = "Dr. Vikram Rao",
    email: str | None = "__default__",
    status: str = "active",
    locked_until=None,
) -> DoctorAccount:
    now = utcnow()
    resolved_email = (
        f"{phone.replace('+', '')}@doctor.test.digiq.in"
        if email == "__default__"
        else email
    )
    with SessionLocal() as db:
        acct = DoctorAccount(
            phone=phone,
            full_name=full_name,
            email=resolved_email,
            password_hash=hash_password(STRONG_PW) if status == "active" else None,
            status=status,
            phone_verified_at=now if status == "active" else None,
            activated_at=now if status == "active" else None,
            locked_until=locked_until,
        )
        db.add(acct)
        db.commit()
        db.refresh(acct)
        return acct


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    login_rate_limiter.reset()

    # Isolate outbound HTTP / SMTP transports so no real external gateway is ever called.
    class _BlockedHttpClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, *args, **kwargs):
            raise AssertionError("Outbound HTTP SMS gateway must be isolated in tests")

    class _BlockedSmtp:
        def __init__(self, *args, **kwargs):
            raise AssertionError("Outbound SMTP transport must be isolated in tests")

    monkeypatch.setattr(messaging_service.httpx, "Client", _BlockedHttpClient)
    monkeypatch.setattr(messaging_service.smtplib, "SMTP", _BlockedSmtp)
    monkeypatch.setattr(messaging_service.smtplib, "SMTP_SSL", _BlockedSmtp)

    _cleanup()
    yield
    _cleanup()
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    login_rate_limiter.reset()


def test_doctor_login_otp_send_verify_session_and_logging(monkeypatch):
    phone = f"{TEST_PHONE_PREFIX}00001"
    acct = _seed_doctor(phone, full_name="Dr. Meera Nair")

    captured_sms: list[dict] = []
    captured_email: list[dict] = []

    def fake_send_template_sms(db, *, template_key: str, to_phone: str, variables: dict):
        captured_sms.append(
            {"template_key": template_key, "to_phone": to_phone, "variables": dict(variables)}
        )
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_template_email(db, *, template_key: str, to_email: str, variables: dict):
        captured_email.append(
            {"template_key": template_key, "to_email": to_email, "variables": dict(variables)}
        )
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_sms", fake_send_template_sms)
    monkeypatch.setattr(messaging_service, "send_template_email", fake_send_template_email)

    client = TestClient(app)

    # 10-digit Indian phone without +91 should normalize to +919888700001
    send_res = client.post("/api/doctor-auth/otp/send", json={"phone": "98887 00001"})
    assert send_res.status_code == 200, send_res.text
    body = send_res.json()
    assert body["phone"] == phone
    assert body["challengeId"]
    assert body["maskedEmail"] == doctor_auth_service.mask_email(acct.email)
    assert body["resendAfterSeconds"] == doctor_auth_service.DOCTOR_OTP_RESEND_COOLDOWN_SECONDS
    assert body["channels"]["sms"] == {"attempted": True, "sent": True, "reason": None}
    assert body["channels"]["email"] == {"attempted": True, "sent": True, "reason": None}
    assert "SMS" in body["message"] and "email" in body["message"]
    assert body["maskedEmail"] in body["message"]
    assert "devOtp" not in body  # Channels succeeded, so devOtp is not exposed

    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    assert len(captured_sms) == 1
    assert captured_sms[0]["template_key"] == "doctor_login_otp"
    assert captured_sms[0]["to_phone"] == phone
    assert captured_sms[0]["variables"]["doctor_name"] == "Dr. Meera Nair"
    otp_code = captured_sms[0]["variables"]["otp"]
    assert len(otp_code) == 6 and otp_code.isdigit()

    assert len(captured_email) == 1
    assert captured_email[0]["template_key"] == "doctor_login_otp"
    assert captured_email[0]["to_email"] == acct.email
    assert captured_email[0]["variables"]["doctor_name"] == "Dr. Meera Nair"
    assert captured_email[0]["variables"]["otp"] == otp_code
    assert captured_email[0]["variables"]["expiry_minutes"] == str(
        doctor_auth_service.DOCTOR_OTP_EXPIRY_MINUTES
    )

    # Verify Communication Logs recorded for both SMS and email
    with SessionLocal() as db:
        sms_log = db.scalar(
            select(CommunicationLog)
            .where(
                CommunicationLog.recipient == phone,
                CommunicationLog.channel == "sms",
                CommunicationLog.template_key == "doctor_login_otp",
            )
            .order_by(CommunicationLog.created_at.desc())
            .limit(1)
        )
        assert sms_log is not None
        assert sms_log.owner_type == "doctor"
        assert sms_log.status == "sent"
        assert sms_log.provider == "kit_sms"

        email_log = db.scalar(
            select(CommunicationLog)
            .where(
                CommunicationLog.recipient == acct.email,
                CommunicationLog.channel == "email",
                CommunicationLog.template_key == "doctor_login_otp",
            )
            .order_by(CommunicationLog.created_at.desc())
            .limit(1)
        )
        assert email_log is not None
        assert email_log.owner_type == "doctor"
        assert email_log.status == "sent"
        assert email_log.provider == "smtp"

    # Verify OTP -> creates Doctor Portal session and sets cookies
    verify_res = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": body["challengeId"], "otp": otp_code, "rememberMe": True},
    )
    assert verify_res.status_code == 200, verify_res.text
    verify_data = verify_res.json()
    assert verify_data["doctor"]["phone"] == phone
    assert verify_data["sessionId"]
    assert verify_data["csrfToken"]
    assert settings.doctor_session_cookie_name in client.cookies
    assert settings.doctor_csrf_cookie_name in client.cookies

    # Session works on /me
    me_res = client.get("/api/doctor-auth/me")
    assert me_res.status_code == 200, me_res.text
    assert me_res.json()["doctor"]["phone"] == phone

    # Re-using the same OTP fails with OTP_ALREADY_USED
    reuse_res = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": body["challengeId"], "otp": otp_code, "rememberMe": False},
    )
    assert reuse_res.status_code == 400
    assert reuse_res.json()["code"] == "OTP_ALREADY_USED"


def test_doctor_login_otp_email_only_hides_dev_otp(monkeypatch):
    phone = f"{TEST_PHONE_PREFIX}00009"
    acct = _seed_doctor(phone, full_name="Dr. Email Only")

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS channel is disabled."),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_email",
        lambda db, *, template_key, to_email, variables: DeliveryResult(
            attempted=True, sent=True
        ),
    )

    client = TestClient(app)
    send_res = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
    assert send_res.status_code == 200, send_res.text
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    body = send_res.json()

    assert body["channels"]["sms"]["sent"] is False
    assert body["channels"]["email"]["sent"] is True
    assert body["maskedEmail"] == doctor_auth_service.mask_email(acct.email)
    assert "via email" in body["message"]
    assert "devOtp" not in body


def test_doctor_login_otp_missing_email_and_both_failed_fallback(monkeypatch):
    phone = f"{TEST_PHONE_PREFIX}00010"
    _seed_doctor(phone, full_name="Dr. No Email", email=None)

    email_called = False

    def fake_email(db, **kwargs):
        nonlocal email_called
        email_called = True
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS channel is disabled."),
    )
    monkeypatch.setattr(messaging_service, "send_template_email", fake_email)

    client = TestClient(app)
    send_res = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
    assert send_res.status_code == 200, send_res.text
    body = send_res.json()

    assert email_called is False
    assert body["maskedEmail"] is None
    assert body["channels"]["sms"]["sent"] is False
    assert body["channels"]["email"] == {
        "attempted": False,
        "sent": False,
        "reason": "No email address on file.",
    }
    assert "devOtp" in body and len(body["devOtp"]) == 6


def test_doctor_login_otp_dev_fallback_when_both_channels_unsent(monkeypatch):
    phone = f"{TEST_PHONE_PREFIX}00002"
    acct = _seed_doctor(phone, full_name="Dr. Dev Fallback")

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS channel is disabled."),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMTP channel is disabled."),
    )

    client = TestClient(app)
    send_res = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
    assert send_res.status_code == 200, send_res.text
    data = send_res.json()
    assert data["channels"]["sms"]["sent"] is False
    assert data["channels"]["email"]["sent"] is False
    assert "devOtp" in data and len(data["devOtp"]) == 6

    with SessionLocal() as db:
        sms_log = db.scalar(
            select(CommunicationLog).where(
                CommunicationLog.recipient == phone,
                CommunicationLog.channel == "sms",
                CommunicationLog.template_key == "doctor_login_otp",
            )
        )
        assert sms_log is not None
        assert sms_log.status == "queued"

        email_log = db.scalar(
            select(CommunicationLog).where(
                CommunicationLog.recipient == acct.email,
                CommunicationLog.channel == "email",
                CommunicationLog.template_key == "doctor_login_otp",
            )
        )
        assert email_log is not None
        assert email_log.status == "queued"

    verify_res = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": data["challengeId"], "otp": data["devOtp"], "rememberMe": False},
    )
    assert verify_res.status_code == 200, verify_res.text


def test_doctor_login_otp_cooldown_attempts_and_expiry(monkeypatch):
    phone = f"{TEST_PHONE_PREFIX}00003"
    _seed_doctor(phone, full_name="Dr. Cooldown Test")

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS channel is disabled."),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMTP channel is disabled."),
    )

    client = TestClient(app)
    first = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
    assert first.status_code == 200
    first_data = first.json()

    # Immediate resend blocked by cooldown
    second = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
    assert second.status_code == 429
    assert second.json()["code"] == "OTP_COOLDOWN"
    assert second.json()["retryAfterSeconds"] >= 1

    # Wrong OTP increments attempts and does not create session
    wrong_otp = "000000" if first_data["devOtp"] != "000000" else "999999"
    for expected_remaining in (4, 3, 2, 1):
        bad = client.post(
            "/api/doctor-auth/otp/verify",
            json={"challengeId": first_data["challengeId"], "otp": wrong_otp},
        )
        assert bad.status_code == 400
        assert bad.json()["code"] == "INVALID_OTP"
        assert bad.json()["remainingAttempts"] == expected_remaining
        assert settings.doctor_session_cookie_name not in client.cookies

    # 5th wrong OTP hits max attempts
    fifth = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": first_data["challengeId"], "otp": wrong_otp},
    )
    assert fifth.status_code == 429
    assert fifth.json()["code"] == "OTP_MAX_ATTEMPTS"
    assert fifth.json()["remainingAttempts"] == 0

    # Even the correct OTP is now rejected
    after_max = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": first_data["challengeId"], "otp": first_data["devOtp"]},
    )
    assert after_max.status_code == 429
    assert after_max.json()["code"] == "OTP_MAX_ATTEMPTS"
    assert settings.doctor_session_cookie_name not in client.cookies

    # Backdate created_at past cooldown so resend is allowed
    with SessionLocal() as db:
        ch = db.scalar(
            select(DoctorAuthChallenge).where(
                DoctorAuthChallenge.id == first_data["challengeId"]
            )
        )
        assert ch is not None
        ch.created_at = utcnow() - timedelta(seconds=60)
        db.commit()

    third = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
    assert third.status_code == 200
    third_data = third.json()

    # Expire the new challenge
    with SessionLocal() as db:
        ch2 = db.scalar(
            select(DoctorAuthChallenge).where(
                DoctorAuthChallenge.id == third_data["challengeId"]
            )
        )
        assert ch2 is not None
        ch2.expires_at = utcnow() - timedelta(seconds=5)
        db.commit()

    expired = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": third_data["challengeId"], "otp": third_data["devOtp"]},
    )
    assert expired.status_code == 400
    assert expired.json()["code"] == "OTP_EXPIRED"
    assert settings.doctor_session_cookie_name not in client.cookies


def test_doctor_login_otp_rejects_unknown_pending_suspended_and_locked_accounts(monkeypatch):
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS channel is disabled."),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMTP channel is disabled."),
    )

    pending_phone = f"{TEST_PHONE_PREFIX}00004"
    suspended_phone = f"{TEST_PHONE_PREFIX}00005"
    locked_phone = f"{TEST_PHONE_PREFIX}00006"
    unknown_phone = f"{TEST_PHONE_PREFIX}00099"

    _seed_doctor(pending_phone, status="pending")
    _seed_doctor(suspended_phone, status="suspended")
    _seed_doctor(
        locked_phone,
        status="active",
        locked_until=utcnow() + timedelta(minutes=10),
    )

    client = TestClient(app)

    res_unknown = client.post("/api/doctor-auth/otp/send", json={"phone": unknown_phone})
    assert res_unknown.status_code == 404
    assert res_unknown.json()["code"] == "DOCTOR_ACCOUNT_NOT_FOUND"

    res_pending = client.post("/api/doctor-auth/otp/send", json={"phone": pending_phone})
    assert res_pending.status_code == 403
    assert res_pending.json()["code"] == "ACCOUNT_NOT_ACTIVATED"

    res_suspended = client.post("/api/doctor-auth/otp/send", json={"phone": suspended_phone})
    assert res_suspended.status_code == 403
    assert res_suspended.json()["code"] == "DOCTOR_ACCOUNT_SUSPENDED"

    res_locked = client.post("/api/doctor-auth/otp/send", json={"phone": locked_phone})
    assert res_locked.status_code == 423
    assert res_locked.json()["code"] == "ACCOUNT_LOCKED"
    assert res_locked.json()["lockedUntil"]

    # Account suspended between send and verify must be rejected on verify
    active_phone = f"{TEST_PHONE_PREFIX}00007"
    acct = _seed_doctor(active_phone, status="active")
    sent = client.post("/api/doctor-auth/otp/send", json={"phone": active_phone})
    assert sent.status_code == 200
    sent_data = sent.json()

    with SessionLocal() as db:
        row = db.get(DoctorAccount, acct.id)
        assert row is not None
        row.status = "suspended"
        db.commit()

    verify_suspended = client.post(
        "/api/doctor-auth/otp/verify",
        json={"challengeId": sent_data["challengeId"], "otp": sent_data["devOtp"]},
    )
    assert verify_suspended.status_code == 403
    assert verify_suspended.json()["code"] == "DOCTOR_ACCOUNT_SUSPENDED"
    assert settings.doctor_session_cookie_name not in client.cookies


def test_doctor_login_otp_rate_limiting(monkeypatch):
    phone = f"{TEST_PHONE_PREFIX}00008"
    _seed_doctor(phone, status="active")

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS channel is disabled."),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMTP channel is disabled."),
    )

    client = TestClient(app)
    hit_rate_limit = False
    for _ in range(12):
        res = client.post("/api/doctor-auth/otp/send", json={"phone": phone})
        if res.status_code == 429 and res.json()["code"] == "RATE_LIMITED":
            hit_rate_limit = True
            assert "Retry-After" in res.headers
            break
    assert hit_rate_limit, "Expected RATE_LIMITED after exceeding OTP send rate limit"


def test_doctor_login_otp_template_unlocked_and_toggleable():
    provision_superadmin(password=SUPERADMIN_TEST_PASSWORD)
    with SessionLocal() as db:
        ensure_default_templates(db)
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
        json={
            "email": SUPERADMIN_EMAIL,
            "password": SUPERADMIN_TEST_PASSWORD,
            "rememberMe": False,
        },
    )
    assert login_res.status_code == 200, login_res.text
    client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})

    sms_res = client.get("/api/communication-templates?channel=sms")
    assert sms_res.status_code == 200
    tpl = next(
        (item for item in sms_res.json()["items"] if item["templateKey"] == "doctor_login_otp"),
        None,
    )
    assert tpl is not None
    assert tpl["eventAvailable"] is True
    assert tpl["eventUnavailableReason"] is None

    orig_active = tpl["isActive"]
    try:
        on_res = client.patch(
            f"/api/communication-templates/{tpl['id']}/status",
            json={"isActive": True},
        )
        assert on_res.status_code == 200, on_res.text
        assert on_res.json()["template"]["isActive"] is True

        off_res = client.patch(
            f"/api/communication-templates/{tpl['id']}/status",
            json={"isActive": False},
        )
        assert off_res.status_code == 200, off_res.text
        assert off_res.json()["template"]["isActive"] is False
    finally:
        client.patch(
            f"/api/communication-templates/{tpl['id']}/status",
            json={"isActive": orig_active},
        )

    email_res = client.get("/api/communication-templates?channel=email")
    assert email_res.status_code == 200
    email_tpl = next(
        (item for item in email_res.json()["items"] if item["templateKey"] == "doctor_login_otp"),
        None,
    )
    assert email_tpl is not None
    assert email_tpl["isActive"] is True
    assert email_tpl["eventAvailable"] is True
    assert email_tpl["eventUnavailableReason"] is None
    assert email_tpl["variables"] == ["doctor_name", "otp", "expiry_minutes"]
    assert "{{otp}}" in email_tpl["body"]
    assert "{{doctor_name}}" in email_tpl["body"]
    assert "{{expiry_minutes}}" in email_tpl["body"]
