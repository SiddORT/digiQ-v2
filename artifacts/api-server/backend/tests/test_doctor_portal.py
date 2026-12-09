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
    clinic_login_rate_limiter.reset()
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    doctor_password_reset_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()
    clinic_login_rate_limiter.reset()
    doctor_login_rate_limiter.reset()
    doctor_otp_send_rate_limiter.reset()
    doctor_otp_verify_rate_limiter.reset()
    doctor_password_reset_rate_limiter.reset()


def test_full_doctor_invite_otp_activation_multi_clinic_opd_and_patients():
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
