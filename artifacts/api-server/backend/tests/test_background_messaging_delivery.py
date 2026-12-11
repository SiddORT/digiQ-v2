"""Regression tests verifying HTTP request paths deliver SMS/email in the background."""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

os.environ.setdefault("SESSION_SECRET", "test-session-secret-bg-messaging-0001")

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicRegistration,
    ClinicRegistrationOtpChallenge,
    CommunicationLog,
    DoctorAccount,
    DoctorAuthChallenge,
    PatientAccount,
    PatientOtpChallenge,
    WebsiteEnquiry,
)
from app.routers import clinic_registration as clinic_reg_router  # noqa: E402
from app.routers import communication_templates as comm_tpl_router  # noqa: E402
from app.routers import enquiries as enquiries_router  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services import (  # noqa: E402
    doctor_auth_service,
    messaging_service,
    notification_jobs,
    patient_booking_service,
)
from app.services.messaging_service import ChannelReadiness, DeliveryResult  # noqa: E402
from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.services.auth_service import login_rate_limiter  # noqa: E402
from app.services.doctor_auth_service import (  # noqa: E402
    doctor_login_rate_limiter,
    doctor_otp_send_rate_limiter,
    doctor_otp_verify_rate_limiter,
)
from app.services.patient_booking_service import (  # noqa: E402
    patient_otp_send_rate_limiter,
    patient_otp_verify_rate_limiter,
)

TEST_TAG = "BgMsgTest358"
DOC_PHONE = "+919888358001"
DOC_EMAIL = "bgmsg358.doctor@test.digiq.in"
REG_PHONE = "+919888358002"
REG_EMAIL = "bgmsg358.clinic@test.digiq.in"
PAT_PHONE = "+919888358003"
ENQ_EMAIL = "bgmsg358.enquiry@test.digiq.in"
SUPERADMIN_PW = "SuperAdmin#BgTest358!"


def _cleanup() -> None:
    notification_jobs.wait_for_pending_notifications(timeout=5.0)
    with SessionLocal() as db:
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.in_(
                    [DOC_PHONE, DOC_EMAIL, REG_PHONE, REG_EMAIL, PAT_PHONE, ENQ_EMAIL]
                )
            )
        )
        db.execute(delete(WebsiteEnquiry).where(WebsiteEnquiry.email == ENQ_EMAIL))
        db.execute(
            delete(ClinicRegistrationOtpChallenge).where(
                ClinicRegistrationOtpChallenge.phone == REG_PHONE
            )
        )
        db.execute(delete(PatientOtpChallenge).where(PatientOtpChallenge.phone == PAT_PHONE))
        db.execute(delete(PatientAccount).where(PatientAccount.phone == PAT_PHONE))
        doc = db.scalar(select(DoctorAccount).where(DoctorAccount.phone == DOC_PHONE))
        if doc is not None:
            db.execute(
                delete(DoctorAuthChallenge).where(DoctorAuthChallenge.doctor_account_id == doc.id)
            )
            db.delete(doc)
        db.execute(
            delete(ClinicRegistration).where(ClinicRegistration.phone == REG_PHONE)
        )
        db.commit()


@pytest.fixture(autouse=True)
def _clean_state():
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    patient_otp_send_rate_limiter.reset()
    patient_otp_verify_rate_limiter.reset()
    login_rate_limiter.reset()
    clinic_reg_router.otp_send_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()


def test_doctor_login_otp_returns_promptly_under_slow_gateways_and_preserves_dev_otp(monkeypatch):
    with SessionLocal() as db:
        db.add(
            DoctorAccount(
                phone=DOC_PHONE,
                full_name=f"{TEST_TAG} Doctor",
                email=DOC_EMAIL,
                password_hash=hash_password("DoctorPass#358!"),
                status="active",
            )
        )
        db.commit()

    release_gateways = threading.Event()
    sms_started = threading.Event()
    email_started = threading.Event()
    delivered: list[tuple[str, str]] = []

    def slow_sms(db, *, template_key, to_phone, variables):
        sms_started.set()
        release_gateways.wait(timeout=3.0)
        delivered.append(("sms", to_phone))
        return DeliveryResult(attempted=True, sent=True)

    def slow_email(db, *, template_key, to_email, variables):
        email_started.set()
        release_gateways.wait(timeout=3.0)
        delivered.append(("email", to_email))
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
    monkeypatch.setattr(messaging_service, "send_template_sms", slow_sms)
    monkeypatch.setattr(messaging_service, "send_template_email", slow_email)

    client = TestClient(app)
    t0 = time.monotonic()
    res = client.post("/api/doctor-auth/otp/send", json={"phone": DOC_PHONE})
    elapsed = time.monotonic() - t0

    assert res.status_code == 200, res.text
    assert elapsed < 1.0, f"Doctor OTP send blocked for {elapsed:.2f}s"
    body = res.json()
    assert body["channels"]["sms"]["sent"] is True
    assert body["channels"]["email"]["sent"] is True
    assert "devOtp" not in body

    # Background worker actually started delivery after the HTTP response returned
    assert sms_started.wait(timeout=2.0)
    release_gateways.set()
    assert email_started.wait(timeout=2.0)
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    assert ("sms", DOC_PHONE) in delivered
    assert ("email", DOC_EMAIL) in delivered

    with SessionLocal() as db:
        logs = db.scalars(
            select(CommunicationLog).where(
                CommunicationLog.recipient.in_([DOC_PHONE, DOC_EMAIL]),
                CommunicationLog.template_key == "doctor_login_otp",
            )
        ).all()
        assert {l.channel for l in logs} == {"sms", "email"}
        assert all(l.status == "sent" for l in logs)

    # When neither channel is locally ready, non-production devOtp fallback is still returned
    doctor_otp_send_rate_limiter.reset()
    with SessionLocal() as db:
        db.execute(delete(DoctorAuthChallenge))
        db.commit()

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMS disabled"),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=False, reason="SMTP disabled"),
    )
    res_dev = client.post("/api/doctor-auth/otp/send", json={"phone": DOC_PHONE})
    assert res_dev.status_code == 200, res_dev.text
    dev_body = res_dev.json()
    assert dev_body["channels"]["sms"]["sent"] is False
    assert dev_body["channels"]["email"]["sent"] is False
    assert len(dev_body.get("devOtp", "")) == 6


def test_clinic_registration_and_patient_otp_deliver_in_background(monkeypatch):
    release = threading.Event()
    calls: list[tuple[str, str]] = []

    def slow_sms(db, *, template_key, to_phone, variables):
        release.wait(timeout=3.0)
        calls.append(("sms", to_phone))
        return DeliveryResult(attempted=True, sent=True)

    def slow_email(db, *, template_key, to_email, variables):
        release.wait(timeout=3.0)
        calls.append(("email", to_email))
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(
        clinic_reg_router,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        clinic_reg_router,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(
        patient_booking_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_sms", slow_sms)
    monkeypatch.setattr(messaging_service, "send_template_email", slow_email)

    client = TestClient(app)

    t0 = time.monotonic()
    reg_res = client.post(
        "/api/clinic-registration/otp/send",
        json={"phone": REG_PHONE, "email": REG_EMAIL},
    )
    assert reg_res.status_code == 200, reg_res.text
    assert time.monotonic() - t0 < 1.0
    assert reg_res.json()["channels"]["sms"]["sent"] is True
    assert reg_res.json()["channels"]["email"]["sent"] is True

    t1 = time.monotonic()
    pat_res = client.post("/api/patient/auth/otp/send", json={"phone": PAT_PHONE})
    assert pat_res.status_code == 200, pat_res.text
    assert time.monotonic() - t1 < 1.0
    assert pat_res.json()["smsSent"] is True
    assert "devOtp" not in pat_res.json()

    release.set()
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    assert ("sms", REG_PHONE) in calls
    assert ("email", REG_EMAIL) in calls
    assert ("sms", PAT_PHONE) in calls

    with SessionLocal() as db:
        pat_logs = db.scalars(
            select(CommunicationLog).where(
                CommunicationLog.recipient == PAT_PHONE,
                CommunicationLog.template_key == "patient_login_otp",
            )
        ).all()
        assert len(pat_logs) == 1
        assert pat_logs[0].status == "sent"


def test_public_enquiry_ack_runs_in_background_and_updates_status(monkeypatch):
    release = threading.Event()
    started = threading.Event()

    def slow_raw_email(db, *, to_email, subject, html_body, require_enabled=False):
        started.set()
        release.wait(timeout=3.0)
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(
        enquiries_router,
        "check_smtp_channel_ready",
        lambda db, *, require_enabled=True: ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_raw_email", slow_raw_email)

    client = TestClient(app)
    t0 = time.monotonic()
    res = client.post(
        "/api/public/enquiries",
        json={
            "fullName": f"{TEST_TAG} Clinic Lead",
            "email": ENQ_EMAIL,
            "phone": "+919888358099",
            "clinicName": f"{TEST_TAG} Diagnostics",
            "clinicType": "individual",
            "state": "Karnataka",
            "city": "Bengaluru",
            "inquiryType": "demo",
            "message": "Interested in DigiQ queue management for our clinic.",
        },
    )
    elapsed = time.monotonic() - t0
    assert res.status_code == 201, res.text
    assert elapsed < 1.0
    assert res.json()["acknowledgementEmailSent"] is True

    assert started.wait(timeout=2.0)
    release.set()
    assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    with SessionLocal() as db:
        enq = db.scalar(select(WebsiteEnquiry).where(WebsiteEnquiry.email == ENQ_EMAIL))
        assert enq is not None
        assert enq.ack_email_status == "sent"
        log = db.scalar(
            select(CommunicationLog).where(
                CommunicationLog.recipient == ENQ_EMAIL,
                CommunicationLog.template_key == "website_enquiry_ack",
            )
        )
        assert log is not None
        assert log.status == "sent"


def test_admin_send_test_email_remains_synchronous_diagnostic(monkeypatch):
    provision_superadmin(password=SUPERADMIN_PW)
    from app.models import AdminUser

    with SessionLocal() as db:
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert sa is not None
        sa.password_hash = hash_password(SUPERADMIN_PW)
        sa.status = "active"
        sa.failed_login_count = 0
        sa.locked_until = None
        db.commit()

    called_sync = False

    def live_test_email(db, *, to_email, subject, html_body, require_enabled=False):
        nonlocal called_sync
        called_sync = True
        return DeliveryResult(attempted=True, sent=False, reason="Live SMTP auth rejected")

    monkeypatch.setattr(comm_tpl_router, "send_raw_email", live_test_email)

    client = TestClient(app)
    login_res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": SUPERADMIN_PW, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    csrf = login_res.json()["csrfToken"]

    tpl_res = client.get("/api/communication-templates?channel=email")
    assert tpl_res.status_code == 200
    tpl_id = tpl_res.json()["items"][0]["id"]

    test_res = client.post(
        f"/api/communication-templates/{tpl_id}/test-email",
        headers={"X-CSRF-Token": csrf},
        json={"toEmail": ENQ_EMAIL},
    )
    assert called_sync is True
    assert test_res.status_code == 502
    assert "Live SMTP auth rejected" in test_res.text
