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
def clean_state():
    patient_otp_send_rate_limiter.reset()
    patient_otp_verify_rate_limiter.reset()
    _cleanup()
    yield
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
    phone1 = f"{TEST_PATIENT_PHONE_PREFIX}0001"
    otp_send = client.post(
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

    otp_verify = client.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": otp_data["challengeId"], "otp": otp_data["devOtp"]},
    )
    assert otp_verify.status_code == 200
    v_token_1 = otp_verify.json()["verificationToken"]

    book1 = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_small_id"],
            "patientName": "Riya Sharma",
            "patientPhone": phone1,
            "guestVerificationToken": v_token_1,
        },
    )
    assert book1.status_code == 201
    b1 = book1.json()["booking"]
    assert b1["tokenNumber"] == 1
    assert b1["tokenCode"] == "T-01"
    assert b1["queuePosition"] == 1
    assert b1["tentativeTime"] == "10:00"
    assert b1["recommendedArrivalTime"] == "09:50"
    assert b1["remainingSpotsAfterBooking"] == 1

    # 4. Guest 2 books second (last) spot -> Token T-02, 10:15 tentative, 10:05 arrival
    phone2 = f"{TEST_PATIENT_PHONE_PREFIX}0002"
    otp_send2 = client.post("/api/patient/guest/otp/send", json={"phone": phone2})
    otp_verify2 = client.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": otp_send2.json()["challengeId"], "otp": otp_send2.json()["devOtp"]},
    )
    v_token_2 = otp_verify2.json()["verificationToken"]

    book2 = client.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        json={
            "bookingDate": seed["tomorrow"],
            "slotId": seed["slot_small_id"],
            "patientName": "Arjun Verma",
            "patientPhone": phone2,
            "guestVerificationToken": v_token_2,
        },
    )
    assert book2.status_code == 201
    b2 = book2.json()["booking"]
    assert b2["tokenNumber"] == 2
    assert b2["tokenCode"] == "T-02"
    assert b2["queuePosition"] == 2
    assert b2["tentativeTime"] == "10:15"
    assert b2["recommendedArrivalTime"] == "10:05"
    assert b2["remainingSpotsAfterBooking"] == 0

    # 5. Guest 3 attempting to book full slot gets 409 SLOT_FULL
    phone3 = f"{TEST_PATIENT_PHONE_PREFIX}0003"
    otp_send3 = client.post("/api/patient/guest/otp/send", json={"phone": phone3})
    otp_verify3 = client.post(
        "/api/patient/guest/otp/verify",
        json={"challengeId": otp_send3.json()["challengeId"], "otp": otp_send3.json()["devOtp"]},
    )
    book3 = client.post(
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
    book_blocked = client.post(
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

    verify_resp = client.post(
        "/api/patient/auth/otp/verify",
        json={
            "challengeId": send_data["challengeId"],
            "otp": send_data["devOtp"],
            "fullName": "Karan Malhotra",
            "email": "karan@example.com",
            "rememberMe": True,
        },
    )
    assert verify_resp.status_code == 200
    csrf_token = verify_resp.json()["csrfToken"]
    assert verify_resp.json()["patient"]["fullName"] == "Karan Malhotra"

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
    assert booking_a["tokenCode"] == "T-01"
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
    assert b1["tokenCode"] == "T-01" and b1["queuePosition"] == 1 and b1["tentativeTime"] == "09:00"
    assert b2["tokenCode"] == "T-02" and b2["queuePosition"] == 2 and b2["tentativeTime"] == "09:20"

    # T-01 cancels -> T-02 compacts to queuePosition=1 (09:00 / arrive 08:50)
    cancel1 = c1.post(f"/api/patient/bookings/{b1['id']}/cancel", headers={"X-CSRF-Token": csrf1})
    assert cancel1.status_code == 200

    # T-03 books next -> gets token T-03, queuePosition=2 (09:20 / arrive 09:10), NOT colliding with T-02!
    b3 = c3.post(
        f"/api/patient/public/{seed['clinic_slug']}/doctors/{seed['doctor_id']}/book",
        headers={"X-CSRF-Token": csrf3},
        json={"branchId": seed["branch_a_id"], "bookingDate": seed["tomorrow"], "slotId": seed["slot_a_id"]},
    ).json()["booking"]
    assert b3["tokenCode"] == "T-03"
    assert b3["queuePosition"] == 2
    assert b3["tentativeTime"] == "09:20"
    assert b3["recommendedArrivalTime"] == "09:10"
    assert b3["patientsAhead"] == 1

    # Verify live My Tokens view for T-02 (0 ahead, pos 1) and T-03 (1 ahead, pos 2)
    t2_list = c2.get("/api/patient/bookings", params={"scope": "upcoming"}).json()["bookings"]
    t3_list = c3.get("/api/patient/bookings", params={"scope": "upcoming"}).json()["bookings"]
    assert len(t2_list) == 1
    assert t2_list[0]["tokenCode"] == "T-02"
    assert t2_list[0]["queuePosition"] == 1
    assert t2_list[0]["tentativeTime"] == "09:00"
    assert t2_list[0]["patientsAhead"] == 0

    assert len(t3_list) == 1
    assert t3_list[0]["tokenCode"] == "T-03"
    assert t3_list[0]["queuePosition"] == 2
    assert t3_list[0]["tentativeTime"] == "09:20"
    assert t3_list[0]["patientsAhead"] == 1

