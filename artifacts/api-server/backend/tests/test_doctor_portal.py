"""
End-to-end backend tests for DigiQ Doctor Login, Mobile OTP Activation,
and Multi-Clinic Doctor Portal.
"""

import sys
from datetime import date, timedelta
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
from app.models import (  # noqa: E402
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    ClinicSession,
    CommunicationLog,
    DoctorAccount,
    DoctorAuthChallenge,
    DoctorSession,
    QueueBooking,
    QueueSession,
)
from app.security import (  # noqa: E402
    clinic_login_rate_limiter,
    doctor_login_rate_limiter,
    doctor_otp_send_rate_limiter,
    doctor_otp_verify_rate_limiter,
    doctor_password_reset_rate_limiter,
    hash_password,
)
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_CLINIC_PHONE_PREFIX = "+9199996"
TEST_DOC_PHONE_PREFIX = "+9198886"
STRONG_PW = "DoctorPortal#2026!"
NEW_PW = "DoctorReset#2027!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
        clinic_ids = [
            row[0]
            for row in db.query(ClinicRegistration.id)
            .filter(ClinicRegistration.phone.like(f"{TEST_CLINIC_PHONE_PREFIX}%"))
            .all()
        ]
        doc_acct_ids = [
            row[0]
            for row in db.query(DoctorAccount.id)
            .filter(DoctorAccount.phone.like(f"{TEST_DOC_PHONE_PREFIX}%"))
            .all()
        ]
        if clinic_ids:
            db.execute(delete(QueueBooking).where(QueueBooking.clinic_id.in_(clinic_ids)))
            db.execute(delete(QueueSession).where(QueueSession.clinic_id.in_(clinic_ids)))
            doc_ids = [
                row[0]
                for row in db.query(ClinicDoctor.id)
                .filter(ClinicDoctor.clinic_id.in_(clinic_ids))
                .all()
            ]
            if doc_ids:
                db.execute(delete(DoctorAuthChallenge).where(DoctorAuthChallenge.clinic_doctor_id.in_(doc_ids)))
                db.execute(delete(ClinicDoctorUnavailability).where(ClinicDoctorUnavailability.doctor_id.in_(doc_ids)))
                db.execute(delete(ClinicDoctorSlot).where(ClinicDoctorSlot.doctor_id.in_(doc_ids)))
                db.execute(delete(ClinicDoctor).where(ClinicDoctor.id.in_(doc_ids)))
            db.execute(delete(ClinicSession).where(ClinicSession.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id.in_(clinic_ids)))
        if doc_acct_ids:
            db.execute(delete(DoctorAuthChallenge).where(DoctorAuthChallenge.doctor_account_id.in_(doc_acct_ids)))
            db.execute(delete(DoctorSession).where(DoctorSession.doctor_account_id.in_(doc_acct_ids)))
            db.execute(delete(DoctorAccount).where(DoctorAccount.id.in_(doc_acct_ids)))
        db.execute(delete(CommunicationLog).where(CommunicationLog.recipient.like(f"{TEST_DOC_PHONE_PREFIX}%")))
        db.commit()
    finally:
        db.close()


def _seed_clinic(phone: str, name: str, slug: str) -> ClinicRegistration:
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=phone,
            email=f"{slug}@test.digiq.in",
            clinic_name=name,
            slug=slug,
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Main Road",
            status="active",
        )
        db.add(clinic)
        db.commit()
        db.refresh(clinic)
        return clinic
    finally:
        db.close()


def _login_clinic(client: TestClient, phone: str) -> str:
    res = client.post(
        "/api/clinic-auth/login",
        json={"identifier": phone, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    return res.json()["csrfToken"]


@pytest.fixture(autouse=True)
def clean_state():
    from app.services import notification_jobs

    clinic_login_rate_limiter.reset()
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    doctor_password_reset_rate_limiter.reset()
    _cleanup()
    yield
    notification_jobs.wait_for_pending_notifications(timeout=5.0)
    _cleanup()
    clinic_login_rate_limiter.reset()
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    doctor_password_reset_rate_limiter.reset()


def test_full_doctor_invite_otp_activation_multi_clinic_opd_and_patients(monkeypatch):
    from app.services import doctor_auth_service, messaging_service
    from app.services.messaging_service import ChannelReadiness, DeliveryResult

    # Isolate outbound SMTP and KIT SMS transports so lifecycle tests never hit live gateways.
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda *args, **kwargs: ChannelReadiness(ready=False, reason="Test SMS transport isolated"),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda *args, **kwargs: ChannelReadiness(ready=False, reason="Test SMTP isolated"),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_raw_email",
        lambda *args, **kwargs: DeliveryResult(attempted=False, sent=False, reason="Test SMTP isolated"),
    )

    class _FakeHttpxClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, *args, **kwargs):
            raise RuntimeError("Test SMS transport isolated")

    monkeypatch.setattr(messaging_service.httpx, "Client", _FakeHttpxClient)

    c1 = _seed_clinic("+919999600001", "Sunrise Heart Clinic", "sunrise-heart-doc-test")
    c2 = _seed_clinic("+919999600002", "Metro Care Hospital", "metro-care-doc-test")
    c3 = _seed_clinic("+919999600003", "Eastside Polyclinic", "eastside-poly-doc-test")

    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    doc_phone = "+919888600001"

    # 1. Clinic 1 logs in, creates a doctor, and invites them
    c1_client = TestClient(app)
    c1_csrf = _login_clinic(c1_client, c1.phone)

    create_res = c1_client.post(
        "/api/clinic-portal/doctors",
        headers={"X-CSRF-Token": c1_csrf},
        json={
            "fullName": "Dr. Ananya Sharma",
            "specialization": "Cardiology",
            "phone": doc_phone,
            "email": "ananya@test.digiq.in",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": today_dow, "startTime": "09:00", "endTime": "12:00", "label": "Morning OPD"}
            ],
        },
    )
    assert create_res.status_code == 201, create_res.text
    doc1 = create_res.json()["doctor"]
    assert doc1["portalLinkStatus"] == "not_invited"
    doc1_id = doc1["id"]

    inv_res = c1_client.post(
        f"/api/clinic-portal/doctors/{doc1_id}/invite",
        headers={"X-CSRF-Token": c1_csrf},
    )
    assert inv_res.status_code == 200, inv_res.text
    inv_body = inv_res.json()
    assert inv_body["portalLinkStatus"] == "invite_sent"
    assert inv_body["setupUrl"]
    assert inv_body["inviteToken"]
    invite_token = inv_body["inviteToken"]

    # Check CommunicationLog recorded the invite
    db = SessionLocal()
    try:
        logs = db.query(CommunicationLog).filter(CommunicationLog.recipient == doc_phone).all()
        assert len(logs) >= 1
        assert any(l.template_key == "doctor_portal_invite" for l in logs)
    finally:
        db.close()

    # 2. Doctor validates invite link, requests mobile OTP, verifies OTP, and sets password
    doc_client = TestClient(app)
    val_res = doc_client.get(f"/api/doctor-auth/invite/validate?token={invite_token}")
    assert val_res.status_code == 200, val_res.text
    assert val_res.json()["valid"] is True
    assert val_res.json()["clinicName"] == "Sunrise Heart Clinic"

    otp_send = doc_client.post("/api/doctor-auth/invite/otp/send", json={"inviteToken": invite_token})
    assert otp_send.status_code == 200, otp_send.text
    challenge_id = otp_send.json()["challengeId"]
    dev_otp = otp_send.json().get("devOtp")
    assert dev_otp

    otp_verify = doc_client.post(
        "/api/doctor-auth/invite/otp/verify",
        json={"inviteToken": invite_token, "challengeId": challenge_id, "otp": dev_otp},
    )
    assert otp_verify.status_code == 200, otp_verify.text
    setup_token = otp_verify.json()["setupToken"]

    complete = doc_client.post(
        "/api/doctor-auth/invite/complete",
        json={
            "inviteToken": invite_token,
            "setupToken": setup_token,
            "password": STRONG_PW,
            "confirmPassword": STRONG_PW,
            "rememberMe": True,
        },
    )
    assert complete.status_code == 200, complete.text
    doc_csrf = complete.json()["csrfToken"]
    assert settings.doctor_session_cookie_name in complete.cookies
    assert complete.json()["doctor"]["status"] == "active"

    # /me should show 1 accepted clinic
    me = doc_client.get("/api/doctor-auth/me")
    assert me.status_code == 200, me.text
    assert me.json()["acceptedClinicCount"] == 1
    assert me.json()["pendingInvitationCount"] == 0

    # 3. Clinic 2 and Clinic 3 add the same doctor by mobile number -> auto-linked as pending_acceptance
    c2_client = TestClient(app)
    c2_csrf = _login_clinic(c2_client, c2.phone)
    doc2_res = c2_client.post(
        "/api/clinic-portal/doctors",
        headers={"X-CSRF-Token": c2_csrf},
        json={
            "fullName": "Dr. Ananya Sharma",
            "specialization": "Cardiology",
            "phone": "9888600001",  # 10-digit local format -> normalizes to +919888600001
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": today_dow, "startTime": "16:00", "endTime": "19:00", "label": "Evening OPD"}
            ],
        },
    )
    assert doc2_res.status_code == 201, doc2_res.text
    doc2 = doc2_res.json()["doctor"]
    assert doc2["portalLinkStatus"] == "pending_acceptance"
    doc2_id = doc2["id"]

    c3_client = TestClient(app)
    c3_csrf = _login_clinic(c3_client, c3.phone)
    doc3_res = c3_client.post(
        "/api/clinic-portal/doctors",
        headers={"X-CSRF-Token": c3_csrf},
        json={
            "fullName": "Dr. Ananya Sharma",
            "specialization": "Cardiology",
            "phone": doc_phone,
            "status": "active",
            "slots": [],
        },
    )
    assert doc3_res.status_code == 201, doc3_res.text
    doc3_id = doc3_res.json()["doctor"]["id"]

    # Doctor checks overview -> sees 1 accepted clinic and 2 pending invitations
    ov = doc_client.get("/api/doctor-portal/overview")
    assert ov.status_code == 200, ov.text
    ov_body = ov.json()
    assert len(ov_body["clinics"]) == 1
    assert len(ov_body["pendingInvitations"]) == 2

    # Accept Clinic 2, Decline Clinic 3
    acc = doc_client.post(
        f"/api/doctor-portal/invitations/{doc2_id}/respond",
        headers={"X-CSRF-Token": doc_csrf},
        json={"action": "accept"},
    )
    assert acc.status_code == 200, acc.text
    assert acc.json()["portalLinkStatus"] == "accepted"

    dec = doc_client.post(
        f"/api/doctor-portal/invitations/{doc3_id}/respond",
        headers={"X-CSRF-Token": doc_csrf},
        json={"action": "decline"},
    )
    assert dec.status_code == 200, dec.text
    assert dec.json()["portalLinkStatus"] == "declined"

    ov2 = doc_client.get("/api/doctor-portal/overview").json()
    assert len(ov2["clinics"]) == 2
    assert len(ov2["pendingInvitations"]) == 0

    # 4. Doctor edits slots & manages unavailabilities at Clinic 2
    sched_res = doc_client.put(
        f"/api/doctor-portal/clinics/{doc2_id}/schedule",
        headers={"X-CSRF-Token": doc_csrf},
        json={
            "avgConsultationMinutes": 20,
            "slots": [
                {"dayOfWeek": today_dow, "startTime": "16:00", "endTime": "20:00", "label": "Extended Evening"}
            ],
        },
    )
    assert sched_res.status_code == 200, sched_res.text
    assert sched_res.json()["avgConsultationMinutes"] == 20
    assert len(sched_res.json()["slots"]) == 1
    doc2_slot_id = sched_res.json()["slots"][0]["id"]

    future_date = (today + timedelta(days=5)).isoformat()
    unavail_res = doc_client.post(
        f"/api/doctor-portal/clinics/{doc2_id}/unavailabilities",
        headers={"X-CSRF-Token": doc_csrf},
        json={"date": future_date, "isFullDay": True, "reason": "Medical Conference"},
    )
    assert unavail_res.status_code == 201, unavail_res.text
    unavail_id = unavail_res.json()["created"][0]["id"]

    del_unavail = doc_client.delete(
        f"/api/doctor-portal/clinics/{doc2_id}/unavailabilities/{unavail_id}",
        headers={"X-CSRF-Token": doc_csrf},
    )
    assert del_unavail.status_code == 200, del_unavail.text

    # 5. Book repeat visits for the same patient across Clinic 1 & Clinic 2 to test OPD + Patients grouping
    doc1_slot_id = ov2["clinics"][1]["slots"][0]["id"] if ov2["clinics"][1]["clinicDoctorId"] == doc1_id else ov2["clinics"][0]["slots"][0]["id"]

    t1 = c1_client.post(
        "/api/clinic-portal/queue/tokens",
        headers={"X-CSRF-Token": c1_csrf},
        json={
            "doctorId": doc1_id,
            "bookingDate": today.isoformat(),
            "slotId": doc1_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Rohan Verma",
            "patientPhone": "+919777700001",
            "patientAge": 34,
            "patientGender": "male",
        },
    )
    assert t1.status_code == 201, t1.text
    b1_id = t1.json()["token"]["id"]

    t2 = c2_client.post(
        "/api/clinic-portal/queue/tokens",
        headers={"X-CSRF-Token": c2_csrf},
        json={
            "doctorId": doc2_id,
            "bookingDate": today.isoformat(),
            "slotId": doc2_slot_id,
            "bookingSource": "phone",
            "patientName": "Rohan Verma",
            "patientPhone": "9777700001",  # Same patient, local format
            "patientAge": 34,
            "patientGender": "male",
        },
    )
    assert t2.status_code == 201, t2.text
    b2_id = t2.json()["token"]["id"]

    # Doctor checks live queue for Clinic 1 and runs token + OPD session actions
    q_res = doc_client.get(
        f"/api/doctor-portal/queue/slot?clinicDoctorId={doc1_id}&date={today.isoformat()}&slotId={doc1_slot_id}"
    )
    assert q_res.status_code == 200, q_res.text
    assert len(q_res.json()["tokens"]) == 1

    # Pause -> Resume OPD
    pause_res = doc_client.post(
        "/api/doctor-portal/queue/session/status",
        headers={"X-CSRF-Token": doc_csrf},
        json={
            "clinicDoctorId": doc1_id,
            "bookingDate": today.isoformat(),
            "slotId": doc1_slot_id,
            "action": "pause",
            "reason": "Emergency ward round",
        },
    )
    assert pause_res.status_code == 200, pause_res.text
    assert pause_res.json()["session"]["status"] == "paused"

    resume_res = doc_client.post(
        "/api/doctor-portal/queue/session/status",
        headers={"X-CSRF-Token": doc_csrf},
        json={
            "clinicDoctorId": doc1_id,
            "bookingDate": today.isoformat(),
            "slotId": doc1_slot_id,
            "action": "resume",
        },
    )
    assert resume_res.status_code == 200, resume_res.text
    assert resume_res.json()["session"]["status"] == "active"

    # Check in -> Start consultation -> Complete token 1
    for act in ("arrived", "start_consultation", "complete"):
        a_res = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{b1_id}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": act},
        )
        assert a_res.status_code == 200, a_res.text

    # Check Patients list -> Rohan Verma grouped into 1 patient with 2 visits & active token at Clinic 2
    pts_res = doc_client.get("/api/doctor-portal/patients")
    assert pts_res.status_code == 200, pts_res.text
    pts = pts_res.json()["patients"]
    assert len(pts) == 1
    rohan = pts[0]
    assert rohan["patientName"] == "Rohan Verma"
    assert rohan["visitCount"] == 2
    assert rohan["completedVisits"] == 1
    assert rohan["currentActiveToken"] is not None
    assert rohan["currentActiveToken"]["bookingId"] == b2_id
    assert len(rohan["visits"]) == 2

    # 6. Logout, login with password, and test forgot-password via mobile OTP
    out = doc_client.post("/api/doctor-auth/logout", headers={"X-CSRF-Token": doc_csrf})
    assert out.status_code == 200, out.text
    assert doc_client.get("/api/doctor-auth/me").status_code == 401

    login_res = doc_client.post(
        "/api/doctor-auth/login",
        json={"phone": "9888600001", "password": STRONG_PW, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text

    fp_send = doc_client.post("/api/doctor-auth/forgot-password/send", json={"phone": doc_phone})
    assert fp_send.status_code == 200, fp_send.text
    fp_cid = fp_send.json()["challengeId"]
    fp_otp = fp_send.json()["devOtp"]

    fp_verify = doc_client.post(
        "/api/doctor-auth/forgot-password/verify",
        json={"challengeId": fp_cid, "otp": fp_otp},
    )
    assert fp_verify.status_code == 200, fp_verify.text
    reset_token = fp_verify.json()["resetToken"]

    fp_reset = doc_client.post(
        "/api/doctor-auth/reset-password",
        json={"resetToken": reset_token, "password": NEW_PW, "confirmPassword": NEW_PW},
    )
    assert fp_reset.status_code == 200, fp_reset.text

    # Old password fails, new password succeeds
    assert (
        doc_client.post(
            "/api/doctor-auth/login",
            json={"phone": doc_phone, "password": STRONG_PW, "rememberMe": False},
        ).status_code
        == 401
    )
    assert (
        doc_client.post(
            "/api/doctor-auth/login",
            json={"phone": doc_phone, "password": NEW_PW, "rememberMe": False},
        ).status_code
        == 200
    )


def _setup_isolated_reset_transports(monkeypatch, *, sms_sent: bool = True, email_sent: bool = True):
    import re
    from sqlalchemy import select
    from app.models import CommunicationTemplate
    from app.services import doctor_auth_service, messaging_service
    from app.services.messaging_service import (
        DeliveryResult,
        ensure_default_templates,
        render_template_text,
    )

    sent_sms: list[dict] = []
    sent_emails: list[dict] = []

    def fake_send_raw_email(db, *, to_email: str, subject: str, html_body: str, require_enabled: bool = True):
        otp_match = re.search(r"\b(\d{6})\b", html_body)
        sent_emails.append(
            {
                "to_email": to_email,
                "subject": subject,
                "html_body": html_body,
                "otp": otp_match.group(1) if otp_match else None,
            }
        )
        if email_sent:
            return DeliveryResult(attempted=True, sent=True)
        return DeliveryResult(attempted=True, sent=False, reason="Simulated SMTP failure")

    def fake_send_template_sms(db, *, template_key: str, to_phone: str, variables: dict[str, str]):
        ensure_default_templates(db)
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == template_key,
            )
        )
        if not tpl or not tpl.is_active:
            return DeliveryResult(attempted=False, sent=False, reason="SMS template is not active.")
        rendered = render_template_text(tpl.body, variables)
        sent_sms.append(
            {
                "template_key": template_key,
                "to_phone": to_phone,
                "rendered": rendered,
                "otp": variables.get("otp"),
            }
        )
        if sms_sent:
            return DeliveryResult(attempted=True, sent=True)
        return DeliveryResult(attempted=True, sent=False, reason="Simulated SMS failure")

    from app.services.messaging_service import ChannelReadiness

    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda db, *, template_key: ChannelReadiness(
            ready=bool(sms_sent),
            reason=None if sms_sent else "Simulated SMS failure",
        ),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: ChannelReadiness(
            ready=bool(email_sent),
            reason=None if email_sent else "Simulated SMTP failure",
        ),
    )
    monkeypatch.setattr(messaging_service, "send_raw_email", fake_send_raw_email)
    monkeypatch.setattr(messaging_service, "send_template_sms", fake_send_template_sms)
    return sent_sms, sent_emails


def test_doctor_opd_summary_analytics_and_csv_export():
    from datetime import datetime, timezone

    # Unauthenticated access is blocked
    anon = TestClient(app)
    assert anon.get("/api/doctor-portal/analytics/opd-summary").status_code == 401
    assert anon.get("/api/doctor-portal/analytics/opd-summary/export").status_code == 401

    c1 = _seed_clinic("+919999600011", "Apex Heart Center", "apex-heart-analytics-test")
    c2 = _seed_clinic("+919999600012", "City Care Clinic", "city-care-analytics-test")
    c3 = _seed_clinic("+919999600013", "Pending Invite Clinic", "pending-analytics-test")

    today = today_ist()
    doc_phone = "+919888600011"

    db = SessionLocal()
    try:
        acct = DoctorAccount(
            phone=doc_phone,
            full_name="Dr. Meera Iyer",
            email="meera@test.digiq.in",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(acct)
        db.flush()

        # Two accepted clinic links + one pending link + one unrelated doctor at c1
        cd1 = ClinicDoctor(
            clinic_id=c1.id,
            doctor_account_id=acct.id,
            portal_link_status="accepted",
            full_name="Dr. Meera Iyer",
            specialization="Cardiology",
            phone=doc_phone,
            avg_consultation_minutes=15,
            status="active",
        )
        cd2 = ClinicDoctor(
            clinic_id=c2.id,
            doctor_account_id=acct.id,
            portal_link_status="accepted",
            full_name="Dr. Meera Iyer",
            specialization="Cardiology",
            phone=doc_phone,
            avg_consultation_minutes=20,
            status="active",
        )
        cd3_pending = ClinicDoctor(
            clinic_id=c3.id,
            doctor_account_id=acct.id,
            portal_link_status="pending_acceptance",
            full_name="Dr. Meera Iyer",
            specialization="Cardiology",
            phone=doc_phone,
            avg_consultation_minutes=15,
            status="active",
        )
        other_doc = ClinicDoctor(
            clinic_id=c1.id,
            portal_link_status="not_invited",
            full_name="Dr. Other Doctor",
            specialization="General Medicine",
            phone="+919888600099",
            avg_consultation_minutes=10,
            status="active",
        )
        db.add_all([cd1, cd2, cd3_pending, other_doc])
        db.flush()

        t0 = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)

        def make_booking(
            doc: ClinicDoctor,
            b_date: date,
            token_no: int,
            phone: str,
            name: str,
            status: str,
            dur_mins: int | None = None,
        ) -> QueueBooking:
            started = t0 if dur_mins is not None else None
            completed = (t0 + timedelta(minutes=dur_mins)) if dur_mins is not None else None
            return QueueBooking(
                clinic_id=doc.clinic_id,
                doctor_id=doc.id,
                booking_date=b_date,
                slot_start_time="09:00",
                slot_end_time="12:00",
                token_number=token_no,
                token_code=f"T-{token_no:03d}",
                queue_position=token_no,
                booking_source="qr_guest",
                patient_name=name,
                patient_phone=phone,
                avg_consultation_minutes=doc.avg_consultation_minutes or 15,
                tentative_time="09:15",
                recommended_arrival_time="09:05",
                status=status,
                consultation_started_at=started,
                completed_at=completed,
            )

        bookings = [
            # Historical visit 40 days ago (before last_30_days) for Repeat Patient A
            make_booking(cd1, today - timedelta(days=40), 1, "+919000000001", "Patient A", "completed", 14),
            # In-range visits at Clinic 1 (within last_7_days)
            make_booking(cd1, today - timedelta(days=2), 1, "+919000000001", "Patient A", "completed", 12),
            make_booking(cd1, today - timedelta(days=1), 1, "+919000000002", "Patient B", "completed", 18),
            make_booking(cd1, today, 1, "+919000000002", "Patient B", "cancelled"),
            make_booking(cd1, today, 2, "+919000000003", "Patient C", "no_show"),
            # In-range visits at Clinic 2 (within last_7_days)
            make_booking(cd2, today, 1, "+919000000004", "Patient D", "completed", 24),
            make_booking(cd2, today, 2, "+919000000005", "Patient E", "missed"),
            # Bookings that MUST be excluded (pending clinic & other doctor)
            make_booking(cd3_pending, today, 1, "+919000000006", "Pending Patient", "completed", 10),
            make_booking(other_doc, today, 1, "+919000000007", "Other Doc Patient", "completed", 10),
        ]
        db.add_all(bookings)
        db.commit()

        cd1_id = str(cd1.id)
        cd2_id = str(cd2.id)
        cd3_id = str(cd3_pending.id)
        other_id = str(other_doc.id)
    finally:
        db.close()

    doc_client = TestClient(app)
    login_res = doc_client.post(
        "/api/doctor-auth/login",
        json={"phone": doc_phone, "password": STRONG_PW, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text

    # 1. Last 7 days across all accepted clinics (6 in-range bookings across cd1 + cd2)
    res = doc_client.get("/api/doctor-portal/analytics/opd-summary?preset=last_7_days&granularity=day")
    assert res.status_code == 200, res.text
    body = res.json()

    assert len(body["clinics"]) == 2
    assert {c["clinicDoctorId"] for c in body["clinics"]} == {cd1_id, cd2_id}

    s = body["summary"]
    assert s["totalBookings"] == 6
    assert s["completedCount"] == 3
    assert s["cancelledCount"] == 1
    assert s["noShowCount"] == 1
    assert s["missedCount"] == 1
    assert s["dropoffCount"] == 3
    assert s["completionRatePct"] == 50.0
    assert s["dropoffRatePct"] == 50.0
    # Actual consultation durations: (12 + 18 + 24) / 3 = 18.0
    assert s["avgActualConsultationMinutes"] == 18.0
    assert s["measuredConsultationCount"] == 3
    # Unique patients in range: A, B, C, D, E = 5.
    # Patient A has a prior visit 40 days ago -> repeat.
    # Patient B has 1 completed + 1 cancelled in range -> only 1 non-cancelled -> new.
    # Patients C, D, E have 1 visit each -> new.
    assert s["uniquePatients"] == 5
    assert s["repeatPatients"] == 1
    assert s["newPatients"] == 4
    assert s["repeatRatePct"] == 20.0
    assert len(body["trend"]) == 7
    assert len(body["clinicBreakdown"]) == 2

    # 2. Filter by single accepted clinic (cd1)
    res_c1 = doc_client.get(
        f"/api/doctor-portal/analytics/opd-summary?preset=last_7_days&clinicDoctorId={cd1_id}"
    )
    assert res_c1.status_code == 200, res_c1.text
    b1 = res_c1.json()
    assert b1["filters"]["selectedClinicName"] == "Apex Heart Center"
    assert b1["summary"]["totalBookings"] == 4
    assert b1["summary"]["completedCount"] == 2
    assert b1["summary"]["avgActualConsultationMinutes"] == 15.0  # (12 + 18) / 2
    assert len(b1["clinicBreakdown"]) == 1

    # 3. Attempting to filter by pending clinic or another doctor's clinicDoctorId -> 404
    assert (
        doc_client.get(f"/api/doctor-portal/analytics/opd-summary?clinicDoctorId={cd3_id}").status_code
        == 404
    )
    assert (
        doc_client.get(f"/api/doctor-portal/analytics/opd-summary?clinicDoctorId={other_id}").status_code
        == 404
    )

    # 4. Custom range & granularity (week, month) + invalid range validation
    custom_start = (today - timedelta(days=45)).isoformat()
    custom_end = today.isoformat()
    res_custom = doc_client.get(
        f"/api/doctor-portal/analytics/opd-summary?preset=custom&startDate={custom_start}&endDate={custom_end}&granularity=month"
    )
    assert res_custom.status_code == 200, res_custom.text
    # Includes the 40-day-old booking too -> 7 total bookings, 4 completed
    assert res_custom.json()["summary"]["totalBookings"] == 7
    assert res_custom.json()["summary"]["completedCount"] == 4
    assert res_custom.json()["filters"]["granularity"] == "month"

    # Invalid custom range (start > end)
    bad_range = doc_client.get(
        f"/api/doctor-portal/analytics/opd-summary?preset=custom&startDate={custom_end}&endDate={custom_start}"
    )
    assert bad_range.status_code == 400

    # 5. CSV Export
    csv_res = doc_client.get("/api/doctor-portal/analytics/opd-summary/export?preset=last_7_days")
    assert csv_res.status_code == 200, csv_res.text
    assert "text/csv" in csv_res.headers.get("content-type", "")
    assert 'attachment; filename="my-opd-summary-' in csv_res.headers.get("content-disposition", "")
    csv_text = csv_res.content.decode("utf-8-sig")
    assert "Clinic Name,City,Specialization" in csv_text
    assert "Apex Heart Center" in csv_text
    assert "City Care Clinic" in csv_text
    assert "All Linked Clinics (Overall)" in csv_text
    assert "Pending Invite Clinic" not in csv_text


def test_doctor_opd_summary_slot_breakdown_morning_vs_evening():
    from datetime import datetime, timezone

    c1 = _seed_clinic("+919999600021", "Sunrise Heart Clinic", "sunrise-slot-analytics-test")
    c2 = _seed_clinic("+919999600022", "Metro Care Hospital", "metro-slot-analytics-test")
    c3 = _seed_clinic("+919999600023", "Unaccepted Clinic", "unaccepted-slot-analytics-test")

    today = today_ist()
    doc_phone = "+919888600021"

    db = SessionLocal()
    try:
        acct = DoctorAccount(
            phone=doc_phone,
            full_name="Dr. Arjun Nair",
            email="arjun@test.digiq.in",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(acct)
        db.flush()

        cd1 = ClinicDoctor(
            clinic_id=c1.id,
            doctor_account_id=acct.id,
            portal_link_status="accepted",
            full_name="Dr. Arjun Nair",
            specialization="Cardiology",
            phone=doc_phone,
            avg_consultation_minutes=15,
            status="active",
        )
        cd2 = ClinicDoctor(
            clinic_id=c2.id,
            doctor_account_id=acct.id,
            portal_link_status="accepted",
            full_name="Dr. Arjun Nair",
            specialization="Cardiology",
            phone=doc_phone,
            avg_consultation_minutes=20,
            status="active",
        )
        cd3_pending = ClinicDoctor(
            clinic_id=c3.id,
            doctor_account_id=acct.id,
            portal_link_status="pending_acceptance",
            full_name="Dr. Arjun Nair",
            specialization="Cardiology",
            phone=doc_phone,
            avg_consultation_minutes=15,
            status="active",
        )
        other_doc = ClinicDoctor(
            clinic_id=c1.id,
            portal_link_status="not_invited",
            full_name="Dr. Unrelated",
            specialization="ENT",
            phone="+919888600088",
            avg_consultation_minutes=10,
            status="active",
        )
        db.add_all([cd1, cd2, cd3_pending, other_doc])
        db.flush()

        t0 = datetime(2026, 12, 5, 9, 0, tzinfo=timezone.utc)

        def make_slot_booking(
            doc: ClinicDoctor,
            b_date: date,
            token_no: int,
            phone: str,
            status: str,
            start_time: str,
            end_time: str,
            slot_label: str | None,
            dur_mins: int | None = None,
        ) -> QueueBooking:
            started = t0 if dur_mins is not None else None
            completed = (t0 + timedelta(minutes=dur_mins)) if dur_mins is not None else None
            return QueueBooking(
                clinic_id=doc.clinic_id,
                doctor_id=doc.id,
                booking_date=b_date,
                slot_start_time=start_time,
                slot_end_time=end_time,
                slot_label=slot_label,
                token_number=token_no,
                token_code=f"S-{token_no:03d}",
                queue_position=token_no,
                booking_source="qr_guest",
                patient_name=f"Patient {token_no}",
                patient_phone=phone,
                avg_consultation_minutes=doc.avg_consultation_minutes or 15,
                tentative_time=start_time,
                recommended_arrival_time=start_time,
                status=status,
                consultation_started_at=started,
                completed_at=completed,
            )

        bookings = [
            # Clinic 1 Morning OPD (09:00 - 12:00): 2 completed (12m, 14m -> avg 13.0m vs 15.0m config -> -2.0m), 1 no_show
            make_slot_booking(cd1, today - timedelta(days=1), 1, "+919111111101", "completed", "09:00", "12:00", "Morning OPD", 12),
            make_slot_booking(cd1, today - timedelta(days=1), 2, "+919111111102", "completed", "09:00", "12:00", "Morning OPD", 14),
            make_slot_booking(cd1, today, 1, "+919111111103", "no_show", "09:00", "12:00", "Morning OPD"),
            # Clinic 1 Evening OPD (17:00 - 20:00): 1 completed (21m vs 15m config -> +6.0m), 1 cancelled, 1 missed -> 33.3% completion, 66.7% dropoff
            make_slot_booking(cd1, today, 1, "+919111111104", "completed", "17:00", "20:00", "Evening OPD", 21),
            make_slot_booking(cd1, today, 2, "+919111111105", "cancelled", "17:00", "20:00", "Evening OPD"),
            make_slot_booking(cd1, today, 3, "+919111111106", "missed", "17:00", "20:00", "Evening OPD"),
            # Clinic 2 Evening slot with None label -> inferred "Evening OPD"
            make_slot_booking(cd2, today, 1, "+919111111107", "completed", "18:00", "21:00", None, 20),
            # Out-of-range historical booking -> excluded from last_7_days slotBreakdown
            make_slot_booking(cd1, today - timedelta(days=20), 1, "+919111111108", "completed", "09:00", "12:00", "Morning OPD", 30),
            # Unaccepted clinic & unrelated doctor -> MUST be excluded
            make_slot_booking(cd3_pending, today, 1, "+919111111109", "completed", "09:00", "12:00", "Pending Slot", 10),
            make_slot_booking(other_doc, today, 1, "+919111111110", "completed", "09:00", "12:00", "Other Doc Slot", 10),
        ]
        db.add_all(bookings)
        db.commit()

        cd1_id = str(cd1.id)
        cd2_id = str(cd2.id)
    finally:
        db.close()

    client = TestClient(app)
    login_res = client.post(
        "/api/doctor-auth/login",
        json={"phone": doc_phone, "password": STRONG_PW, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text

    # All accepted clinics (last_7_days)
    res = client.get("/api/doctor-portal/analytics/opd-summary?preset=last_7_days")
    assert res.status_code == 200, res.text
    slots = res.json()["slotBreakdown"]
    assert len(slots) == 3

    # Sorted by clinicName, slotStartTime -> Metro Care Hospital (18:00), Sunrise Heart Clinic (09:00), Sunrise Heart Clinic (17:00)
    metro_eve, sunrise_morn, sunrise_eve = slots

    assert metro_eve["clinicDoctorId"] == cd2_id
    assert metro_eve["clinicName"] == "Metro Care Hospital"
    assert metro_eve["slotLabel"] == "Evening OPD"
    assert metro_eve["sessionPeriod"] == "evening"
    assert metro_eve["timeWindow"] == "18:00 - 21:00"
    assert metro_eve["totalBookings"] == 1
    assert metro_eve["completionRatePct"] == 100.0
    assert metro_eve["dropoffRatePct"] == 0.0
    assert metro_eve["configuredSlotMinutes"] == 20.0
    assert metro_eve["avgActualConsultationMinutes"] == 20.0
    assert metro_eve["paceDeltaMinutes"] == 0.0

    assert sunrise_morn["clinicDoctorId"] == cd1_id
    assert sunrise_morn["slotLabel"] == "Morning OPD"
    assert sunrise_morn["sessionPeriod"] == "morning"
    assert sunrise_morn["totalBookings"] == 3
    assert sunrise_morn["completed"] == 2
    assert sunrise_morn["noShow"] == 1
    assert sunrise_morn["dropoffCount"] == 1
    assert sunrise_morn["completionRatePct"] == 66.7
    assert sunrise_morn["dropoffRatePct"] == 33.3
    assert sunrise_morn["configuredSlotMinutes"] == 15.0
    assert sunrise_morn["avgActualConsultationMinutes"] == 13.0
    assert sunrise_morn["measuredConsultations"] == 2
    assert sunrise_morn["paceDeltaMinutes"] == -2.0

    assert sunrise_eve["clinicDoctorId"] == cd1_id
    assert sunrise_eve["slotLabel"] == "Evening OPD"
    assert sunrise_eve["sessionPeriod"] == "evening"
    assert sunrise_eve["totalBookings"] == 3
    assert sunrise_eve["completed"] == 1
    assert sunrise_eve["cancelled"] == 1
    assert sunrise_eve["missed"] == 1
    assert sunrise_eve["dropoffCount"] == 2
    assert sunrise_eve["completionRatePct"] == 33.3
    assert sunrise_eve["dropoffRatePct"] == 66.7
    assert sunrise_eve["configuredSlotMinutes"] == 15.0
    assert sunrise_eve["avgActualConsultationMinutes"] == 21.0
    assert sunrise_eve["paceDeltaMinutes"] == 6.0

    # Ensure unaccepted clinic & other doctor slots are absent
    slot_labels = {s["slotLabel"] for s in slots}
    assert "Pending Slot" not in slot_labels
    assert "Other Doc Slot" not in slot_labels

    # Single clinic filter narrows slotBreakdown strictly to cd1
    res_c1 = client.get(
        f"/api/doctor-portal/analytics/opd-summary?preset=last_7_days&clinicDoctorId={cd1_id}"
    )
    assert res_c1.status_code == 200, res_c1.text
    c1_slots = res_c1.json()["slotBreakdown"]
    assert len(c1_slots) == 2
    assert all(s["clinicDoctorId"] == cd1_id for s in c1_slots)
    assert [s["slotLabel"] for s in c1_slots] == ["Morning OPD", "Evening OPD"]


def test_doctor_password_reset_sends_same_otp_via_sms_and_email(monkeypatch):
    from sqlalchemy import select
    from app.models import CommunicationTemplate
    from app.services.messaging_service import ensure_default_templates

    doc_phone = "+919888600011"
    doc_email = "dr.dual.otp@test.digiq.in"

    sent_sms, sent_emails = _setup_isolated_reset_transports(
        monkeypatch, sms_sent=True, email_sent=True
    )

    with SessionLocal() as db:
        ensure_default_templates(db)
        sms_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "doctor_password_reset_otp",
            )
        )
        email_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "doctor_password_reset_link",
            )
        )
        assert sms_tpl is not None and email_tpl is not None
        assert email_tpl.is_active is True
        orig_sms_active = sms_tpl.is_active
        sms_tpl.is_active = True

        acct = DoctorAccount(
            phone=doc_phone,
            full_name="Ananya Dual",
            email=doc_email,
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(acct)
        db.commit()

    try:
        client = TestClient(app)
        res = client.post("/api/doctor-auth/forgot-password/send", json={"phone": doc_phone})
        assert res.status_code == 200, res.text
        body = res.json()

        assert body["channels"]["sms"]["sent"] is True
        assert body["channels"]["email"]["sent"] is True
        assert body["maskedEmail"] is not None
        assert "@" in body["maskedEmail"]
        assert "devOtp" not in body
        assert "SMS" in body["message"] and "email" in body["message"]

        from app.services import notification_jobs

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_sms) == 1
        assert len(sent_emails) == 1
        assert sent_emails[0]["to_email"] == doc_email
        assert sent_sms[0]["otp"] is not None
        assert sent_sms[0]["otp"] == sent_emails[0]["otp"]
        assert len(sent_sms[0]["otp"]) == 6

        # Both SMS and Email delivery attempts are logged in CommunicationLog
        with SessionLocal() as db:
            logs = db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.recipient.in_([doc_phone, doc_email]),
                    CommunicationLog.template_key.in_(
                        ["doctor_password_reset_otp", "doctor_password_reset_link"]
                    ),
                )
            ).all()
            assert {l.channel for l in logs} == {"sms", "email"}
            assert all(l.status == "sent" for l in logs)

        # The OTP delivered over email/SMS verifies cleanly
        verify_res = client.post(
            "/api/doctor-auth/forgot-password/verify",
            json={"challengeId": body["challengeId"], "otp": sent_emails[0]["otp"]},
        )
        assert verify_res.status_code == 200, verify_res.text
        assert verify_res.json()["verified"] is True
    finally:
        with SessionLocal() as db:
            sms_tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "doctor_password_reset_otp",
                )
            )
            if sms_tpl is not None:
                sms_tpl.is_active = orig_sms_active
            db.execute(delete(CommunicationLog).where(CommunicationLog.recipient == doc_email))
            db.commit()


def test_doctor_password_reset_falls_back_to_clinic_doctor_email_and_sms_only(monkeypatch):
    from sqlalchemy import select
    from app.models import CommunicationTemplate
    from app.services.messaging_service import ensure_default_templates

    clinic = _seed_clinic("+919999600021", "Fallback Clinic", "fallback-doc-reset-clinic")
    phone_with_linked_email = "+919888600021"
    linked_email = "dr.linked.fallback@test.digiq.in"
    phone_no_email = "+919888600022"

    sent_sms, sent_emails = _setup_isolated_reset_transports(
        monkeypatch, sms_sent=True, email_sent=True
    )

    with SessionLocal() as db:
        ensure_default_templates(db)
        sms_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "doctor_password_reset_otp",
            )
        )
        email_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "doctor_password_reset_link",
            )
        )
        assert sms_tpl is not None and email_tpl is not None
        orig_sms_active = sms_tpl.is_active
        orig_email_active = email_tpl.is_active
        sms_tpl.is_active = True
        email_tpl.is_active = True

        acct_linked = DoctorAccount(
            phone=phone_with_linked_email,
            full_name="Rohan Linked",
            email=None,
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        acct_no_email = DoctorAccount(
            phone=phone_no_email,
            full_name="Meera SmsOnly",
            email=None,
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add_all([acct_linked, acct_no_email])
        db.flush()

        db.add(
            ClinicDoctor(
                clinic_id=clinic.id,
                doctor_account_id=acct_linked.id,
                portal_link_status="accepted",
                full_name="Dr. Rohan Linked",
                specialization="General Medicine",
                phone=phone_with_linked_email,
                email=linked_email,
                status="active",
            )
        )
        db.commit()

    try:
        client = TestClient(app)

        # Case 1: DoctorAccount has no email, falls back to linked ClinicDoctor email
        res1 = client.post(
            "/api/doctor-auth/forgot-password/send",
            json={"phone": phone_with_linked_email},
        )
        assert res1.status_code == 200, res1.text
        b1 = res1.json()
        assert b1["channels"]["sms"]["sent"] is True
        assert b1["channels"]["email"]["sent"] is True
        assert b1["maskedEmail"] is not None
        assert "devOtp" not in b1
        from app.services import notification_jobs

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 1
        assert sent_emails[0]["to_email"] == linked_email
        assert sent_emails[0]["otp"] == sent_sms[0]["otp"]

        # Case 2: Doctor has no email anywhere -> SMS-only fallback without error
        res2 = client.post(
            "/api/doctor-auth/forgot-password/send",
            json={"phone": phone_no_email},
        )
        assert res2.status_code == 200, res2.text
        b2 = res2.json()
        assert b2["channels"]["sms"]["sent"] is True
        assert b2["channels"]["email"]["attempted"] is False
        assert b2["channels"]["email"]["sent"] is False
        assert b2["maskedEmail"] is None
        assert "devOtp" not in b2
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 1  # Still only the first doctor's email

        # Case 3: Neither SMS nor Email sends -> devOtp fallback is returned in non-production
        _setup_isolated_reset_transports(monkeypatch, sms_sent=False, email_sent=False)
        doctor_password_reset_rate_limiter.reset()
        with SessionLocal() as db:
            db.execute(delete(DoctorAuthChallenge))
            db.commit()
        res3 = client.post(
            "/api/doctor-auth/forgot-password/send",
            json={"phone": phone_no_email},
        )
        assert res3.status_code == 200, res3.text
        b3 = res3.json()
        assert b3["channels"]["sms"]["sent"] is False
        assert b3["channels"]["email"]["sent"] is False
        assert "devOtp" in b3 and len(b3["devOtp"]) == 6
    finally:
        with SessionLocal() as db:
            sms_tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "doctor_password_reset_otp",
                )
            )
            email_tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "email",
                    CommunicationTemplate.template_key == "doctor_password_reset_link",
                )
            )
            if sms_tpl is not None:
                sms_tpl.is_active = orig_sms_active
            if email_tpl is not None:
                email_tpl.is_active = orig_email_active
            db.execute(delete(CommunicationLog).where(CommunicationLog.recipient == linked_email))
            db.commit()


