"""
End-to-end backend tests for DigiQ QR Patient Slot Booking, Mobile OTP, and Token Generation:
- 30-day availability and live remaining spot calculation (slot duration / avg consultation minutes)
- Full-day and slot-level unavailability blocking
- Guest mobile OTP send (logged in Communication Logs), verify, and atomic slot booking
- Sequential token numbering (T-01, T-02, ...), tentative time, and 10-minute early arrival notice
- Full slot rejection (409 SLOT_FULL) and duplicate phone guard
- Real patient OTP sign-in/registration, session cookie + CSRF, one-step booking, My Tokens, and cancellation
- Group clinic branch isolation for doctor slots and bookings
"""

import sys
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    CommunicationLog,
    PatientAccount,
    PatientOtpChallenge,
    QueueBooking,
    QueueSession,
)
from app.security import (  # noqa: E402
    hash_password,
    patient_otp_send_rate_limiter,
    patient_otp_verify_rate_limiter,
)
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_CLINIC_PHONE_PREFIX = "+9199995"
TEST_PATIENT_PHONE_PREFIX = "+9188885"
STRONG_PW = "ClinicPortal#2026!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(QueueBooking).where(
                QueueBooking.patient_phone.like(f"{TEST_PATIENT_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(PatientOtpChallenge).where(
                PatientOtpChallenge.phone.like(f"{TEST_PATIENT_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(PatientAccount).where(
                PatientAccount.phone.like(f"{TEST_PATIENT_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"{TEST_PATIENT_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_CLINIC_PHONE_PREFIX}%")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    from app.services import messaging_service, notification_jobs, patient_booking_service
    from app.services.messaging_service import ChannelReadiness

    class _BlockedTransport:
        def __init__(self, *args, **kwargs):
            raise RuntimeError("External messaging transport disabled in test")

    monkeypatch.setattr(messaging_service.httpx, "Client", _BlockedTransport)
    monkeypatch.setattr(messaging_service.smtplib, "SMTP", _BlockedTransport)
    monkeypatch.setattr(messaging_service.smtplib, "SMTP_SSL", _BlockedTransport)
    monkeypatch.setattr(
        patient_booking_service,
        "check_template_sms_ready",
        lambda *args, **kwargs: ChannelReadiness(
            ready=False, reason="External messaging transport disabled in test"
        ),
    )
    patient_otp_send_rate_limiter.reset()
    patient_otp_verify_rate_limiter.reset()
    _cleanup()
    yield
    notification_jobs.wait_for_pending_notifications(timeout=5.0)
    _cleanup()
    patient_otp_send_rate_limiter.reset()
    patient_otp_verify_rate_limiter.reset()


def _seed_individual_clinic_with_doctor():
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0001",
            email="ind-book-test@digiq.test",
            clinic_name="Sunrise Heart Clinic",
            slug="sunrise-heart-test",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Residency Road",
            status="active",
        )
        db.add(clinic)
        db.flush()

        # 30-minute slot with 15-minute avg consultation => capacity = 2 spots!
        tomorrow = today_ist() + timedelta(days=1)
        day_after = today_ist() + timedelta(days=2)
        tomorrow_dow = VALID_DAYS[tomorrow.weekday()]
        day_after_dow = VALID_DAYS[day_after.weekday()]

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Ananya Rao",
            specialization="Cardiology",
            qualification="MD, DM",
            consultation_fee=700,
            avg_consultation_minutes=15,
            clinic_days=list({tomorrow_dow, day_after_dow}),
            clinic_start_time="10:00",
            clinic_end_time="11:30",
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot_small = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=None,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="10:30",
            label="Morning Express",
            display_order=0,
        )
        slot_blocked = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=None,
            day_of_week=tomorrow_dow,
            start_time="11:00",
            end_time="11:30",
            label="Late Morning",
            display_order=1,
        )
        slot_day_after = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=None,
            day_of_week=day_after_dow,
            start_time="10:00",
            end_time="11:00",
            label="Regular OPD",
            display_order=0,
        )
        db.add_all([slot_small, slot_blocked, slot_day_after])
        db.flush()

        # Block slot_blocked on tomorrow and full day on day_after
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=doctor.id,
                branch_id=None,
                unavailable_date=tomorrow,
                slot_id=slot_blocked.id,
                slot_start_time=slot_blocked.start_time,
                slot_end_time=slot_blocked.end_time,
                slot_label=slot_blocked.label,
                is_full_day=False,
                reason="Hospital rounds",
            )
        )
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=doctor.id,
                branch_id=None,
                unavailable_date=day_after,
                is_full_day=True,
                reason="Conference",
            )
        )
        db.commit()
        return {
            "clinic_slug": clinic.slug,
            "doctor_id": str(doctor.id),
            "slot_small_id": str(slot_small.id),
            "slot_blocked_id": str(slot_blocked.id),
            "tomorrow": tomorrow.isoformat(),
            "day_after": day_after.isoformat(),
        }
    finally:
        db.close()


def _seed_group_clinic_with_branches():
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0002",
            email="group-book-test@digiq.test",
            clinic_name="MetroCare Group",
            slug="metrocare-group-test",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(clinic)
        db.flush()

        branch_a = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Indiranagar Branch",
            pincode="560038",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="12th Main Indiranagar",
            is_primary=True,
            status="active",
        )
        branch_b = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Whitefield Branch",
            pincode="560066",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="ITPL Main Road",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_a, branch_b])
        db.flush()

        tomorrow = today_ist() + timedelta(days=1)
        tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=branch_a.id,
            full_name="Dr. Vikram Mehta",
            specialization="Orthopedics",
            avg_consultation_minutes=20,
            status="active",
        )
        db.add(doctor)
        db.flush()

        db.add_all(
            [
                ClinicDoctorBranchMapping(
                    doctor_id=doctor.id,
                    branch_id=branch_a.id,
                    clinic_days=[tomorrow_dow],
                    clinic_start_time="09:00",
                    clinic_end_time="10:00",
                    status="active",
                ),
                ClinicDoctorBranchMapping(
                    doctor_id=doctor.id,
                    branch_id=branch_b.id,
                    clinic_days=[tomorrow_dow],
                    clinic_start_time="14:00",
                    clinic_end_time="15:00",
                    status="active",
                ),
            ]
        )

        slot_a = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch_a.id,
            day_of_week=tomorrow_dow,
            start_time="09:00",
            end_time="10:00",
            label="Indiranagar Morning",
            display_order=0,
        )
        slot_b = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch_b.id,
            day_of_week=tomorrow_dow,
            start_time="14:00",
            end_time="15:00",
            label="Whitefield Afternoon",
            display_order=0,
        )
        db.add_all([slot_a, slot_b])
        db.commit()
        return {
            "clinic_slug": clinic.slug,
            "doctor_id": str(doctor.id),
            "branch_a_id": str(branch_a.id),
            "branch_b_id": str(branch_b.id),
            "slot_a_id": str(slot_a.id),
            "slot_b_id": str(slot_b.id),
            "tomorrow": tomorrow.isoformat(),
        }
    finally:
        db.close()


def test_availability_guest_otp_sequential_tokens_and_capacity_limit():
    seed = _seed_individual_clinic_with_doctor()
    client = TestClient(app)

    # 1. Check 31-day availability
    avail_resp = client.get(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/availability"
    )
    assert avail_resp.status_code == 200
    avail = avail_resp.json()
    assert len(avail["days"]) == 31
    assert avail["dateRange"]["maxHorizonDays"] == 30

    tomorrow_day = next(d for d in avail["days"] if d["date"] == seed["tomorrow"])
    day_after_day = next(d for d in avail["days"] if d["date"] == seed["day_after"])

    assert day_after_day["isFullDayUnavailable"] is True
    assert day_after_day["hasBookableSlots"] is False

    small_slot = next(s for s in tomorrow_day["slots"] if s["id"] == seed["slot_small_id"])
    blocked_slot = next(s for s in tomorrow_day["slots"] if s["id"] == seed["slot_blocked_id"])
    assert small_slot["totalSpots"] == 2
    assert small_slot["remainingSpots"] == 2
    assert small_slot["isBookable"] is True
    assert small_slot["nextTentativeTime"] == "10:00"
    assert small_slot["nextRecommendedArrivalTime"] == "09:50"
    assert blocked_slot["isUnavailable"] is True
    assert blocked_slot["isBookable"] is False

    # 2. Booking without guest OTP token fails
    unauth_resp = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_small_id"],
            "patientName": "Riya Sharma",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0001",
        },
    )
    assert unauth_resp.status_code == 401
    assert unauth_resp.json()["code"] == "GUEST_OTP_REQUIRED"

    # 3. Guest 1 OTP send -> verify -> book (Token T-01, 10:00 tentative, 09:50 arrival)
    client1 = TestClient(app)
    phone1 = f"{TEST_PATIENT_PHONE_PREFIX}0001"
    otp_send = client1.post(
        "/api/patient/guest/otp/send",
        json={"phone": phone1, "patientName": "Riya Sharma"},
    )
    assert otp_send.status_code == 200
    otp_data = otp_send.json()
    assert otp_data.get("devOtp")

    # Verify SMS delivery attempt was logged in Communication Logs
    db = SessionLocal()
    try:
        comm_log = db.scalar(
            select(CommunicationLog).where(
                CommunicationLog.recipient == phone1,
                CommunicationLog.template_key == "patient_guest_booking_otp",
            )
        )
        assert comm_log is not None
        assert comm_log.owner_type == "patient"
    finally:
        db.close()

    otp_verify = client1.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": otp_data["challengeId"], "otp": otp_data["devOtp"]},
    )
    assert otp_verify.status_code == 200
    v_token_1 = otp_verify.json()["verificationToken"]

    book1 = client1.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_small_id"],
            "patientName": "Riya Sharma",
            "patientPhone": phone1,
            "guestVerificationToken": v_token_1,
            "consentAccepted": True,
        },
    )
    assert book1.status_code == 201
    b1 = book1.json()["booking"]
    assert b1["tokenNumber"] == 1
    assert b1["tokenCode"] == "T1"
    assert b1["queuePosition"] == 1
    assert b1["tentativeTime"] == "10:00"
    assert b1["recommendedArrivalTime"] == "09:50"
    assert b1["remainingSpotsAfterBooking"] == 1

    # 4. Guest 2 books second (last) spot -> Token T-02, 10:15 tentative, 10:05 arrival
    client2 = TestClient(app)
    phone2 = f"{TEST_PATIENT_PHONE_PREFIX}0002"
    otp_send2 = client2.post("/api/patient/guest/otp/send", json={"phone": phone2})
    otp_verify2 = client2.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": otp_send2.json()["challengeId"], "otp": otp_send2.json()["devOtp"]},
    )
    v_token_2 = otp_verify2.json()["verificationToken"]

    book2 = client2.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_small_id"],
            "patientName": "Arjun Verma",
            "patientPhone": phone2,
            "guestVerificationToken": v_token_2,
            "consentAccepted": True,
        },
    )
    assert book2.status_code == 201
    b2 = book2.json()["booking"]
    assert b2["tokenNumber"] == 2
    assert b2["tokenCode"] == "T2"
    assert b2["queuePosition"] == 2
    assert b2["tentativeTime"] == "10:15"
    assert b2["recommendedArrivalTime"] == "10:05"
    assert b2["remainingSpotsAfterBooking"] == 0

    # 5. Guest 3 attempting to book full slot gets 409 SLOT_FULL
    client3 = TestClient(app)
    phone3 = f"{TEST_PATIENT_PHONE_PREFIX}0003"
    otp_send3 = client3.post("/api/patient/guest/otp/send", json={"phone": phone3})
    otp_verify3 = client3.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": otp_send3.json()["challengeId"], "otp": otp_send3.json()["devOtp"]},
    )
    book3 = client3.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_small_id"],
            "patientName": "Neha Kapoor",
            "patientPhone": phone3,
            "guestVerificationToken": otp_verify3.json()["verificationToken"],
        },
    )
    assert book3.status_code == 409
    assert book3.json()["code"] == "SLOT_FULL"

    # 6. Unavailable slot cannot be booked
    book_blocked = client3.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_blocked_id"],
            "patientName": "Neha Kapoor",
            "patientPhone": phone3,
            "guestVerificationToken": otp_verify3.json()["verificationToken"],
        },
    )
    assert book_blocked.status_code == 409
    assert book_blocked.json()["code"] == "SLOT_UNAVAILABLE"


def test_signed_in_patient_otp_auth_direct_booking_and_my_tokens():
    seed = _seed_group_clinic_with_branches()
    client = TestClient(app)

    patient_phone = f"{TEST_PATIENT_PHONE_PREFIX}0010"
    send_resp = client.post("/api/patient/auth/otp/send", json={"phone": patient_phone})
    assert send_resp.status_code == 200
    send_data = send_resp.json()
    assert send_data["accountExists"] is False
    assert send_data.get("devOtp")

    # Missing consent fails for new patient account creation
    no_consent_resp = client.post(
        "/api/patient/auth/otp/verify",
        json={
            "challengeId": send_data["challengeId"],
            "otp": send_data["devOtp"],
            "fullName": "Karan Malhotra",
            "email": "karan@example.com",
            "rememberMe": True,
        },
    )
    assert no_consent_resp.status_code == 400
    assert no_consent_resp.json()["code"] == "CONSENT_REQUIRED"

    verify_resp = client.post(
        "/api/patient/auth/otp/verify",
        json={
            "challengeId": send_data["challengeId"],
            "otp": send_data["devOtp"],
            "fullName": "Karan Malhotra",
            "email": "karan@example.com",
            "rememberMe": True,
            "consentAccepted": True,
        },
    )
    assert verify_resp.status_code == 200
    csrf_token = verify_resp.json()["csrfToken"]
    assert verify_resp.json()["patient"]["fullName"] == "Karan Malhotra"

    db = SessionLocal()
    try:
        created_patient = db.scalar(select(PatientAccount).where(PatientAccount.phone == patient_phone))
        assert created_patient is not None
        assert created_patient.consent_accepted_at is not None
    finally:
        db.close()

    # /auth/me works with cookie
    me_resp = client.get("/api/patient/auth/me")
    assert me_resp.status_code == 200
    assert me_resp.json()["patient"]["phone"] == patient_phone

    # Book directly at Branch A without guest OTP!
    book_a = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        headers={"X-CSRF-Token": csrf_token},
        json={
            "branchId": seed["branch_a_id"],
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_a_id"],
        },
    )
    assert book_a.status_code == 201
    booking_a = book_a.json()["booking"]
    assert booking_a["tokenCode"] == "T1"
    assert booking_a["bookingSource"] == "qr_patient"
    assert booking_a["tentativeTime"] == "09:00"
    assert booking_a["recommendedArrivalTime"] == "08:50"
    assert booking_a["branch"]["branchName"] == "Indiranagar Branch"

    # Branch B still has full 3 spots (60 min / 20 min avg)
    avail_b = client.get(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/availability",
        params={"branch": seed["branch_b_id"]},
    )
    assert avail_b.status_code == 200
    day_b = next(d for d in avail_b.json()["days"] if d["date"] == seed["tomorrow"])
    slot_b = next(s for s in day_b["slots"] if s["id"] == seed["slot_b_id"])
    assert slot_b["totalSpots"] == 3
    assert slot_b["remainingSpots"] == 3

    # My Tokens lists the booking
    my_tokens = client.get("/api/patient/bookings", params={"scope": "upcoming"})
    assert my_tokens.status_code == 200
    tokens = my_tokens.json()["bookings"]
    assert len(tokens) == 1
    assert tokens[0]["id"] == booking_a["id"]
    assert tokens[0]["patientsAhead"] == 0
    assert "8:50 AM" in tokens[0]["arrivalNotice"]

    # Cancel booking and confirm it frees up Branch A spot
    cancel_resp = client.post(
        f"/api/patient/bookings/{booking_a['id']}/cancel",
        headers={"X-CSRF-Token": csrf_token},
    )
    assert cancel_resp.status_code == 200
    assert cancel_resp.json()["booking"]["status"] == "cancelled"

    avail_a_after = client.get(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/availability",
        params={"branch": seed["branch_a_id"]},
    )
    day_a = next(d for d in avail_a_after.json()["days"] if d["date"] == seed["tomorrow"])
    slot_a = next(s for s in day_a["slots"] if s["id"] == seed["slot_a_id"])
    assert slot_a["remainingSpots"] == 3

    # Logout clears session
    logout_resp = client.post("/api/patient/auth/logout", headers={"X-CSRF-Token": csrf_token})
    assert logout_resp.status_code == 200
    assert client.get("/api/patient/auth/me").status_code == 401


def test_otp_send_hides_pii_and_cancellation_compacts_queue_positions():
    seed = _seed_group_clinic_with_branches()
    p1_phone = f"{TEST_PATIENT_PHONE_PREFIX}0021"
    p2_phone = f"{TEST_PATIENT_PHONE_PREFIX}0022"
    p3_phone = f"{TEST_PATIENT_PHONE_PREFIX}0023"

    def _signin(phone: str, name: str) -> tuple[TestClient, str]:
        c = TestClient(app)
        send_resp = c.post("/api/patient/auth/otp/send", json={"phone": phone})
        assert send_resp.status_code == 200
        send_data = send_resp.json()
        assert "patientName" not in send_data
        verify_resp = c.post(
            "/api/patient/auth/otp/verify",
            json={
                "challengeId": send_data["challengeId"],
                "otp": send_data["devOtp"],
                "fullName": name,
                "consentAccepted": True,
            },
        )
        assert verify_resp.status_code == 200
        return c, verify_resp.json()["csrfToken"]

    c1, csrf1 = _signin(p1_phone, "First Patient")
    c2, csrf2 = _signin(p2_phone, "Second Patient")
    c3, csrf3 = _signin(p3_phone, "Third Patient")

    # Even for an already-registered phone, OTP send must never leak patientName
    probe_client = TestClient(app)
    guest_probe = probe_client.post("/api/patient/guest/otp/send", json={"phone": p1_phone})
    assert guest_probe.status_code == 200
    assert "patientName" not in guest_probe.json()

    # T-01 (pos 1, 09:00) and T-02 (pos 2, 09:20) book into Branch A (capacity 3, avg 20 min)
    b1 = c1.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        headers={"X-CSRF-Token": csrf1},
        json={"branchId": seed["branch_a_id"], "bookingDate": seed["tomorrow"], "slotId": seed["slot_a_id"]},
    ).json()["booking"]
    b2 = c2.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        headers={"X-CSRF-Token": csrf2},
        json={"branchId": seed["branch_a_id"], "bookingDate": seed["tomorrow"], "slotId": seed["slot_a_id"]},
    ).json()["booking"]
    assert b1["tokenCode"] == "T1" and b1["queuePosition"] == 1 and b1["tentativeTime"] == "09:00"
    assert b2["tokenCode"] == "T2" and b2["queuePosition"] == 2 and b2["tentativeTime"] == "09:20"

    # T1 cancels -> T2 compacts to queuePosition=1 (09:00 / arrive 08:50)
    cancel1 = c1.post(f"/api/patient/bookings/{b1['id']}/cancel", headers={"X-CSRF-Token": csrf1})
    assert cancel1.status_code == 200

    # T3 books next -> gets token T3, queuePosition=2 (09:20 / arrive 09:10), NOT colliding with T2!
    b3 = c3.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        headers={"X-CSRF-Token": csrf3},
        json={"branchId": seed["branch_a_id"], "bookingDate": seed["tomorrow"], "slotId": seed["slot_a_id"]},
    ).json()["booking"]
    assert b3["tokenCode"] == "T3"
    assert b3["queuePosition"] == 2
    assert b3["tentativeTime"] == "09:20"
    assert b3["recommendedArrivalTime"] == "09:10"
    assert b3["patientsAhead"] == 1

    # Verify live My Tokens view for T-02 (0 ahead, pos 1) and T-03 (1 ahead, pos 2)
    t2_list = c2.get("/api/patient/bookings", params={"scope": "upcoming"}).json()["bookings"]
    t3_list = c3.get("/api/patient/bookings", params={"scope": "upcoming"}).json()["bookings"]
    assert len(t2_list) == 1
    assert t2_list[0]["tokenCode"] == b2["tokenCode"]
    assert t2_list[0]["queuePosition"] == 1
    assert t2_list[0]["tentativeTime"] == "09:00"
    assert t2_list[0]["patientsAhead"] == 0

    assert len(t3_list) == 1
    assert t3_list[0]["tokenCode"] == b3["tokenCode"]
    assert t3_list[0]["queuePosition"] == 2
    assert t3_list[0]["tentativeTime"] == "09:20"
    assert t3_list[0]["patientsAhead"] == 1


def test_guest_booking_auto_creates_patient_account_and_sets_session_cookies():
    seed = _seed_group_clinic_with_branches()
    client = TestClient(app)
    phone = f"{TEST_PATIENT_PHONE_PREFIX}0031"

    send_resp = client.post(
        "/api/patient/guest/otp/send",
        json={"phone": phone, "patientName": "Meera Nair"},
    )
    assert send_resp.status_code == 200
    send_data = send_resp.json()
    assert send_data["accountExists"] is False

    verify_resp = client.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": send_data["challengeId"], "otp": send_data["devOtp"]},
    )
    assert verify_resp.status_code == 200
    verify_data = verify_resp.json()
    assert verify_data["verified"] is True
    assert verify_data["signedIn"] is False
    assert verify_data["patient"] is None

    # Guest booking without consentAccepted is rejected before provisioning a new account
    no_consent_book = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "branchId": seed["branch_a_id"],
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_a_id"],
            "patientName": "Meera Nair",
            "patientPhone": phone,
            "patientEmail": "meera.nair@example.com",
            "patientAge": 32,
            "patientGender": "Female",
            "guestVerificationToken": verify_data["verificationToken"],
        },
    )
    assert no_consent_book.status_code == 400
    assert no_consent_book.json()["code"] == "CONSENT_REQUIRED"

    book_resp = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "branchId": seed["branch_a_id"],
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_a_id"],
            "patientName": "Meera Nair",
            "patientPhone": phone,
            "patientEmail": "meera.nair@example.com",
            "patientAge": 32,
            "patientGender": "Female",
            "guestVerificationToken": verify_data["verificationToken"],
            "consentAccepted": True,
        },
    )
    assert book_resp.status_code == 201
    book_data = book_resp.json()
    assert book_data["signedIn"] is True
    assert book_data["accountCreated"] is True
    db = SessionLocal()
    try:
        guest_account = db.scalar(select(PatientAccount).where(PatientAccount.phone == phone))
        assert guest_account is not None
        assert guest_account.consent_accepted_at is not None
    finally:
        db.close()
    assert book_data["patient"]["fullName"] == "Meera Nair"
    assert book_data["patient"]["email"] == "meera.nair@example.com"
    assert book_data["patient"]["age"] == 32
    assert book_data["patient"]["gender"] == "Female"
    assert book_data.get("csrfToken")

    # Persistent session + CSRF cookies are immediately active on the client
    me_resp = client.get("/api/patient/auth/me")
    assert me_resp.status_code == 200
    assert me_resp.json()["patient"]["phone"] == phone
    assert me_resp.json()["patient"]["email"] == "meera.nair@example.com"

    # Patient bookings endpoint returns the newly booked token and summary
    my_bookings = client.get("/api/patient/bookings", params={"scope": "all"})
    assert my_bookings.status_code == 200
    payload = my_bookings.json()
    assert payload["summary"] == {"total": 1, "booked": 1, "visited": 0, "cancelledOrMissed": 0}
    assert len(payload["bookings"]) == 1
    assert payload["bookings"][0]["id"] == book_data["booking"]["id"]

    # Subsequent booking at Branch B works directly without repeating OTP
    csrf = book_data["csrfToken"]
    book_b = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        headers={"X-CSRF-Token": csrf},
        json={
            "branchId": seed["branch_b_id"],
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_b_id"],
        },
    )
    assert book_b.status_code == 201
    assert book_b.json()["accountCreated"] is False
    assert book_b.json()["booking"]["bookingSource"] == "qr_patient"


def test_returning_patient_recognized_on_guest_otp_verify_and_links_prior_bookings():
    seed = _seed_individual_clinic_with_doctor()
    phone = f"{TEST_PATIENT_PHONE_PREFIX}0032"

    # Seed an active patient account and a prior unlinked guest QueueBooking for the same phone
    db = SessionLocal()
    try:
        clinic = db.scalar(select(ClinicRegistration).where(ClinicRegistration.slug == seed["clinic_slug"]))
        doctor = db.scalar(select(ClinicDoctor).where(ClinicDoctor.id == seed["doctor_id"]))
        assert clinic is not None and doctor is not None

        account = PatientAccount(
            phone=phone,
            full_name="Siddharth Rao",
            email="sid@example.com",
            status="active",
        )
        db.add(account)
        db.flush()

        prior_guest_booking = QueueBooking(
            clinic_id=clinic.id,
            branch_id=None,
            doctor_id=doctor.id,
            slot_id=None,
            patient_id=None,
            booking_date=today_ist() - timedelta(days=3),
            slot_start_time="10:00",
            slot_end_time="10:30",
            slot_label="Morning Express",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            booking_source="qr_guest",
            patient_name="Siddharth Rao",
            patient_phone=phone,
            avg_consultation_minutes=15,
            tentative_time="10:00",
            recommended_arrival_time="09:50",
            status="completed",
        )
        db.add(prior_guest_booking)
        db.commit()
        prior_id = prior_guest_booking.id
        account_id = account.id
    finally:
        db.close()

    # Returning patient on a fresh device enters mobile in guest OTP flow
    fresh_client = TestClient(app)
    send_resp = fresh_client.post("/api/patient/guest/otp/send", json={"phone": phone})
    assert send_resp.status_code == 200
    send_data = send_resp.json()
    assert send_data["accountExists"] is True

    verify_resp = fresh_client.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": send_data["challengeId"], "otp": send_data["devOtp"]},
    )
    assert verify_resp.status_code == 200
    verify_data = verify_resp.json()
    assert verify_data["verified"] is True
    assert verify_data["signedIn"] is True
    assert verify_data["accountCreated"] is False
    assert verify_data["patient"]["fullName"] == "Siddharth Rao"
    assert verify_data.get("csrfToken")

    # Immediately authenticated via cookies on this fresh client
    me_resp = fresh_client.get("/api/patient/auth/me")
    assert me_resp.status_code == 200
    assert me_resp.json()["patient"]["id"] == str(account_id)

    # Prior unlinked guest booking is now linked to the patient account
    db = SessionLocal()
    try:
        refreshed = db.get(QueueBooking, prior_id)
        assert refreshed is not None
        assert refreshed.patient_id == account_id
    finally:
        db.close()

    bookings_resp = fresh_client.get("/api/patient/bookings", params={"scope": "visited"})
    assert bookings_resp.status_code == 200
    assert bookings_resp.json()["summary"] == {
        "total": 1,
        "booked": 0,
        "visited": 1,
        "cancelledOrMissed": 0,
    }
    assert len(bookings_resp.json()["bookings"]) == 1
    assert bookings_resp.json()["bookings"][0]["id"] == str(prior_id)


def test_patient_bookings_summary_counts_and_scope_filters():
    seed = _seed_individual_clinic_with_doctor()
    phone = f"{TEST_PATIENT_PHONE_PREFIX}0033"

    # Sign in patient via OTP
    client = TestClient(app)
    send_resp = client.post("/api/patient/auth/otp/send", json={"phone": phone})
    verify_resp = client.post(
        "/api/patient/auth/otp/verify",
        json={
            "challengeId": send_resp.json()["challengeId"],
            "otp": send_resp.json()["devOtp"],
            "fullName": "Anjali Deshmukh",
            "consentAccepted": True,
        },
    )
    assert verify_resp.status_code == 200
    patient_id = verify_resp.json()["patient"]["id"]

    # Seed bookings across all status buckets: booked, in_consultation, completed, cancelled, missed
    db = SessionLocal()
    try:
        clinic = db.scalar(select(ClinicRegistration).where(ClinicRegistration.slug == seed["clinic_slug"]))
        doctor = db.scalar(select(ClinicDoctor).where(ClinicDoctor.id == seed["doctor_id"]))
        assert clinic is not None and doctor is not None

        today = today_ist()
        statuses = [
            ("booked", today + timedelta(days=1), 1),
            ("in_consultation", today, 2),
            ("completed", today - timedelta(days=2), 3),
            ("cancelled", today - timedelta(days=1), 4),
            ("missed", today - timedelta(days=4), 5),
        ]
        for st, b_date, num in statuses:
            db.add(
                QueueBooking(
                    clinic_id=clinic.id,
                    branch_id=None,
                    doctor_id=doctor.id,
                    slot_id=None,
                    patient_id=patient_id,
                    booking_date=b_date,
                    slot_start_time="10:00",
                    slot_end_time="10:30",
                    slot_label="Morning Express",
                    token_number=num,
                    token_code=f"T-{num:02d}",
                    queue_position=1,
                    booking_source="qr_patient",
                    patient_name="Anjali Deshmukh",
                    patient_phone=phone,
                    avg_consultation_minutes=15,
                    tentative_time="10:00",
                    recommended_arrival_time="09:50",
                    status=st,
                )
            )
        db.commit()
    finally:
        db.close()

    expected_summary = {"total": 5, "booked": 2, "visited": 1, "cancelledOrMissed": 2}

    all_resp = client.get("/api/patient/bookings", params={"scope": "all"})
    assert all_resp.status_code == 200
    assert all_resp.json()["summary"] == expected_summary
    assert all_resp.json()["totalCount"] == 5

    upcoming_resp = client.get("/api/patient/bookings", params={"scope": "upcoming"})
    assert upcoming_resp.status_code == 200
    assert upcoming_resp.json()["summary"] == expected_summary
    assert {b["status"] for b in upcoming_resp.json()["bookings"]} == {"booked", "in_consultation"}

    visited_resp = client.get("/api/patient/bookings", params={"scope": "visited"})
    assert visited_resp.status_code == 200
    assert visited_resp.json()["summary"] == expected_summary
    assert [b["status"] for b in visited_resp.json()["bookings"]] == ["completed"]

    cancelled_resp = client.get("/api/patient/bookings", params={"scope": "cancelled"})
    assert cancelled_resp.status_code == 200
    assert cancelled_resp.json()["summary"] == expected_summary
    assert {b["status"] for b in cancelled_resp.json()["bookings"]} == {"cancelled", "missed"}


def test_patient_profile_update_persists_and_enforces_csrf_and_validation():
    phone = f"{TEST_PATIENT_PHONE_PREFIX}0034"
    client = TestClient(app)

    # Unauthenticated PATCH is rejected
    unauth_resp = client.patch("/api/patient/profile", json={"fullName": "Unauthorized User"})
    assert unauth_resp.status_code == 401

    # Sign in patient via OTP
    send_resp = client.post("/api/patient/auth/otp/send", json={"phone": phone})
    assert send_resp.status_code == 200
    verify_resp = client.post(
        "/api/patient/auth/otp/verify",
        json={
            "challengeId": send_resp.json()["challengeId"],
            "otp": send_resp.json()["devOtp"],
            "fullName": "Karan Mehta",
            "consentAccepted": True,
        },
    )
    assert verify_resp.status_code == 200
    csrf = verify_resp.json()["csrfToken"]

    # Missing CSRF header is rejected with 403
    no_csrf_resp = client.patch("/api/patient/profile", json={"fullName": "Karan M."})
    assert no_csrf_resp.status_code == 403
    assert no_csrf_resp.json()["code"] == "CSRF_INVALID"

    # Wrong CSRF header is rejected with 403
    bad_csrf_resp = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": "wrong-token"},
        json={"fullName": "Karan M."},
    )
    assert bad_csrf_resp.status_code == 403

    # Full valid profile update succeeds and persists to DB & /auth/me
    update_resp = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={
            "fullName": "Karan Rajesh Mehta",
            "email": "Karan.Mehta@Example.com",
            "age": 36,
            "gender": "male",
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()["patient"]
    assert updated["fullName"] == "Karan Rajesh Mehta"
    assert updated["email"] == "karan.mehta@example.com"
    assert updated["age"] == 36
    assert updated["gender"] == "Male"

    me_resp = client.get("/api/patient/auth/me")
    assert me_resp.status_code == 200
    assert me_resp.json()["patient"]["fullName"] == "Karan Rajesh Mehta"
    assert me_resp.json()["patient"]["email"] == "karan.mehta@example.com"
    assert me_resp.json()["patient"]["age"] == 36
    assert me_resp.json()["patient"]["gender"] == "Male"

    # Partial update preserves untouched fields
    partial_resp = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"age": 37},
    )
    assert partial_resp.status_code == 200
    assert partial_resp.json()["patient"]["fullName"] == "Karan Rajesh Mehta"
    assert partial_resp.json()["patient"]["email"] == "karan.mehta@example.com"
    assert partial_resp.json()["patient"]["age"] == 37
    assert partial_resp.json()["patient"]["gender"] == "Male"

    # Clearing optional fields with empty string / null succeeds
    clear_resp = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"email": "", "age": None, "gender": ""},
    )
    assert clear_resp.status_code == 200
    cleared = clear_resp.json()["patient"]
    assert cleared["fullName"] == "Karan Rajesh Mehta"
    assert cleared["email"] is None
    assert cleared["age"] is None
    assert cleared["gender"] is None

    # Validation errors return 400 with descriptive codes
    short_name = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"fullName": "A"},
    )
    assert short_name.status_code == 400
    assert short_name.json()["code"] == "FULL_NAME_INVALID"

    bad_email = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"email": "not-an-email"},
    )
    assert bad_email.status_code == 400
    assert bad_email.json()["code"] == "INVALID_EMAIL"

    bad_age_high = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"age": 125},
    )
    assert bad_age_high.status_code == 400
    assert bad_age_high.json()["code"] == "INVALID_AGE"

    bad_age_low = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"age": -2},
    )
    assert bad_age_low.status_code == 400
    assert bad_age_low.json()["code"] == "INVALID_AGE"

    bad_gender = client.patch(
        "/api/patient/profile",
        headers={"X-CSRF-Token": csrf},
        json={"gender": "Alien"},
    )
    assert bad_gender.status_code == 400
    assert bad_gender.json()["code"] == "INVALID_GENDER"


def _seed_bookings_for_dates(
    db,
    *,
    clinic_id,
    doctor_id,
    branch_id,
    slot_id,
    slot_start_time: str,
    slot_end_time: str,
    dates_and_counts: list[tuple],
    phone_start: int = 5000,
    status: str = "booked",
) -> list[QueueBooking]:
    created: list[QueueBooking] = []
    seq = phone_start
    for booking_date, count in dates_and_counts:
        for pos in range(1, count + 1):
            seq += 1
            b = QueueBooking(
                clinic_id=clinic_id,
                branch_id=branch_id,
                doctor_id=doctor_id,
                slot_id=slot_id,
                booking_date=booking_date,
                slot_start_time=slot_start_time,
                slot_end_time=slot_end_time,
                slot_label="OPD Slot",
                token_number=pos,
                token_code=f"T-{pos:02d}",
                queue_position=pos,
                booking_source="qr_guest",
                patient_name=f"Patient {seq}",
                patient_phone=f"{TEST_PATIENT_PHONE_PREFIX}{seq:04d}",
                avg_consultation_minutes=15,
                tentative_time=slot_start_time,
                recommended_arrival_time=slot_start_time,
                status=status,
            )
            db.add(b)
            created.append(b)
    db.flush()
    return created


def _verify_guest_otp(client: TestClient, phone: str, name: str = "Horizon Guest") -> str:
    send_resp = client.post(
        "/api/patient/guest/otp/send",
        json={"phone": phone, "patientName": name},
    )
    assert send_resp.status_code == 200
    send_data = send_resp.json()
    verify_resp = client.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": send_data["challengeId"], "otp": send_data["devOtp"]},
    )
    assert verify_resp.status_code == 200
    return verify_resp.json()["verificationToken"]


def test_dynamic_booking_horizon_expands_at_70_percent_and_validates_bookings():
    today = today_ist()
    tomorrow = today + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0010",
            email="horizon-test@digiq.test",
            clinic_name="Horizon Care Clinic",
            slug="horizon-care-test",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="10 MG Road",
            status="active",
        )
        db.add(clinic)
        db.flush()

        # 10:00-12:30 with 15 min avg = 10 spots per occurrence
        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Meera Kulkarni",
            specialization="Dermatology",
            avg_consultation_minutes=15,
            clinic_days=[tomorrow_dow],
            clinic_start_time="10:00",
            clinic_end_time="12:30",
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=None,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="12:30",
            label="Morning OPD",
            display_order=0,
        )
        db.add(slot)
        db.commit()

        clinic_id = clinic.id
        clinic_slug = clinic.slug
        doctor_id = doctor.id
        slot_id = slot.id
    finally:
        db.close()

    base_dates = [
        today + timedelta(days=offset)
        for offset in range(1, 31)
        if (today + timedelta(days=offset)).weekday() == tomorrow.weekday()
    ]
    ext1_dates = [
        today + timedelta(days=offset)
        for offset in range(31, 46)
        if (today + timedelta(days=offset)).weekday() == tomorrow.weekday()
    ]
    beyond_ext1_dates = [
        today + timedelta(days=offset)
        for offset in range(46, 60)
        if (today + timedelta(days=offset)).weekday() == tomorrow.weekday()
    ]
    assert len(base_dates) >= 4
    assert len(ext1_dates) >= 2
    assert len(beyond_ext1_dates) >= 1

    base_capacity = len(base_dates) * 10
    threshold_spots = (base_capacity * 70 + 99) // 100  # exact ceiling of 70%

    client = TestClient(app)

    # 1. Default 0% occupancy -> 30-day base horizon (31 days inclusive)
    resp = client.get(f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["days"]) == 31
    assert data["dateRange"]["maxHorizonDays"] == 30
    assert data["dateRange"]["baseHorizonDays"] == 30
    assert data["dateRange"]["extendedDays"] == 0
    assert data["dateRange"]["isExtended"] is False
    assert data["dateRange"]["activeCapacitySpots"] == base_capacity
    assert data["dateRange"]["activeBookedSpots"] == 0

    # Booking inside +31..+45 is rejected while horizon is 30 days
    guest_phone_reject = f"{TEST_PATIENT_PHONE_PREFIX}9001"
    token_reject = _verify_guest_otp(client, guest_phone_reject)
    reject_resp = client.post(
        f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
        json={
            "bookingDate": ext1_dates[0].isoformat(),
            "slotId": str(slot_id),
            "patientName": "Horizon Guest",
            "patientPhone": guest_phone_reject,
            "guestVerificationToken": token_reject,
            "consentAccepted": True,
        },
    )
    assert reject_resp.status_code == 400
    assert reject_resp.json()["code"] == "DATE_OUT_OF_RANGE"

    # 2. Seed bookings to 1 spot below 70% -> still 30-day horizon
    below_target = threshold_spots - 1
    per_date_plan: list[tuple] = []
    remaining = below_target
    for d in base_dates:
        take = min(10, remaining)
        if take > 0:
            per_date_plan.append((d, take))
            remaining -= take

    db = SessionLocal()
    try:
        _seed_bookings_for_dates(
            db,
            clinic_id=clinic_id,
            doctor_id=doctor_id,
            branch_id=None,
            slot_id=slot_id,
            slot_start_time="10:00",
            slot_end_time="12:30",
            dates_and_counts=per_date_plan,
            phone_start=1000,
        )
        db.commit()
    finally:
        db.close()

    resp_below = client.get(f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability")
    assert resp_below.status_code == 200
    below_data = resp_below.json()
    assert len(below_data["days"]) == 31
    assert below_data["dateRange"]["maxHorizonDays"] == 30
    assert below_data["dateRange"]["isExtended"] is False

    # 3. Add 1 booking to hit >= 70% -> opens +15 days (today through today + 45 days = 46 days)
    db = SessionLocal()
    try:
        # Place the tipping booking on the last base date (which still has open capacity)
        last_base_date = base_dates[-1]
        existing_on_last = sum(c for d, c in per_date_plan if d == last_base_date)
        tipping_booking = QueueBooking(
            clinic_id=clinic_id,
            branch_id=None,
            doctor_id=doctor_id,
            slot_id=slot_id,
            booking_date=last_base_date,
            slot_start_time="10:00",
            slot_end_time="12:30",
            slot_label="OPD Slot",
            token_number=existing_on_last + 1,
            token_code=f"T-{existing_on_last + 1:02d}",
            queue_position=existing_on_last + 1,
            booking_source="qr_guest",
            patient_name="Tipping Patient",
            patient_phone=f"{TEST_PATIENT_PHONE_PREFIX}2001",
            avg_consultation_minutes=15,
            tentative_time="10:00",
            recommended_arrival_time="10:00",
            status="booked",
        )
        db.add(tipping_booking)
        db.commit()
        tipping_booking_id = tipping_booking.id
    finally:
        db.close()

    resp_ext = client.get(f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability")
    assert resp_ext.status_code == 200
    ext_data = resp_ext.json()
    assert len(ext_data["days"]) == 46
    assert ext_data["dateRange"]["maxHorizonDays"] == 45
    assert ext_data["dateRange"]["extendedDays"] == 15
    assert ext_data["dateRange"]["isExtended"] is True
    assert ext_data["dateRange"]["endDate"] == (today + timedelta(days=45)).isoformat()

    # 4. Booking inside newly opened 15-day extension succeeds
    guest_phone_ok = f"{TEST_PATIENT_PHONE_PREFIX}9002"
    token_ok = _verify_guest_otp(client, guest_phone_ok)
    ok_resp = client.post(
        f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
        json={
            "bookingDate": ext1_dates[0].isoformat(),
            "slotId": str(slot_id),
            "patientName": "Extended Window Patient",
            "patientPhone": guest_phone_ok,
            "guestVerificationToken": token_ok,
            "consentAccepted": True,
        },
    )
    assert ok_resp.status_code == 201
    assert ok_resp.json()["booking"]["bookingDate"] == ext1_dates[0].isoformat()

    # 5. Booking beyond the effective 45-day window is still rejected
    far_client = TestClient(app)
    guest_phone_far = f"{TEST_PATIENT_PHONE_PREFIX}9003"
    token_far = _verify_guest_otp(far_client, guest_phone_far)
    far_resp = far_client.post(
        f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
        json={
            "bookingDate": beyond_ext1_dates[0].isoformat(),
            "slotId": str(slot_id),
            "patientName": "Too Far Patient",
            "patientPhone": guest_phone_far,
            "guestVerificationToken": token_far,
            "consentAccepted": True,
        },
    )
    assert far_resp.status_code == 400
    assert far_resp.json()["code"] == "DATE_OUT_OF_RANGE"

    # 6. Cancelling the tipping booking drops base window below 70% -> shrinks back to 30 days
    db = SessionLocal()
    try:
        tb = db.get(QueueBooking, tipping_booking_id)
        assert tb is not None
        tb.status = "cancelled"
        db.commit()
    finally:
        db.close()

    resp_cancelled = client.get(f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability")
    assert resp_cancelled.status_code == 200
    cancelled_data = resp_cancelled.json()
    assert len(cancelled_data["days"]) == 31
    assert cancelled_data["dateRange"]["maxHorizonDays"] == 30
    assert cancelled_data["dateRange"]["isExtended"] is False

    # 7. Unavailable day and stopped session are excluded from active capacity (do not skew denominator)
    db = SessionLocal()
    try:
        # Mark the last (least-booked) base date as stopped and second-to-last as full-day unavailable
        db.add(
            QueueSession(
                clinic_id=clinic_id,
                branch_id=None,
                doctor_id=doctor_id,
                queue_date=base_dates[-1],
                slot_start_time="10:00",
                slot_end_time="12:30",
                status="stopped",
                status_reason="Emergency leave",
            )
        )
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=doctor_id,
                branch_id=None,
                unavailable_date=base_dates[-2],
                is_full_day=True,
                reason="Conference",
            )
        )
        db.commit()
    finally:
        db.close()

    # The remaining base dates (base_dates[:-2]) are 100% booked -> >= 70% -> expands to 45 days!
    resp_excl = client.get(f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability")
    assert resp_excl.status_code == 200
    excl_data = resp_excl.json()
    assert excl_data["dateRange"]["maxHorizonDays"] == 45
    assert excl_data["dateRange"]["isExtended"] is True
    # Active capacity excludes the 2 blocked base dates (20 spots removed from base + ext1 active slots)
    expected_active_cap = (len(base_dates) - 2 + len(ext1_dates)) * 10
    assert excl_data["dateRange"]["activeCapacitySpots"] == expected_active_cap


def test_dynamic_booking_horizon_rolling_multi_step_expansion():
    today = today_ist()
    tomorrow = today + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0011",
            email="rolling-horizon@digiq.test",
            clinic_name="Rolling Horizon Clinic",
            slug="rolling-horizon-test",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="20 Brigade Road",
            status="active",
        )
        db.add(clinic)
        db.flush()

        # 10:00-11:00 with 15 min avg = 4 spots per occurrence
        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Arjun Nair",
            specialization="Neurology",
            avg_consultation_minutes=15,
            clinic_days=[tomorrow_dow],
            clinic_start_time="10:00",
            clinic_end_time="11:00",
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=None,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="11:00",
            label="Neuro OPD",
            display_order=0,
        )
        db.add(slot)
        db.flush()

        # Book 100% of slots through day +45 (so both 30-day and 45-day windows are >= 70% booked,
        # while the 60-day window stays >= 70%? Wait: let's book 80% of 0..45 so 0..30 >= 70%,
        # 0..45 >= 70%, and 0..60 < 70%!)
        dates_0_30 = [
            today + timedelta(days=o)
            for o in range(1, 31)
            if (today + timedelta(days=o)).weekday() == tomorrow.weekday()
        ]
        dates_31_45 = [
            today + timedelta(days=o)
            for o in range(31, 46)
            if (today + timedelta(days=o)).weekday() == tomorrow.weekday()
        ]
        # 3 out of 4 spots (75%) on every occurrence in 0..45:
        # - Window 0..30: 75% >= 70% -> expands to 45
        # - Window 0..45: 75% >= 70% -> expands to 60
        # - Window 0..60: 75% * (len(0..45) / len(0..60)) = 75% * (6/8 or 7/9) <= 58.3% < 70% -> stops at 60!
        plan = [(d, 3) for d in dates_0_30 + dates_31_45]
        _seed_bookings_for_dates(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            branch_id=None,
            slot_id=slot.id,
            slot_start_time="10:00",
            slot_end_time="11:00",
            dates_and_counts=plan,
            phone_start=3000,
        )
        db.commit()
        clinic_slug = clinic.slug
        doctor_id = doctor.id
    finally:
        db.close()

    client = TestClient(app)
    resp = client.get(f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["days"]) == 61
    assert data["dateRange"]["maxHorizonDays"] == 60
    assert data["dateRange"]["baseHorizonDays"] == 30
    assert data["dateRange"]["extendedDays"] == 30
    assert data["dateRange"]["isExtended"] is True
    assert data["dateRange"]["endDate"] == (today + timedelta(days=60)).isoformat()


def test_dynamic_booking_horizon_isolated_per_branch_for_group_clinic():
    today = today_ist()
    tomorrow = today + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0012",
            email="branch-horizon@digiq.test",
            clinic_name="Branch Horizon Group",
            slug="branch-horizon-group-test",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(clinic)
        db.flush()

        branch_a = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Koramangala Branch",
            pincode="560034",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="80 Feet Road",
            is_primary=True,
            status="active",
        )
        branch_b = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Jayanagar Branch",
            pincode="560041",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="4th Block Jayanagar",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_a, branch_b])
        db.flush()

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=branch_a.id,
            full_name="Dr. Siddharth Verma",
            specialization="Orthopedics",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        db.add_all(
            [
                ClinicDoctorBranchMapping(doctor_id=doctor.id, branch_id=branch_a.id, status="active"),
                ClinicDoctorBranchMapping(doctor_id=doctor.id, branch_id=branch_b.id, status="active"),
            ]
        )

        slot_a = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch_a.id,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="11:00",
            label="Branch A OPD",
            display_order=0,
        )
        slot_b = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch_b.id,
            day_of_week=tomorrow_dow,
            start_time="14:00",
            end_time="15:00",
            label="Branch B OPD",
            display_order=0,
        )
        db.add_all([slot_a, slot_b])
        db.flush()

        # Book 3/4 spots (75%) on Branch A across days 1..30, leave Branch B empty
        dates_0_30 = [
            today + timedelta(days=o)
            for o in range(1, 31)
            if (today + timedelta(days=o)).weekday() == tomorrow.weekday()
        ]
        _seed_bookings_for_dates(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            branch_id=branch_a.id,
            slot_id=slot_a.id,
            slot_start_time="10:00",
            slot_end_time="11:00",
            dates_and_counts=[(d, 3) for d in dates_0_30],
            phone_start=4000,
        )
        db.commit()

        clinic_slug = clinic.slug
        doctor_id = str(doctor.id)
        branch_a_id = str(branch_a.id)
        branch_b_id = str(branch_b.id)
    finally:
        db.close()

    client = TestClient(app)

    resp_a = client.get(
        f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability",
        params={"branch": branch_a_id},
    )
    assert resp_a.status_code == 200
    data_a = resp_a.json()
    assert len(data_a["days"]) == 46
    assert data_a["dateRange"]["maxHorizonDays"] == 45
    assert data_a["dateRange"]["extendedDays"] == 15
    assert data_a["dateRange"]["isExtended"] is True

    resp_b = client.get(
        f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability",
        params={"branch": branch_b_id},
    )
    assert resp_b.status_code == 200
    data_b = resp_b.json()
    assert len(data_b["days"]) == 31
    assert data_b["dateRange"]["maxHorizonDays"] == 30
    assert data_b["dateRange"]["extendedDays"] == 0
    assert data_b["dateRange"]["isExtended"] is False




